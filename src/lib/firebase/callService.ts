import {
  collection,
  doc,
  addDoc,
  getDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, OperationType, handleFirestoreError } from './config';
import type { CallHistoryItem, CallSession, CallStatus } from '@/src/types/tami';

const CALLS_COLLECTION = 'active_calls';
const CALL_HISTORY_COLLECTION = 'call_history';
const PRESENCE_STALE_MS = 65_000;
export const CALL_RING_TIMEOUT_MS = 120_000;
const INCOMING_CALL_MAX_AGE_MS = 125_000;

export type { CallSession, CallStatus, CallHistoryItem };

export interface ServerCallAvailabilityResult {
  availability: 'online' | 'busy' | 'unavailable';
  isOnline: boolean;
  inCall: boolean;
  reason?: string;
  source: 'server_presence' | 'firestore_fallback';
}

/**
 * Queries the backend (`/api/call-availability` or `/api/calls?action=availability`)
 * with a strict 1200ms timeout, falling back instantly to direct Firestore presence
 * so the caller is NEVER stuck in CONNECTING.
 * Never infers `unavailable` merely because a callee has not answered yet.
 */
export async function checkServerCallAvailability(
  calleeId: string
): Promise<ServerCallAvailabilityResult | null> {
  if (!calleeId) return null;
  const user = auth.currentUser;
  if (!user) return null;

  // Run API check with strict 1200ms timeout
  const apiPromise = (async (): Promise<ServerCallAvailabilityResult | null> => {
    try {
      const idToken = await user.getIdToken();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1200);

      const res = await fetch('/api/calls?action=availability', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ calleeId }),
        signal: controller.signal,
      });
      window.clearTimeout(timer);

      if (res.ok) {
        const data = (await res.json().catch(() => null)) as any;
        if (
          data &&
          (data.availability === 'online' ||
            data.availability === 'busy' ||
            data.availability === 'unavailable')
        ) {
          return {
            availability: data.availability,
            isOnline: Boolean(data.isOnline),
            inCall: Boolean(data.inCall),
            reason: typeof data.reason === 'string' ? data.reason : undefined,
            source: 'server_presence',
          };
        }
      }
    } catch {
      // Fall through to instant direct Firestore presence snapshot
    }
    return null;
  })();

  const snap = await getUserPresenceSnapshot(calleeId);
  const directFallback: ServerCallAvailabilityResult | null = snap
    ? {
        availability: !snap.isOnline ? 'unavailable' : snap.inCall ? 'busy' : 'online',
        isOnline: snap.isOnline,
        inCall: snap.inCall,
        source: 'firestore_fallback',
      }
    : null;

  // If direct snapshot says unavailable or busy, or if API finishes quickly, use the most authoritative result
  const apiResult = await Promise.race([
    apiPromise,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1000)),
  ]);

  return apiResult || directFallback;
}

/**
 * Fetches latest peer presence state once to surface offline/online/busy state in call UI.
 */
export async function getUserPresenceSnapshot(
  uid: string
): Promise<{ isOnline: boolean; inCall: boolean; lastSeen: number | null; showLastSeen: boolean } | null> {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, 'presence', uid));
    if (!snap.exists()) {
      return { isOnline: false, inCall: false, lastSeen: null, showLastSeen: true };
    }
    const data = snap.data() as any;
    const lastSeen = typeof data.lastSeen === 'number' ? data.lastSeen : null;
    const isFresh = lastSeen ? Date.now() - lastSeen < PRESENCE_STALE_MS : false;
    const isOnline = Boolean(data.isOnline) && isFresh;
    return {
      isOnline,
      inCall: isOnline ? Boolean(data.inCall) : false,
      lastSeen,
      showLastSeen: data.showLastSeen ?? true,
    };
  } catch {
    return null;
  }
}

/**
 * Requests a LiveKit Access Token from the backend (/api/livekit-token or /api/calls?action=token),
 * authenticating with the current user's verified Firebase ID Token.
 */
export async function fetchLiveKitToken(
  callId: string,
  roomName: string,
  participantName: string
): Promise<{ token: string; wsUrl: string; identity: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('UNAUTHENTICATED_USER');
  }

  const idToken = await user.getIdToken();
  const res = await fetch('/api/calls?action=token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ callId, roomName, participantName }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `TOKEN_FETCH_FAILED_${res.status}`);
  }

  if (!data.token || !data.wsUrl) {
    throw new Error('INVALID_LIVEKIT_RESPONSE');
  }

  return data as { token: string; wsUrl: string; identity: string };
}

/**
 * Initiates an outgoing 1-1 or group call in Firestore.
 * Sets the authoritative initial status based on real server presence:
 * - If callee is busy in another call: status = 'busy'
 * - If callee is confirmed offline/stale: status = 'unavailable'
 * - If callee is confirmed online: status = 'ringing'
 * - Fallback while handshake completes: status = 'initiating' (resolves < 800ms)
 */
