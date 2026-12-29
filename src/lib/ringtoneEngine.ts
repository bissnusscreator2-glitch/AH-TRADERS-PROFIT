/**
 * Centralized Audio, Ringtone, Device Preference & Multi-Tab Notification Engine for AH TRADING.
 * Handles Chrome/Edge/Safari autoplay restrictions, user-gesture AudioContext unlock,
 * cross-tab notification deduplication, and 5 synthesized high-clarity tones.
 */

export type RingtoneId =
  | 'classic_phone'
  | 'digital_ring'
  | 'modern_pulse'
  | 'premium_bell'
  | 'soft_melody';

export type NotificationCategoryKey = 'calls' | 'messages' | 'trades' | 'admin';

export interface RingtoneCatalogEntry {
  id: RingtoneId;
  name: string;
  subtitle: string;
}

export const RINGTONE_CATALOG: RingtoneCatalogEntry[] = [
  { id: 'classic_phone', name: 'Classic Phone', subtitle: 'Crisp dual-tone telephone trill' },
  { id: 'digital_ring', name: 'Digital Ring', subtitle: 'Modern multi-note electronic alert' },
  { id: 'modern_pulse', name: 'Modern Pulse', subtitle: 'Warm harmonic desk pulse' },
  { id: 'premium_bell', name: 'Premium Bell', subtitle: 'Golden institutional chime' },
  { id: 'soft_melody', name: 'Soft Melody', subtitle: 'Gentle ascending pentatonic tone' },
];

export interface RingtoneSettings {
  callRingtoneId: RingtoneId;
  messageToneId: RingtoneId;
  volume: number; // 0..1
  muted: boolean;
  categories: Record<NotificationCategoryKey, boolean>;
  preferredMicDeviceId?: string;
  preferredSpeakerDeviceId?: string;
}

const STORAGE_KEY = 'ah_ringtone_settings_v1';
const DEDUP_STORAGE_KEY = 'ah_notify_dedup_v1';
export const RINGTONE_SETTINGS_EVENT = 'ah:ringtone-settings-changed';
export const AUDIO_UNLOCK_EVENT = 'ah:audio-unlock-changed';

export const DEFAULT_RINGTONE_SETTINGS: RingtoneSettings = {
  callRingtoneId: 'premium_bell',
  messageToneId: 'soft_melody',
  volume: 0.85,
  muted: false,
  categories: {
    calls: true,
    messages: true,
    trades: true,
    admin: true,
  },
  preferredMicDeviceId: '',
  preferredSpeakerDeviceId: '',
};

export function sanitizeRingtoneId(raw: unknown, fallback: RingtoneId): RingtoneId {
  const s = typeof raw === 'string' ? raw : '';
  return RINGTONE_CATALOG.some((r) => r.id === s) ? (s as RingtoneId) : fallback;
}

export function loadRingtoneSettings(): RingtoneSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_RINGTONE_SETTINGS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RINGTONE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<RingtoneSettings>;
    return {
      callRingtoneId: sanitizeRingtoneId(parsed.callRingtoneId, DEFAULT_RINGTONE_SETTINGS.callRingtoneId),
      messageToneId: sanitizeRingtoneId(parsed.messageToneId, DEFAULT_RINGTONE_SETTINGS.messageToneId),
      volume:
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(1, parsed.volume))
          : DEFAULT_RINGTONE_SETTINGS.volume,
      muted: Boolean(parsed.muted),
      categories: {
        calls: parsed.categories?.calls !== false,
        messages: parsed.categories?.messages !== false,
        trades: parsed.categories?.trades !== false,
        admin: parsed.categories?.admin !== false,
      },
      preferredMicDeviceId:
        typeof parsed.preferredMicDeviceId === 'string' ? parsed.preferredMicDeviceId : '',
      preferredSpeakerDeviceId:
        typeof parsed.preferredSpeakerDeviceId === 'string' ? parsed.preferredSpeakerDeviceId : '',
    };
  } catch {
    return { ...DEFAULT_RINGTONE_SETTINGS };
  }
}

