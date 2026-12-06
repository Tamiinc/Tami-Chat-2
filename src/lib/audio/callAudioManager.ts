/**
 * Tami Chat Call Audio Manager
 * Strictly maps the 3 provided MP3 files to exact call roles & states:
 * 1. Incoming Call Sound (drop top Lemonade): /assets/aistudio/rooftop_lemonade_a18152f4.mp3
 * 2. Caller Connecting / Waiting (alarm bed):  /assets/aistudio/amber_morning_air_33a4efac.mp3
 * 3. Caller Ringing (ring phone):              /assets/aistudio/dragon-studio-phone-ringing-382734_5284fb88.mp3
 */

export const CALL_AUDIO_FILES = {
  incomingMelodic: '/assets/aistudio/rooftop_lemonade_a18152f4.mp3',
  callerWaiting: '/assets/aistudio/amber_morning_air_33a4efac.mp3',
  incomingPhoneRing: '/assets/aistudio/dragon-studio-phone-ringing-382734_5284fb88.mp3',
} as const;

export type IncomingRingtonePreference = 'rooftop' | 'classic';
export type ActiveCallAudioMode =
  | 'none'
  | 'caller_waiting'
  | 'caller_ringing'
  | 'incoming_ring'
  | 'preview';

const PREF_RINGTONE_KEY = 'tami_incoming_ringtone_pref';

class CallAudioManager {
  private activeAudio: HTMLAudioElement | null = null;
  private activeMode: ActiveCallAudioMode = 'none';
  private activeSrc: string | null = null;
  private blockedListener: ((blocked: boolean) => void) | null = null;
  private playSeq = 0;
  private gestureUnlocked = false;
  private gestureListenerInstalled = false;

  installGestureUnlocker() {
    if (this.gestureListenerInstalled || typeof window === 'undefined') return;
    this.gestureListenerInstalled = true;

    const unlock = () => {
      if (this.gestureUnlocked) return;
      this.gestureUnlocked = true;
      // If an audio playback is already waiting on autoplay unlock, resume it immediately
      if (this.activeAudio && this.activeAudio.paused && this.activeMode !== 'none') {
        void this.activeAudio
          .play()
          .then(() => {
            this.blockedListener?.(false);
          })
          .catch(() => {});
      }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      window.removeEventListener('touchstart', unlock, true);
    };

    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    window.addEventListener('touchstart', unlock, true);
  }

  getIncomingPreference(): IncomingRingtonePreference {
    try {
      const val = localStorage.getItem(PREF_RINGTONE_KEY);
      return val === 'classic' ? 'classic' : 'rooftop';
    } catch {
      return 'rooftop';
    }
  }

  setIncomingPreference(pref: IncomingRingtonePreference) {
    try {
      localStorage.setItem(PREF_RINGTONE_KEY, pref);
    } catch {
      // Ignore storage error
    }
  }

  onAutoplayBlockedChange(cb: ((blocked: boolean) => void) | null) {
    this.blockedListener = cb;
  }

  /**
   * Stops and disposes the currently playing audio immediately so sounds never overlap.
   */
  stopAll() {
    this.playSeq += 1;
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
        this.activeAudio.currentTime = 0;
        this.activeAudio.removeAttribute('src');
        this.activeAudio.load();
      } catch {
        // Ignore cleanup errors
      }
      this.activeAudio = null;
    }
    this.activeMode = 'none';
    this.activeSrc = null;
    this.blockedListener?.(false);
  }

  private async playFile(src: string, mode: ActiveCallAudioMode, loop: boolean) {
    if (
      this.activeMode === mode &&
      this.activeSrc === src &&
      this.activeAudio &&
      !this.activeAudio.paused
    ) {
      return;
    }

    this.stopAll();
    const seq = ++this.playSeq;

    const audio = new Audio(src);
    audio.loop = loop;
    audio.preload = 'auto';
    audio.volume = mode === 'caller_waiting' ? 0.65 : 0.9;

    this.activeAudio = audio;
    this.activeMode = mode;
    this.activeSrc = src;

    if (!loop) {
      audio.onended = () => {
        if (this.activeAudio === audio && this.playSeq === seq) {
          this.stopAll();
        }
      };
    }

    try {
      await audio.play();
      if (this.playSeq !== seq) {
        audio.pause();
        return;
      }
      this.blockedListener?.(false);
    } catch (err: any) {
      if (this.playSeq !== seq) return;
      if (err?.name === 'NotAllowedError') {
        this.blockedListener?.(true);
      } else {
        console.warn('[CallAudioManager] Playback error:', err);
      }
    }
  }

  /**
   * Plays "alarm bed" (amber_morning_air_33a4efac.mp3) while connecting to recipient (`initiating` / `connecting`).
   */
  playCallerWaiting() {
    void this.playFile(CALL_AUDIO_FILES.callerWaiting, 'caller_waiting', true);
  }

  /**
   * Plays "ring phone" (dragon-studio-phone-ringing-382734_5284fb88.mp3) ONLY when recipient device confirmed ringing.
   */
  playCallerPhoneRinging() {
    void this.playFile(CALL_AUDIO_FILES.incomingPhoneRing, 'caller_ringing', true);
  }

  /**
   * Plays "drop top Lemonade.mp3" (rooftop_lemonade_a18152f4.mp3) on the recipient device when an incoming call arrives.
   */
  playIncomingRing() {
    void this.playFile(CALL_AUDIO_FILES.incomingMelodic, 'incoming_ring', true);
  }

  /**
   * Previews one of the 3 provided MP3 files (e.g. from Settings).
   */
  previewSound(which: keyof typeof CALL_AUDIO_FILES) {
    void this.playFile(CALL_AUDIO_FILES[which], 'preview', false);
  }

  /**
   * Called from a user gesture ("Bật âm thanh") if browser autoplay blocked the ringtone.
   */
  async unlockPlayback(): Promise<boolean> {
    this.gestureUnlocked = true;
    if (!this.activeAudio) return false;
    try {
      await this.activeAudio.play();
      this.blockedListener?.(false);
      return true;
    } catch {
      return false;
    }
  }
}

export const callAudioManager = new CallAudioManager();
