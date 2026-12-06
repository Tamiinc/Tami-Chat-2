import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MoreHorizontal,
  Phone,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Sparkles,
  Speaker,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type RemoteParticipant,
  type RemoteTrack,
} from 'livekit-client';
import { Avatar } from '@/src/components/ui/Avatar';
import { IOSToggleSwitch } from '@/src/components/ui/IOSToggleSwitch';
import {
  fetchLiveKitToken,
  getUserPresenceSnapshot,
  recordCallHistory,
  subscribeCallSession,
  updateCallStatus,
  type CallSession,
  type CallStatus,
} from '@/src/lib/firebase/callService';
import { sendFirestoreMessage } from '@/src/lib/firebase/chatService';
import {
  startRoomNetworkMonitor,
  type CallNetworkHealth,
  type NetworkEvaluationResult,
} from '@/src/lib/call/networkMonitor';
import { callAudioManager } from '@/src/lib/audio/callAudioManager';
import { useAppState } from '@/src/context/AppStateContext';
import { useLanguage } from '@/src/context/LanguageContext';

const RING_TIMEOUT_SEC = 30;
const RING_TIMEOUT_MS = RING_TIMEOUT_SEC * 1000;

type PipCorner = 'top-right' | 'bottom-right' | 'top-left' | 'bottom-left';

