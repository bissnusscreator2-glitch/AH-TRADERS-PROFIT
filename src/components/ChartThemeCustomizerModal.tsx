import React, { useEffect, useState } from 'react';
import {
  Check,
  Layers,
  Palette,
  RotateCcw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import type { ChartColorThemeConfig, ChartThemeId } from '../types/trading';
import { CHART_THEME_PRESETS, DEFAULT_CHART_THEME } from '../lib/chartThemes';
import { apiFetch } from '../lib/api';
import AppThemeSettingsSection from './AppThemeSettingsSection';

interface ChartThemeCustomizerModalProps {
  open: boolean;
  onClose: () => void;
  theme: ChartColorThemeConfig;
  onChange: (next: ChartColorThemeConfig) => void;
}

const COLOR_FIELDS: Array<{ key: keyof Omit<ChartColorThemeConfig, 'id' | 'name'>; label: string }> = [
  { key: 'bullishCandle', label: 'Bullish Body' },
  { key: 'bearishCandle', label: 'Bearish Body' },
  { key: 'bullishBorder', label: 'Bullish Border' },
  { key: 'bearishBorder', label: 'Bearish Border' },
  { key: 'bullishWick', label: 'Bullish Wick' },
  { key: 'bearishWick', label: 'Bearish Wick' },
  { key: 'chartBg', label: 'Chart Background' },
  { key: 'gridLines', label: 'Grid Lines' },
  { key: 'textColor', label: 'Text & Scale' },
  { key: 'crosshairColor', label: 'Crosshair' },
  { key: 'priceLineColor', label: 'Price Line' },
  { key: 'volumeColor', label: 'Volume Bars' },
  { key: 'supportColor', label: 'Support Lines' },
  { key: 'resistanceColor', label: 'Resistance Lines' },
  { key: 'trendlineColor', label: 'Trendlines / Fib' },
  { key: 'supplyZoneColor', label: 'Supply Zone' },
  { key: 'demandZoneColor', label: 'Demand Zone' },
];

const SMC_STYLE_ITEMS = [
  { key: 'bull_ob', label: 'Bullish Order Block' },
  { key: 'bear_ob', label: 'Bearish Order Block' },
  { key: 'bull_fvg', label: 'Bullish FVG' },
  { key: 'bear_fvg', label: 'Bearish FVG' },
  { key: 'ifvg', label: 'Inverse FVG (iFVG)' },
  { key: 'bos', label: 'BOS Structure Break' },
  { key: 'choch', label: 'CHoCH Reversal' },
  { key: 'idm', label: 'IDM Inducement' },
  { key: 'bsl', label: 'BSL Liquidity' },
  { key: 'ssl', label: 'SSL Liquidity' },
  { key: 'eqh_eql', label: 'EQH / EQL' },
  { key: 'premium', label: 'Premium Zone' },
  { key: 'discount', label: 'Discount Zone' },
  { key: 'ote', label: 'OTE (0.618–0.786)' },
  { key: 'sr_zone', label: 'Support / Resistance' },
  { key: 'session', label: 'Session Boxes' },
  { key: 'pdh_pdl', label: 'PDH / PDL' },
  { key: 'pwh_pwl', label: 'PWH / PWL' },
];

export default function ChartThemeCustomizerModal({
  open,
  onClose,
  theme,
  onChange,
}: ChartThemeCustomizerModalProps) {
  const [tab, setTab] = useState<'CHART' | 'SMC' | 'APP_THEME'>('CHART');
  const [aiSyncEnabled, setAiSyncEnabled] = useState(true);
  const [smcStyles, setSmcStyles] = useState<
    Record<string, { color: string; fillColor: string; borderColor: string; lineThickness: 1 | 2 | 3; lineStyle: 'solid' | 'dashed' | 'dotted'; opacity: number; fillOpacity: number; labelColor: string; visible: boolean }>
  >({});
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    apiFetch<{
      ok: boolean;
      preferences: {
        aiSyncEnabled: boolean;
        smcDrawingStyles: typeof smcStyles;
      };
    }>('/api/user/preferences/visual')
      .then((res) => {
        if (!res?.preferences) return;
        setAiSyncEnabled(res.preferences.aiSyncEnabled !== false);
        if (res.preferences.smcDrawingStyles) setSmcStyles(res.preferences.smcDrawingStyles);
      })
      .catch(() => {
        // offline/guest mode uses localStorage gracefully
      });
  }, [open]);

  if (!open) return null;

  const syncToServer = async (payload: Record<string, unknown>, msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(''), 2500);
    window.dispatchEvent(new CustomEvent('ah-user-visual-prefs-changed', { detail: payload }));
    try {
      await apiFetch('/api/user/preferences/visual', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
    } catch {
      // keep local changes even if unauthenticated preview
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-2xl rounded-xl border border-[#302719] bg-[#0D0D0D] shadow-2xl overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#302719] bg-[#080808]">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F5F5F5]">
            <Palette className="w-4 h-4 text-[#D4AF37]" />
            <span>Chart Settings &amp; App Theme Studio</span>
          </div>
          <div className="flex items-center gap-2">
            {statusMsg && (
              <span className="text-[11px] font-mono text-[#00D68F] inline-flex items-center gap-1">
                <Check className="w-3 h-3" /> {statusMsg}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="px-4 py-2 border-b border-[#302719] bg-[#0B0B0D] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {[
              { id: 'CHART' as const, label: 'Chart & Candles', icon: Palette },
              { id: 'SMC' as const, label: 'SMC / ICT & AI Sync', icon: Layers },
              { id: 'APP_THEME' as const, label: 'App Theme', icon: Sparkles },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`h-8 px-3 rounded text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer ${
                    tab === t.id
                      ? 'bg-[#D4AF37] text-[#050505] font-bold'
                      : 'border border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5D76E]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
          <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#A6A6A6] cursor-pointer">
            <input
              type="checkbox"
              checked={aiSyncEnabled}
              onChange={(e) => {
                const next = e.target.checked;
                setAiSyncEnabled(next);
                void syncToServer(
                  { aiSyncEnabled: next },
                  next ? 'AI Analysis visual sync enabled.' : 'AI Analysis visual sync paused.'
                );
              }}
              className="accent-[#D4AF37]"
            />
            <span>Sync to AI Analysis</span>
          </label>
        </div>

        <div className="p-4 space-y-4 max-h-[72vh] overflow-y-auto">
          {/* TAB 1: CHART & CANDLES */}
          {tab === 'CHART' && (
            <>
              <div className="flex items-center justify-between gap-4 rounded-lg border border-[#302719] bg-[#080808] px-4 py-3">
                <div>
                  <div className="text-xs font-semibold text-[#F5D76E]">Live Candle Preview</div>
                  <div className="text-[11px] text-[#A6A6A6]">Bullish &amp; Bearish body, border, and wick colors</div>
                </div>
                <div className="flex items-center gap-3">
                  <div
                    className="flex items-center gap-5 px-4 py-2 rounded border border-[#302719]"
                    style={{ backgroundColor: theme.chartBg }}
                  >
                    <div className="flex flex-col items-center gap-1">
                      <svg width="22" height="44" viewBox="0 0 22 44" aria-label="Bullish candle preview">
                        <line x1="11" y1="3" x2="11" y2="41" stroke={theme.bullishWick} strokeWidth="2" />
                        <rect x="4" y="12" width="14" height="20" rx="1" fill={theme.bullishCandle} stroke={theme.bullishBorder} strokeWidth="1.5" />
                      </svg>
                      <span className="text-[10px] font-mono text-[#A6A6A6]">Bull</span>
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <svg width="22" height="44" viewBox="0 0 22 44" aria-label="Bearish candle preview">
                        <line x1="11" y1="4" x2="11" y2="40" stroke={theme.bearishWick} strokeWidth="2" />
                        <rect x="4" y="11" width="14" height="22" rx="1" fill={theme.bearishCandle} stroke={theme.bearishBorder} strokeWidth="1.5" />
                      </svg>
                      <span className="text-[10px] font-mono text-[#A6A6A6]">Bear</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onChange(DEFAULT_CHART_THEME);
                      void syncToServer({ chartTheme: DEFAULT_CHART_THEME }, 'Reset chart to Golden Default.');
                    }}
                    className="h-8 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[11px] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-mono text-[#A6A6A6] mb-2">Chart Presets</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {(Object.keys(CHART_THEME_PRESETS) as ChartThemeId[]).map((tid) => {
                    const preset = CHART_THEME_PRESETS[tid];
                    const active = theme.id === tid;
                    return (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => {
                          onChange(preset);
                          void syncToServer({ chartTheme: preset }, `Saved chart theme "${preset.name}".`);
                        }}
                        className={`p-2 rounded border text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                            : 'border-[#302719] bg-[#080808] text-[#F5F5F5] hover:border-[#D4AF37]/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-xs font-medium truncate">{preset.name}</span>
                          <span
                            className="w-3 h-3 rounded-full border border-[#302719] shrink-0"
                            style={{ backgroundColor: preset.chartBg }}
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="h-1.5 w-4 rounded-sm" style={{ backgroundColor: preset.bullishCandle }} />
                          <span className="h-1.5 w-4 rounded-sm" style={{ backgroundColor: preset.bearishCandle }} />
                          <span className="h-1.5 w-4 rounded-sm" style={{ backgroundColor: preset.crosshairColor }} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-mono text-[#A6A6A6] mb-2">Individual Color Tokens</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {COLOR_FIELDS.map(({ key, label }) => (
                    <label
                      key={key}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-[#302719] bg-[#080808] text-xs text-[#F5F5F5] cursor-pointer"
                    >
                      <span className="truncate">{label}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] font-mono text-[#A6A6A6]">{theme[key]}</span>
                        <input
                          type="color"
                          value={theme[key]}
                          onChange={(e) => {
                            const next = { ...theme, [key]: e.target.value };
                            onChange(next);
                          }}
                          className="w-6 h-5 bg-transparent border-0 p-0 cursor-pointer"
                        />
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* TAB 2: SMC / ICT & AI VISUAL SYNC */}
          {tab === 'SMC' && (
            <div className="space-y-3">
              <div className="text-xs text-[#A6A6A6]">
                Customize colors, line style, thickness, transparency, and visibility for every SMC/ICT object. These styles automatically sync with AI Analysis annotations without affecting calculations or trade signals.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {SMC_STYLE_ITEMS.map(({ key, label }) => {
                  const st = smcStyles[key] || {
                    color: '#D4AF37',
                    fillColor: '#D4AF37',
                    borderColor: '#D4AF37',
                    lineThickness: 1 as const,
                    lineStyle: 'solid' as const,
                    opacity: 0.9,
                    fillOpacity: 0.14,
                    labelColor: '#F5D76E',
                    visible: true,
                  };
                  const update = (patch: Partial<typeof st>) => {
                    const next = { ...smcStyles, [key]: { ...st, ...patch } };
                    setSmcStyles(next);
                  };
                  return (
                    <div key={key} className="p-2.5 rounded border border-[#302719] bg-[#080808] space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 font-medium text-[#F5F5F5] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={st.visible !== false}
                            onChange={(e) => update({ visible: e.target.checked })}
                            className="accent-[#D4AF37]"
                          />
                          <span>{label}</span>
                        </label>
                        <input
                          type="color"
                          value={st.color}
                          onChange={(e) => update({ color: e.target.value, fillColor: e.target.value, borderColor: e.target.value, labelColor: e.target.value })}
                          className="w-6 h-5 bg-transparent border-0 p-0 cursor-pointer"
                        />
                      </div>
                      <div className="flex items-center gap-2 text-[10px] font-mono">
                        <select
                          value={st.lineStyle}
                          onChange={(e) => update({ lineStyle: e.target.value as 'solid' | 'dashed' | 'dotted' })}
                          className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                        >
                          <option value="solid">Solid</option>
                          <option value="dashed">Dashed</option>
                          <option value="dotted">Dotted</option>
                        </select>
                        <select
                          value={st.lineThickness}
                          onChange={(e) => update({ lineThickness: Number(e.target.value) as 1 | 2 | 3 })}
                          className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                        >
                          <option value={1}>1px</option>
                          <option value={2}>2px</option>
                          <option value={3}>3px</option>
                        </select>
                        <label className="flex items-center gap-1 flex-1 text-[#A6A6A6]">
                          <span>Fill</span>
                          <input
                            type="range"
                            min={0.05}
                            max={0.8}
                            step={0.05}
                            value={st.fillOpacity}
                            onChange={(e) => update({ fillOpacity: Number(e.target.value) })}
                            className="flex-1 accent-[#D4AF37]"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void syncToServer({ smcDrawingStyles: smcStyles }, 'Saved SMC/ICT visual styles & synced to AI Analysis.')}
                  className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save SMC Styles &amp; Sync AI</span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: COMPLETE APP THEME BUILDER (shared component — zero duplication) */}
          {tab === 'APP_THEME' && (
            <AppThemeSettingsSection
              compact
              onStatus={(msg) => {
                setStatusMsg(msg);
                setTimeout(() => setStatusMsg(''), 2500);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