export function saveRingtoneSettings(patch: Partial<RingtoneSettings>): RingtoneSettings {
  const current = loadRingtoneSettings();
  const next: RingtoneSettings = {
    callRingtoneId: sanitizeRingtoneId(patch.callRingtoneId, current.callRingtoneId),
    messageToneId: sanitizeRingtoneId(patch.messageToneId, current.messageToneId),
    volume:
      typeof patch.volume === 'number' && Number.isFinite(patch.volume)
        ? Math.max(0, Math.min(1, patch.volume))
        : current.volume,
    muted: typeof patch.muted === 'boolean' ? patch.muted : current.muted,
    categories: {
      calls: patch.categories?.calls ?? current.categories.calls,
      messages: patch.categories?.messages ?? current.categories.messages,
      trades: patch.categories?.trades ?? current.categories.trades,
      admin: patch.categories?.admin ?? current.categories.admin,
    },
    preferredMicDeviceId:
      typeof patch.preferredMicDeviceId === 'string'
        ? patch.preferredMicDeviceId
        : current.preferredMicDeviceId || '',
    preferredSpeakerDeviceId:
      typeof patch.preferredSpeakerDeviceId === 'string'
        ? patch.preferredSpeakerDeviceId
        : current.preferredSpeakerDeviceId || '',
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(RINGTONE_SETTINGS_EVENT, { detail: next }));
  } catch {
    // ignore storage errors
  }
  return next;
}

// Valid 44-byte silent mono 8kHz PCM WAV data URI for priming HTMLAudioElements inside user gestures
export const SILENT_PRIMING_WAV_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedCtx: AudioContext | null = null;
let ringLoopTimer: number | null = null;
let previewLoopTimer: number | null = null;
let gestureUnlockInitialized = false;
let audioUnlockedOnce = false;
let tabSyncChannel: BroadcastChannel | null = null;
const claimedEventsLocal = new Map<string, number>();

function getTabSyncChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!tabSyncChannel) {
    try {
      tabSyncChannel = new BroadcastChannel('ah_audio_notify_sync');
      tabSyncChannel.onmessage = (ev) => {
        const key = typeof ev.data?.key === 'string' ? ev.data.key : '';
        if (key) {
          claimedEventsLocal.set(key, Date.now());
        }
      };
    } catch {
      tabSyncChannel = null;
    }
  }
  return tabSyncChannel;
}

/**
 * Deduplicates notification chimes and OS popups across multiple open browser tabs.
 * Returns true if this tab claimed the event cleanly; false if another tab just handled it.
 */
export function shouldClaimNotificationEvent(eventKey: string): boolean {
  if (!eventKey || typeof window === 'undefined') return true;
  const now = Date.now();
  const prevLocal = claimedEventsLocal.get(eventKey);
  if (prevLocal && now - prevLocal < 15_000) return false;

  try {
    const raw = localStorage.getItem(DEDUP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { key?: string; ts?: number };
      if (parsed.key === eventKey && typeof parsed.ts === 'number' && now - parsed.ts < 8_000) {
        claimedEventsLocal.set(eventKey, parsed.ts);
        return false;
      }
    }
    localStorage.setItem(DEDUP_STORAGE_KEY, JSON.stringify({ key: eventKey, ts: now }));
  } catch {
    // ignore storage limits
  }

  claimedEventsLocal.set(eventKey, now);
  if (claimedEventsLocal.size > 150) {
    const oldest = claimedEventsLocal.keys().next().value;
    if (oldest) claimedEventsLocal.delete(oldest);
  }
  try {
    getTabSyncChannel()?.postMessage({ key: eventKey, ts: now });
  } catch {
    // ignore
  }
  return true;
}

function notifyUnlockChange() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(AUDIO_UNLOCK_EVENT, {
      detail: {
        unlocked: !isAudioAutoplayBlocked(),
        state: getAudioContextState(),
      },
    })
  );
}

function getCtx(createIfMissing = true): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    if ((!sharedCtx || sharedCtx.state === 'closed') && createIfMissing) {
      sharedCtx = new AudioCtx();
      sharedCtx.onstatechange = () => {
        if (sharedCtx?.state === 'running') {
          audioUnlockedOnce = true;
        }
        notifyUnlockChange();
      };
    }
    if (sharedCtx && sharedCtx.state === 'suspended') {
      void sharedCtx.resume().then(() => {
        if (sharedCtx?.state === 'running') {
          audioUnlockedOnce = true;
          notifyUnlockChange();
        }
      }).catch(() => undefined);
    } else if (sharedCtx?.state === 'running') {
      audioUnlockedOnce = true;
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

export function getAudioContextState(): AudioContextState | 'uninitialized' {
  return sharedCtx ? sharedCtx.state : 'uninitialized';
}

export function isAudioAutoplayBlocked(): boolean {
  if (typeof window === 'undefined') return false;
  if (sharedCtx) return sharedCtx.state !== 'running';
  return !audioUnlockedOnce;
}

export async function unlockRingtoneAudio(): Promise<boolean> {
  const ctx = getCtx(true);
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
    if (ctx.state === 'running') {
      audioUnlockedOnce = true;
      notifyUnlockChange();
      return true;
    }
  } catch {
    // ignore unlock failures
  }
  notifyUnlockChange();
  return ctx.state === 'running';
}

