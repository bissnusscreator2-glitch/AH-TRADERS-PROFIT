import React, { useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  Pencil,
  Play,
  Plus,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { PriceAlert } from '../types/trading';
import {
  ALERT_SOUND_PRESETS,
  loadAlertAudioPrefs,
  playCustomAlertSound,
  saveAlertAudioPrefs,
  type AlertAudioPreferences,
  type AlertSoundId,
} from '../lib/alertSounds';

interface PriceAlertsPanelProps {
  symbol: string;
  currentPrice: number;
  decimals: number;
  alerts: PriceAlert[];
  onCreateAlert: (payload: {
    symbol: string;
    condition: 'ABOVE' | 'BELOW' | 'TOUCH';
    targetPrice: number;
    note?: string;
    soundId?: string;
  }) => Promise<void>;
  onUpdateAlert: (
    id: string,
    patch: Partial<Pick<PriceAlert, 'targetPrice' | 'condition' | 'enabled' | 'note' | 'soundId' | 'status'>>
  ) => Promise<void>;
  onDeleteAlert: (id: string) => Promise<void>;
  selectedAlertId?: string | null;
  onSelectAlert?: (id: string | null) => void;
}

export default function PriceAlertsPanel({
  symbol,
  currentPrice,
  decimals,
  alerts,
  onCreateAlert,
  onUpdateAlert,
  onDeleteAlert,
  selectedAlertId,
  onSelectAlert,
}: PriceAlertsPanelProps) {
  const [targetPrice, setTargetPrice] = useState(() =>
    currentPrice > 0 ? currentPrice.toFixed(decimals) : ''
  );
  const [condition, setCondition] = useState<'ABOVE' | 'BELOW' | 'TOUCH'>('ABOVE');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [audioPrefs, setAudioPrefs] = useState<AlertAudioPreferences>(() => loadAlertAudioPrefs());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPrice, setEditPrice] = useState('');
  const [editCond, setEditCond] = useState<'ABOVE' | 'BELOW' | 'TOUCH'>('ABOVE');

  useEffect(() => {
    const syncPrefs = () => setAudioPrefs(loadAlertAudioPrefs());
    window.addEventListener('ah-alert-audio-prefs-changed', syncPrefs);
    return () => window.removeEventListener('ah-alert-audio-prefs-changed', syncPrefs);
  }, []);

  useEffect(() => {
    if (selectedAlertId) {
      const found = alerts.find((a) => a.id === selectedAlertId);
      if (found) {
        setEditingId(found.id);
        setEditPrice(String(found.targetPrice));
        setEditCond(found.condition);
      }
    }
  }, [selectedAlertId, alerts]);

  const symbolAlerts = alerts.filter((a) => a.symbol === symbol);
  const otherAlertsCount = alerts.length - symbolAlerts.length;

  const updateAudioPrefs = (patch: Partial<AlertAudioPreferences>) => {
    const next = saveAlertAudioPrefs({ ...audioPrefs, ...patch });
    setAudioPrefs(next);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(targetPrice);
    if (!Number.isFinite(num) || num <= 0) {
      setError('Enter a valid positive target price.');
      return;
    }
    if (!navigator.onLine) {
      setError('Offline mode active — reconnect to save a new price alert.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreateAlert({
        symbol,
        condition,
        targetPrice: num,
        note: note.trim(),
        soundId: audioPrefs.defaultSoundId,
      });
      setNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create alert.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    const num = Number(editPrice);
    if (!Number.isFinite(num) || num <= 0) {
      setError('Valid positive price required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onUpdateAlert(id, {
        targetPrice: num,
        condition: editCond,
        enabled: true,
        status: 'ACTIVE',
      });
      setEditingId(null);
      onSelectAlert?.(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update alert.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* Create Alert Form */}
      <form onSubmit={handleCreate} className="rounded-xl border border-[#302719] bg-[#111111] p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[11px] font-bold uppercase text-[#F5D76E] flex items-center gap-1.5">
            <Bell className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>New {symbol} Price Alert</span>
          </span>
          {currentPrice > 0 && (
            <button
              type="button"
              onClick={() => setTargetPrice(currentPrice.toFixed(decimals))}
              className="text-[10px] font-mono text-[#D4AF37] hover:text-[#F5D76E] underline cursor-pointer"
            >
              Use Current ({currentPrice.toFixed(decimals)})
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: 'ABOVE', label: 'Crosses Above' },
              { id: 'BELOW', label: 'Crosses Below' },
              { id: 'TOUCH', label: 'Exact Touch' },
            ] as const
          ).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCondition(c.id)}
              className={`min-h-[34px] rounded-lg border text-[11px] font-mono cursor-pointer ${
                condition === c.id
                  ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold'
                  : 'bg-[#050505] border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <input
            type="number"
            step="any"
            required
            value={targetPrice}
            onChange={(e) => setTargetPrice(e.target.value)}
            placeholder={`Target price (${symbol})`}
            className="h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] font-mono text-xs text-[#F5F5F5]"
          />
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note (e.g. Breakout)"
            className="h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
          />
        </div>

        {error && <div className="text-[11px] text-[#FF4D5A] font-mono">{error}</div>}

        <button
          type="submit"
          disabled={busy}
          className="w-full h-9 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{busy ? 'Saving Alert...' : 'Add Price Alert to Chart'}</span>
        </button>
      </form>

      {/* Alert Sound & Volume Preferences */}
      <div className="rounded-xl border border-[#302719] bg-[#111111] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-bold uppercase text-[#F5D76E] flex items-center gap-1.5">
            {audioPrefs.enabled ? (
              <Volume2 className="w-3.5 h-3.5 text-[#D4AF37]" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-[#A6A6A6]" />
            )}
            <span>Alert Sound &amp; Volume</span>
          </span>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#F5F5F5] cursor-pointer">
            <input
              type="checkbox"
              checked={audioPrefs.enabled}
              onChange={(e) => updateAudioPrefs({ enabled: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            <span>{audioPrefs.enabled ? 'Sound On' : 'Muted'}</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={audioPrefs.defaultSoundId}
            onChange={(e) => updateAudioPrefs({ defaultSoundId: e.target.value as AlertSoundId })}
            className="flex-1 h-8 px-2 rounded-lg bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
          >
            {ALERT_SOUND_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name} — {preset.description}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => playCustomAlertSound(audioPrefs.defaultSoundId, audioPrefs.volume, { forcePreview: true })}
            className="h-8 px-2.5 rounded-lg border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Play className="w-3 h-3" />
            <span>Preview</span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px] font-mono text-[#A6A6A6]">
          <span>Vol</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={audioPrefs.volume}
            onChange={(e) => updateAudioPrefs({ volume: Number(e.target.value) })}
            className="flex-1 accent-[#D4AF37] cursor-pointer"
          />
          <span className="w-9 text-right text-[#F5D76E] tabular-nums">
            {Math.round(audioPrefs.volume * 100)}%
          </span>
        </div>
      </div>

      {/* Active & Recent Alerts List for Symbol */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] font-mono text-[#A6A6A6]">
          <span>
            {symbol} ALERTS ({symbolAlerts.length})
          </span>
          {otherAlertsCount > 0 && <span>+{otherAlertsCount} on other pairs</span>}
        </div>

        {symbolAlerts.length === 0 ? (
          <div className="p-3 rounded-xl border border-dashed border-[#302719] bg-[#050505] text-center text-[#A6A6A6] text-[11px]">
            No alerts configured for {symbol} yet. Add one above to draw an alert line on the chart.
          </div>
        ) : (
          <div className="space-y-1.5">
            {symbolAlerts.map((a) => {
              const isEnabled = a.enabled !== false;
              const isEditing = editingId === a.id;
              const isSelected = selectedAlertId === a.id;
              return (
                <div
                  key={a.id}
                  className={`rounded-xl border p-2.5 bg-[#0A0A0A] space-y-2 ${
                    isSelected ? 'border-[#D4AF37]' : 'border-[#302719]'
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5">
                        <select
                          value={editCond}
                          onChange={(e) => setEditCond(e.target.value as 'ABOVE' | 'BELOW' | 'TOUCH')}
                          className="h-8 px-2 rounded-lg bg-[#050505] border border-[#302719] font-mono text-[11px] text-[#F5F5F5]"
                        >
                          <option value="ABOVE">Above</option>
                          <option value="BELOW">Below</option>
                          <option value="TOUCH">Touch</option>
                        </select>
                        <input
                          type="number"
                          step="any"
                          value={editPrice}
                          onChange={(e) => setEditPrice(e.target.value)}
                          className="flex-1 h-8 px-2 rounded-lg bg-[#050505] border border-[#302719] font-mono text-xs text-[#F5D76E]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveEdit(a.id)}
                          aria-label="Save alert edit"
                          className="w-8 h-8 rounded-lg bg-[#00D68F] text-[#050505] flex items-center justify-center cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            onSelectAlert?.(null);
                          }}
                          aria-label="Cancel alert edit"
                          className="w-8 h-8 rounded-lg bg-[#141414] border border-[#302719] text-[#A6A6A6] flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-mono">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              a.condition === 'ABOVE'
                                ? 'bg-[#00D68F]/15 text-[#00D68F]'
                                : a.condition === 'BELOW'
                                ? 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                                : 'bg-[#D4AF37]/20 text-[#F5D76E]'
                            }`}
                          >
                            {a.condition}
                          </span>
                          <span className="font-bold text-[#F5F5F5] tabular-nums">
                            {Number(a.targetPrice).toFixed(decimals)}
                          </span>
                          <span
                            className={`text-[10px] ${
                              a.status === 'TRIGGERED'
                                ? 'text-[#D4AF37]'
                                : isEnabled
                                ? 'text-[#00D68F]'
                                : 'text-[#777]'
                            }`}
                          >
                            {a.status === 'TRIGGERED' ? 'TRIGGERED' : isEnabled ? 'ACTIVE' : 'PAUSED'}
                          </span>
                        </div>
                        {a.note && <div className="text-[11px] text-[#A6A6A6] truncate mt-0.5">{a.note}</div>}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title={isEnabled ? 'Pause alert' : 'Enable / Rearm alert'}
                          onClick={() =>
                            void onUpdateAlert(a.id, {
                              enabled: !isEnabled || a.status === 'TRIGGERED',
                              status: 'ACTIVE',
                            })
                          }
                          className={`w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer ${
                            isEnabled && a.status === 'ACTIVE'
                              ? 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]'
                              : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
                          }`}
                        >
                          {isEnabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          title="Edit alert"
                          onClick={() => {
                            setEditingId(a.id);
                            setEditPrice(String(a.targetPrice));
                            setEditCond(a.condition);
                            onSelectAlert?.(a.id);
                          }}
                          className="w-7 h-7 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] flex items-center justify-center cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Delete alert"
                          onClick={() => void onDeleteAlert(a.id)}
                          className="w-7 h-7 rounded-lg border border-[#FF4D5A]/30 bg-[#1F0B0D] text-[#FF4D5A] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
