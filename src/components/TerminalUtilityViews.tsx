import React, { useEffect, useState } from 'react';
import {
  Bell,
  BellRing,
  BadgeCheck,
  CheckCheck,
  Clock,
  Code2,
  Crown,
  ExternalLink,
  Keyboard,
  LogOut,
  Mic,
  Phone,
  Play,
  RotateCcw,
  Send,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  Lock,
  Palette,
  X,
} from 'lucide-react';
import {
  DEFAULT_VOICE_SETTINGS,
  speakText,
  stopSpeaking,
  useVoiceSettings,
} from '../lib/voiceSettings';
import type { AppThemeMode } from '../lib/appTheme';
import AppThemeSettingsSection from './AppThemeSettingsSection';
import { AiChartToolsSettingsSection } from './AiChartToolsSettingsSection';
import { CustomScriptStudioModal } from './CustomScriptStudioModal';
import type { RuntimeTerminalAccessPolicy, PublishedCustomIndicatorRuntime, IndicatorStyleConfig } from '../types/admin';
import {
  DEFAULT_GOLDEN_INDICATOR_STYLE,
  getEffectiveCustomIndicatorPref,
  loadAllUserCustomIndicatorPrefs,
  resetUserCustomIndicatorPref,
  saveUserCustomIndicatorPref,
  type UserCustomIndicatorPref,
} from '../lib/indicatorSandbox';
import { CustomUiSandboxRenderer } from './CustomUiSandboxRenderer';
import { ChatSupportPanel } from './ChatSupportPanel';
import type {
  ChartColorThemeConfig,
  ChartIndicatorsState,
  ChartSettingsConfig,
  IndicatorSettingsConfig,
  OfficialAdminProfile,
  TerminalNotification,
  VipMember,
} from '../types/trading';
import {
  DEFAULT_CHART_THEME,
  resolveEffectiveChartTheme,
  saveChartTheme,
} from '../lib/chartThemes';
import {
  DEFAULT_CHART_INDICATORS,
  DEFAULT_INDICATOR_COLORS,
  DEFAULT_INDICATOR_SETTINGS,
  clampDecimal,
  clampPeriod,
  restoreDefaultIndicatorColors,
} from '../lib/indicators';
import { formatTimestampDualZone, getServerClockOffsetMs } from '../lib/timezones';
import {
  isIOSNonStandalone,
  type NativeNotificationPermission,
} from '../lib/nativeNotifications';
import {
  CHART_SHORTCUT_DEFINITIONS,
  eventToShortcutCombo,
  findShortcutConflict,
  formatShortcutDisplay,
  isBrowserReservedCombo,
  loadChartShortcuts,
  resetAllChartShortcuts,
  saveChartShortcuts,
  type ChartShortcutAction,
  type ChartShortcutBindings,
} from '../lib/chartShortcuts';
import { apiFetch } from '../lib/api';
import { clearOfflineRememberMe, saveOfflineSecurityEnvelope, type OfflinePinVerifier } from '../lib/offlineAuth';
import UniversalIndicatorsStudio from './UniversalIndicatorsStudio';
import {
  AUDIO_UNLOCK_EVENT,
  RINGTONE_CATALOG,
  RINGTONE_SETTINGS_EVENT,
  isAudioAutoplayBlocked,
  loadRingtoneSettings,
  previewRingtone,
  stopPreview,
  unlockRingtoneAudio,
  type NotificationCategoryKey,
  type RingtoneId,
  type RingtoneSettings,
} from '../lib/ringtoneEngine';
import {
  disableBackgroundWebPush,
  enableBackgroundWebPush,
  getPushStatusState,
  hydratePushPreferencesFromServer,
  sendTestPushNotification,
  syncPushPreferencesToServer,
  type PushStatusState,
} from '../lib/pushNotifications';

interface StrategyComboPreset {
  id: string;
  name: string;
  subtitle: string;
  ruleSummary: string;
  indicators: Partial<ChartIndicatorsState>;
}

export const STRATEGY_COMBO_PRESETS: StrategyComboPreset[] = [
  {
    id: 'ema_8_13_pullback',
    name: 'EMA 8 / 13 + EMA 50 Pullback',
    subtitle: 'Scalp / Intraday · Trend Momentum',
    ruleSummary:
      'Price above EMA 50 & EMA 8 > EMA 13 -> wait for pullback into EMA 8-13 zone + bullish close. SL below swing low or 1.5x ATR; TP 1:1.5 to 1:2.',
    indicators: { ema8: true, ema13: true, ema20: false, ema50: true, ema200: false, rsi: false, macd: false, bollinger: false, atr: true, supertrend: false, vwap: false, volume: true },
  },
  {
    id: 'ema_20_50_rsi_atr',
    name: 'EMA 20/50 + RSI + ATR',
    subtitle: 'Swing / Intraday · High-Reliability Pullback',
    ruleSummary:
      'Buy: Price > EMA 50, EMA 20 > EMA 50, pullback into 20-50 zone + RSI 40-50 bounce. SL = 1.5x ATR, TP1 = 1:1.5, TP2 = 1:2 / 3x ATR.',
    indicators: { ema8: false, ema13: false, ema20: true, ema50: true, rsi: true, atr: true, macd: false, bollinger: false, supertrend: false, vwap: false, volume: true },
  },
  {
    id: 'ema_macd_volume',
    name: 'EMA + MACD + Volume',
    subtitle: 'Trend Confirmation & Breakout',
    ruleSummary:
      'MACD crosses Signal above Zero Line + breakout volume > Volume SMA. Avoid weak crosses below zero line.',
    indicators: { ema20: true, ema50: true, macd: true, volume: true, rsi: false, bollinger: false, atr: false, supertrend: false, vwap: false },
  },
  {
    id: 'bollinger_rsi',
    name: 'Bollinger (20,2) + RSI',
    subtitle: 'Range Reversal & Squeeze Breakout',
    ruleSummary:
      'Range: Fade band touch + RSI reversal to Mid BB. Squeeze: Trade strong close outside outer band (TP 1:2).',
    indicators: { bollinger: true, rsi: true, volume: true, ema20: false, ema50: false, macd: false, atr: false, supertrend: false, vwap: false },
  },
  {
    id: 'supertrend_ema200',
    name: 'Supertrend (10,3) + EMA 200',
    subtitle: 'Trending Markets · Trailing Stop',
    ruleSummary:
      'Price > EMA 200 & Supertrend green below candles -> Buy; Supertrend line acts as trailing SL. Skip sideways chop.',
    indicators: { supertrend: true, ema200: true, atr: true, ema20: false, ema50: false, bollinger: false, rsi: false, macd: false, vwap: false },
  },
  {
    id: 'vwap_volume',
    name: 'VWAP + Volume + ATR',
    subtitle: 'Institutional Pullback Execution',
    ruleSummary:
      'Price > VWAP -> buyers control session. Enter on VWAP pullback with volume spike; SL below VWAP, TP 1:2.',
    indicators: { vwap: true, volume: true, atr: true, ema20: true, ema50: false, bollinger: false, rsi: false, macd: false, supertrend: false },
  },
];