export interface CallModalProps {
  call: CallSession;
  onClose: () => void;
  /**
   * Optional isolated UI state override for component-level verification only.
   * Always omitted (`undefined`) in production app runtime.
   */
  diagnosticOverride?: {
    status?: CallStatus;
    durationSec?: number;
    remainingRingSec?: number;
    networkHealth?: CallNetworkHealth;
    networkAffectedTarget?: 'remote' | 'local' | null;
    localCamActive?: boolean;
    remoteCamActive?: boolean;
    calleeOfflineHint?: boolean;
    skipSideEffects?: boolean;
  };
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function CallModal({ call, onClose, diagnosticOverride }: CallModalProps) {
  const { currentUser, startCall, pushToast, resolveDisplayName } = useAppState();
  const { dict } = useLanguage();
  const isCaller = call.callerId === currentUser.id;
  const peerId = isCaller ? call.calleeId : call.callerId;
  const rawPeerName = isCaller ? call.calleeName : call.callerName;
  const peerName = resolveDisplayName(peerId, rawPeerName);
  const peerAvatar = isCaller ? call.calleeAvatar : call.callerAvatar;

  const [callState, setCallState] = useState<CallSession>(call);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(!call.isVideo);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [screenSharing, setScreenSharing] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showParticipants, setShowParticipants] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [skinSmoothing, setSkinSmoothing] = useState(true);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioOutputId, setSelectedAudioOutputId] = useState<string>('default');
  const [sinkIdSupported, setSinkIdSupported] = useState<boolean>(() =>
    typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype
  );
  const [pipCorner, setPipCorner] = useState<PipCorner>('top-right');
  const [remoteParticipants, setRemoteParticipants] = useState<RemoteParticipant[]>([]);
  const [durationSec, setDurationSec] = useState(diagnosticOverride?.durationSec ?? 0);
  const [remainingRingSec, setRemainingRingSec] = useState(
    diagnosticOverride?.remainingRingSec ?? RING_TIMEOUT_SEC
  );
  const [calleeOfflineHint, setCalleeOfflineHint] = useState(
    diagnosticOverride?.calleeOfflineHint ?? false
  );
  const [acceptedOnOtherDevice, setAcceptedOnOtherDevice] = useState(false);
  const [networkState, setNetworkState] = useState<NetworkEvaluationResult>({
    health: diagnosticOverride?.networkHealth ?? 'good',
    affectedTarget: diagnosticOverride?.networkAffectedTarget ?? null,
    metrics: null,
  });
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);

  const modalRootRef = useRef<HTMLDivElement | null>(null);
  const roomRef = useRef<Room | null>(null);
  const networkCleanupRef = useRef<(() => void) | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioContainerRef = useRef<HTMLDivElement | null>(null);
  const connectedStartedRef = useRef<number | null>(null);
  const ringStartedAtRef = useRef<number>(
    typeof call.createdAt === 'number' ? call.createdAt : Date.now()
  );
  const hasConnectedLiveKitRef = useRef(false);
  const acceptedLocallyRef = useRef(false);
  const isTerminatedOrUnmountedRef = useRef(false);
  const historyRecordedRef = useRef(false);
  const callEventSentRef = useRef(false);

  const status: CallStatus = diagnosticOverride?.status ?? callState.status;

  // Keep diagnostic override synced cleanly when mounted in verification harness
  useEffect(() => {
    if (!diagnosticOverride) return;
    if (typeof diagnosticOverride.durationSec === 'number') {
      setDurationSec(diagnosticOverride.durationSec);
    }
    if (typeof diagnosticOverride.remainingRingSec === 'number') {
      setRemainingRingSec(diagnosticOverride.remainingRingSec);
    }
    if (diagnosticOverride.networkHealth) {
      setNetworkState({
        health: diagnosticOverride.networkHealth,
        affectedTarget: diagnosticOverride.networkAffectedTarget ?? 'remote',
        metrics: null,
      });
    }
    if (typeof diagnosticOverride.calleeOfflineHint === 'boolean') {
      setCalleeOfflineHint(diagnosticOverride.calleeOfflineHint);
    }
  }, [
    diagnosticOverride?.status,
    diagnosticOverride?.durationSec,
    diagnosticOverride?.remainingRingSec,
    diagnosticOverride?.networkHealth,
    diagnosticOverride?.networkAffectedTarget,
    diagnosticOverride?.calleeOfflineHint,
  ]);

  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    hasConnectedLiveKitRef.current = false;
    acceptedLocallyRef.current = false;
    isTerminatedOrUnmountedRef.current = false;
    historyRecordedRef.current = false;
    callEventSentRef.current = false;
    connectedStartedRef.current = null;
    ringStartedAtRef.current = typeof call.createdAt === 'number' ? call.createdAt : Date.now();
    setRemainingRingSec(RING_TIMEOUT_SEC);
    setAcceptedOnOtherDevice(false);
    setNetworkState({ health: 'good', affectedTarget: null, metrics: null });
    setCallState(call);
  }, [call.id, diagnosticOverride?.skipSideEffects]);

  // Check real callee presence once when initiating outgoing call
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects || !isCaller || !peerId) return;
    let active = true;
    void getUserPresenceSnapshot(peerId).then((snap) => {
      if (active && snap) {
        setCalleeOfflineHint(!snap.isOnline);
      }
    });
    return () => {
      active = false;
    };
  }, [isCaller, peerId, call.id, diagnosticOverride?.skipSideEffects]);

  // Enumerate real audio output devices & listen for hardware changes (headphones/Bluetooth)
  const refreshAudioOutputs = useCallback(async () => {
    const canSetSink =
      typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
    setSinkIdSupported(canSetSink);
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const outs = all.filter((d) => d.kind === 'audiooutput');
      setAudioOutputs(outs);
    } catch {
      // Ignore permission restriction before media capture
    }
  }, []);

  useEffect(() => {
    void refreshAudioOutputs();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onDeviceChange = () => void refreshAudioOutputs();
    md.addEventListener('devicechange', onDeviceChange);
    return () => md.removeEventListener('devicechange', onDeviceChange);
  }, [refreshAudioOutputs]);

  // Subscribe to real-time call status updates in Firestore
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    const unsub = subscribeCallSession(call.id, (updated) => {
      if (!updated) return;
      // Multi-device conflict protection:
      // If a secondary callee browser/tab sees `connecting`/`connected` without having clicked Accept locally,
      // another device of this user already picked up the call -> stop ringing & close gracefully.
      if (
        !isCaller &&
        !acceptedLocallyRef.current &&
        (updated.status === 'connecting' || updated.status === 'connected')
      ) {
        isTerminatedOrUnmountedRef.current = true;
        callAudioManager.stopAll();
        setAcceptedOnOtherDevice(true);
        setCallState(updated);
        window.setTimeout(() => {
          onClose();
        }, 1800);
        return;
      }
      setCallState(updated);
    });
    return () => unsub();
  }, [call.id, isCaller, onClose, diagnosticOverride?.skipSideEffects]);

  // Listen for autoplay block warnings from CallAudioManager
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    callAudioManager.onAutoplayBlockedChange((blocked) => {
      setAutoplayBlocked(blocked);
    });
    return () => {
      callAudioManager.onAutoplayBlockedChange(null);
      callAudioManager.stopAll();
    };
  }, [diagnosticOverride?.skipSideEffects]);

  // Strict audio routing by role (caller vs callee) and call status
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    if (status === 'initiating' || status === 'connecting') {
      if (isCaller) {
        callAudioManager.playCallerWaiting();
      }
    } else if (status === 'ringing') {
      if (isCaller) {
        callAudioManager.playCallerPhoneRinging();
      } else {
        callAudioManager.playIncomingRing();
      }
    } else {
      callAudioManager.stopAll();
    }
  }, [status, isCaller, diagnosticOverride?.skipSideEffects]);

  // 60-second unanswered ring timeout + smooth countdown ring progress (NO fake connection)
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    if (!isCaller || (status !== 'ringing' && status !== 'initiating')) return;

    const tickInterval = window.setInterval(() => {
      const elapsedMs = Date.now() - ringStartedAtRef.current;
      const remainSec = Math.max(0, Math.ceil((RING_TIMEOUT_MS - elapsedMs) / 1000));
      setRemainingRingSec(remainSec);
    }, 250);

    const remainingTotalMs = Math.max(
      0,
      RING_TIMEOUT_MS - (Date.now() - ringStartedAtRef.current)
    );
    const timeout = window.setTimeout(async () => {
      setRemainingRingSec(0);
      await updateCallStatus(call.id, 'missed', { endedAtMs: Date.now() });
    }, remainingTotalMs);

    return () => {
      window.clearInterval(tickInterval);
      window.clearTimeout(timeout);
    };
  }, [isCaller, status, call.id, diagnosticOverride?.skipSideEffects]);

  // Real call duration counter ONLY after LiveKit Room is connected;
  // Keeps counting continuously during `unstable` or `reconnecting` states!
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    if (status !== 'connected' && status !== 'reconnecting') return;
    if (!connectedStartedRef.current) {
      connectedStartedRef.current = Date.now();
    }
    const interval = window.setInterval(() => {
      if (connectedStartedRef.current) {
        setDurationSec(Math.floor((Date.now() - connectedStartedRef.current) / 1000));
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [status, diagnosticOverride?.skipSideEffects]);

  // Cleanup LiveKit room, network monitor, and local hardware media tracks safely
  const disconnectRoomAndTracks = () => {
    if (networkCleanupRef.current) {
      networkCleanupRef.current();
      networkCleanupRef.current = null;
    }
    const activeRoom = roomRef.current;
    if (activeRoom) {
      try {
        activeRoom.localParticipant.getTrackPublications().forEach((pub) => {
          pub.track?.stop();
        });
        activeRoom.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      roomRef.current = null;
    }
  };

  // Helper to attach highest-priority remote video (ScreenShare > Camera)
  const syncRemoteVideoStage = useCallback((participants: RemoteParticipant[]) => {
    const el = remoteVideoRef.current;
    if (!el) return;

    let selectedTrack: RemoteTrack | null = null;
    for (const p of participants) {
      const screenPub = Array.from(p.videoTrackPublications.values()).find(
        (pub) => pub.source === Track.Source.ScreenShare && pub.isSubscribed && pub.track && !pub.isMuted
      );
      if (screenPub?.track) {
        selectedTrack = screenPub.track as RemoteTrack;
        break;
      }
    }
    if (!selectedTrack) {
      for (const p of participants) {
        const camPub = Array.from(p.videoTrackPublications.values()).find(
          (pub) => pub.source === Track.Source.Camera && pub.isSubscribed && pub.track && !pub.isMuted
        );
        if (camPub?.track) {
          selectedTrack = camPub.track as RemoteTrack;
          break;
        }
      }
    }

    if (selectedTrack) {
      selectedTrack.attach(el);
    } else if (el.srcObject) {
      el.srcObject = null;
    }
  }, []);

  // Connect to LiveKit Cloud when caller or accepting callee transitions to `connecting`/`connected`
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    if (!isCaller && !acceptedLocallyRef.current) return;
    if (
      (status !== 'connecting' && status !== 'connected') ||
      hasConnectedLiveKitRef.current ||
      isTerminatedOrUnmountedRef.current
    ) {
      return;
    }
    hasConnectedLiveKitRef.current = true;

    async function connectToLiveKitRoom() {
      try {
        setErrorBanner(null);
        const { token, wsUrl } = await fetchLiveKitToken(
          callState.id,
          callState.roomName,
          currentUser.name
        );

        if (isTerminatedOrUnmountedRef.current) return;

        const room = new Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          videoCaptureDefaults: {
            facingMode: 'user',
            resolution: VideoPresets.h720.resolution,
          },
          publishDefaults: {
            simulcast: true,
            videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
          },
        });

        roomRef.current = room;

        const syncParticipants = () => {
          const list = Array.from(room.remoteParticipants.values());
          setRemoteParticipants(list);
          syncRemoteVideoStage(list);
        };

        room.on(RoomEvent.Connected, async () => {
          if (isTerminatedOrUnmountedRef.current) return;
          if (!connectedStartedRef.current) {
            connectedStartedRef.current = Date.now();
          }
          await updateCallStatus(call.id, 'connected', {
            connectedAtMs: connectedStartedRef.current,
          });
          syncParticipants();
          networkCleanupRef.current?.();
          networkCleanupRef.current = startRoomNetworkMonitor(room, (res) => {
            setNetworkState(res);
          });
          void refreshAudioOutputs();
        });

        room.on(RoomEvent.Reconnecting, () => {
          setNetworkState((prev) => ({
            ...prev,
            health: 'reconnecting',
            affectedTarget: prev.affectedTarget || 'remote',
          }));
          void updateCallStatus(call.id, 'reconnecting');
        });

        room.on(RoomEvent.Reconnected, () => {
          void updateCallStatus(call.id, 'connected');
        });

        room.on(RoomEvent.Disconnected, () => {
          setNetworkState((prev) => ({ ...prev, health: 'disconnected' }));
          syncParticipants();
        });

        room.on(RoomEvent.ParticipantConnected, syncParticipants);
        room.on(RoomEvent.ParticipantDisconnected, syncParticipants);
        room.on(RoomEvent.TrackMuted, syncParticipants);
        room.on(RoomEvent.TrackUnmuted, syncParticipants);

        room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
          if (track.kind === Track.Kind.Audio && remoteAudioContainerRef.current) {
            const el = track.attach() as HTMLAudioElement;
            el.muted = speakerMuted;
            if (
              selectedAudioOutputId &&
              selectedAudioOutputId !== 'default' &&
              'setSinkId' in el &&
              typeof (el as any).setSinkId === 'function'
            ) {
              void (el as any).setSinkId(selectedAudioOutputId).catch(() => {});
            }
            remoteAudioContainerRef.current.appendChild(el);
          }
          syncParticipants();
        });

        room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          track.detach().forEach((el) => el.remove());
          syncParticipants();
        });

        await room.connect(wsUrl, token);
        await room.startAudio().catch(() => {});

        if (isTerminatedOrUnmountedRef.current) {
          disconnectRoomAndTracks();
          return;
        }

        try {
          await room.localParticipant.setMicrophoneEnabled(true);
        } catch (micErr: any) {
          setMicMuted(true);
          setErrorBanner(
            micErr?.name === 'NotAllowedError'
              ? 'Bạn đã từ chối quyền Micro. Hãy cấp quyền trong trình duyệt để nói chuyện.'
              : 'Không thể khởi tạo Micro thiết bị.'
          );
        }

        if (call.isVideo) {
          try {
            await room.localParticipant.setCameraEnabled(true);
            const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
            if (camPub?.track && localVideoRef.current) {
              camPub.track.attach(localVideoRef.current);
            }
          } catch (camErr: any) {
            setCamOff(true);
            setErrorBanner(
              camErr?.name === 'NotAllowedError'
                ? 'Không có quyền Camera — cuộc gọi vẫn tiếp tục bằng âm thanh.'
                : 'Không thể bật Camera, đang dùng chế độ gọi thoại.'
            );
          }
        }
      } catch (err: any) {
        console.error('[LiveKit Connect Error]:', err);
        const msg = err?.message || '';
        const friendly = msg.includes('LIVEKIT_NOT_CONFIGURED')
          ? 'Máy chủ chưa cấu hình kết nối cuộc gọi LiveKit.'
          : msg.includes('CALL_ALREADY_ENDED')
            ? 'Cuộc gọi này đã kết thúc trước đó.'
            : msg.includes('UNAUTHORIZED') || msg.includes('FORBIDDEN')
              ? 'Xác thực phiên gọi thất bại. Vui lòng đăng nhập lại.'
              : 'Không thể kết nối máy chủ LiveKit. Kiểm tra mạng hoặc cấu hình LiveKit.';
        setErrorBanner(friendly);
        await updateCallStatus(call.id, 'failed', { failureReason: friendly });
      }
    }

    void connectToLiveKitRoom();
  }, [
    status,
    isCaller,
    call.id,
    call.isVideo,
    callState.id,
    callState.roomName,
    currentUser.name,
    refreshAudioOutputs,
    selectedAudioOutputId,
    speakerMuted,
    syncRemoteVideoStage,
    diagnosticOverride?.skipSideEffects,
  ]);

  // Re-attach local camera track whenever PiP <video> mounts or corner changes
  useEffect(() => {
    const room = roomRef.current;
    if (!room || camOff) return;
    const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
    if (camPub?.track && localVideoRef.current) {
      camPub.track.attach(localVideoRef.current);
    }
  }, [camOff, status, pipCorner]);

  const persistHistoryOnce = (finalStatus: CallStatus, eventStatusOverride?: string) => {
    if (diagnosticOverride?.skipSideEffects) return;
    if (!isCaller || historyRecordedRef.current || finalStatus === 'busy') return;
    historyRecordedRef.current = true;
    const finalDuration = connectedStartedRef.current
      ? Math.max(1, Math.floor((Date.now() - connectedStartedRef.current) / 1000))
      : 0;
    const resolvedHistoryStatus: CallStatus =
      finalDuration > 0 && finalStatus === 'ended' ? 'ended' : finalStatus;
    void recordCallHistory({
      callId: call.id,
      conversationId: call.conversationId,
      callerId: call.callerId,
      callerName: call.callerName,
      callerAvatar: call.callerAvatar,
      calleeId: call.calleeId,
      calleeName: call.calleeName,
      calleeAvatar: call.calleeAvatar,
      participantIds: call.participantIds || [call.callerId, call.calleeId],
      isVideo: call.isVideo,
      isGroup: call.isGroup,
      status: resolvedHistoryStatus,
      startedAtMs: typeof call.createdAt === 'number' ? call.createdAt : Date.now(),
      endedAtMs: Date.now(),
      durationSeconds: finalDuration,
    });

    if (
      !callEventSentRef.current &&
      call.conversationId &&
      !call.conversationId.startsWith('conv-')
    ) {
      callEventSentRef.current = true;
      const resolvedEventStatus = eventStatusOverride || resolvedHistoryStatus;
      void sendFirestoreMessage({
        conversationId: call.conversationId,
        sender: currentUser,
        content: call.isVideo ? dict.calls.videoCall : dict.calls.voiceCall,
        isSystemNotice: false,
        callEvent: {
          callId: call.id,
          isVideo: call.isVideo,
          status: resolvedEventStatus,
          durationSeconds: finalDuration,
        },
      }).catch(() => {});
    }
  };

  // Persist call history once when call reaches a terminal state
  useEffect(() => {
    if (diagnosticOverride?.skipSideEffects) return;
    const terminalStates: CallStatus[] = ['ended', 'rejected', 'missed', 'busy', 'failed'];
    if (!terminalStates.includes(status)) return;

    isTerminatedOrUnmountedRef.current = true;
    setNetworkState((prev) => ({ ...prev, health: 'ended' }));
    callAudioManager.stopAll();
    disconnectRoomAndTracks();
    persistHistoryOnce(status);
  }, [status, diagnosticOverride?.skipSideEffects]);

  // Ensure hardware tracks and network listeners are released if component unmounts
  useEffect(() => {
    return () => {
      isTerminatedOrUnmountedRef.current = true;
      callAudioManager.stopAll();
      disconnectRoomAndTracks();
    };
  }, []);

  const handleAcceptIncoming = async () => {
    acceptedLocallyRef.current = true;
    callAudioManager.stopAll();
    if (!diagnosticOverride?.skipSideEffects) {
      await updateCallStatus(call.id, 'connecting');
    }
  };

  const handleRejectIncoming = async () => {
    isTerminatedOrUnmountedRef.current = true;
    callAudioManager.stopAll();
    if (!diagnosticOverride?.skipSideEffects) {
      await updateCallStatus(call.id, 'rejected', { endedAtMs: Date.now() });
    }
    onClose();
  };

  const handleEndCall = async () => {
    isTerminatedOrUnmountedRef.current = true;
    callAudioManager.stopAll();
    disconnectRoomAndTracks();
    const cancelledByCaller = isCaller && (status === 'ringing' || status === 'initiating');
    const nextStatus: CallStatus =
      status === 'ringing' || status === 'initiating' ? 'missed' : 'ended';
    if (!diagnosticOverride?.skipSideEffects) {
      persistHistoryOnce(nextStatus, cancelledByCaller ? 'cancelled' : undefined);
      await updateCallStatus(call.id, nextStatus, {
        endedAtMs: Date.now(),
        durationSeconds: durationSec,
      });
    }
    onClose();
  };

  const toggleMic = async () => {
    const room = roomRef.current;
    if (!room) return;
    try {
      const nextMuted = !micMuted;
      await room.localParticipant.setMicrophoneEnabled(!nextMuted);
      setMicMuted(nextMuted);
    } catch {
      pushToast('Không thể thay đổi trạng thái micro.', 'warning');
    }
  };

  const toggleSpeakerMute = () => {
    const nextMuted = !speakerMuted;
    setSpeakerMuted(nextMuted);
    if (remoteAudioContainerRef.current) {
      const audioEls = remoteAudioContainerRef.current.querySelectorAll('audio');
      audioEls.forEach((el) => {
        el.muted = nextMuted;
      });
    }
  };

  const handleSelectAudioOutput = async (deviceId: string) => {
    setSelectedAudioOutputId(deviceId);
    setAudioMenuOpen(false);
    try {
      if (roomRef.current && typeof roomRef.current.switchActiveDevice === 'function') {
        await roomRef.current.switchActiveDevice('audiooutput', deviceId, true);
      }
      if (remoteAudioContainerRef.current) {
        const audioEls = remoteAudioContainerRef.current.querySelectorAll('audio');
        for (const el of Array.from(audioEls)) {
          if ('setSinkId' in el && typeof (el as any).setSinkId === 'function') {
            await (el as any).setSinkId(deviceId);
          }
        }
      }
    } catch {
      pushToast('Không thể chuyển thiết bị phát âm thanh trên trình duyệt này.', 'warning');
    }
  };

  const toggleCam = async () => {
    const room = roomRef.current;
    if (!room) return;
    try {
      const nextOff = !camOff;
      await room.localParticipant.setCameraEnabled(!nextOff);
      setCamOff(nextOff);
      if (!nextOff) {
        const pub = room.localParticipant.getTrackPublication(Track.Source.Camera);
        if (pub?.track && localVideoRef.current) {
          pub.track.attach(localVideoRef.current);
        }
      }
    } catch {
      pushToast('Không thể bật camera. Kiểm tra quyền truy cập thiết bị.', 'warning');
    }
  };

  const handleSwitchCamera = async () => {
    const room = roomRef.current;
    if (!room || camOff) return;
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    try {
      const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
      if (camPub?.videoTrack) {
        await camPub.videoTrack.restartTrack({ facingMode: nextMode });
        setFacingMode(nextMode);
      }
    } catch {
      pushToast('Thiết bị không hỗ trợ chuyển camera trước/sau.', 'warning');
    }
  };

  const handleToggleScreenShare = async () => {
    const room = roomRef.current;
    setMoreMenuOpen(false);
    if (!room) return;
    try {
      const next = !screenSharing;
      await room.localParticipant.setScreenShareEnabled(next);
      setScreenSharing(next);
    } catch {
      pushToast('Trình duyệt không hỗ trợ hoặc đã hủy chia sẻ màn hình.', 'warning');
    }
  };

  const handleToggleFullscreen = async () => {
    setMoreMenuOpen(false);
    try {
      if (!document.fullscreenElement && modalRootRef.current) {
        await modalRootRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const cyclePipCorner = () => {
    const order: PipCorner[] = ['top-right', 'bottom-right', 'bottom-left', 'top-left'];
    setPipCorner((prev) => order[(order.indexOf(prev) + 1) % order.length]);
  };

  const pipCornerClass = (() => {
    switch (pipCorner) {
      case 'bottom-right':
        return 'bottom-4 right-3 sm:bottom-5 sm:right-5';
      case 'top-left':
        return 'top-3 left-3 sm:top-4 sm:left-5';
      case 'bottom-left':
        return 'bottom-4 left-3 sm:bottom-5 sm:left-5';
      case 'top-right':
      default:
        return 'top-3 right-3 sm:top-4 sm:right-5';
    }
  })();

  const isTerminal = ['ended', 'rejected', 'missed', 'busy', 'failed'].includes(status);
  const isRingingOrInitiating = status === 'initiating' || status === 'ringing';
  const isActiveCall = status === 'connecting' || status === 'connected' || status === 'reconnecting';
  const showWeakNetworkWarning =
    isActiveCall &&
    !isTerminal &&
    (networkState.health === 'unstable' ||
      networkState.health === 'reconnecting' ||
      status === 'reconnecting');

  const isTimerYellow = showWeakNetworkWarning;

  const hasRemoteScreenShare = Boolean(
    !isTerminal &&
      remoteParticipants.some((p) =>
        Array.from(p.videoTrackPublications.values()).some(
          (pub) => pub.source === Track.Source.ScreenShare && pub.isSubscribed && !pub.isMuted
        )
      )
  );

  const hasRemoteVideo =
    diagnosticOverride?.remoteCamActive ??
    Boolean(
      !isTerminal &&
        remoteParticipants.some((p) =>
          Array.from(p.videoTrackPublications.values()).some(
            (pub) => pub.isSubscribed && !pub.isMuted
          )
        )
    );

  const showLocalPipVideo =
    diagnosticOverride?.localCamActive ?? (!camOff && !isTerminal && isActiveCall);

  const statusText = (() => {
    if (acceptedOnOtherDevice) {
      return 'Cuộc gọi đã được nhận trên thiết bị khác';
    }
    switch (status) {
      case 'initiating':
        return dict.calls.calling;
      case 'ringing':
        if (isCaller) {
          return calleeOfflineHint ? dict.calls.ringingOffline : dict.calls.ringing;
        }
        return call.isVideo ? dict.calls.incomingVideo : dict.calls.incomingVoice;
      case 'connecting':
        return dict.calls.connecting;
      case 'connected':
        return networkState.health === 'unstable'
          ? dict.calls.reconnecting
          : formatDuration(durationSec);
      case 'reconnecting':
        return dict.calls.reconnecting;
      case 'rejected':
        return dict.calls.declinedMsg;
      case 'missed':
        return dict.calls.missedMsg;
      case 'busy':
        return dict.calls.busyMsg;
      case 'failed':
        return dict.calls.failedMsg;
      case 'ended':
      default:
        return `${dict.calls.endedMsg}${durationSec > 0 ? ` · ${formatDuration(durationSec)}` : ''}`;
    }
  })();

  const controlsEnabled = status === 'connected' || status === 'reconnecting';
  const isVideoMode = Boolean(
    call.isVideo || !camOff || hasRemoteVideo || hasRemoteScreenShare || diagnosticOverride?.localCamActive
  );

  if (isMinimized) {
    return (
      <div
        ref={modalRootRef}
        className="fixed bottom-24 right-4 z-[100] max-w-sm rounded-3xl tami-call-glass-popover p-3 flex items-center gap-3 shadow-2xl border border-white/25 animate-in fade-in slide-in-from-bottom-3"
      >
        <div ref={remoteAudioContainerRef} className="hidden" />
        <div className="relative shrink-0">
          <Avatar src={peerAvatar} name={peerName} size="md" />
          {status === 'connected' && (
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 absolute -bottom-0.5 -right-0.5 ring-2 ring-slate-900" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-white truncate">{peerName}</p>
          <p className="text-[11px] font-semibold text-emerald-400 tabular-nums truncate">
            {status === 'connected' || status === 'reconnecting'
              ? formatDuration(durationSec)
              : statusText}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleMic}
            disabled={!controlsEnabled}
            aria-label={micMuted ? 'Bật micro' : 'Tắt micro'}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
              micMuted ? 'bg-red-500 text-white' : 'bg-white/20 text-white hover:bg-white/30'
            }`}
          >
            {micMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setIsMinimized(false)}
            aria-label="Mở rộng cuộc gọi"
            title="Mở rộng cuộc gọi"
            className="w-8 h-8 rounded-full bg-white/20 text-white hover:bg-white/30 flex items-center justify-center transition-colors"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleEndCall}
            aria-label={dict.calls.endBtn}
            title={dict.calls.endBtn}
            className="w-8 h-8 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center shadow transition-colors"
          >
            <PhoneOff className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={modalRootRef}
      className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-xl flex items-center justify-center p-0 sm:p-5"
    >
      {/* Hidden audio container for remote audio tracks */}
      <div ref={remoteAudioContainerRef} className="hidden" />

      <div
        className={`relative w-full overflow-hidden flex flex-col justify-between shadow-2xl ${
          isFullscreen
            ? 'h-full max-w-none rounded-none'
            : isVideoMode
              ? 'h-[100dvh] sm:h-[86dvh] sm:max-h-[820px] sm:max-w-4xl rounded-none sm:rounded-[34px] border-0 sm:border sm:border-white/15 bg-[#0B111E]'
              : 'h-[100dvh] sm:h-[780px] sm:max-h-[90dvh] sm:max-w-[440px] rounded-none sm:rounded-[34px] border-0 sm:border sm:border-white/20 bg-gradient-to-b from-[#0C7BFF] via-[#0068FF] to-[#0050C8]'
        }`}
      >
        {/* Background: Video Mode uses blurred avatar backdrop + active remote stream; Voice Mode uses crisp vivid blue */}
        {isVideoMode && (
          <>
            <div className="pointer-events-none select-none absolute inset-0 z-0 overflow-hidden bg-[#0E1628]">
              {peerAvatar ? (
                <img
                  src={peerAvatar}
                  alt={peerName}
                  className="w-full h-full object-cover scale-125 blur-3xl opacity-55"
                />
              ) : (
                <div className="w-full h-full bg-gradient-to-br from-[#132645] via-[#0E1A30] to-[#080F1E]" />
              )}
              <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/15 to-black/65" />
            </div>

            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className={`absolute inset-0 z-[1] w-full h-full ${
                hasRemoteScreenShare ? 'object-contain bg-black' : 'object-cover'
              } transition-opacity duration-200 ${
                hasRemoteVideo ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
            />

            {diagnosticOverride?.remoteCamActive && (
              <div className="absolute inset-0 z-[1] bg-gradient-to-br from-[#10203a] via-[#152d4f] to-[#0a1426] flex items-center justify-center">
                <div className="flex flex-col items-center gap-3 opacity-85">
                  <Avatar src={peerAvatar} name={peerName} size="xl" className="ring-4 ring-white/25" />
                  <span className="text-xs font-semibold text-sky-200/80 tracking-wide">
                    {peerName}
                  </span>
                </div>
              </div>
            )}
          </>
        )}

        {/* TOP HEADER */}
        <div
          className={`relative z-20 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3 ${
            isVideoMode ? 'bg-gradient-to-b from-black/55 via-black/25 to-transparent' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            {/* Left: Minimize circular '<' button */}
            <button
              type="button"
              onClick={() => setIsMinimized(true)}
              aria-label={dict.calls.minimizeCall}
              title={dict.calls.minimizeCall}
              className={`w-10 h-10 rounded-full flex items-center justify-center text-white transition-all active:scale-95 shrink-0 ${
                isVideoMode
                  ? 'bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/15'
                  : 'bg-white/16 hover:bg-white/26'
              }`}
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            {/* Center: Voice displays 'Tami Chat'; Video displays peer avatar + name + status/timer */}
            {isVideoMode ? (
              <div className="flex items-center gap-2.5 min-w-0">
                <Avatar src={peerAvatar} name={peerName} size="sm" className="ring-2 ring-white/30 shrink-0" />
                <div className="min-w-0 text-left">
                  <p className="text-sm font-bold text-white truncate leading-tight">
                    {peerName}
                  </p>
                  <p
                    data-testid="call-duration-timer"
                    className={`text-[11px] font-semibold tabular-nums truncate ${
                      isTimerYellow ? 'text-[#FACC15]' : 'text-white/85'
                    }`}
                  >
                    {statusText}
                  </p>
                </div>
              </div>
            ) : (
              <span className="text-base sm:text-lg font-extrabold tracking-tight text-white">
                {dict.brandName}
              </span>
            )}

            {/* Right: Voice switches to Video camera; Video flips camera front/back */}
            {isVideoMode ? (
              <button
                type="button"
                onClick={handleSwitchCamera}
                disabled={camOff || !controlsEnabled}
                aria-label="Đổi camera"
                title="Đổi camera"
                className="w-10 h-10 rounded-full bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/15 disabled:opacity-45 flex items-center justify-center text-white transition-all active:scale-95 shrink-0"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleCam}
                disabled={!controlsEnabled}
                aria-label={dict.calls.camBtn}
                title={dict.calls.camBtn}
                className="w-10 h-10 rounded-full bg-white/16 hover:bg-white/26 disabled:opacity-45 flex items-center justify-center text-white transition-all active:scale-95 shrink-0"
              >
                <Video className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Weak Network Banner */}
          {showWeakNetworkWarning && (
            <div
              role="status"
              data-testid="call-weak-network-banner"
              className="mt-2.5 mx-auto max-w-md px-3.5 py-2 rounded-full bg-black/55 backdrop-blur-md border border-yellow-400/45 flex items-center justify-center gap-2 text-xs font-semibold text-[#FACC15] shadow-lg"
            >
              <span
                aria-hidden="true"
                className="w-3.5 h-3.5 rounded-full border-2 border-[#FACC15] border-t-transparent animate-spin shrink-0"
              />
              <span className="text-center leading-snug truncate">
                {peerName} · {dict.calls.reconnecting}
              </span>
            </div>
          )}

          {/* Autoplay blocked banner */}
          {autoplayBlocked && !isTerminal && (
            <div className="mt-2 flex justify-center">
              <button
                type="button"
                onClick={() => callAudioManager.unlockPlayback()}
                className="px-4 py-2 rounded-full bg-white text-[#005CE6] text-xs font-bold inline-flex items-center gap-2 shadow-lg"
              >
                <Volume2 className="w-4 h-4" />
                <span>Nhấn để bật âm thanh chuông</span>
              </button>
            </div>
          )}

          {/* Error alert */}
          {errorBanner && (
            <div className="mt-2 mx-auto max-w-md px-4 py-2 rounded-2xl bg-red-950/85 backdrop-blur-md border border-red-400/40 text-xs font-semibold text-red-100 text-center shadow-lg">
              {errorBanner}
            </div>
          )}
        </div>

        {/* CENTER STAGE */}
        <div className="relative z-10 flex-1 flex items-center justify-center px-5 min-h-0">
          {!isVideoMode && (
            <div className="flex flex-col items-center gap-5 text-center max-w-xs sm:max-w-sm">
              <div className="relative w-36 h-36 flex items-center justify-center">
                {/* Concentric soft blue pulsing wave rings */}
                {!isTerminal && !acceptedOnOtherDevice && (
                  <>
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 rounded-full bg-white/15 animate-ping [animation-duration:2.6s]"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute -inset-4 rounded-full bg-white/10 animate-pulse"
                    />
                  </>
                )}

                <div className="w-28 h-28 rounded-full overflow-hidden ring-4 ring-white/30 shadow-2xl relative z-10 bg-black/20 flex items-center justify-center">
                  <Avatar
                    src={peerAvatar}
                    name={peerName}
                    size="xl"
                    className="w-full h-full"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <h2 className="text-2xl sm:text-[26px] font-bold text-white tracking-tight drop-shadow-sm">
                  {peerName}
                </h2>
                <p
                  data-testid={!isVideoMode ? 'call-duration-timer' : undefined}
                  className={`text-sm font-medium tabular-nums ${
                    isTimerYellow ? 'text-[#FACC15]' : 'text-white/90'
                  }`}
                >
                  {statusText}
                </p>

                {!speakerMuted && !isTerminal && (status === 'connected' || status === 'connecting' || status === 'ringing') && (
                  <div className="pt-2 flex justify-center">
                    <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-black/20 backdrop-blur-md text-xs font-semibold text-white/95">
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>{dict.calls.speakerActiveBanner}</span>
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Video mode center indicator when waiting before remote stream attaches */}
          {isVideoMode && !hasRemoteVideo && !diagnosticOverride?.remoteCamActive && (
            <div className="flex flex-col items-center gap-4 text-center">
              <div className="w-28 h-28 rounded-full overflow-hidden ring-4 ring-white/25 shadow-2xl">
                <Avatar src={peerAvatar} name={peerName} size="xl" className="w-full h-full" />
              </div>
              <p className="text-sm font-semibold text-white/90">{statusText}</p>
            </div>
          )}

          {/* Local PiP Camera Container (top-right by default, tap to cycle corner) */}
          {showLocalPipVideo && (
            <button
              type="button"
              onClick={cyclePipCorner}
              title="Nhấn để đổi góc khung hình của bạn"
              aria-label="Khung camera của bạn"
              className={`group absolute ${pipCornerClass} w-28 sm:w-40 aspect-[3/4] sm:aspect-video rounded-3xl overflow-hidden border-2 border-white/35 bg-[#081326] shadow-2xl z-20 transition-all duration-300 focus:outline-none`}
            >
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                style={
                  skinSmoothing
                    ? { filter: 'brightness(1.04) contrast(0.96) saturate(1.06) blur(0.35px)' }
                    : undefined
                }
                className={`w-full h-full object-cover ${
                  facingMode === 'user' ? 'scale-x-[-1]' : ''
                }`}
              />
              {diagnosticOverride?.localCamActive && (
                <div className="absolute inset-0 bg-gradient-to-br from-slate-800 via-slate-900 to-black flex flex-col items-center justify-center gap-1">
                  <Avatar src={currentUser.avatarUrl} name={currentUser.name} size="sm" />
                  <span className="text-[10px] font-bold text-white/80">Bạn</span>
                </div>
              )}
              <span className="absolute bottom-1.5 right-2 px-1.5 py-0.5 rounded-full bg-black/55 text-[9px] font-bold text-white/85 opacity-0 group-hover:opacity-100 transition-opacity">
                Đổi góc
              </span>
            </button>
          )}

          {/* Local Camera-off mini badge */}
          {!showLocalPipVideo && isActiveCall && isVideoMode && !isTerminal && (
            <div
              className={`absolute ${pipCornerClass} w-24 sm:w-32 aspect-[3/4] sm:aspect-video rounded-3xl bg-black/55 backdrop-blur-md border border-white/20 shadow-xl z-20 flex flex-col items-center justify-center gap-1.5`}
            >
              <Avatar src={currentUser.avatarUrl} name={currentUser.name} size="sm" />
              <span className="text-[10px] font-semibold text-white/75">{dict.calls.camBtn} OFF</span>
            </div>
          )}

          {/* Group / Call Participants Drawer */}
          {showParticipants && (
            <div className="absolute top-3 left-3 sm:left-5 w-64 rounded-3xl bg-[#161820]/95 backdrop-blur-2xl border border-white/15 p-4 space-y-2.5 z-30 shadow-2xl">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-white">
                  {dict.calls.participants} ({remoteParticipants.length + 1})
                </p>
                <button
                  type="button"
                  onClick={() => setShowParticipants(false)}
                  className="w-7 h-7 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-2 text-xs text-white">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold">{currentUser.name}</span>
                  {micMuted ? (
                    <MicOff className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  ) : (
                    <Mic className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  )}
                </div>
                {remoteParticipants.map((p) => (
                  <div key={p.identity} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      {resolveDisplayName(p.identity, p.name || p.identity)}
                    </span>
                    {p.isMicrophoneEnabled ? (
                      <Mic className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <MicOff className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* BOTTOM CALL CONTROL BAR */}
        <div
          className={`relative z-30 px-5 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] flex justify-center ${
            isVideoMode ? 'bg-gradient-to-t from-black/75 via-black/35 to-transparent' : ''
          }`}
        >
          {!isCaller && status === 'ringing' ? (
            <div className="flex items-center justify-center gap-12 sm:gap-16">
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={handleRejectIncoming}
                  aria-label={dict.calls.rejectBtn}
                  className="w-16 h-16 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center shadow-xl transition-transform active:scale-95"
                >
                  <PhoneOff className="w-7 h-7" />
                </button>
                <span className="text-xs font-semibold text-white">{dict.calls.rejectBtn}</span>
              </div>
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={handleAcceptIncoming}
                  aria-label={dict.calls.acceptBtn}
                  className="w-16 h-16 rounded-full bg-[#22C55E] hover:bg-[#16A34A] text-white flex items-center justify-center shadow-xl transition-transform active:scale-95"
                >
                  <PhoneIncoming className="w-7 h-7" />
                </button>
                <span className="text-xs font-semibold text-white">{dict.calls.acceptBtn}</span>
              </div>
            </div>
          ) : isTerminal ? (
            <div className="flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  void startCall(peerId, peerName, call.isVideo, call.conversationId, peerAvatar);
                }}
                className="min-h-[46px] px-6 rounded-full bg-white text-[#005CE6] font-bold text-sm inline-flex items-center gap-2 shadow-lg hover:brightness-95 transition"
              >
                <Phone className="w-4 h-4" />
                <span>{dict.calls.callBack}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[46px] px-6 rounded-full bg-white/18 hover:bg-white/28 text-white text-sm font-bold transition"
              >
                {dict.calls.closeBtn}
              </button>
            </div>
          ) : isVideoMode ? (
            /* VIDEO CALL: 4 Circular Controls + Labels Below (Camera, Mic, End, More) */
            <div className="w-full max-w-sm flex items-start justify-around gap-3">
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={toggleCam}
                  disabled={!controlsEnabled}
                  aria-label={dict.calls.camBtn}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-all active:scale-95 disabled:opacity-45 shadow-lg ${
                    camOff
                      ? 'bg-white text-[#111827]'
                      : 'bg-white/20 hover:bg-white/30 backdrop-blur-md text-white'
                  }`}
                >
                  {camOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
                </button>
                <span className="text-xs font-medium text-white/95">{dict.calls.camBtn}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={toggleMic}
                  disabled={!controlsEnabled}
                  aria-label={dict.calls.micBtn}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-all active:scale-95 disabled:opacity-45 shadow-lg ${
                    micMuted
                      ? 'bg-white text-[#EF4444]'
                      : 'bg-white/20 hover:bg-white/30 backdrop-blur-md text-white'
                  }`}
                >
                  {micMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
                </button>
                <span className="text-xs font-medium text-white/95">{dict.calls.micBtn}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={handleEndCall}
                  aria-label={dict.calls.endBtn}
                  className="w-14 h-14 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center transition-all active:scale-95 shadow-lg"
                >
                  <PhoneOff className="w-6 h-6" />
                </button>
                <span className="text-xs font-medium text-white/95">{dict.calls.endBtn}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(true);
                    void refreshAudioOutputs();
                  }}
                  aria-label={dict.calls.moreBtn}
                  className="w-14 h-14 rounded-full bg-white/20 hover:bg-white/30 backdrop-blur-md text-white flex items-center justify-center transition-all active:scale-95 shadow-lg"
                >
                  <MoreHorizontal className="w-6 h-6" />
                </button>
                <span className="text-xs font-medium text-white/95">{dict.calls.moreBtn}</span>
              </div>
            </div>
          ) : (
            /* VOICE CALL: 3 Circular Controls + Labels Below (Loa, Kết thúc, Mic) */
            <div className="w-full max-w-xs flex items-start justify-around gap-4">
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={toggleSpeakerMute}
                  aria-label={dict.calls.speakerBtn}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-all active:scale-95 shadow-lg ${
                    speakerMuted
                      ? 'bg-white/20 hover:bg-white/30 text-white'
                      : 'bg-white text-[#005CE6]'
                  }`}
                >
                  {speakerMuted ? <VolumeX className="w-6 h-6" /> : <Volume2 className="w-6 h-6" />}
                </button>
                <span className="text-xs font-medium text-white">{dict.calls.speakerBtn}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={handleEndCall}
                  aria-label={dict.calls.endBtn}
                  className="w-14 h-14 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center transition-all active:scale-95 shadow-lg"
                >
                  <PhoneOff className="w-6 h-6" />
                </button>
                <span className="text-xs font-medium text-white">{dict.calls.endBtn}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={toggleMic}
                  disabled={!controlsEnabled}
                  aria-label={dict.calls.micBtn}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-all active:scale-95 disabled:opacity-45 shadow-lg ${
                    micMuted
                      ? 'bg-white text-[#EF4444]'
                      : 'bg-white/20 hover:bg-white/30 text-white'
                  }`}
                >
                  {micMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
                </button>
                <span className="text-xs font-medium text-white">{dict.calls.micBtn}</span>
              </div>
            </div>
          )}
        </div>

        {/* VIDEO MORE OPTIONS BOTTOM SHEET (matches rounded-t-3xl dark overlay sheet with Mịn da) */}
        {moreMenuOpen && (
          <div
            onClick={() => {
              setMoreMenuOpen(false);
              setAudioMenuOpen(false);
            }}
            className="absolute inset-0 z-40 bg-black/45 flex items-end justify-center"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full rounded-t-3xl bg-[#161820]/95 backdrop-blur-2xl border-t border-white/15 px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-white space-y-2 shadow-2xl"
            >
              <div className="w-10 h-1 rounded-full bg-white/30 mx-auto mb-3" />

              {audioMenuOpen ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between pb-2 border-b border-white/10">
                    <button
                      type="button"
                      onClick={() => setAudioMenuOpen(false)}
                      className="inline-flex items-center gap-1 text-xs font-bold text-white/80 hover:text-white"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span>{dict.calls.speakerOption}</span>
                    </button>
                    <button
                      type="button"
                      onClick={toggleSpeakerMute}
                      className={`px-3 py-1 rounded-full text-xs font-bold ${
                        speakerMuted ? 'bg-amber-500 text-slate-950' : 'bg-white/15 text-white'
                      }`}
                    >
                      {speakerMuted ? 'OFF' : 'ON'}
                    </button>
                  </div>
                  {!sinkIdSupported ? (
                    <p className="py-2 text-xs text-white/75 leading-relaxed">
                      Trình duyệt này đang dùng thiết bị phát âm thanh mặc định của hệ thống.
                    </p>
                  ) : audioOutputs.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => void handleSelectAudioOutput('default')}
                      className="w-full px-3 py-2.5 rounded-2xl bg-white/10 flex items-center justify-between text-xs font-semibold"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Speaker className="w-4 h-4 text-sky-300" />
                        <span>Loa mặc định hệ thống</span>
                      </span>
                      <Check className="w-4 h-4 text-emerald-400" />
                    </button>
                  ) : (
                    audioOutputs.map((dev, idx) => {
                      const id = dev.deviceId || 'default';
                      const selected = selectedAudioOutputId === id;
                      const label = dev.label || `Loa / Tai nghe ${idx + 1}`;
                      const isHeadset = /head|tai|airpods|bluetooth|ear/i.test(label);
                      return (
                        <button
                          key={id + idx}
                          type="button"
                          onClick={() => void handleSelectAudioOutput(id)}
                          className={`w-full px-3 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-left text-xs ${
                            selected ? 'bg-white/15 font-bold' : 'hover:bg-white/10 font-medium'
                          }`}
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            {isHeadset ? (
                              <Headphones className="w-4 h-4 text-sky-300 shrink-0" />
                            ) : (
                              <Speaker className="w-4 h-4 text-sky-300 shrink-0" />
                            )}
                            <span className="truncate">{label}</span>
                          </span>
                          {selected && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="space-y-1">
                  {/* Speaker Output Row */}
                  <button
                    type="button"
                    onClick={() => {
                      setAudioMenuOpen(true);
                      void refreshAudioOutputs();
                    }}
                    className="w-full py-3 px-2 rounded-2xl hover:bg-white/10 flex items-center justify-between text-sm font-medium transition-colors"
                  >
                    <span className="inline-flex items-center gap-3">
                      <Volume2 className="w-5 h-5 text-white/85" />
                      <span>{dict.calls.speakerOption}</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-white/55" />
                  </button>

                  {/* Screen Share Row */}
                  <button
                    type="button"
                    onClick={handleToggleScreenShare}
                    className="w-full py-3 px-2 rounded-2xl hover:bg-white/10 flex items-center justify-between text-sm font-medium transition-colors"
                  >
                    <span className="inline-flex items-center gap-3">
                      <Monitor className="w-5 h-5 text-white/85" />
                      <span>
                        {screenSharing ? dict.calls.stopShareScreen : dict.calls.shareScreen}
                      </span>
                    </span>
                    {screenSharing && <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />}
                  </button>

                  {/* Minimize Row */}
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setIsMinimized(true);
                    }}
                    className="w-full py-3 px-2 rounded-2xl hover:bg-white/10 flex items-center justify-between text-sm font-medium transition-colors"
                  >
                    <span className="inline-flex items-center gap-3">
                      <Minimize2 className="w-5 h-5 text-white/85" />
                      <span>{dict.calls.minimizeCall}</span>
                    </span>
                  </button>

                  {/* Participants Row */}
                  {remoteParticipants.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setShowParticipants(true);
                      }}
                      className="w-full py-3 px-2 rounded-2xl hover:bg-white/10 flex items-center justify-between text-sm font-medium transition-colors"
                    >
                      <span className="inline-flex items-center gap-3">
                        <Users className="w-5 h-5 text-white/85" />
                        <span>{dict.calls.participants}</span>
                      </span>
                      <span className="text-xs font-bold text-white/70 tabular-nums">
                        {remoteParticipants.length + 1}
                      </span>
                    </button>
                  )}

                  {/* Skin Smoothing ("Mịn da") Beauty Toggle Row */}
                  <div className="py-3 px-2 rounded-2xl flex items-center justify-between">
                    <span className="inline-flex items-center gap-3 text-sm font-medium">
                      <Sparkles className="w-5 h-5 text-amber-300" />
                      <span>{dict.calls.beautyMode}</span>
                    </span>
                    <IOSToggleSwitch
                      checked={skinSmoothing}
                      onChange={setSkinSmoothing}
                      ariaLabel={dict.calls.beautyMode}
                      size="sm"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
