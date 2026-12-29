import type { PriceAlert } from '../types/trading';

export type AlertSoundId = 'chime' | 'bell' | 'pulse' | 'radar' | 'crystal';

export interface AlertSoundPreset {
  id: AlertSoundId;
  name: string;
  description: string;
}

export const ALERT_SOUND_PRESETS: AlertSoundPreset[] = [
  { id: 'chime', name: 'Gold Chime', description: 'Warm institutional 3-note chime' },
  { id: 'bell', name: 'Desk Bell', description: 'Bright trading floor resonance' },
  { id: 'pulse', name: 'Precision Pulse', description: 'Sharp dual execution tone' },
  { id: 'radar', name: 'Radar Ping', description: 'Smooth rising market alert sweep' },
  { id: 'crystal', name: 'Crystal Arc', description: 'Crisp high-clarity harmonic ping' },
];

export interface AlertAudioPreferences {
  enabled: boolean;
  defaultSoundId: AlertSoundId;
  volume: number; // 0 to 1
}

const STORAGE_KEY = 'ah_alert_audio_prefs_v1';

const DEFAULT_PREFS: AlertAudioPreferences = {
  enabled: true,
  defaultSoundId: 'chime',
  volume: 0.75,
};

export function loadAlertAudioPrefs(): AlertAudioPreferences {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_PREFS };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<AlertAudioPreferences>;
    const validId = ALERT_SOUND_PRESETS.some((p) => p.id === parsed.defaultSoundId)
      ? (parsed.defaultSoundId as AlertSoundId)
      : DEFAULT_PREFS.defaultSoundId;
    const vol =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.max(0, Math.min(1, parsed.volume))
        : DEFAULT_PREFS.volume;
    return {
      enabled: parsed.enabled !== false,
      defaultSoundId: validId,
      volume: vol,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveAlertAudioPrefs(next: AlertAudioPreferences): AlertAudioPreferences {
  const clean: AlertAudioPreferences = {
    enabled: Boolean(next.enabled),
    defaultSoundId: ALERT_SOUND_PRESETS.some((p) => p.id === next.defaultSoundId)
      ? next.defaultSoundId
      : DEFAULT_PREFS.defaultSoundId,
    volume: Math.max(0, Math.min(1, Number.isFinite(next.volume) ? next.volume : DEFAULT_PREFS.volume)),
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ah-alert-audio-prefs-changed', { detail: clean }));
    }
  } catch {
    // ignore storage quota errors
  }
  return clean;
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

export function playCustomAlertSound(
  soundId?: string | null,
  volumeOverride?: number,
  options?: { forcePreview?: boolean }
): boolean {
  const prefs = loadAlertAudioPrefs();
  if (!options?.forcePreview && !prefs.enabled) return false;
  const vol = Math.max(
    0.02,
    Math.min(1, typeof volumeOverride === 'number' && Number.isFinite(volumeOverride) ? volumeOverride : prefs.volume)
  );
  const chosen: AlertSoundId = ALERT_SOUND_PRESETS.some((p) => p.id === soundId)
    ? (soundId as AlertSoundId)
    : prefs.defaultSoundId;

  const ctx = getAudioContext();
  if (!ctx) return false;
  const now = ctx.currentTime + 0.01;

  const playNote = (
    freq: number,
    startOffset: number,
    duration: number,
    type: OscillatorType = 'sine',
    gainScale = 0.25,
    endFreq?: number
  ) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now + startOffset);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + startOffset + duration);
    }
    const peak = Math.max(0.005, vol * gainScale);
    gain.gain.setValueAtTime(0.0001, now + startOffset);
    gain.gain.linearRampToValueAtTime(peak, now + startOffset + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + duration + 0.02);
  };

  switch (chosen) {
    case 'bell':
      playNote(880, 0, 0.45, 'triangle', 0.28);
      playNote(1760, 0, 0.28, 'sine', 0.14);
      playNote(880, 0.24, 0.5, 'triangle', 0.22);
      break;
    case 'pulse':
      playNote(920, 0, 0.13, 'square', 0.12);
      playNote(920, 0.18, 0.13, 'square', 0.12);
      playNote(1240, 0.36, 0.22, 'triangle', 0.22);
      break;
    case 'radar':
      playNote(520, 0, 0.28, 'sine', 0.26, 980);
      playNote(620, 0.32, 0.34, 'sine', 0.22, 1180);
      break;
    case 'crystal':
      playNote(659.25, 0, 0.18, 'sine', 0.22);
      playNote(987.77, 0.1, 0.22, 'sine', 0.22);
      playNote(1318.51, 0.2, 0.38, 'sine', 0.26);
      break;
    case 'chime':
    default:
      playNote(523.25, 0, 0.2, 'sine', 0.24);
      playNote(659.25, 0.11, 0.22, 'sine', 0.24);
      playNote(783.99, 0.22, 0.4, 'triangle', 0.26);
      break;
  }

  return true;
}

/**
 * Pure price-crossing & touch evaluator.
 * Requires a valid prior reference price (`prevPrice`) so initial chart/snapshot loads never false-trigger.
 */
export function shouldAlertTrigger(params: {
  alert: Pick<PriceAlert, 'status' | 'enabled' | 'condition' | 'targetPrice'>;
  prevPrice: number | null;
  currentPrice: number;
  barLow?: number;
  barHigh?: number;
}): boolean {
  const { alert, prevPrice, currentPrice, barLow, barHigh } = params;
  if (alert.status !== 'ACTIVE' || alert.enabled === false) return false;
  if (prevPrice === null || !Number.isFinite(prevPrice) || !Number.isFinite(currentPrice)) return false;
  const target = Number(alert.targetPrice);
  if (!Number.isFinite(target) || target <= 0) return false;

  const high = Math.max(prevPrice, currentPrice, Number.isFinite(barHigh) ? Number(barHigh) : currentPrice);
  const low = Math.min(prevPrice, currentPrice, Number.isFinite(barLow) ? Number(barLow) : currentPrice);

  if (alert.condition === 'ABOVE') {
    return prevPrice < target && high >= target;
  }
  if (alert.condition === 'BELOW') {
    return prevPrice > target && low <= target;
  }
  // TOUCH
  return prevPrice !== target && low <= target && high >= target;
}