/**
 * Installs passive global interaction listeners so Chrome, Edge & Android Chrome
 * unlock WebAudio cleanly on the user's very first tap or keypress anywhere in AH TRADING.
 */
export function initGlobalAudioUnlock(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  getTabSyncChannel();
  if (gestureUnlockInitialized) return () => undefined;
  gestureUnlockInitialized = true;

  const handleFirstGesture = () => {
    void unlockRingtoneAudio().then((ok) => {
      if (ok) {
        window.removeEventListener('pointerdown', handleFirstGesture, true);
        window.removeEventListener('touchstart', handleFirstGesture, true);
        window.removeEventListener('keydown', handleFirstGesture, true);
      }
    });
  };

  window.addEventListener('pointerdown', handleFirstGesture, true);
  window.addEventListener('touchstart', handleFirstGesture, true);
  window.addEventListener('keydown', handleFirstGesture, true);

  return () => {
    gestureUnlockInitialized = false;
    window.removeEventListener('pointerdown', handleFirstGesture, true);
    window.removeEventListener('touchstart', handleFirstGesture, true);
    window.removeEventListener('keydown', handleFirstGesture, true);
  };
}

interface ToneStep {
  delaySec: number;
  freq: number;
  durationSec: number;
  type: OscillatorType;
  gainScale?: number;
}

function getPatternForTone(id: RingtoneId, isCallPattern: boolean): ToneStep[] {
  switch (id) {
    case 'classic_phone': {
      const steps: ToneStep[] = [];
      const bursts = isCallPattern ? 10 : 4;
      for (let i = 0; i < bursts; i++) {
        steps.push({
          delaySec: i * 0.08,
          freq: i % 2 === 0 ? 440 : 480,
          durationSec: 0.075,
          type: 'triangle',
          gainScale: 0.9,
        });
      }
      if (isCallPattern) {
        for (let i = 0; i < 8; i++) {
          steps.push({
            delaySec: 1.0 + i * 0.08,
            freq: i % 2 === 0 ? 440 : 480,
            durationSec: 0.075,
            type: 'triangle',
            gainScale: 0.9,
          });
        }
      }
      return steps;
    }
    case 'digital_ring':
      return isCallPattern
        ? [
            { delaySec: 0.0, freq: 880, durationSec: 0.14, type: 'sine', gainScale: 0.9 },
            { delaySec: 0.16, freq: 1174.66, durationSec: 0.14, type: 'sine', gainScale: 0.9 },
            { delaySec: 0.34, freq: 1318.51, durationSec: 0.24, type: 'sine', gainScale: 1 },
            { delaySec: 0.72, freq: 880, durationSec: 0.14, type: 'sine', gainScale: 0.85 },
            { delaySec: 0.88, freq: 1174.66, durationSec: 0.14, type: 'sine', gainScale: 0.85 },
            { delaySec: 1.06, freq: 1567.98, durationSec: 0.32, type: 'sine', gainScale: 0.95 },
          ]
        : [
            { delaySec: 0.0, freq: 987.77, durationSec: 0.11, type: 'sine', gainScale: 0.9 },
            { delaySec: 0.12, freq: 1318.51, durationSec: 0.19, type: 'sine', gainScale: 0.95 },
          ];
    case 'modern_pulse':
      return isCallPattern
        ? [
            { delaySec: 0.0, freq: 392, durationSec: 0.22, type: 'triangle', gainScale: 0.9 },
            { delaySec: 0.0, freq: 587.33, durationSec: 0.22, type: 'sine', gainScale: 0.55 },
            { delaySec: 0.35, freq: 440, durationSec: 0.22, type: 'triangle', gainScale: 0.9 },
            { delaySec: 0.35, freq: 659.25, durationSec: 0.22, type: 'sine', gainScale: 0.55 },
            { delaySec: 0.75, freq: 523.25, durationSec: 0.36, type: 'triangle', gainScale: 1 },
          ]
        : [
            { delaySec: 0.0, freq: 523.25, durationSec: 0.14, type: 'triangle', gainScale: 0.85 },
            { delaySec: 0.15, freq: 783.99, durationSec: 0.22, type: 'sine', gainScale: 0.75 },
          ];
    case 'premium_bell':
      return isCallPattern
        ? [
            { delaySec: 0.0, freq: 1046.5, durationSec: 0.55, type: 'sine', gainScale: 0.95 },
            { delaySec: 0.0, freq: 2093.0, durationSec: 0.35, type: 'sine', gainScale: 0.35 },
            { delaySec: 0.42, freq: 1318.51, durationSec: 0.55, type: 'sine', gainScale: 0.9 },
            { delaySec: 0.85, freq: 1567.98, durationSec: 0.75, type: 'sine', gainScale: 1 },
          ]
        : [
            { delaySec: 0.0, freq: 1174.66, durationSec: 0.36, type: 'sine', gainScale: 0.9 },
            { delaySec: 0.0, freq: 2349.32, durationSec: 0.22, type: 'sine', gainScale: 0.3 },
          ];
    case 'soft_melody':
    default:
      return isCallPattern
        ? [
            { delaySec: 0.0, freq: 523.25, durationSec: 0.22, type: 'sine', gainScale: 0.85 },
            { delaySec: 0.22, freq: 659.25, durationSec: 0.22, type: 'sine', gainScale: 0.85 },
            { delaySec: 0.44, freq: 783.99, durationSec: 0.26, type: 'sine', gainScale: 0.95 },
            { delaySec: 0.72, freq: 1046.5, durationSec: 0.42, type: 'sine', gainScale: 1.0 },
          ]
        : [
            { delaySec: 0.0, freq: 659.25, durationSec: 0.14, type: 'sine', gainScale: 0.8 },
            { delaySec: 0.14, freq: 880, durationSec: 0.22, type: 'sine', gainScale: 0.88 },
          ];
  }
}