export function IndicatorsConfigView({
  indicators,
  indicatorSettings,
  onChangeIndicators,
  onChangeIndicatorSettings,
  onOpenCharts,
  runtimePolicy,
  isAdmin = false,
}: {
  indicators: ChartIndicatorsState;
  indicatorSettings: IndicatorSettingsConfig;
  onChangeIndicators: React.Dispatch<React.SetStateAction<ChartIndicatorsState>>;
  onChangeIndicatorSettings: React.Dispatch<React.SetStateAction<IndicatorSettingsConfig>>;
  onOpenCharts: () => void;
  runtimePolicy?: RuntimeTerminalAccessPolicy | null;
  isAdmin?: boolean;
}) {
  const [customPrefs, setCustomPrefs] = useState<Record<string, UserCustomIndicatorPref>>(() =>
    loadAllUserCustomIndicatorPrefs()
  );
  const [expandedCustomKey, setExpandedCustomKey] = useState<string | null>(null);
  const [userCustomIndicators, setUserCustomIndicators] = useState<PublishedCustomIndicatorRuntime[]>([]);
  const [scriptStudioOpen, setScriptStudioOpen] = useState(false);
  const [scriptStudioEditId, setScriptStudioEditId] = useState<string | null>(null);

  const loadUserScripts = async () => {
    try {
      const res = await apiFetch<{ indicators?: PublishedCustomIndicatorRuntime[] }>('/api/custom-indicators');
      if (Array.isArray(res?.indicators)) {
        setUserCustomIndicators(res.indicators);
      }
    } catch {
      // ignore if guest session
    }
  };

  useEffect(() => {
    void loadUserScripts();
    const sync = () => {
      setCustomPrefs(loadAllUserCustomIndicatorPrefs());
      void loadUserScripts();
    };
    window.addEventListener('ah-custom-indicators-updated', sync);
    window.addEventListener('ah-custom-indicator-prefs-changed', sync);
    return () => {
      window.removeEventListener('ah-custom-indicators-updated', sync);
      window.removeEventListener('ah-custom-indicator-prefs-changed', sync);
    };
  }, []);

  const publishedCustomIndicators: PublishedCustomIndicatorRuntime[] = [
    ...userCustomIndicators,
    ...(runtimePolicy?.publishedCustomIndicators || []),
  ];
  const disabledBuiltIns = new Set(runtimePolicy?.toolsAndIndicators?.disabledIndicators || []);
  const lockedBuiltIns = new Set(runtimePolicy?.toolsAndIndicators?.lockedIndicators || []);
  const hasPremiumUnlock = Boolean(isAdmin || runtimePolicy?.fullAppAccess);

  const updateCustomPref = (ind: PublishedCustomIndicatorRuntime, patch: Partial<UserCustomIndicatorPref>) => {
    const current = getEffectiveCustomIndicatorPref(ind, customPrefs);
    const nextPref: UserCustomIndicatorPref = {
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
      params: { ...current.params, ...(patch.params || {}) },
      style: { ...current.style, ...(patch.style || {}) },
    };
    const nextMap = saveUserCustomIndicatorPref(ind.key, nextPref);
    setCustomPrefs(nextMap);
    window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
  };

  const resetCustomPref = (ind: PublishedCustomIndicatorRuntime) => {
    const current = getEffectiveCustomIndicatorPref(ind, customPrefs);
    const nextMap = resetUserCustomIndicatorPref(ind, current.enabled);
    setCustomPrefs(nextMap);
    window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
  };

  const applyPreset = (preset: StrategyComboPreset) => {
    onChangeIndicators({
      ...DEFAULT_CHART_INDICATORS,
      ema20: false,
      ema50: false,
      volume: false,
      ...preset.indicators,
    });
  };

  const emaItems: Array<{
    toggleKey: keyof ChartIndicatorsState;
    periodKey: keyof IndicatorSettingsConfig;
    colorKey: keyof typeof DEFAULT_INDICATOR_COLORS;
    role: string;
  }> = [
    { toggleKey: 'ema8', periodKey: 'ema8Period', colorKey: 'ema8Color', role: 'Fast Scalp Ribbon' },
    { toggleKey: 'ema13', periodKey: 'ema13Period', colorKey: 'ema13Color', role: 'Pullback Momentum Ribbon' },
    { toggleKey: 'ema20', periodKey: 'ema20Period', colorKey: 'ema20Color', role: 'Fast Swing Trend' },
    { toggleKey: 'ema50', periodKey: 'ema50Period', colorKey: 'ema50Color', role: 'Institutional Pullback' },
    { toggleKey: 'ema100', periodKey: 'ema100Period', colorKey: 'ema100Color', role: 'Mid-Term Trend Filter' },
    { toggleKey: 'ema200', periodKey: 'ema200Period', colorKey: 'ema200Color', role: 'Macro Trend Bias' },
    { toggleKey: 'ema500', periodKey: 'ema500Period', colorKey: 'ema500Color', role: 'Macro Institutional Wall' },
  ];

  const renderColorSwatch = (
    label: string,
    colorKey: keyof typeof DEFAULT_INDICATOR_COLORS
  ) => {
    const val = (indicatorSettings[colorKey] as string | undefined) || DEFAULT_INDICATOR_COLORS[colorKey];
    return (
      <label className="flex items-center gap-1 text-[11px] text-[#A6A6A6] cursor-pointer" title={`Customize ${label} colour`}>
        <span>{label}</span>
        <input
          type="color"
          value={val}
          onChange={(e) =>
            onChangeIndicatorSettings((prev) => ({
              ...prev,
              [colorKey]: e.target.value,
            }))
          }
          className="w-6 h-6 p-0.5 rounded bg-[#050505] border border-[#302719] cursor-pointer"
        />
      </label>
    );
  };

  return (
    <div className="max-w-5xl space-y-5">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 sm:p-5 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-2.5">
          <SlidersHorizontal className="w-4 h-4 text-[#D4AF37]" />
          <div>
            <h1 className="font-display text-lg font-bold text-[#F5D76E]">
              Indicators, Custom Periods, Colours &amp; Pro Presets
            </h1>
            <p className="text-xs text-[#A6A6A6]">
              Toggle any indicator, customize periods, lines, bands, histogram &amp; signal colours directly to Live Charts.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onChangeIndicatorSettings((prev) => restoreDefaultIndicatorColors(prev))}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5D76E] hover:text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restore Default Colours</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onChangeIndicators(DEFAULT_CHART_INDICATORS);
              onChangeIndicatorSettings(DEFAULT_INDICATOR_SETTINGS);
            }}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset All Defaults</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setScriptStudioEditId(null);
              setScriptStudioOpen(true);
            }}
            className="min-h-[32px] py-1.5 px-3 rounded border border-[#D4AF37] bg-[#171208] hover:bg-[#D4AF37]/20 text-xs font-semibold text-[#F5D76E] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5 shrink-0" />
            <span>Custom Script (Indie v5)</span>
          </button>
          <button
            type="button"
            onClick={onOpenCharts}
            className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-xs font-semibold text-[#050505] cursor-pointer"
          >
            Open Live Charts
          </button>
        </div>
      </div>

      <CustomScriptStudioModal
        open={scriptStudioOpen}
        onClose={() => setScriptStudioOpen(false)}
        symbol={runtimePolicy?.toolsAndIndicators?.defaultSymbol || 'XAUUSD'}
        timeframe={(runtimePolicy?.toolsAndIndicators?.defaultTimeframe as '1H') || '1H'}
        userIndicators={userCustomIndicators}
        initialEditIndicatorId={scriptStudioEditId}
        onScriptsChanged={() => {
          void loadUserScripts();
          window.dispatchEvent(new Event('ah-custom-indicators-updated'));
        }}
      />

      {/* Published AH Custom Indicators Library */}
      {publishedCustomIndicators.length > 0 && (
        <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#302719] flex flex-wrap items-center justify-between gap-2 bg-[#141008]">
            <div>
              <div className="text-sm font-semibold text-[#F5D76E] flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#D4AF37]" />
                <span>AH Custom Indicators Library ({publishedCustomIndicators.length} Published)</span>
              </div>
              <div className="text-[11px] text-[#A6A6A6]">
                Instantly apply, customize golden/custom colours, line styles, parameters, or remove from charts.
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenCharts}
              className="h-7 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-semibold cursor-pointer"
            >
              View on Live Chart
            </button>
          </div>

          <div className="divide-y divide-[#302719]">
            {publishedCustomIndicators.map((ind) => {
              const locked = ind.lockedForUser && !hasPremiumUnlock;
              const pref = getEffectiveCustomIndicatorPref(ind, customPrefs);
              const isExpanded = expandedCustomKey === ind.key;

              return (
                <div key={ind.id} className="p-4 space-y-3 hover:bg-[#111111]/60">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={pref.enabled && !locked}
                        onChange={() => updateCustomPref(ind, { enabled: !pref.enabled })}
                        className="w-4 h-4 accent-[#D4AF37] cursor-pointer disabled:opacity-40"
                      />
                      <span
                        className="w-3 h-3 rounded-full shrink-0 border border-white/20"
                        style={{ backgroundColor: pref.style.color || DEFAULT_GOLDEN_INDICATOR_STYLE.color }}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[#F5F5F5]">{ind.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-[#1A1710] border border-[#D4AF37]/40 text-[10px] font-mono text-[#F5D76E]">
                            {ind.placement}
                          </span>
                          <span className="text-[10px] font-mono text-[#A6A6A6]">v{ind.version}</span>
                          {locked && (
                            <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 border border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1">
                              <Lock className="w-2.5 h-2.5" /> LOCK AH
                            </span>
                          )}
                        </div>
                        {ind.description && (
                          <div className="text-xs text-[#A6A6A6] mt-0.5">{ind.description}</div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {!locked && (
                        <>
                          <button
                            type="button"
                            onClick={() => updateCustomPref(ind, { enabled: !pref.enabled })}
                            className={`h-7 px-2.5 rounded border text-xs font-mono cursor-pointer ${
                              pref.enabled
                                ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF8A93]'
                                : 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                            }`}
                          >
                            {pref.enabled ? 'Remove from Chart' : 'Apply to Chart'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setExpandedCustomKey(isExpanded ? null : ind.key)}
                            className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Palette className="w-3 h-3" />
                            <span>{isExpanded ? 'Hide Settings' : 'Customize'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {!locked && isExpanded && (
                    <div className="p-3 rounded-lg bg-[#050505] border border-[#302719] space-y-3 text-xs font-mono">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <label className="flex items-center justify-between gap-2">
                          <span className="text-[#A6A6A6]">Primary Colour</span>
                          <input
                            type="color"
                            value={pref.style.color}
                            onChange={(e) =>
                              updateCustomPref(ind, { style: { ...pref.style, color: e.target.value } })
                            }
                            className="w-7 h-7 rounded bg-transparent border border-[#302719] cursor-pointer"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2">
                          <span className="text-[#A6A6A6]">Secondary Colour</span>
                          <input
                            type="color"
                            value={pref.style.secondaryColor}
                            onChange={(e) =>
                              updateCustomPref(ind, { style: { ...pref.style, secondaryColor: e.target.value } })
                            }
                            className="w-7 h-7 rounded bg-transparent border border-[#302719] cursor-pointer"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2">
                          <span className="text-[#A6A6A6]">Thickness</span>
                          <select
                            value={pref.style.lineThickness}
                            onChange={(e) =>
                              updateCustomPref(ind, {
                                style: { ...pref.style, lineThickness: Number(e.target.value) as 1 | 2 | 3 },
                              })
                            }
                            className="h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                          >
                            <option value={1}>1px</option>
                            <option value={2}>2px</option>
                            <option value={3}>3px</option>
                          </select>
                        </label>
                        <label className="flex items-center justify-between gap-2">
                          <span className="text-[#A6A6A6]">Line Style</span>
                          <select
                            value={pref.style.lineStyle}
                            onChange={(e) =>
                              updateCustomPref(ind, {
                                style: {
                                  ...pref.style,
                                  lineStyle: e.target.value as IndicatorStyleConfig['lineStyle'],
                                },
                              })
                            }
                            className="h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                          >
                            <option value="solid">Solid</option>
                            <option value="dashed">Dashed</option>
                            <option value="dotted">Dotted</option>
                          </select>
                        </label>
                        <label className="flex items-center justify-between gap-2">
                          <span className="text-[#A6A6A6]">Opacity ({Math.round(pref.style.opacity * 100)}%)</span>
                          <input
                            type="range"
                            min={0.1}
                            max={1}
                            step={0.05}
                            value={pref.style.opacity}
                            onChange={(e) =>
                              updateCustomPref(ind, { style: { ...pref.style, opacity: Number(e.target.value) } })
                            }
                            className="w-24 accent-[#D4AF37]"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2">
                          <span className="text-[#A6A6A6]">Show Labels</span>
                          <input
                            type="checkbox"
                            checked={pref.style.showLabels !== false}
                            onChange={(e) =>
                              updateCustomPref(ind, { style: { ...pref.style, showLabels: e.target.checked } })
                            }
                            className="accent-[#D4AF37]"
                          />
                        </label>
                      </div>

                      {ind.paramsSchema.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[#1F1A12]">
                          {ind.paramsSchema.map((pm) => (
                            <label key={pm.key} className="flex items-center justify-between gap-2">
                              <span className="text-[#A6A6A6] truncate">{pm.label}</span>
                              {pm.type === 'boolean' ? (
                                <input
                                  type="checkbox"
                                  checked={Boolean(pref.params[pm.key] ?? pm.defaultValue)}
                                  onChange={(e) =>
                                    updateCustomPref(ind, { params: { [pm.key]: e.target.checked } })
                                  }
                                  className="accent-[#D4AF37]"
                                />
                              ) : (
                                <input
                                  type={pm.type === 'number' ? 'number' : pm.type === 'color' ? 'color' : 'text'}
                                  value={String(pref.params[pm.key] ?? pm.defaultValue)}
                                  min={pm.min}
                                  max={pm.max}
                                  step={pm.step || 'any'}
                                  onChange={(e) =>
                                    updateCustomPref(ind, {
                                      params: {
                                        [pm.key]: pm.type === 'number' ? Number(e.target.value) : e.target.value,
                                      },
                                    })
                                  }
                                  className="w-20 h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5D76E]"
                                />
                              )}
                            </label>
                          ))}
                        </div>
                      )}

                      {ind.compiledUiJs && (
                        <div className="pt-2 border-t border-[#1F1A12]">
                          <CustomUiSandboxRenderer
                            compiledUiJs={ind.compiledUiJs}
                            fallbackTitle={`${ind.name} Panel Error`}
                            componentProps={{
                              symbol: runtimePolicy?.toolsAndIndicators?.defaultSymbol || 'XAUUSD',
                              timeframe: runtimePolicy?.toolsAndIndicators?.defaultTimeframe || '1H',
                              style: pref.style,
                              params: pref.params,
                              latestValues: [],
                            }}
                          />
                        </div>
                      )}

                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={() => resetCustomPref(ind)}
                          className="h-7 px-2.5 rounded border border-[#302719] text-[11px] text-[#D4AF37] inline-flex items-center gap-1 cursor-pointer hover:border-[#D4AF37]"
                        >
                          <RotateCcw className="w-3 h-3" /> Reset Indicator Settings
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 1-Click Pro Indicator Combinations */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#D4AF37]" />
          <h2 className="font-display text-sm font-semibold text-[#F5D76E]">
            Recommended Pro Indicator Combinations (1-Click Apply)
          </h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {STRATEGY_COMBO_PRESETS.map((preset) => (
            <div
              key={preset.id}
              className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5 flex flex-col justify-between gap-2.5"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F5F5F5]">{preset.name}</span>
                  <span className="text-[10px] font-mono text-[#D4AF37]">{preset.subtitle}</span>
                </div>
                <p className="text-[11px] leading-relaxed text-[#A6A6A6]">{preset.ruleSummary}</p>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className="h-7 px-2.5 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] font-semibold text-[#F5D76E] cursor-pointer transition-colors"
                >
                  Apply Combination
                </button>
                <button
                  type="button"
                  onClick={() => {
                    applyPreset(preset);
                    onOpenCharts();
                  }}
                  className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[11px] text-[#F5F5F5] cursor-pointer"
                >
                  Apply &amp; View Chart
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* EMA Ribbon & Configurable Periods */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-[#F5D76E]">
              Moving Averages (Editable EMA Periods — 8 / 13 / 20 / 50 / 100 / 200 / 500)
            </div>
            <div className="text-[11px] text-[#A6A6A6]">
              Customize any EMA length below. Use EMA 8/13 + 50 for fast pullbacks or EMA 20/50 + 200 for swing structure.
            </div>
          </div>
        </div>
        <div className="divide-y divide-[#302719]">
          {emaItems.map((item) => {
            const periodVal = indicatorSettings[item.periodKey] as number;
            const isDisabledByAdmin = disabledBuiltIns.has(item.toggleKey);
            const isLockedByAdmin = lockedBuiltIns.has(item.toggleKey) && !hasPremiumUnlock;
            const active = indicators[item.toggleKey] && !isDisabledByAdmin && !isLockedByAdmin;
            const activeColor =
              (indicatorSettings[item.colorKey] as string | undefined) ||
              DEFAULT_INDICATOR_COLORS[item.colorKey];
            return (
              <div key={item.toggleKey} className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[#111111] ${isDisabledByAdmin ? 'opacity-50' : ''}`}>
                <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
                  <input
                    type="checkbox"
                    disabled={isDisabledByAdmin || isLockedByAdmin}
                    checked={active}
                    onChange={() =>
                      onChangeIndicators((prev) => ({ ...prev, [item.toggleKey]: !prev[item.toggleKey] }))
                    }
                    className="w-4 h-4 accent-[#D4AF37] disabled:opacity-40"
                  />
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: activeColor }} />
                  <div>
                    <div className="text-sm font-medium text-[#F5F5F5] flex items-center gap-2">
                      <span>EMA {periodVal}</span>
                      {isDisabledByAdmin && <span className="text-[10px] font-mono text-[#FF8A93]">DISABLED</span>}
                      {isLockedByAdmin && <span className="text-[10px] font-mono text-[#F5D76E]">LOCK AH</span>}
                    </div>
                    <div className="text-[11px] text-[#A6A6A6]">{item.role}</div>
                  </div>
                </label>
                <div className="flex items-center gap-3 font-mono text-xs">
                  {renderColorSwatch('Colour', item.colorKey)}
                  <span className="text-[#A6A6A6]">Period</span>
                  <input
                    type="number"
                    min={2}
                    max={1000}
                    value={periodVal}
                    onChange={(e) => {
                      const next = clampPeriod(Number(e.target.value), 2, 1000, periodVal);
                      onChangeIndicatorSettings((prev) => ({ ...prev, [item.periodKey]: next }));
                    }}
                    className="w-20 h-8 px-2 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-[#F5D76E] text-right tabular-nums focus:outline-none"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Volatility, Trend Overlay & Momentum Oscillators */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg overflow-hidden divide-y divide-[#302719]">
        {/* Bollinger Bands */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.bollinger}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, bollinger: !prev.bollinger }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">
                Bollinger Bands ({indicatorSettings.bbPeriod}, {indicatorSettings.bbStdDev})
              </div>
              <div className="text-xs text-[#A6A6A6]">
                Volatility bands for range reversals (TP Mid BB) &amp; squeeze breakouts (BBMA ready)
              </div>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {renderColorSwatch('Upper', 'bbUpperColor')}
            {renderColorSwatch('Mid', 'bbMiddleColor')}
            {renderColorSwatch('Lower', 'bbLowerColor')}
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Len</span>
              <input
                type="number"
                min={5}
                max={200}
                value={indicatorSettings.bbPeriod}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    bbPeriod: clampPeriod(Number(e.target.value), 5, 200, prev.bbPeriod),
                  }))
                }
                className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>StdDev</span>
              <input
                type="number"
                min={0.5}
                max={5}
                step="0.1"
                value={indicatorSettings.bbStdDev}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    bbStdDev: clampDecimal(Number(e.target.value), 0.5, 5, prev.bbStdDev),
                  }))
                }
                className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
          </div>
        </div>

        {/* Supertrend */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.supertrend}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, supertrend: !prev.supertrend }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">
                Supertrend ({indicatorSettings.supertrendPeriod}, {indicatorSettings.supertrendMult})
              </div>
              <div className="text-xs text-[#A6A6A6]">
                Dynamic trend-following line acting as built-in trailing Stop Loss
              </div>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {renderColorSwatch('Bull', 'supertrendBullColor')}
            {renderColorSwatch('Bear', 'supertrendBearColor')}
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>ATR</span>
              <input
                type="number"
                min={2}
                max={100}
                value={indicatorSettings.supertrendPeriod}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    supertrendPeriod: clampPeriod(Number(e.target.value), 2, 100, prev.supertrendPeriod),
                  }))
                }
                className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Mult</span>
              <input
                type="number"
                min={0.5}
                max={10}
                step="0.1"
                value={indicatorSettings.supertrendMult}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    supertrendMult: clampDecimal(Number(e.target.value), 0.5, 10, prev.supertrendMult),
                  }))
                }
                className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
          </div>
        </div>

        {/* VWAP & Volume */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.vwap}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, vwap: !prev.vwap }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">VWAP (Session Institutional Fair Value)</div>
              <div className="text-xs text-[#A6A6A6]">
                Daily volume-weighted average price for buyer/seller dominance &amp; pullback entries
              </div>
            </div>
          </label>
          <div className="flex items-center gap-2 font-mono text-xs">
            {renderColorSwatch('Line', 'vwapColor')}
          </div>
        </div>

        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.volume}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, volume: !prev.volume }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">
                Volume Histogram + SMA ({indicatorSettings.volumeSmaPeriod})
              </div>
              <div className="text-xs text-[#A6A6A6]">
                Highlights high-volume breakout candles vs low-volume fakeouts
              </div>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {renderColorSwatch('Up', 'volumeUpColor')}
            {renderColorSwatch('Down', 'volumeDownColor')}
            {renderColorSwatch('SMA', 'volumeSmaColor')}
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>SMA</span>
              <input
                type="number"
                min={5}
                max={200}
                value={indicatorSettings.volumeSmaPeriod}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    volumeSmaPeriod: clampPeriod(Number(e.target.value), 5, 200, prev.volumeSmaPeriod),
                  }))
                }
                className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
          </div>
        </div>

        {/* RSI */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.rsi}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, rsi: !prev.rsi }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">
                RSI ({indicatorSettings.rsiPeriod}) Oscillator Pane
              </div>
              <div className="text-xs text-[#A6A6A6]">
                Trend pullback support (40-50) &amp; OB/OS levels ({indicatorSettings.rsiOverbought}/{indicatorSettings.rsiOversold})
              </div>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {renderColorSwatch('Line', 'rsiColor')}
            {renderColorSwatch('OB', 'rsiOverboughtColor')}
            {renderColorSwatch('OS', 'rsiOversoldColor')}
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Len</span>
              <input
                type="number"
                min={2}
                max={100}
                value={indicatorSettings.rsiPeriod}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    rsiPeriod: clampPeriod(Number(e.target.value), 2, 100, prev.rsiPeriod),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>OB</span>
              <input
                type="number"
                min={55}
                max={95}
                value={indicatorSettings.rsiOverbought}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    rsiOverbought: clampPeriod(Number(e.target.value), 55, 95, prev.rsiOverbought),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#FF4D5A] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>OS</span>
              <input
                type="number"
                min={5}
                max={45}
                value={indicatorSettings.rsiOversold}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    rsiOversold: clampPeriod(Number(e.target.value), 5, 45, prev.rsiOversold),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#00D68F] text-right"
              />
            </label>
          </div>
        </div>

        {/* MACD */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.macd}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, macd: !prev.macd }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">
                MACD ({indicatorSettings.macdFast}, {indicatorSettings.macdSlow}, {indicatorSettings.macdSignal}) Pane
              </div>
              <div className="text-xs text-[#A6A6A6]">
                Zero-line momentum crossover &amp; histogram expansion pane
              </div>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {renderColorSwatch('MACD', 'macdLineColor')}
            {renderColorSwatch('Signal', 'macdSignalColor')}
            {renderColorSwatch('Hist+', 'macdHistUpColor')}
            {renderColorSwatch('Hist-', 'macdHistDownColor')}
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Fast</span>
              <input
                type="number"
                min={2}
                max={100}
                value={indicatorSettings.macdFast}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    macdFast: clampPeriod(Number(e.target.value), 2, 100, prev.macdFast),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Slow</span>
              <input
                type="number"
                min={3}
                max={200}
                value={indicatorSettings.macdSlow}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    macdSlow: clampPeriod(Number(e.target.value), 3, 200, prev.macdSlow),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Sig</span>
              <input
                type="number"
                min={2}
                max={50}
                value={indicatorSettings.macdSignal}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    macdSignal: clampPeriod(Number(e.target.value), 2, 50, prev.macdSignal),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
          </div>
        </div>

        {/* ATR */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#111111]">
          <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
            <input
              type="checkbox"
              checked={indicators.atr}
              onChange={() => onChangeIndicators((prev) => ({ ...prev, atr: !prev.atr }))}
              className="w-4 h-4 accent-[#D4AF37]"
            />
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">
                ATR ({indicatorSettings.atrPeriod}) Volatility &amp; SL/TP Risk Pane
              </div>
              <div className="text-xs text-[#A6A6A6]">
                Displays live ATR pane + {indicatorSettings.atrSlMult}x SL / {indicatorSettings.atrTpMult}x TP volatility targets on chart HUD
              </div>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {renderColorSwatch('Line', 'atrColor')}
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>Len</span>
              <input
                type="number"
                min={2}
                max={100}
                value={indicatorSettings.atrPeriod}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    atrPeriod: clampPeriod(Number(e.target.value), 2, 100, prev.atrPeriod),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>SLx</span>
              <input
                type="number"
                min={0.5}
                max={5}
                step="0.1"
                value={indicatorSettings.atrSlMult}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    atrSlMult: clampDecimal(Number(e.target.value), 0.5, 5, prev.atrSlMult),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#FF4D5A] text-right"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A6A6A6]">
              <span>TPx</span>
              <input
                type="number"
                min={1}
                max={10}
                step="0.1"
                value={indicatorSettings.atrTpMult}
                onChange={(e) =>
                  onChangeIndicatorSettings((prev) => ({
                    ...prev,
                    atrTpMult: clampDecimal(Number(e.target.value), 1, 10, prev.atrTpMult),
                  }))
                }
                className="w-14 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#00D68F] text-right"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Universal 1,000+ Indicator Engine & Future Plugin Studio */}
      <UniversalIndicatorsStudio
        defaultSymbol={runtimePolicy?.toolsAndIndicators?.defaultSymbol || 'XAUUSD'}
        defaultTimeframe={runtimePolicy?.toolsAndIndicators?.defaultTimeframe || '1H'}
      />
    </div>
  );
}