export async function initiateCall(params: {
  callerId: string;
  callerName: string;
  callerAvatar?: string;
  calleeId: string;
  calleeName: string;
  calleeAvatar?: string;
  conversationId?: string;
  isVideo: boolean;
  isGroup?: boolean;
  participantIds?: string[];
}): Promise<CallSession> {
  const {
    callerId,
    callerName,
    callerAvatar,
    calleeId,
    calleeName,
    calleeAvatar,
    conversationId,
    isVideo,
    isGroup = false,
    participantIds,
  } = params;

  if (!isGroup && callerId === calleeId) {
    throw new Error('SELF_CALL_NOT_ALLOWED');
  }

  const members =
    participantIds && participantIds.length > 0 ? participantIds : [callerId, calleeId];
  const roomName = `tami-${conversationId ? conversationId.slice(0, 10) : 'room'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const serverCheck = !isGroup ? await checkServerCallAvailability(calleeId) : null;
  const initialStatus: CallStatus = isGroup
    ? 'ringing'
    : serverCheck?.availability === 'busy'
      ? 'busy'
      : serverCheck?.availability === 'unavailable'
        ? 'unavailable'
        : serverCheck?.availability === 'online'
          ? 'ringing'
          : 'initiating';

  const nowMs = Date.now();

  try {
    const ref = await addDoc(collection(db, CALLS_COLLECTION), {
      roomName,
      conversationId: conversationId || null,
      callerId,
      callerName,
      callerAvatar: callerAvatar || null,
      calleeId,
      calleeName,
      calleeAvatar: calleeAvatar || null,
      participantIds: members,
      isGroup,
      isVideo,
      status: initialStatus,
      createdAt: serverTimestamp(),
      createdAtMs: nowMs,
      ringingAtMs: initialStatus === 'ringing' ? nowMs : null,
    });

    if (initialStatus === 'busy') {
      await recordCallHistory({
        callId: ref.id,
        conversationId,
        callerId,
        callerName,
        callerAvatar,
        calleeId,
        calleeName,
        calleeAvatar,
        participantIds: members,
        isVideo,
        isGroup,
        status: 'busy',
        startedAtMs: nowMs,
        endedAtMs: nowMs,
        durationSeconds: 0,
      });
    }

    return {
      id: ref.id,
      roomName,
      conversationId,
      callerId,
      callerName,
      callerAvatar,
      calleeId,
      calleeName,
      calleeAvatar,
      participantIds: members,
      isGroup,
      isVideo,
      status: initialStatus,
      createdAt: nowMs,
      createdAtMs: nowMs,
      ringingAtMs: initialStatus === 'ringing' ? nowMs : undefined,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, CALLS_COLLECTION);
    throw error;
  }
}

/**
 * Called by the recipient's active device the instant an `initiating` or `unavailable` invitation arrives,
 * confirming live connectivity & delivery so the caller switches from connecting/waiting chime to ringing.
 */
export async function ackCallDelivered(callId: string): Promise<void> {
  const now = Date.now();
  await updateCallStatus(callId, 'ringing', {
    deliveredAtMs: now,
    ringingAtMs: now,
  });
}

/**
 * Subscribes to all active incoming call invitations (`initiating`, `ringing`, or `unavailable`) for the current user.
 */
export function subscribeIncomingCalls(
  userId: string,
  onCalls: (calls: CallSession[]) => void
): Unsubscribe {
  const q = query(
    collection(db, CALLS_COLLECTION),
    where('participantIds', 'array-contains', userId)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const now = Date.now();
      const incomingList = snapshot.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as CallSession))
        .filter((c) => {
          if (c.callerId === userId) return false;
          if (c.status !== 'initiating' && c.status !== 'ringing' && c.status !== 'unavailable') {
            return false;
          }
          const createdMs =
            typeof c.createdAtMs === 'number'
              ? c.createdAtMs
              : typeof c.createdAt === 'number'
                ? c.createdAt
                : 0;
          if (createdMs > 0 && now - createdMs > INCOMING_CALL_MAX_AGE_MS) return false;
          return c.calleeId === userId || (c.isGroup && c.participantIds?.includes(userId));
        })
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

      onCalls(incomingList);
    },
    (error) => {
      console.warn('[Subscribe Incoming Calls Warning]:', error.message);
    }
  );
}

/**
 * Subscribes to real-time updates for a specific active call document so caller & callee stay synced.
 */
export function subscribeCallSession(
  callId: string,
  onUpdate: (call: CallSession | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, CALLS_COLLECTION, callId),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      onUpdate({ id: snap.id, ...(snap.data() as any) } as CallSession);
    },
    (error) => {
      console.warn('[Subscribe Call Session Warning]:', error.message);
    }
  );
}

/**
 * Updates active call status in Firestore.
 */
export async function updateCallStatus(
  callId: string,
  status: CallStatus,
  extra?: Partial<
    Pick<
      CallSession,
      'deliveredAtMs' | 'ringingAtMs' | 'connectedAtMs' | 'endedAtMs' | 'durationSeconds' | 'failureReason'
    >
  >
): Promise<void> {
  try {
    const docRef = doc(db, CALLS_COLLECTION, callId);
    await updateDoc(docRef, {
      status,
      ...(extra || {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('[Update Call Status Warning]:', error);
  }
}

/**
 * Records completed/missed/rejected/busy call metadata into `call_history`.
 */
export async function recordCallHistory(entry: Omit<CallHistoryItem, 'id'>): Promise<void> {
  try {
    await addDoc(collection(db, CALL_HISTORY_COLLECTION), {
      ...entry,
      callerAvatar: entry.callerAvatar || null,
      calleeAvatar: entry.calleeAvatar || null,
      conversationId: entry.conversationId || null,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('[Record Call History Warning]:', error);
  }
}

/**
 * Subscribes to the user's real-time call history ordered newest first.
 */
export function subscribeCallHistory(
  userId: string,
  onHistory: (items: CallHistoryItem[]) => void
): Unsubscribe {
  const q = query(
    collection(db, CALL_HISTORY_COLLECTION),
    where('participantIds', 'array-contains', userId)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as CallHistoryItem))
        .sort((a, b) => (b.startedAtMs || 0) - (a.startedAtMs || 0))
        .slice(0, 60);
      onHistory(items);
    },
    (error) => {
      console.warn('[Subscribe Call History Warning]:', error.message);
    }
  );
}