async function triggerSteps(steps: ToneStep[], volume: number): Promise<boolean> {
  const ctx = getCtx(true);
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      notifyUnlockChange();
      return false;
    }
  }
  if (ctx.state !== 'running') {
    notifyUnlockChange();
    return false;
  }
  const masterVol = Math.max(0, Math.min(1, volume)) * 0.26;
  if (masterVol <= 0.001) return false;
  const baseTime = ctx.currentTime + 0.015;
  for (const step of steps) {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = step.type;
      osc.frequency.setValueAtTime(step.freq, baseTime + step.delaySec);
      const peak = Math.max(0.005, masterVol * (step.gainScale ?? 1));
      const start = baseTime + step.delaySec;
      const end = start + Math.max(0.05, step.durationSec);
      gain.gain.setValueAtTime(0.0008, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0008, end);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(end + 0.02);
    } catch {
      // ignore per-note scheduling failure
    }
  }
  return true;
}

export function playMessageChime(
  toneOverride?: RingtoneId,
  category: NotificationCategoryKey = 'messages',
  dedupKey?: string
): void {
  const cfg = loadRingtoneSettings();
  if (cfg.muted || cfg.volume <= 0) return;
  if (cfg.categories[category] === false) return;
  if (dedupKey && !shouldClaimNotificationEvent(dedupKey)) return;
  const id = toneOverride || cfg.messageToneId;
  void triggerSteps(getPatternForTone(id, false), cfg.volume);
}

export function startRinging(ringtoneOverride?: RingtoneId): void {
  stopRinging();
  const cfg = loadRingtoneSettings();
  if (cfg.muted || cfg.volume <= 0 || cfg.categories.calls === false) return;
  const id = ringtoneOverride || cfg.callRingtoneId;
  const playBurst = () => {
    const latest = loadRingtoneSettings();
    if (latest.muted || latest.volume <= 0 || latest.categories.calls === false) {
      stopRinging();
      return;
    }
    void triggerSteps(getPatternForTone(id, true), latest.volume);
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([260, 140, 260]);
      } catch {
        // ignore vibration errors
      }
    }
  };
  playBurst();
  ringLoopTimer = window.setInterval(playBurst, 2200);
}

export function stopRinging(): void {
  if (ringLoopTimer !== null) {
    window.clearInterval(ringLoopTimer);
    ringLoopTimer = null;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(0);
    } catch {
      // ignore
    }
  }
}

export function previewRingtone(id: RingtoneId, mode: 'call' | 'message' = 'call', volumeOverride?: number): void {
  stopPreview();
  void unlockRingtoneAudio().then(() => {
    const cfg = loadRingtoneSettings();
    const vol = typeof volumeOverride === 'number' ? Math.max(0.1, volumeOverride) : Math.max(0.25, cfg.volume);
    const steps = getPatternForTone(id, mode === 'call');
    void triggerSteps(steps, vol);
    if (mode === 'call') {
      previewLoopTimer = window.setTimeout(() => {
        previewLoopTimer = null;
      }, 2200);
    }
  });
}

export function stopPreview(): void {
  if (previewLoopTimer !== null) {
    window.clearTimeout(previewLoopTimer);
    previewLoopTimer = null;
  }
}