export function ChartSettingsView({
  settings,
  onChangeSettings,
  onOpenCharts,
}: {
  settings: ChartSettingsConfig;
  onChangeSettings: React.Dispatch<React.SetStateAction<ChartSettingsConfig>>;
  onOpenCharts: () => void;
}) {
  const toggles: Array<{ key: Exclude<keyof ChartSettingsConfig, 'candleTheme'>; title: string; desc: string }> = [
    { key: 'showGrid', title: 'Chart Grid Lines', desc: 'Display horizontal and vertical price/time gridlines' },
    { key: 'showSupportResistance', title: 'AI Support & Resistance + PDH/PWH', desc: 'Draw Major/Minor S&R, PDH/PDL, PWH/PWL & Breakout levels on AI Analysis' },
    { key: 'showSupplyDemand', title: 'AI Supply & Demand Zones', desc: 'Draw institutional Supply & Demand rectangles when AI Analysis runs' },
    { key: 'showOrderBlocks', title: 'AI Order Blocks / Breakers / Mitigation', desc: 'Render institutional Bullish & Bearish OBs when checked' },
    { key: 'showFvg', title: 'AI FVG & IFVG Zones', desc: 'Render Fair Value Gaps & Inversion FVGs when checked' },
    { key: 'showLiquidity', title: 'AI Liquidity Levels (BSL / SSL / Sweeps)', desc: 'Show Buy-Side/Sell-Side liquidity pools, Equal Highs/Lows & Sweeps' },
    { key: 'showBosChoch', title: 'AI BOS / CHoCH & Structure Markers', desc: 'Show Break of Structure, Change of Character & trend labels' },
    { key: 'showTrendlines', title: 'AI Auto Trendlines', desc: 'Draw detected institutional trendline rays on AI Analysis' },
    { key: 'showFibonacci', title: 'AI Fibonacci Golden Pocket', desc: 'Draw detected Fibonacci retracement levels on AI Analysis' },
    { key: 'showSignals', title: 'AI Entry / SL / TP Lines', desc: 'Render Entry, Stop Loss & TP1–TP3 zones on AI Analysis' },
  ];

  const activeCandleTheme: ChartColorThemeConfig = resolveEffectiveChartTheme(settings.candleTheme);
  const updateCandleColor = (
    key: 'bullishCandle' | 'bearishCandle' | 'bullishBorder' | 'bearishBorder' | 'bullishWick' | 'bearishWick',
    color: string
  ) => {
    const next: ChartColorThemeConfig = { ...activeCandleTheme, [key]: color };
    saveChartTheme(next);
    onChangeSettings((prev) => ({ ...prev, candleTheme: next }));
  };
  const resetGoldenCandles = () => {
    saveChartTheme(DEFAULT_CHART_THEME);
    onChangeSettings((prev) => ({ ...prev, candleTheme: DEFAULT_CHART_THEME }));
  };

  const setAllAiToggles = (checked: boolean) => {
    onChangeSettings((prev) => ({
      ...prev,
      showSupportResistance: checked,
      showSupplyDemand: checked,
      showOrderBlocks: checked,
      showFvg: checked,
      showLiquidity: checked,
      showBosChoch: checked,
      showTrendlines: checked,
      showFibonacci: checked,
      showSignals: checked,
    }));
  };

  const [shortcutBindings, setShortcutBindings] = useState<ChartShortcutBindings>(() => loadChartShortcuts());
  const [capturingAction, setCapturingAction] = useState<ChartShortcutAction | null>(null);
  const [shortcutError, setShortcutError] = useState('');

  useEffect(() => {
    if (!capturingAction) return;
    const onCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturingAction(null);
        setShortcutError('');
        return;
      }
      if (isBrowserReservedCombo(e)) {
        setShortcutError('That key combination is reserved by your browser/system.');
        return;
      }
      const combo = eventToShortcutCombo(e);
      if (!combo) return;
      const conflict = findShortcutConflict(capturingAction, combo, shortcutBindings);
      if (conflict) {
        setShortcutError(`"${formatShortcutDisplay(combo)}" is already bound to "${conflict.label}".`);
        return;
      }
      const next = saveChartShortcuts({ ...shortcutBindings, [capturingAction]: combo });
      setShortcutBindings(next);
      setCapturingAction(null);
      setShortcutError('');
    };
    window.addEventListener('keydown', onCapture, true);
    return () => window.removeEventListener('keydown', onCapture, true);
  }, [capturingAction, shortcutBindings]);

  return (
    <div className="max-w-5xl space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 sm:p-5 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-2.5">
          <Wrench className="w-4 h-4 text-[#D4AF37]" />
          <div>
            <h1 className="font-display text-lg font-bold text-[#F5D76E]">Chart Settings &amp; App Theme</h1>
            <p className="text-xs text-[#A6A6A6]">
              Customize your App Theme, Candle Appearance, and AI Analysis overlays. Changes save to your account.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => document.getElementById('ah-app-theme-section')?.scrollIntoView({ behavior: 'smooth' })}
            className="h-8 px-3 rounded border border-[#D4AF37]/70 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-xs font-semibold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>APP THEME</span>
          </button>
          <button
            type="button"
            onClick={() => setAllAiToggles(true)}
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5F5F5] cursor-pointer"
          >
            Check All AI
          </button>
          <button
            type="button"
            onClick={() =>
              onChangeSettings((prev) => ({
                ...prev,
                showSupportResistance: true,
                showSupplyDemand: false,
                showOrderBlocks: false,
                showFvg: false,
                showLiquidity: false,
                showBosChoch: false,
                showTrendlines: false,
                showFibonacci: false,
                showSignals: true,
              }))
            }
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#A6A6A6] cursor-pointer"
          >
            Minimal (S/R + Signal)
          </button>
          <button
            type="button"
            onClick={onOpenCharts}
            className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-xs font-semibold text-[#050505] cursor-pointer"
          >
            Apply &amp; View Chart
          </button>
        </div>
      </div>

      {/* Clearly Visible APP THEME Option (7 Built-in Themes + Custom HEX + Live Preview + Save/Reset) */}
      <AppThemeSettingsSection />

      {/* Complete AI CHART TOOLS SETTINGS (Per-Tool Colours/Styles + Independent LONG/SHORT RRR + Behaviour + Real Live Canvas Preview) */}
      <AiChartToolsSettingsSection candleTheme={activeCandleTheme} onOpenCharts={onOpenCharts} />

      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg divide-y divide-[#302719]">
        {toggles.map((t) => (
          <label
            key={t.key}
            className="p-4 flex items-center justify-between gap-4 hover:bg-[#111111] cursor-pointer"
          >
            <div>
              <div className="text-sm font-medium text-[#F5F5F5]">{t.title}</div>
              <div className="text-xs text-[#A6A6A6]">{t.desc}</div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings[t.key])}
              onChange={() =>
                onChangeSettings((prev) => ({ ...prev, [t.key]: !prev[t.key] }))
              }
              className="w-4 h-4 accent-[#D4AF37]"
            />
          </label>
        ))}
      </div>

      {/* Candle Appearance Customization (Synced to Account) */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 sm:p-5 space-y-3 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#302719] pb-3">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-[#D4AF37]" />
            <div>
              <h2 className="font-display text-sm font-bold text-[#F5D76E]">Candle Appearance</h2>
              <p className="text-[11px] text-[#A6A6A6]">
                Default uses the Premium Golden palette. Custom colors save automatically to your account.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={resetGoldenCandles}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset to Default Golden Theme</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 sm:gap-6">
          <div
            className="flex items-center gap-5 px-4 py-2.5 rounded border border-[#302719] shrink-0"
            style={{ backgroundColor: activeCandleTheme.chartBg }}
          >
            <div className="flex flex-col items-center gap-1">
              <svg width="24" height="46" viewBox="0 0 24 46" aria-label="Bullish candle preview">
                <line x1="12" y1="3" x2="12" y2="43" stroke={activeCandleTheme.bullishWick} strokeWidth="2" />
                <rect x="4" y="13" width="16" height="20" rx="1" fill={activeCandleTheme.bullishCandle} stroke={activeCandleTheme.bullishBorder} strokeWidth="1.5" />
              </svg>
              <span className="text-[10px] font-mono text-[#A6A6A6]">Bullish</span>
            </div>
            <div className="flex flex-col items-center gap-1">
              <svg width="24" height="46" viewBox="0 0 24 46" aria-label="Bearish candle preview">
                <line x1="12" y1="4" x2="12" y2="42" stroke={activeCandleTheme.bearishWick} strokeWidth="2" />
                <rect x="4" y="11" width="16" height="22" rx="1" fill={activeCandleTheme.bearishCandle} stroke={activeCandleTheme.bearishBorder} strokeWidth="1.5" />
              </svg>
              <span className="text-[10px] font-mono text-[#A6A6A6]">Bearish</span>
            </div>
          </div>

          <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 sm:gap-2.5">
            {(
              [
                { key: 'bullishCandle', label: 'Bullish Body' },
                { key: 'bearishCandle', label: 'Bearish Body' },
                { key: 'bullishBorder', label: 'Bullish Border' },
                { key: 'bearishBorder', label: 'Bearish Border' },
                { key: 'bullishWick', label: 'Bullish Wick' },
                { key: 'bearishWick', label: 'Bearish Wick' },
              ] as const
            ).map(({ key, label }) => (
              <label
                key={key}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-[#302719] bg-[#080808] text-xs text-[#F5F5F5] cursor-pointer"
              >
                <span className="truncate">{label}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10px] font-mono text-[#A6A6A6]">{activeCandleTheme[key]}</span>
                  <input
                    type="color"
                    value={activeCandleTheme[key]}
                    onChange={(e) => updateCandleColor(key, e.target.value)}
                    className="w-6 h-5 bg-transparent border-0 p-0 cursor-pointer"
                  />
                </div>
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* TradingView-Style Chart Keyboard & Mouse Shortcuts */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719] pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[#D4AF37]" />
            <div>
              <h2 className="font-display text-sm font-bold text-[#F5D76E]">
                Chart Keyboard Shortcuts &amp; Mouse Controls
              </h2>
              <p className="text-[11px] text-[#A6A6A6]">
                Click any shortcut badge to rebind. Browser shortcuts (F5, F12, Ctrl+R/W/T) remain protected.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setShortcutBindings(resetAllChartShortcuts());
              setCapturingAction(null);
              setShortcutError('');
            }}
            className="h-7 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[11px] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset Defaults</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] font-mono bg-[#050505] border border-[#302719]/70 rounded p-2.5 text-[#A6A6A6]">
          <div><span className="text-[#F5D76E]">Shift + Draw / Drag Point</span> → 0° / 45° / 90° Angle Snap</div>
          <div><span className="text-[#F5D76E]">Ctrl + Drag Drawing</span> → Instant Clone &amp; Move</div>
          <div><span className="text-[#F5D76E]">Alt + Drag Drawing</span> → Lock Price Level Horizontal</div>
          <div><span className="text-[#F5D76E]">Shift + Drag Empty Canvas</span> → Marquee Multi-Select Box</div>
          <div><span className="text-[#F5D76E]">Ctrl / Shift + Click</span> → Multi-Select Toggle</div>
          <div><span className="text-[#F5D76E]">Double-Click Text Note</span> → Inline Multi-Line Editor</div>
        </div>

        {shortcutError && (
          <div className="px-3 py-2 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[11px] font-mono text-[#FF8A93]">
            {shortcutError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {CHART_SHORTCUT_DEFINITIONS.map((def) => {
            const isCapturing = capturingAction === def.action;
            const combo = shortcutBindings[def.action] || def.defaultCombo;
            return (
              <div
                key={def.action}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-[#302719]/80 bg-[#080808]"
              >
                <div className="min-w-0">
                  <div className="text-xs text-[#F5F5F5] truncate">{def.label}</div>
                  <div className="text-[10px] font-mono text-[#A6A6A6]">{def.category}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShortcutError('');
                    setCapturingAction(isCapturing ? null : def.action);
                  }}
                  className={`shrink-0 h-7 px-2.5 rounded border text-[11px] font-mono font-semibold cursor-pointer ${
                    isCapturing
                      ? 'border-[#00D68F] bg-[#00D68F]/15 text-[#00D68F] animate-pulse'
                      : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E]'
                  }`}
                >
                  {isCapturing ? 'Press Key (Esc)' : formatShortcutDisplay(combo)}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function RingtoneAndPushSettingsCard() {
  const [prefs, setPrefs] = useState<RingtoneSettings>(() => loadRingtoneSettings());
  const [pushState, setPushState] = useState<PushStatusState>({
    supported: true,
    permission: 'default',
    subscribed: false,
    endpoint: null,
    vapidConfigured: false,
    error: null,
  });
  const [busyPush, setBusyPush] = useState(false);
  const [pushNotice, setPushNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [audioBlocked, setAudioBlocked] = useState<boolean>(() => isAudioAutoplayBlocked());
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [speakerDevices, setSpeakerDevices] = useState<MediaDeviceInfo[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState('');
  const [activeMicLabel, setActiveMicLabel] = useState('');
  const [micHardwareMuted, setMicHardwareMuted] = useState(false);
  const micStreamRef = React.useRef<MediaStream | null>(null);
  const micCtxRef = React.useRef<AudioContext | null>(null);
  const micTimerRef = React.useRef<number | null>(null);

  const loadAudioDevices = React.useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setMicDevices(list.filter((d) => d.kind === 'audioinput'));
      setSpeakerDevices(list.filter((d) => d.kind === 'audiooutput'));
    } catch {
      // ignore permission-gated device list failures
    }
  }, []);

  const stopMicTest = React.useCallback(() => {
    if (micTimerRef.current !== null) {
      window.clearInterval(micTimerRef.current);
      micTimerRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* ignore */ }
      });
      micStreamRef.current = null;
    }
    if (micCtxRef.current) {
      void micCtxRef.current.close().catch(() => undefined);
      micCtxRef.current = null;
    }
    setTestingMic(false);
    setMicLevel(0);
    setActiveMicLabel('');
    setMicHardwareMuted(false);
  }, []);

  const startMicTest = async () => {
    setMicError('');
    if (testingMic) {
      stopMicTest();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicError('Microphone API unsupported in this browser/HTTP context.');
      return;
    }
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: prefs.preferredMicDeviceId
            ? { deviceId: { ideal: prefs.preferredMicDeviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
            : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (firstErr) {
        const firstName = firstErr instanceof Error ? firstErr.name : '';
        if (firstName === 'NotAllowedError' || firstName === 'PermissionDeniedError' || firstName === 'SecurityError') {
          throw firstErr;
        }
        // Fallback to raw system default microphone if saved PC device ID is stale or overconstrained
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        throw Object.assign(new Error('No live microphone track returned.'), { name: 'NotFoundError' });
      }
      micStreamRef.current = stream;
      setActiveMicLabel(track.label || 'System Default Microphone');
      setMicHardwareMuted(Boolean(track.muted));
      track.onmute = () => setMicHardwareMuted(true);
      track.onunmute = () => setMicHardwareMuted(false);
      void loadAudioDevices();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setMicError('WebAudio meter unavailable in this browser.');
        stopMicTest();
        return;
      }
      const ctx = new AudioCtx();
      micCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.65;
      src.connect(analyser);
      const timeData = new Uint8Array(analyser.fftSize);
      setTestingMic(true);
      micTimerRef.current = window.setInterval(() => {
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < timeData.length; i += 1) {
          const sample = (timeData[i] - 128) / 128;
          const abs = Math.abs(sample);
          if (abs > peak) peak = abs;
          sumSq += sample * sample;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, timeData.length));
        const blended = Math.max(rms * 3.4, peak * 1.15);
        setMicLevel(Math.min(100, Math.round(blended * 100)));
        setMicHardwareMuted(Boolean(track.muted));
      }, 60);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicError('Microphone permission denied. Browser address bar lock icon se Microphone Allow karein.');
      } else if (name === 'NotFoundError') {
        setMicError('PC mein koi microphone device nahi mila. Headset ya mic connect karein.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setMicError('Microphone kisi aur app (WhatsApp/Zoom/Discord/OBS) ne lock kiya hua hai. Woh app band karke retry karein.');
      } else {
        setMicError(err instanceof Error ? err.message : 'Microphone test failed.');
      }
      stopMicTest();
    }
  };

  useEffect(() => {
    let alive = true;
    void hydratePushPreferencesFromServer().then((loaded) => {
      if (alive) setPrefs(loaded);
    });
    void getPushStatusState().then((st) => {
      if (alive) setPushState(st);
    });
    void loadAudioDevices();
    const onSettingsSync = () => setPrefs(loadRingtoneSettings());
    const onUnlockSync = () => setAudioBlocked(isAudioAutoplayBlocked());
    window.addEventListener(RINGTONE_SETTINGS_EVENT, onSettingsSync);
    window.addEventListener(AUDIO_UNLOCK_EVENT, onUnlockSync);
    return () => {
      alive = false;
      window.removeEventListener(RINGTONE_SETTINGS_EVENT, onSettingsSync);
      window.removeEventListener(AUDIO_UNLOCK_EVENT, onUnlockSync);
      stopPreview();
      stopMicTest();
    };
  }, [loadAudioDevices, stopMicTest]);

  const updatePrefs = async (patch: Partial<RingtoneSettings>) => {
    const next = await syncPushPreferencesToServer(patch);
    setPrefs(next);
  };

  const handleUnlockAudio = async () => {
    const ok = await unlockRingtoneAudio();
    setAudioBlocked(!ok);
    previewRingtone(prefs.messageToneId, 'message', Math.max(0.4, prefs.volume));
    setPushNotice({
      type: ok ? 'ok' : 'err',
      text: ok ? 'Browser audio unlocked & ready!' : 'Browser blocked audio — tap again or check tab mute.',
    });
  };

  const handleEnablePush = async () => {
    setBusyPush(true);
    setPushNotice(null);
    try {
      const next = await enableBackgroundWebPush();
      setPushState(next);
      if (next.error) {
        setPushNotice({ type: 'err', text: next.error });
      } else if (next.subscribed) {
        setPushNotice({ type: 'ok', text: 'Background OS Web Push enabled on this device.' });
      }
    } finally {
      setBusyPush(false);
    }
  };

  const handleDisablePush = async () => {
    setBusyPush(true);
    setPushNotice(null);
    try {
      const next = await disableBackgroundWebPush();
      setPushState(next);
      setPushNotice({ type: 'ok', text: 'Background OS Web Push disabled for this device.' });
    } finally {
      setBusyPush(false);
    }
  };

  const handleTestPush = async () => {
    setBusyPush(true);
    setPushNotice(null);
    try {
      const res = await sendTestPushNotification();
      setPushNotice({
        type: res.sent > 0 ? 'ok' : 'err',
        text: res.message || (res.sent > 0 ? 'Test Web Push delivered.' : 'No active push subscription.'),
      });
    } catch (err) {
      setPushNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to send test Web Push.',
      });
    } finally {
      setBusyPush(false);
    }
  };

  const CATEGORIES: Array<{ key: NotificationCategoryKey; label: string; desc: string }> = [
    { key: 'calls', label: '1-on-1 Voice & Video Calls', desc: 'Ringtone & background incoming call push' },
    { key: 'messages', label: 'AH Chat & Group Messages', desc: 'Direct chats, mentions & group replies' },
    { key: 'trades', label: 'Trades, Signals & Price Alerts', desc: 'TP/SL hits, executions & alerts' },
    { key: 'admin', label: 'Admin Announcements', desc: 'Official broadcasts & terminal updates' },
  ];

  return (
    <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Phone className="w-4 h-4 text-[#D4AF37]" />
          <div>
            <h2 className="font-display text-sm font-semibold text-[#F5D76E]">
              Custom Ringtones, Sound &amp; Background Web Push
            </h2>
            <p className="text-xs text-[#A6A6A6]">
              Choose call &amp; message tones, adjust alert volume, and subscribe for background OS notifications
            </p>
          </div>
        </div>
        <span
          className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${
            pushState.subscribed
              ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
              : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
          }`}
        >
          {pushState.subscribed ? 'BACKGROUND PUSH: ON' : 'BACKGROUND PUSH: OFF'}
        </span>
      </div>

      {/* Permission Status + Unlock Audio */}
      <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border font-bold ${
              !audioBlocked
                ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
            }`}
          >
            AUDIO: {!audioBlocked ? 'UNLOCKED' : 'BLOCKED'}
          </span>
          <span
            className={`px-2 py-0.5 rounded border font-bold ${
              pushState.permission === 'granted'
                ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                : pushState.permission === 'denied'
                ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                : 'border-[#D4AF37]/50 bg-[#D4AF37]/10 text-[#F5D76E]'
            }`}
          >
            NOTIFICATIONS: {String(pushState.permission).toUpperCase()}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleUnlockAudio()}
          className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-bold cursor-pointer"
        >
          Unlock &amp; Test Speaker
        </button>
      </div>

      {/* Microphone & Speaker Device Selection + Live Mic Test */}
      <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[11px] font-mono font-bold text-[#F5D76E]">MICROPHONE INPUT</label>
            <select
              value={prefs.preferredMicDeviceId || ''}
              onChange={(e) => void updatePrefs({ preferredMicDeviceId: e.target.value })}
              className="w-full h-9 px-2.5 rounded border border-[#302719] bg-[#0D0D0D] text-xs text-[#F5F5F5]"
            >
              <option value="">System Default Microphone</option>
              {micDevices.map((d, idx) => (
                <option key={d.deviceId || `mic-${idx}`} value={d.deviceId}>
                  {d.label || `Microphone ${idx + 1}`}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-mono font-bold text-[#F5D76E]">SPEAKER OUTPUT</label>
            <select
              value={prefs.preferredSpeakerDeviceId || ''}
              onChange={(e) => void updatePrefs({ preferredSpeakerDeviceId: e.target.value })}
              className="w-full h-9 px-2.5 rounded border border-[#302719] bg-[#0D0D0D] text-xs text-[#F5F5F5]"
            >
              <option value="">System Default Speaker</option>
              {speakerDevices.map((d, idx) => (
                <option key={d.deviceId || `spk-${idx}`} value={d.deviceId}>
                  {d.label || `Speaker ${idx + 1}`}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void startMicTest()}
            className={`h-8 px-3 rounded border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              testingMic
                ? 'border-[#FF4D5A] bg-[#FF4D5A]/15 text-[#FF4D5A]'
                : 'border-[#D4AF37]/60 bg-[#1A1710] text-[#F5D76E] hover:bg-[#D4AF37] hover:text-[#050505]'
            }`}
          >
            {testingMic ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            <span>{testingMic ? 'Stop Mic Test' : 'Test Microphone'}</span>
          </button>
          <div className="flex-1 min-w-[140px] space-y-1">
            <div className="h-2 rounded-full bg-[#191919] border border-[#302719] overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[#00D68F] via-[#F5D76E] to-[#D4AF37] transition-all duration-75"
                style={{ width: `${micLevel}%` }}
              />
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6]">
              {testingMic
                ? `Active: ${activeMicLabel || 'Default Mic'} — live level ${micLevel}%`
                : 'Tap Test Microphone to verify input level'}
            </div>
            {testingMic && micHardwareMuted && (
              <div className="text-[10px] font-mono text-[#F5D76E]">
                Mic Windows/Headset par muted hai ya koi signal nahi aa raha — PC Sound Settings mein input volume check karein.
              </div>
            )}
          </div>
        </div>
        {micError && (
          <div className="p-2 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[11px] text-[#FF4D5A]">
            {micError}
          </div>
        )}
      </div>

      {/* Volume + Mute Bar */}
      <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void updatePrefs({ muted: !prefs.muted })}
          className={`h-8 px-3 rounded border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
            prefs.muted
              ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]'
              : 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]'
          }`}
        >
          {prefs.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          <span>{prefs.muted ? 'Master Sound OFF' : 'Master Sound ON'}</span>
        </button>

        <div className="flex-1 min-w-[160px] flex items-center gap-2">
          <span className="text-[11px] font-mono text-[#A6A6A6]">Volume</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={prefs.volume}
            onChange={(e) => void updatePrefs({ volume: Number(e.target.value) })}
            aria-label="Notification sound volume"
            className="flex-1 accent-[#D4AF37] cursor-pointer"
          />
          <span className="text-[11px] font-mono text-[#F5D76E] w-9 text-right">
            {Math.round(prefs.volume * 100)}%
          </span>
        </div>
      </div>

      {/* Call Ringtone & Message Chime Selectors */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] space-y-2">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">INCOMING CALL RINGTONE</div>
          <div className="space-y-1.5">
            {RINGTONE_CATALOG.map((tone) => {
              const selected = prefs.callRingtoneId === tone.id;
              const isPrev = previewingId === `call:${tone.id}`;
              return (
                <div
                  key={`call-${tone.id}`}
                  className={`px-2.5 py-2 rounded border flex items-center justify-between gap-2 ${
                    selected ? 'border-[#D4AF37] bg-[#1A1710]' : 'border-[#302719] bg-[#0D0D0D]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void updatePrefs({ callRingtoneId: tone.id })}
                    className="flex-1 text-left cursor-pointer min-w-0"
                  >
                    <div className={`text-xs font-semibold truncate ${selected ? 'text-[#F5D76E]' : 'text-[#F5F5F5]'}`}>
                      {tone.name}
                    </div>
                    <div className="text-[10px] text-[#A6A6A6] truncate">{tone.subtitle}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (isPrev) {
                        stopPreview();
                        setPreviewingId(null);
                      } else {
                        setPreviewingId(`call:${tone.id}`);
                        previewRingtone(tone.id as RingtoneId, 'call', prefs.volume);
                        window.setTimeout(() => setPreviewingId((p) => (p === `call:${tone.id}` ? null : p)), 1800);
                      }
                    }}
                    className="h-7 px-2 rounded border border-[#D4AF37]/40 text-[10px] font-mono text-[#F5D76E] hover:bg-[#D4AF37] hover:text-[#050505] inline-flex items-center gap-1 cursor-pointer shrink-0"
                    title="Preview ringtone"
                  >
                    {isPrev ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    <span>{isPrev ? 'Stop' : 'Play'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] space-y-2">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">MESSAGE &amp; ALERT TONE</div>
          <div className="space-y-1.5">
            {RINGTONE_CATALOG.map((tone) => {
              const selected = prefs.messageToneId === tone.id;
              const isPrev = previewingId === `msg:${tone.id}`;
              return (
                <div
                  key={`msg-${tone.id}`}
                  className={`px-2.5 py-2 rounded border flex items-center justify-between gap-2 ${
                    selected ? 'border-[#D4AF37] bg-[#1A1710]' : 'border-[#302719] bg-[#0D0D0D]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void updatePrefs({ messageToneId: tone.id })}
                    className="flex-1 text-left cursor-pointer min-w-0"
                  >
                    <div className={`text-xs font-semibold truncate ${selected ? 'text-[#F5D76E]' : 'text-[#F5F5F5]'}`}>
                      {tone.name}
                    </div>
                    <div className="text-[10px] text-[#A6A6A6] truncate">{tone.subtitle}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewingId(`msg:${tone.id}`);
                      previewRingtone(tone.id as RingtoneId, 'message', prefs.volume);
                      window.setTimeout(() => setPreviewingId((p) => (p === `msg:${tone.id}` ? null : p)), 600);
                    }}
                    className="h-7 px-2 rounded border border-[#D4AF37]/40 text-[10px] font-mono text-[#F5D76E] hover:bg-[#D4AF37] hover:text-[#050505] inline-flex items-center gap-1 cursor-pointer shrink-0"
                    title="Preview alert chime"
                  >
                    <Play className="w-3 h-3" />
                    <span>{isPrev ? 'Playing' : 'Test'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Category Toggles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {CATEGORIES.map((cat) => (
          <label
            key={cat.key}
            className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] flex items-center justify-between gap-2 cursor-pointer"
          >
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#F5F5F5] truncate">{cat.label}</div>
              <div className="text-[10px] text-[#A6A6A6] truncate">{cat.desc}</div>
            </div>
            <input
              type="checkbox"
              checked={prefs.categories[cat.key] !== false}
              onChange={(e) =>
                void updatePrefs({
                  categories: { ...prefs.categories, [cat.key]: e.target.checked },
                })
              }
              className="w-4 h-4 accent-[#D4AF37] shrink-0"
            />
          </label>
        ))}
      </div>

      {/* Background OS Web Push Actions */}
      <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-[#A6A6A6]">
            {pushState.supported
              ? 'Receive push alerts even when AH TRADING is in the background or screen is locked.'
              : 'Web Push is unsupported in this browser.'}
          </div>
          {pushState.supported && (
            <div className="flex flex-wrap items-center gap-2">
              {!pushState.subscribed ? (
                <button
                  type="button"
                  disabled={busyPush}
                  onClick={() => void handleEnablePush()}
                  className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  <span>{busyPush ? 'Subscribing...' : 'Enable Background Push'}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busyPush}
                    onClick={() => void handleTestPush()}
                    className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-xs font-semibold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Send Test Push</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyPush}
                    onClick={() => void handleDisablePush()}
                    className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#FF4D5A] text-xs text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer disabled:opacity-50"
                  >
                    Unsubscribe
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {pushNotice && (
          <div
            className={`p-2 rounded border text-[11px] ${
              pushNotice.type === 'ok'
                ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
            }`}
          >
            {pushNotice.text}
          </div>
        )}
      </div>
    </div>
  );
}

export function NotificationsView({
  notifications,
  officialProfile,
  clockFormat12h,
  nativeNotificationsEnabled,
  notificationPermission,
  onEnableNativeNotifications,
  onToggleNativeNotifications,
  onTestNativeNotification,
  onMarkAllRead,
  onClearAll,
  onOpenNotification,
}: {
  notifications: TerminalNotification[];
  officialProfile?: OfficialAdminProfile | null;
  clockFormat12h: boolean;
  nativeNotificationsEnabled: boolean;
  notificationPermission: NativeNotificationPermission;
  onEnableNativeNotifications: () => void;
  onToggleNativeNotifications: () => void;
  onTestNativeNotification: () => void;
  onMarkAllRead: () => void;
  onClearAll: () => void;
  onOpenNotification?: (notification: TerminalNotification) => void;
}) {
  const iosNeedsInstall = isIOSNonStandalone();
  const [selectedAnnouncement, setSelectedAnnouncement] = useState<TerminalNotification | null>(null);

  return (
    <div className="max-w-3xl space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#D4AF37]" />
          <h1 className="font-display text-lg font-bold text-[#F5D76E]">
            Terminal Notifications ({notifications.length})
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onMarkAllRead}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5 text-[#00D68F]" />
            <span>Mark All Read</span>
          </button>
          <button
            type="button"
            onClick={onClearAll}
            className="h-8 px-3 rounded border border-[#302719] bg-[#050505] hover:text-[#FF4D5A] text-xs text-[#A6A6A6] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Real Mobile & Desktop OS Notification Banner */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-[#D4AF37]" />
              <span className="text-sm font-semibold text-[#F5F5F5]">
                Real Mobile &amp; Desktop System Notifications
              </span>
              {notificationPermission === 'granted' && nativeNotificationsEnabled ? (
                <span className="px-2 py-0.5 rounded bg-[#00D68F]/15 border border-[#00D68F]/40 text-[10px] font-mono font-bold text-[#00D68F]">
                  ACTIVE
                </span>
              ) : notificationPermission === 'denied' ? (
                <span className="px-2 py-0.5 rounded bg-[#FF4D5A]/15 border border-[#FF4D5A]/40 text-[10px] font-mono font-bold text-[#FF4D5A]">
                  BLOCKED
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[10px] font-mono font-bold text-[#F5D76E]">
                  PERMISSION NEEDED
                </span>
              )}
            </div>
            <p className="text-xs text-[#A6A6A6]">
              Har AI message, AI setup/signal, candle close confirmation, TP1/TP2/TP3, Stop Loss, price alert aur TRADERS announcement ki real notification aapke mobile drawer ya PC desktop par show hogi.
            </p>
            {iosNeedsInstall && (
              <p className="text-[11px] text-[#F5D76E]">
                iPhone / iPad users: Share icon &rarr; Add to Home Screen karne ke baad real mobile notifications active hongi.
              </p>
            )}
            {notificationPermission === 'denied' && (
              <p className="text-[11px] text-[#FF4D5A]">
                Browser ne notifications block ki hui hain. Address bar ke lock/site-settings icon se Notifications ko Allow karein.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {notificationPermission !== 'granted' && notificationPermission !== 'unsupported' && (
              <button
                type="button"
                onClick={onEnableNativeNotifications}
                className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BellRing className="w-3.5 h-3.5" />
                <span>Enable Mobile &amp; Desktop Alerts</span>
              </button>
            )}
            {notificationPermission === 'granted' && (
              <>
                <button
                  type="button"
                  onClick={onToggleNativeNotifications}
                  className={`h-8 px-3 rounded border text-xs font-semibold cursor-pointer ${
                    nativeNotificationsEnabled
                      ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                      : 'border-[#302719] bg-[#111111] text-[#A6A6A6]'
                  }`}
                >
                  {nativeNotificationsEnabled ? 'OS Popups: ON' : 'OS Popups: OFF'}
                </button>
                <button
                  type="button"
                  onClick={onTestNativeNotification}
                  className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-xs font-semibold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send Test Alert</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <RingtoneAndPushSettingsCard />

      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg divide-y divide-[#302719]">
        {notifications.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#A6A6A6]">
            No terminal notifications recorded yet. AI messages, TRADERS announcements, live signal updates, TP/SL hits, and price alerts appear here.
          </div>
        ) : (
          notifications.map((n) => {
            const times = formatTimestampDualZone(n.timestamp, clockFormat12h);
            const hasLink = Boolean(n.announcementId || n.deepLinkUrl);
            const isOfficial = Boolean(n.announcementId);
            return (
              <div
                key={n.id}
                onClick={() => {
                  if (n.imageUrl || isOfficial) {
                    setSelectedAnnouncement(n);
                  } else if (hasLink && onOpenNotification) {
                    onOpenNotification(n);
                  }
                }}
                className={`p-4 flex items-start justify-between gap-4 ${
                  hasLink || n.imageUrl
                    ? 'cursor-pointer hover:bg-[#1A1710] transition-colors'
                    : ''
                }`}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  {isOfficial && (
                    <div className="w-9 h-9 rounded-full border border-[#D4AF37]/60 bg-[#1A1710] overflow-hidden flex items-center justify-center shrink-0">
                      {officialProfile?.avatarUrl ? (
                        <img
                          src={officialProfile.avatarUrl}
                          alt={officialProfile.displayName || 'AH Official'}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
                      )}
                    </div>
                  )}
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {!n.read && <span className="w-1.5 h-1.5 rounded-full bg-[#D4AF37]" />}
                      {isOfficial && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-bold">
                          <BadgeCheck className="w-3 h-3" />
                          <span>{officialProfile?.badgeLabel || 'AH-OFFICIAL'}</span>
                        </span>
                      )}
                      {n.category && (
                        <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[10px] font-mono font-semibold text-[#F5D76E]">
                          {n.category}
                        </span>
                      )}
                      <span className="text-sm font-medium text-[#F5F5F5]">{n.title}</span>
                    </div>
                    <p className="text-xs text-[#A6A6A6]">{n.detail}</p>
                    {n.imageUrl && (
                      <div className="pt-1">
                        <img
                          src={n.imageUrl}
                          alt={n.title}
                          className="max-h-32 rounded border border-[#302719] object-cover"
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-0.5">
                      {(n.imageUrl || isOfficial) && (
                        <span className="text-[11px] font-semibold text-[#F5D76E]">
                          View full details
                        </span>
                      )}
                      {hasLink && onOpenNotification && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenNotification(n);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#D4AF37] hover:underline cursor-pointer"
                        >
                          <span>Open announcement in TRADERS</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-right font-mono text-[10px] text-[#A6A6A6] shrink-0">
                  <div>{times.pkt}</div>
                  <div>{times.ist}</div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {selectedAnnouncement && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setSelectedAnnouncement(null)}
        >
          <div
            className="max-w-xl w-full bg-[#0D0D0D] border border-[#D4AF37]/50 rounded-xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {selectedAnnouncement.announcementId && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-bold shrink-0">
                    <BadgeCheck className="w-3 h-3" />
                    <span>{officialProfile?.badgeLabel || 'AH-OFFICIAL'}</span>
                  </span>
                )}
                <span className="text-sm font-semibold text-[#F5D76E] truncate">
                  {selectedAnnouncement.title}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAnnouncement(null)}
                className="p-1 text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
              {selectedAnnouncement.imageUrl && (
                <div className="rounded-lg border border-[#302719] bg-[#050505] overflow-hidden flex justify-center">
                  <img
                    src={selectedAnnouncement.imageUrl}
                    alt={selectedAnnouncement.title}
                    className="max-h-96 w-full object-contain"
                  />
                </div>
              )}
              <p className="text-sm text-[#F5F5F5] whitespace-pre-wrap leading-relaxed">
                {selectedAnnouncement.detail}
              </p>
              <div className="flex items-center justify-between pt-2 border-t border-[#302719]">
                <span className="text-[11px] font-mono text-[#A6A6A6]">
                  {formatTimestampDualZone(selectedAnnouncement.timestamp, clockFormat12h).pkt}
                </span>
                {selectedAnnouncement.announcementId && onOpenNotification && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedAnnouncement;
                      setSelectedAnnouncement(null);
                      onOpenNotification(target);
                    }}
                    className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Open in TRADERS</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function TerminalSettingsView({
  settings,
  onChangeSettings,
  themeMode,
  onChangeThemeMode,
  wsConnected,
  exnessStatus,
  notificationPermission,
  onEnableNativeNotifications,
  onTestNativeNotification,
  session,
  vipMember,
  onLogout,
}: {
  settings: ChartSettingsConfig;
  onChangeSettings: React.Dispatch<React.SetStateAction<ChartSettingsConfig>>;
  themeMode: AppThemeMode;
  onChangeThemeMode: (mode: AppThemeMode) => void;
  wsConnected: boolean;
  exnessStatus: { configured: boolean; message: string };
  notificationPermission: NativeNotificationPermission;
  onEnableNativeNotifications: () => void;
  onTestNativeNotification: () => void;
  session?: { sub: string; role: 'TRADER' | 'ADMIN'; displayName: string };
  vipMember?: VipMember | null;
  onLogout?: (revokeAll?: boolean) => Promise<void>;
}) {
  const offsetMs = getServerClockOffsetMs();
  const [loggingOut, setLoggingOut] = useState(false);
  const { voiceSettings, updateVoiceSettings, voices, speechSupported } = useVoiceSettings();
  const [isTestingVoice, setIsTestingVoice] = useState(false);
  const [voiceTestError, setVoiceTestError] = useState('');

  // App Security / Access PIN state
  const [pinSec, setPinSec] = useState<{
    userPinEnabled: boolean;
    hasCustomPin: boolean;
    rememberMePreferred: boolean;
    globalPinEnabled: boolean;
    effectiveMode: 'GLOBAL' | 'USER' | 'NONE';
    effectivePinRequired: boolean;
    policyVersion: number;
    updatedAt: string;
  } | null>(null);
  const [pinLoading, setPinLoading] = useState(false);
  const [pinMsg, setPinMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [toggleConfirmCurrentPin, setToggleConfirmCurrentPin] = useState('');
  const [toggleNeedsSetupPin, setToggleNeedsSetupPin] = useState(false);
  const [toggleNewPin, setToggleNewPin] = useState('');
  const [toggleConfirmNewPin, setToggleConfirmNewPin] = useState('');
  const [showChangePinForm, setShowChangePinForm] = useState(false);
  const [changeCurrentPin, setChangeCurrentPin] = useState('');
  const [changeNewPin, setChangeNewPin] = useState('');
  const [changeConfirmPin, setChangeConfirmPin] = useState('');

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const loadPinSecurity = () => {
      apiFetch<{ security: NonNullable<typeof pinSec> }>('/api/user/security/pin')
        .then((res) => {
          if (!cancelled && res.security) {
            setPinSec(res.security);
            saveOfflineSecurityEnvelope({
              globalPinLocked: res.security.globalPinEnabled,
              userPinEnabled: res.security.userPinEnabled,
              pinRequired: res.security.effectivePinRequired,
              mode: res.security.effectiveMode,
              policyVersion: res.security.policyVersion,
            });
          }
        })
        .catch(() => {
          // Offline or unreachable: card shows graceful local status
        });
    };
    loadPinSecurity();
    const onPolicyUpdated = () => {
      if (!cancelled) loadPinSecurity();
    };
    window.addEventListener('ah:pin-policy-updated', onPolicyUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('ah:pin-policy-updated', onPolicyUpdated);
    };
  }, [session]);

  const handleToggleRememberMePref = async (nextPref: boolean) => {
    if (!pinSec || pinLoading) return;
    setPinMsg(null);
    setPinLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        security: NonNullable<typeof pinSec>;
      }>('/api/user/security/pin', {
        method: 'POST',
        body: JSON.stringify({
          rememberMePreferred: nextPref,
        }),
      });
      setPinSec(res.security);
      if (!nextPref) {
        clearOfflineRememberMe();
      }
      setPinMsg({
        type: 'ok',
        text: nextPref
          ? 'Remember Me (Auto-Login 30 days) preference enabled for this account.'
          : 'Remember Me disabled. Saved auto-login tokens cleared across devices.',
      });
    } catch (err) {
      setPinMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update Remember Me preference.',
      });
    } finally {
      setPinLoading(false);
    }
  };

  const handleToggleUserPin = async (targetEnabled: boolean) => {
    if (!pinSec || pinLoading) return;
    if (pinSec.globalPinEnabled) {
      setPinMsg({
        type: 'err',
        text: 'Admin Global Access PIN is active and cannot be disabled or overridden.',
      });
      return;
    }
    setPinMsg(null);
    if (!targetEnabled && pinSec.userPinEnabled && !toggleConfirmCurrentPin.trim()) {
      setPinMsg({ type: 'err', text: 'Enter your Current PIN below to turn Access PIN OFF.' });
      return;
    }
    if (targetEnabled && !pinSec.hasCustomPin && !toggleNeedsSetupPin) {
      setToggleNeedsSetupPin(true);
      setPinMsg({ type: 'err', text: 'Create a 4–12 digit Access PIN to enable protection.' });
      return;
    }
    if (targetEnabled && toggleNeedsSetupPin) {
      if (!/^\d{4,12}$/.test(toggleNewPin.trim())) {
        setPinMsg({ type: 'err', text: 'Access PIN must be 4 to 12 numeric digits.' });
        return;
      }
      if (toggleNewPin.trim() !== toggleConfirmNewPin.trim()) {
        setPinMsg({ type: 'err', text: 'New PIN and confirmation do not match.' });
        return;
      }
    }
    setPinLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        security: NonNullable<typeof pinSec>;
        offlinePinVerifier?: OfflinePinVerifier;
      }>('/api/user/security/pin', {
        method: 'POST',
        body: JSON.stringify({
          pinEnabled: targetEnabled,
          ...(toggleConfirmCurrentPin.trim() ? { currentPin: toggleConfirmCurrentPin.trim() } : {}),
          ...(targetEnabled && toggleNeedsSetupPin ? { newPin: toggleNewPin.trim() } : {}),
        }),
      });
      setPinSec(res.security);
      setToggleConfirmCurrentPin('');
      setToggleNeedsSetupPin(false);
      setToggleNewPin('');
      setToggleConfirmNewPin('');
      saveOfflineSecurityEnvelope({
        globalPinLocked: res.security.globalPinEnabled,
        userPinEnabled: res.security.userPinEnabled,
        pinRequired: res.security.effectivePinRequired,
        mode: res.security.effectiveMode,
        policyVersion: res.security.policyVersion,
        ...(res.offlinePinVerifier ? { offlinePinVerifier: res.offlinePinVerifier } : {}),
      });
      setPinMsg({
        type: 'ok',
        text: res.security.userPinEnabled
          ? 'Personal Access PIN enabled.'
          : 'Personal Access PIN disabled. Terminal opens directly when Global PIN is OFF.',
      });
    } catch (err) {
      setPinMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update Access PIN preference.',
      });
    } finally {
      setPinLoading(false);
    }
  };

  const handleChangeUserPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinSec || pinLoading) return;
    if (pinSec.globalPinEnabled) {
      setPinMsg({
        type: 'err',
        text: 'Admin Global Access PIN is active and cannot be replaced by a personal PIN.',
      });
      return;
    }
    setPinMsg(null);
    if (!/^\d{4,12}$/.test(changeNewPin.trim())) {
      setPinMsg({ type: 'err', text: 'New PIN must be 4 to 12 numeric digits.' });
      return;
    }
    if (changeNewPin.trim() !== changeConfirmPin.trim()) {
      setPinMsg({ type: 'err', text: 'New PIN and confirmation do not match.' });
      return;
    }
    if ((pinSec.userPinEnabled || pinSec.hasCustomPin) && !changeCurrentPin.trim()) {
      setPinMsg({ type: 'err', text: 'Current PIN is required to change your Access PIN.' });
      return;
    }
    setPinLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        security: NonNullable<typeof pinSec>;
        offlinePinVerifier?: OfflinePinVerifier;
      }>('/api/user/security/pin', {
        method: 'POST',
        body: JSON.stringify({
          pinEnabled: true,
          ...(changeCurrentPin.trim() ? { currentPin: changeCurrentPin.trim() } : {}),
          newPin: changeNewPin.trim(),
        }),
      });
      setPinSec(res.security);
      setChangeCurrentPin('');
      setChangeNewPin('');
      setChangeConfirmPin('');
      setShowChangePinForm(false);
      saveOfflineSecurityEnvelope({
        globalPinLocked: res.security.globalPinEnabled,
        userPinEnabled: res.security.userPinEnabled,
        pinRequired: res.security.effectivePinRequired,
        mode: res.security.effectiveMode,
        policyVersion: res.security.policyVersion,
        ...(res.offlinePinVerifier ? { offlinePinVerifier: res.offlinePinVerifier } : {}),
      });
      setPinMsg({
        type: 'ok',
        text: 'Access PIN updated securely and synchronized for offline lock.',
      });
    } catch (err) {
      setPinMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to change Access PIN.',
      });
    } finally {
      setPinLoading(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 sm:p-5 flex items-center gap-2.5">
        <Settings className="w-4 h-4 text-[#D4AF37] shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="font-display text-lg font-bold text-[#F5D76E]">Terminal Settings</h1>
            <a
              href="/admin"
              aria-label="Workspace control"
              tabIndex={-1}
              className="inline-flex items-center justify-center w-4 h-4 rounded-full text-[#3A3020] hover:text-[#8F7428] opacity-30 hover:opacity-70 transition-opacity shrink-0 cursor-pointer focus:outline-none"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
            </a>
          </div>
          <p className="text-xs text-[#A6A6A6]">
            Clock synchronization, mobile/desktop OS alerts, audio &amp; microphone preferences, and account security (theme switcher is inside Chart Settings)
          </p>
        </div>
      </div>

      {/* Customer Support: WhatsApp, Email & Hybrid AI + Human Manual Chat */}
      <ChatSupportPanel />

      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg divide-y divide-[#302719]">
        <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <div className="text-sm font-medium text-[#F5F5F5]">12-Hour Clock Format (PKT &amp; IST)</div>
            <div className="text-xs text-[#A6A6A6]">
              Toggle between 12-hour AM/PM and 24-hour institutional time across header &amp; calendar
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.clockFormat12h}
            onChange={() =>
              onChangeSettings((prev) => ({ ...prev, clockFormat12h: !prev.clockFormat12h }))
            }
            className="w-4 h-4 accent-[#D4AF37]"
          />
        </label>

        <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-sm font-medium text-[#F5F5F5]">
              Mobile &amp; Desktop OS Notifications (AI, VIP, Setup, TP &amp; SL)
            </div>
            <div className="text-xs text-[#A6A6A6]">
              Browser Permission: <span className="font-mono text-[#F5D76E] uppercase">{notificationPermission}</span> — shows real Android/mobile tray and PC desktop popups for every AI reply, signal, TP/SL hit, price alert &amp; VIP trade.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {notificationPermission !== 'granted' && notificationPermission !== 'unsupported' ? (
              <button
                type="button"
                onClick={onEnableNativeNotifications}
                className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                Enable OS Notifications
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onTestNativeNotification}
                  className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5D76E] cursor-pointer whitespace-nowrap"
                >
                  Test Alert
                </button>
                <input
                  type="checkbox"
                  checked={settings.nativeNotifications}
                  onChange={() =>
                    onChangeSettings((prev) => ({
                      ...prev,
                      nativeNotifications: !prev.nativeNotifications,
                    }))
                  }
                  className="w-4 h-4 accent-[#D4AF37]"
                />
              </>
            )}
          </div>
        </div>

        <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <div className="text-sm font-medium text-[#F5F5F5]">Price &amp; Signal Alert Sounds</div>
            <div className="text-xs text-[#A6A6A6]">
              Play subtle audio chime when price alerts or signal targets trigger
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.soundAlerts}
            onChange={() =>
              onChangeSettings((prev) => ({ ...prev, soundAlerts: !prev.soundAlerts }))
            }
            className="w-4 h-4 accent-[#D4AF37]"
          />
        </label>

        <div className="p-4 space-y-1.5 text-xs">
          <div className="flex items-center gap-2 font-mono text-[#F5F5F5]">
            <Clock className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Server Time Offset: {offsetMs >= 0 ? `+${offsetMs}ms` : `${offsetMs}ms`}</span>
          </div>
          <div className="text-[#A6A6A6]">
            WebSocket Stream: {wsConnected ? 'Connected (/ws)' : 'Reconnecting...'}
          </div>
          <div className="text-[#A6A6A6]">{exnessStatus.message}</div>
        </div>
      </div>

      <RingtoneAndPushSettingsCard />

      {/* Account, VIP Persistence & Session Security */}
      {session && (
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#D4AF37]" />
              <div>
                <h2 className="font-display text-sm font-semibold text-[#F5D76E]">
                  Account, VIP Membership &amp; Session Security
                </h2>
                <p className="text-xs text-[#A6A6A6]">
                  Persistent trader identity, active VIP tier, and Remember-Me device session management
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[10px] font-mono font-semibold text-[#F5D76E]">
              <Crown className="w-3 h-3" />
              VIP: {(vipMember?.status || 'none').toUpperCase()} · {vipMember?.plan || 'FREE'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
            <div className="p-2.5 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">TRADER ID</div>
              <div className="text-[#F5F5F5] truncate mt-0.5">{session.sub}</div>
            </div>
            <div className="p-2.5 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">DISPLAY NAME / ROLE</div>
              <div className="text-[#F5D76E] truncate mt-0.5">
                {vipMember?.displayName || session.displayName} ({session.role})
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">VIP EXPIRY</div>
              <div className="text-[#F5F5F5] truncate mt-0.5">
                {vipMember?.plan === 'LIFETIME_VIP' && vipMember.status === 'active'
                  ? 'LIFETIME'
                  : vipMember?.expiresAt
                  ? new Date(vipMember.expiresAt).toLocaleDateString()
                  : 'N/A'}
              </div>
            </div>
          </div>

          {onLogout && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={loggingOut}
                onClick={async () => {
                  setLoggingOut(true);
                  try {
                    await onLogout(false);
                  } finally {
                    setLoggingOut(false);
                  }
                }}
                className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs font-semibold text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Lock &amp; Logout Device</span>
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={async () => {
                  setLoggingOut(true);
                  try {
                    await onLogout(true);
                  } finally {
                    setLoggingOut(false);
                  }
                }}
                className="h-8 px-3 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 hover:bg-[#FF4D5A]/20 text-xs font-semibold text-[#FF4D5A] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Logout All Remembered Devices</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* APP SECURITY / ACCESS PIN */}
      {session && (
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#D4AF37]" />
              <div>
                <h2 className="font-display text-sm font-semibold text-[#F5D76E]">
                  APP SECURITY / ACCESS PIN
                </h2>
                <p className="text-xs text-[#A6A6A6]">
                  Control startup Access PIN lock and change your 4–12 digit personal Access PIN
                </p>
              </div>
            </div>
            {pinSec && (
              <span
                className={`px-2.5 py-0.5 rounded border text-[10px] font-mono font-semibold ${
                  pinSec.globalPinEnabled
                    ? 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]'
                    : pinSec.userPinEnabled
                    ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                    : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
                }`}
              >
                {pinSec.globalPinEnabled
                  ? 'GLOBAL ADMIN PIN OVERRIDE ACTIVE'
                  : pinSec.userPinEnabled
                  ? 'PERSONAL PIN: ON'
                  : 'PERSONAL PIN: OFF'}
              </span>
            )}
          </div>

          {pinSec?.globalPinEnabled && (
            <div className="p-2.5 rounded bg-[#1A1710] border border-[#D4AF37]/40 text-xs text-[#F5D76E]">
              Admin Global Access PIN is enabled for all users. Your personal PIN preference remains saved and will resume automatically if the Global PIN is turned off.
            </div>
          )}

          {pinMsg && (
            <div
              role="alert"
              className={`p-2.5 rounded border text-xs ${
                pinMsg.type === 'ok'
                  ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                  : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
              }`}
            >
              {pinMsg.text}
            </div>
          )}

          {pinSec ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded bg-[#050505] border border-[#302719]">
                <div>
                  <div className="text-xs font-semibold text-[#F5F5F5]">Enable Access PIN</div>
                  <div className="text-[11px] text-[#A6A6A6]">
                    {pinSec.globalPinEnabled
                      ? 'Overridden by mandatory Admin Global Access PIN. Your personal setting is preserved.'
                      : pinSec.userPinEnabled
                      ? 'Startup Access PIN is ON. Disabling allows direct entry without deleting account or broker data.'
                      : 'Startup Access PIN is OFF. Enable to lock app startup with your personal PIN.'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={pinLoading || pinSec.globalPinEnabled}
                    onClick={() => void handleToggleUserPin(!pinSec.userPinEnabled)}
                    className={`h-8 px-3 rounded border text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      pinSec.userPinEnabled
                        ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                        : 'border-[#302719] bg-[#141414] text-[#D4AF37] hover:border-[#D4AF37]'
                    }`}
                  >
                    {pinSec.userPinEnabled ? 'Access PIN: ON (Turn OFF)' : 'Access PIN: OFF (Turn ON)'}
                  </button>
                  <button
                    type="button"
                    disabled={pinSec.globalPinEnabled}
                    onClick={() => {
                      setShowChangePinForm((v) => !v);
                      setPinMsg(null);
                    }}
                    className="h-8 px-3 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-xs font-semibold text-[#F5D76E] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    Change Access PIN
                  </button>
                </div>
              </div>

              {!pinSec.globalPinEnabled && pinSec.userPinEnabled && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="current-password"
                    maxLength={12}
                    value={toggleConfirmCurrentPin}
                    onChange={(e) => setToggleConfirmCurrentPin(e.target.value)}
                    placeholder="Current PIN (required to turn OFF)"
                    className="h-8 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5] w-full sm:w-auto sm:min-w-[230px] max-w-full"
                  />
                </div>
              )}

              {!pinSec.globalPinEnabled && !pinSec.userPinEnabled && toggleNeedsSetupPin && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 rounded bg-[#050505] border border-[#302719]">
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    value={toggleNewPin}
                    onChange={(e) => setToggleNewPin(e.target.value)}
                    placeholder="New PIN (4–12 digits)"
                    className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    value={toggleConfirmNewPin}
                    onChange={(e) => setToggleConfirmNewPin(e.target.value)}
                    placeholder="Confirm New PIN"
                    className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                  />
                  <button
                    type="button"
                    disabled={pinLoading}
                    onClick={() => void handleToggleUserPin(true)}
                    className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer"
                  >
                    Save &amp; Enable PIN
                  </button>
                </div>
              )}

              {!pinSec.globalPinEnabled && showChangePinForm && (
                <form
                  onSubmit={handleChangeUserPin}
                  className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-3 rounded bg-[#050505] border border-[#302719]"
                >
                  {(pinSec.userPinEnabled || pinSec.hasCustomPin) && (
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="current-password"
                      maxLength={12}
                      value={changeCurrentPin}
                      onChange={(e) => setChangeCurrentPin(e.target.value)}
                      placeholder="Current PIN"
                      className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                    />
                  )}
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    value={changeNewPin}
                    onChange={(e) => setChangeNewPin(e.target.value)}
                    placeholder="New PIN (4–12 digits)"
                    className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    value={changeConfirmPin}
                    onChange={(e) => setChangeConfirmPin(e.target.value)}
                    placeholder="Confirm New PIN"
                    className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                  />
                  <button
                    type="submit"
                    disabled={pinLoading}
                    className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {pinLoading ? 'Saving...' : 'Update Access PIN'}
                  </button>
                </form>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded bg-[#050505] border border-[#302719]">
                <label className="flex items-center gap-2.5 text-xs text-[#C8C8C8] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={pinLoading}
                    checked={pinSec.rememberMePreferred}
                    onChange={(e) => void handleToggleRememberMePref(e.target.checked)}
                    className="w-4 h-4 rounded accent-[#D4AF37] cursor-pointer disabled:opacity-50"
                  />
                  <span>Remember Me on this device (Auto-Login 30 days)</span>
                </label>
                <span className="text-[10px] font-mono text-[#A6A6A6]">
                  Stored securely with salted server-side hashing
                </span>
              </div>
            </div>
          ) : (
            <div className="text-xs text-[#A6A6A6]">
              Access PIN settings sync automatically when online.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
