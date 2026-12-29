import React, { useMemo, useState } from 'react';
import {
  Bell,
  Camera,
  Code2,
  Eye,
  EyeOff,
  Grid3x3,
  History,
  Layers,
  Lock,
  Palette,
  PenTool,
  Radio,
  Redo2,
  RotateCcw,
  Save,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  X,
} from 'lucide-react';
import type {
  ChartDrawing,
  ChartIndicatorsState,
  ChartSettingsConfig,
  IndicatorSettingsConfig,
  PriceAlert,
} from '../types/trading';
import { TOOL_GROUPS, isCursorDrawTool, type DrawTool } from './ChartDrawingToolbar';
import { DEFAULT_INDICATOR_COLORS } from '../lib/indicators';
import PriceAlertsPanel from './PriceAlertsPanel';

type SettingsTab = 'indicators' | 'alerts' | 'drawings' | 'style' | 'chart';

interface MobileChartSettingsSheetProps {
  open: boolean;
  onClose: () => void;
  symbol: string;
  timeframe: string;
  indicators: ChartIndicatorsState;
  onIndicatorsChange: React.Dispatch<React.SetStateAction<ChartIndicatorsState>>;
  indicatorSettings: IndicatorSettingsConfig;
  onIndicatorSettingsChange: React.Dispatch<React.SetStateAction<IndicatorSettingsConfig>>;
  chartSettings: ChartSettingsConfig;
  onChartSettingsChange: React.Dispatch<React.SetStateAction<ChartSettingsConfig>>;
  isBuiltInIndicatorAllowed: (key: string) => boolean;
  lockedBuiltInIndicators: Set<string>;
  disabledBuiltInIndicators: Set<string>;
  hasPremiumUnlock: boolean;
  onOpenCustomScripts: () => void;
  drawTool: DrawTool;
  onSelectDrawTool: (tool: DrawTool) => void;
  hideAllDrawings: boolean;
  onToggleHideAllDrawings: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  selectedDrawing: ChartDrawing | null;
  onOpenDrawingProperties: () => void;
  onOpenDrawingDefaults: () => void;
  onOpenObjectManager: () => void;
  onToggleLockSelectedDrawing: () => void;
  onDeleteSelectedDrawing: () => void;
  drawingsCount: number;
  aiDrawingsCount: number;
  onClearAiDrawings: () => void;
  onClearAllDrawings?: () => void;
  chartDisplayMode: 'candles' | 'line' | 'candles_line';
  onChartDisplayModeChange: (mode: 'candles' | 'line' | 'candles_line') => void;
  priceScaleMode: 'normal' | 'log' | 'percentage';
  onPriceScaleModeChange: (mode: 'normal' | 'log' | 'percentage') => void;
  invertPriceScale: boolean;
  onToggleInvertPriceScale: () => void;
  priceAutoScale: boolean;
  onTogglePriceAutoScale: () => void;
  onGoToRealTime: () => void;
  onResetView: () => void;
  onOpenThemeModal: () => void;
  onOpenLayouts: () => void;
  onToggleReplay: () => void;
  replayActive: boolean;
  onScreenshot: (format: 'png' | 'jpeg') => void;
  onRunAiAnalysis: () => void;
  aiRunning: boolean;
  aiLocked: boolean;
  disabledDrawTools?: Set<string>;
  lockedDrawTools?: Set<string>;
  alerts?: PriceAlert[];
  currentPrice?: number;
  decimals?: number;
  onCreateAlert?: (payload: {
    symbol: string;
    condition: 'ABOVE' | 'BELOW' | 'TOUCH';
    targetPrice: number;
    note?: string;
    soundId?: string;
  }) => Promise<void>;
  onUpdateAlert?: (
    id: string,
    patch: Partial<Pick<PriceAlert, 'targetPrice' | 'condition' | 'enabled' | 'note' | 'soundId' | 'status'>>
  ) => Promise<void>;
  onDeleteAlert?: (id: string) => Promise<void>;
  selectedAlertId?: string | null;
  onSelectAlert?: (id: string | null) => void;
}

const EMA_ROWS = [
  ['ema8', 'EMA 8', 'ema8Period', 'ema8Color'],
  ['ema13', 'EMA 13', 'ema13Period', 'ema13Color'],
  ['ema20', 'EMA 20', 'ema20Period', 'ema20Color'],
  ['ema50', 'EMA 50', 'ema50Period', 'ema50Color'],
  ['ema100', 'EMA 100', 'ema100Period', 'ema100Color'],
  ['ema200', 'EMA 200', 'ema200Period', 'ema200Color'],
  ['ema500', 'EMA 500', 'ema500Period', 'ema500Color'],
] as const;

function clampNum(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

export default function MobileChartSettingsSheet({
  open,
  onClose,
  symbol,
  timeframe,
  indicators,
  onIndicatorsChange,
  indicatorSettings,
  onIndicatorSettingsChange,
  chartSettings,
  onChartSettingsChange,
  isBuiltInIndicatorAllowed,
  lockedBuiltInIndicators,
  disabledBuiltInIndicators,
  hasPremiumUnlock,
  onOpenCustomScripts,
  drawTool,
  onSelectDrawTool,
  hideAllDrawings,
  onToggleHideAllDrawings,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  selectedDrawing,
  onOpenDrawingProperties,
  onOpenDrawingDefaults,
  onOpenObjectManager,
  onToggleLockSelectedDrawing,
  onDeleteSelectedDrawing,
  drawingsCount,
  aiDrawingsCount,
  onClearAiDrawings,
  chartDisplayMode,
  onChartDisplayModeChange,
  priceScaleMode,
  onPriceScaleModeChange,
  invertPriceScale,
  onToggleInvertPriceScale,
  priceAutoScale,
  onTogglePriceAutoScale,
  onGoToRealTime,
  onResetView,
  onOpenThemeModal,
  onOpenLayouts,
  onToggleReplay,
  replayActive,
  onScreenshot,
  onRunAiAnalysis,
  aiRunning,
  aiLocked,
  disabledDrawTools = new Set(),
  lockedDrawTools = new Set(),
  alerts = [],
  currentPrice = 0,
  decimals = 2,
  onCreateAlert,
  onUpdateAlert,
  onDeleteAlert,
  selectedAlertId,
  onSelectAlert,
}: MobileChartSettingsSheetProps) {
  const [tab, setTab] = useState<SettingsTab>('indicators');
  const activeAlertsCount = alerts.filter((a) => a.symbol === symbol && a.enabled !== false && a.status === 'ACTIVE').length;

  const drawingGroups = useMemo(
    () =>
      TOOL_GROUPS.map((g) => ({
        ...g,
        items: g.items.filter((it) => isCursorDrawTool(it.id) || !disabledDrawTools.has(it.id)),
      })).filter((g) => g.items.length > 0),
    [disabledDrawTools]
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end md:items-center md:justify-center"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Chart settings"
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-lg max-h-[86dvh] bg-[#0D0D0D] border-t md:border border-[#302719] rounded-t-3xl md:rounded-2xl flex flex-col overflow-hidden pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <div className="pt-2.5 pb-1 flex justify-center shrink-0 md:hidden">
          <div className="w-10 h-1 rounded-full bg-[#302719]" />
        </div>

        <div className="px-4 pb-2.5 pt-1 md:pt-3 flex items-center justify-between gap-2 border-b border-[#302719] shrink-0">
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold text-[#F5D76E] truncate">
              Chart Settings
            </h2>
            <p className="text-[11px] font-mono text-[#A6A6A6]">
              {symbol} · {timeframe}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close chart settings"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] rounded-full bg-[#151515] text-[#A6A6A6] hover:text-[#F5F5F5] flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 5 Segmented Tabs */}
        <div className="px-4 pt-3 pb-2 shrink-0">
          <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-[#050505] border border-[#302719]">
            {(
              [
                { id: 'indicators', label: 'Ind.' },
                { id: 'alerts', label: activeAlertsCount > 0 ? `Alerts (${activeAlertsCount})` : 'Alerts' },
                { id: 'drawings', label: 'Draw' },
                { id: 'style', label: 'Style' },
                { id: 'chart', label: 'Chart' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`min-h-[36px] rounded-lg text-[10px] sm:text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap px-1 inline-flex items-center justify-center gap-1 ${
                  tab === t.id
                    ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                    : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                }`}
              >
                {t.id === 'alerts' && <Bell className="w-3 h-3 shrink-0" />}
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-4 space-y-4">
          {tab === 'alerts' && (
            <PriceAlertsPanel
              symbol={symbol}
              currentPrice={currentPrice}
              decimals={decimals}
              alerts={alerts}
              onCreateAlert={onCreateAlert || (async () => {})}
              onUpdateAlert={onUpdateAlert || (async () => {})}
              onDeleteAlert={onDeleteAlert || (async () => {})}
              selectedAlertId={selectedAlertId}
              onSelectAlert={onSelectAlert}
            />
          )}

          {tab === 'indicators' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-medium text-[#F5D76E]">Moving Averages (EMA)</span>
                  <span className="text-[10px] font-mono text-[#A6A6A6] tabular-nums">
                    {
                      ([
                        ...EMA_ROWS.map(([k]) => k),
                        'bollinger',
                        'vwap',
                        'supertrend',
                        'rsi',
                        'macd',
                        'atr',
                        'volume',
                      ] as const).filter((k) => indicators[k] && isBuiltInIndicatorAllowed(k)).length
                    }{' '}
                    enabled
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onIndicatorSettingsChange((prev) => ({
                      ...prev,
                      ...DEFAULT_INDICATOR_COLORS,
                    }))
                  }
                  className="min-h-[32px] px-2.5 rounded-lg bg-[#141414] border border-[#302719] text-[11px] text-[#A6A6A6] hover:text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset colors</span>
                </button>
              </div>

              <div className="space-y-2">
                {EMA_ROWS.map(([key, fallbackLabel, periodKey, colorKey]) => {
                  const isDisabled = disabledBuiltInIndicators.has(key);
                  const isLocked = lockedBuiltInIndicators.has(key) && !hasPremiumUnlock;
                  const allowed = !isDisabled && !isLocked;
                  const isEnabled = allowed && indicators[key];
                  const period = indicatorSettings[periodKey];
                  const color =
                    (indicatorSettings[colorKey] as string | undefined) ||
                    DEFAULT_INDICATOR_COLORS[colorKey];

                  return (
                    <div
                      key={key}
                      className={`flex items-center justify-between gap-2 py-2 px-3 rounded-xl bg-[#111111] border border-[#302719]/80 ${
                        !allowed ? 'opacity-60' : ''
                      }`}
                    >
                      <label className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!allowed}
                          checked={isEnabled}
                          onChange={() =>
                            allowed && onIndicatorsChange((prev) => ({ ...prev, [key]: !prev[key] }))
                          }
                          className="w-4 h-4 accent-[#D4AF37] shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[#F5F5F5] truncate">
                            {fallbackLabel.split(' ')[0]} {period}
                          </div>
                          <div
                            className={`text-[10px] font-mono ${
                              isLocked || isDisabled
                                ? 'text-[#D4AF37]'
                                : isEnabled
                                ? 'text-[#00D68F]'
                                : 'text-[#A6A6A6]'
                            }`}
                          >
                            {isLocked ? 'Locked' : isDisabled ? 'Unavailable' : isEnabled ? 'Enabled' : 'Disabled'}
                          </div>
                        </div>
                        {isLocked && <Lock className="w-3 h-3 text-[#D4AF37] shrink-0" />}
                      </label>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          type="color"
                          aria-label={`${fallbackLabel} color`}
                          value={color}
                          onChange={(e) =>
                            onIndicatorSettingsChange((prev) => ({ ...prev, [colorKey]: e.target.value }))
                          }
                          className="w-7 h-7 p-0.5 rounded bg-[#050505] border border-[#302719] cursor-pointer"
                        />
                        <input
                          type="number"
                          min={2}
                          max={1000}
                          aria-label={`${fallbackLabel} period`}
                          value={period}
                          onChange={(e) =>
                            onIndicatorSettingsChange((prev) => ({
                              ...prev,
                              [periodKey]: clampNum(Number(e.target.value), 2, 1000, prev[periodKey]),
                            }))
                          }
                          className="w-16 h-8 px-2 rounded-lg bg-[#050505] border border-[#302719] font-mono text-xs text-[#F5D76E] text-right tabular-nums"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2 pt-2 border-t border-[#302719]">
                <div className="text-xs font-medium text-[#F5D76E]">Oscillators &amp; Overlays</div>
                {(
                  [
                    { key: 'bollinger', label: `Bollinger Bands (${indicatorSettings.bbPeriod}, ${indicatorSettings.bbStdDev})` },
                    { key: 'vwap', label: 'VWAP' },
                    { key: 'supertrend', label: `Supertrend (${indicatorSettings.supertrendPeriod}, ${indicatorSettings.supertrendMult})` },
                    { key: 'rsi', label: `RSI (${indicatorSettings.rsiPeriod})` },
                    { key: 'macd', label: `MACD (${indicatorSettings.macdFast}, ${indicatorSettings.macdSlow}, ${indicatorSettings.macdSignal})` },
                    { key: 'atr', label: `ATR (${indicatorSettings.atrPeriod})` },
                    { key: 'volume', label: `Volume + SMA (${indicatorSettings.volumeSmaPeriod})` },
                  ] as const
                ).map(({ key, label }) => {
                  const allowed = isBuiltInIndicatorAllowed(key);
                  const isLocked = lockedBuiltInIndicators.has(key) && !hasPremiumUnlock;
                  const isEnabled = allowed && indicators[key];
                  return (
                    <label
                      key={key}
                      className={`flex items-center justify-between gap-3 py-2.5 px-3 rounded-xl bg-[#111111] border border-[#302719]/80 min-h-[44px] ${
                        allowed ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 text-xs font-medium text-[#F5F5F5] min-w-0">
                        <input
                          type="checkbox"
                          disabled={!allowed}
                          checked={isEnabled}
                          onChange={() =>
                            allowed && onIndicatorsChange((prev) => ({ ...prev, [key]: !prev[key] }))
                          }
                          className="w-4 h-4 accent-[#D4AF37] shrink-0"
                        />
                        <span className="truncate">{label}</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`text-[10px] font-mono ${
                            isLocked
                              ? 'text-[#D4AF37]'
                              : !allowed
                              ? 'text-[#A6A6A6]'
                              : isEnabled
                              ? 'text-[#00D68F]'
                              : 'text-[#A6A6A6]'
                          }`}
                        >
                          {isLocked ? 'Locked' : !allowed ? 'Unavailable' : isEnabled ? 'Enabled' : 'Disabled'}
                        </span>
                        {isLocked && <Lock className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />}
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-[#302719] flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCustomScripts();
                  }}
                  className="flex-1 min-h-[44px] py-2 px-3 rounded-xl bg-[#1A1710] border border-[#D4AF37]/50 text-xs font-medium text-[#F5D76E] inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <Code2 className="w-4 h-4 shrink-0" />
                  <span>Custom Indicators (Indie v5)</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'drawings' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={onUndo}
                  className="min-h-[40px] px-3 rounded-xl bg-[#141414] border border-[#302719] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={onRedo}
                  className="min-h-[40px] px-3 rounded-xl bg-[#141414] border border-[#302719] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span>Redo</span>
                </button>
                <button
                  type="button"
                  onClick={onToggleHideAllDrawings}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                    hideAllDrawings
                      ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-semibold'
                      : 'bg-[#141414] text-[#F5F5F5] border-[#302719]'
                  }`}
                >
                  {hideAllDrawings ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span>{hideAllDrawings ? 'Show Drawings' : 'Hide Drawings'}</span>
                </button>
              </div>

              {drawingGroups.map((group) => (
                <div key={group.id} className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[#A6A6A6]">{group.title}</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {group.items.map((tool) => {
                      const Icon = tool.icon;
                      const active = drawTool === tool.id;
                      const isLocked =
                        !isCursorDrawTool(tool.id) && lockedDrawTools.has(tool.id) && !hasPremiumUnlock;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          disabled={isLocked}
                          onClick={() => {
                            onSelectDrawTool(tool.id);
                            onClose();
                          }}
                          className={`min-h-[42px] px-2.5 rounded-xl border flex items-center gap-2 text-left text-xs cursor-pointer transition-colors disabled:opacity-50 ${
                            active
                              ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-semibold'
                              : 'bg-[#121212] text-[#F5F5F5] border-[#302719]/80 hover:border-[#D4AF37]/60'
                          }`}
                        >
                          <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#050505]' : 'text-[#D4AF37]'}`} />
                          <span className="truncate flex-1">{tool.label}</span>
                          {isLocked && <Lock className="w-3 h-3 text-[#D4AF37] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'style' && (
            <div className="space-y-3">
              {selectedDrawing ? (
                <div className="rounded-2xl bg-[#111111] border border-[#D4AF37]/40 p-3 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-[#F5D76E]">
                        {selectedDrawing.label || selectedDrawing.type.replace(/_/g, ' ')}
                      </div>
                      <div className="text-[11px] text-[#A6A6A6]">
                        {selectedDrawing.locked ? 'Locked' : 'Editable'} · Color {selectedDrawing.color || '#D4AF37'}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenDrawingProperties();
                      }}
                      className="min-h-[42px] px-3 rounded-xl bg-[#D4AF37] text-[#050505] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>Edit Properties</span>
                    </button>
                    <button
                      type="button"
                      onClick={onToggleLockSelectedDrawing}
                      className="min-h-[42px] px-3 rounded-xl bg-[#1A1710] border border-[#302719] text-xs text-[#F5F5F5] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {selectedDrawing.locked ? (
                        <Unlock className="w-3.5 h-3.5 text-[#D4AF37]" />
                      ) : (
                        <Lock className="w-3.5 h-3.5 text-[#D4AF37]" />
                      )}
                      <span>{selectedDrawing.locked ? 'Unlock' : 'Lock'}</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={onDeleteSelectedDrawing}
                    className="w-full min-h-[40px] px-3 rounded-xl bg-[#1F0B0D] border border-[#FF4D5A]/50 text-xs text-[#FF4D5A] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Selected Drawing</span>
                  </button>
                </div>
              ) : (
                <div className="rounded-2xl bg-[#111111] border border-[#302719] p-4 text-xs text-[#A6A6A6]">
                  Tap a drawing on the chart in cursor mode to edit its color, thickness, line style, background, opacity, coordinates, or lock state.
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenObjectManager();
                }}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#121212] border border-[#302719] text-xs font-medium text-[#F5F5F5] flex items-center justify-between cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#D4AF37]" />
                  <span>Manage All Drawings</span>
                </span>
                <span className="font-mono text-[#A6A6A6] tabular-nums">{drawingsCount}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenDrawingDefaults();
                }}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#121212] border border-[#302719] text-xs font-medium text-[#F5F5F5] flex items-center gap-2 cursor-pointer"
              >
                <PenTool className="w-4 h-4 text-[#D4AF37]" />
                <span>Default Drawing Styles (Color, Width, Fill)</span>
              </button>

              {aiDrawingsCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onClearAiDrawings();
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#1F0B0D] border border-[#FF4D5A]/40 text-xs font-medium text-[#FF4D5A] flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Clear AI Drawings ({aiDrawingsCount})</span>
                </button>
              )}
            </div>
          )}

          {tab === 'chart' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-medium text-[#F5D76E]">Chart Style</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'candles', label: 'Candles' },
                      { id: 'line', label: 'Line' },
                      { id: 'candles_line', label: 'Both' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChartDisplayModeChange(m.id)}
                      className={`min-h-[40px] rounded-xl border text-xs font-medium cursor-pointer ${
                        chartDisplayMode === m.id
                          ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-semibold'
                          : 'bg-[#121212] text-[#F5F5F5] border-[#302719]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-[#F5D76E]">Price &amp; Time Scales</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { label: 'Log', active: priceScaleMode === 'log', onClick: () => onPriceScaleModeChange(priceScaleMode === 'log' ? 'normal' : 'log') },
                      { label: '%', active: priceScaleMode === 'percentage', onClick: () => onPriceScaleModeChange(priceScaleMode === 'percentage' ? 'normal' : 'percentage') },
                      { label: 'Invert', active: invertPriceScale, onClick: onToggleInvertPriceScale },
                      { label: 'Auto', active: priceAutoScale, onClick: onTogglePriceAutoScale },
                    ] as const
                  ).map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      onClick={btn.onClick}
                      className={`min-h-[40px] rounded-xl border text-xs font-medium cursor-pointer ${
                        btn.active
                          ? 'bg-[#D4AF37]/20 text-[#F5D76E] border-[#D4AF37]'
                          : 'bg-[#121212] text-[#A6A6A6] border-[#302719]'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-center justify-between py-2.5 px-3 rounded-xl bg-[#111111] border border-[#302719] min-h-[44px] cursor-pointer">
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-[#F5F5F5]">
                    <Grid3x3 className="w-4 h-4 text-[#D4AF37]" />
                    <span>Show Grid Lines</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={chartSettings.showGrid}
                    onChange={() =>
                      onChartSettingsChange((prev) => ({ ...prev, showGrid: !prev.showGrid }))
                    }
                    className="w-4 h-4 accent-[#D4AF37]"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenThemeModal();
                  }}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#111111] border border-[#302719] text-xs font-medium text-[#F5F5F5] flex items-center gap-2 cursor-pointer"
                >
                  <Palette className="w-4 h-4 text-[#D4AF37]" />
                  <span>Candle Colors &amp; Chart Background</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenLayouts();
                  }}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#111111] border border-[#302719] text-xs font-medium text-[#F5F5F5] flex items-center gap-2 cursor-pointer"
                >
                  <Save className="w-4 h-4 text-[#D4AF37]" />
                  <span>Templates &amp; Save Chart Preferences</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#302719]">
                <button
                  type="button"
                  onClick={() => {
                    onGoToRealTime();
                    onClose();
                  }}
                  className="min-h-[42px] px-3 rounded-xl bg-[#0B1C16] border border-[#00D68F]/50 text-xs font-medium text-[#00D68F] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>Go to Live</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onResetView();
                    onClose();
                  }}
                  className="min-h-[42px] px-3 rounded-xl bg-[#141414] border border-[#302719] text-xs font-medium text-[#F5D76E] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset View</span>
                </button>
                <button
                  type="button"
                  disabled={aiRunning || aiLocked}
                  onClick={() => {
                    onClose();
                    onRunAiAnalysis();
                  }}
                  className="min-h-[42px] px-3 rounded-xl bg-[#D4AF37] text-[#050505] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {aiLocked ? <Lock className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{aiLocked ? 'AI Locked' : aiRunning ? 'Analyzing...' : 'AI Analysis'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onToggleReplay();
                    onClose();
                  }}
                  className={`min-h-[42px] px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                    replayActive
                      ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F5D76E]'
                      : 'bg-[#141414] border-[#302719] text-[#F5F5F5]'
                  }`}
                >
                  <History className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span>{replayActive ? 'Exit Replay' : 'Replay'}</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onScreenshot('png');
                    onClose();
                  }}
                  className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#302719] text-xs text-[#A6A6A6] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Export PNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onScreenshot('jpeg');
                    onClose();
                  }}
                  className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#302719] text-xs text-[#A6A6A6] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  <span>Export JPG</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
