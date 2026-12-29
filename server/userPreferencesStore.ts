import fs from 'fs';
import path from 'path';
import type { Express } from 'express';
import { type AuthedRequest, requireSession } from './auth.ts';
import type { TechnicalSnapshot, TradeSignal } from '../src/types/trading.ts';
import {
  AI_CHART_TIMEFRAMES,
  AI_TOOL_KEYS,
  AI_TOOL_TO_SMC_KEY,
  type AiChartToolKey,
  type AiCleanupRule,
  type AiDrawingBehaviorConfig,
  type AiLabelDensity,
  type AiToolConfig,
  type AiToolExecutionStatus,
  type RrrSideThemeConfig,
  type RrrThemesConfig,
  applyBehaviorToToolConfig,
  getDefaultAiChartTools,
  getDefaultAiDrawingBehavior,
  getDefaultAiToolExecutionStats,
  getDefaultRrrThemes,
} from '../shared/aiChartTools.ts';

export interface IndicatorVisualStylePref {
  color: string;
  secondaryColor?: string;
  lineThickness: 1 | 2 | 3;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  opacity: number;
  fillColor?: string;
  fillOpacity?: number;
  labelColor?: string;
  showLabels: boolean;
  visible: boolean;
}

export interface SmcDrawingStylePref {
  color: string;
  fillColor: string;
  borderColor: string;
  lineThickness: 1 | 2 | 3;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  opacity: number;
  fillOpacity: number;
  labelColor: string;
  visible: boolean;
}

export interface CustomAppThemeTokens {
  bgPrimary: string;
  bgSecondary: string;
  bgSidebar: string;
  bgHeader: string;
  bgCard: string;
  bgInput: string;
  borderColor: string;
  accentPrimary: string;
  accentSecondary: string;
  textPrimary: string;
  textSecondary: string;
  headingColor: string;
  buttonPrimaryBg: string;
  buttonPrimaryText: string;
  successColor: string;
  warningColor: string;
  errorColor: string;
}

export interface SavedAppThemeRecord {
  id: string;
  name: string;
  isDark: boolean;
  tokens: CustomAppThemeTokens;
  updatedAt: string;
}

export interface UserVisualPreferences {
  traderId: string;
  appThemeId: string;
  customThemes: SavedAppThemeRecord[];
  indicatorStyles: Record<string, IndicatorVisualStylePref>;
  smcDrawingStyles: Record<string, SmcDrawingStylePref>;
  aiChartTools: Record<AiChartToolKey, AiToolConfig>;
  rrrThemes: RrrThemesConfig;
  aiDrawingBehavior: AiDrawingBehaviorConfig;
  aiToolExecutionStats: Record<AiChartToolKey, AiToolExecutionStatus>;
  aiSyncEnabled: boolean;
  chartTheme: Record<string, string> | null;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'user_preferences.json');
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;

let storeCache: Record<string, UserVisualPreferences> | null = null;

function ensureLoaded(): Record<string, UserVisualPreferences> {
  if (storeCache) return storeCache;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      storeCache = raw && typeof raw === 'object' ? raw : {};
      return storeCache!;
    }
  } catch {
    // start fresh on corrupt file
  }
  storeCache = {};
  return storeCache;
}

function persist(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(ensureLoaded(), null, 2), 'utf8');
  } catch {
    // ignore disk errors in read-only sandbox
  }
}

function cleanHex(v: unknown, fallback: string): string {
  return typeof v === 'string' && HEX_RE.test(v.trim()) ? v.trim().toUpperCase() : fallback;
}

function cleanLineStyle(v: unknown, fallback: 'solid' | 'dashed' | 'dotted' = 'solid'): 'solid' | 'dashed' | 'dotted' {
  if (v === 'solid' || v === 'dashed' || v === 'dotted') return v;
  return fallback;
}

function cleanThickness(v: unknown, fallback: 1 | 2 | 3 = 2): 1 | 2 | 3 {
  const n = Number(v);
  if (n === 1 || n === 2 || n === 3) return n;
  return fallback;
}

function cleanAlpha(v: unknown, fallback = 1, min = 0.02): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(1, Number(n.toFixed(2))));
}

function cleanRrrSideTheme(
  val: Partial<RrrSideThemeConfig> | undefined,
  fallback: RrrSideThemeConfig
): RrrSideThemeConfig {
  if (!val || typeof val !== 'object') return { ...fallback };
  return {
    entryColor: cleanHex(val.entryColor, fallback.entryColor),
    slColor: cleanHex(val.slColor, fallback.slColor),
    tpColor: cleanHex(val.tpColor, fallback.tpColor),
    profitZoneColor: cleanHex(val.profitZoneColor, fallback.profitZoneColor),
    riskZoneColor: cleanHex(val.riskZoneColor, fallback.riskZoneColor),
    borderColor: cleanHex(val.borderColor, fallback.borderColor),
    labelColor: cleanHex(val.labelColor, fallback.labelColor),
    bgOpacity: cleanAlpha(val.bgOpacity, fallback.bgOpacity, 0),
    riskZoneOpacity: cleanAlpha(val.riskZoneOpacity, fallback.riskZoneOpacity, 0),
    rewardZoneOpacity: cleanAlpha(val.rewardZoneOpacity, fallback.rewardZoneOpacity, 0),
    lineThickness: cleanThickness(val.lineThickness, fallback.lineThickness),
    lineStyle: cleanLineStyle(val.lineStyle, fallback.lineStyle),
    showEntry: val.showEntry !== undefined ? Boolean(val.showEntry) : fallback.showEntry,
    showSl: val.showSl !== undefined ? Boolean(val.showSl) : fallback.showSl,
    showTp: val.showTp !== undefined ? Boolean(val.showTp) : fallback.showTp,
    rrrLabelColor: cleanHex(val.rrrLabelColor, fallback.rrrLabelColor),
    pnlProfitColor: cleanHex(val.pnlProfitColor, fallback.pnlProfitColor),
    pnlLossColor: cleanHex(val.pnlLossColor, fallback.pnlLossColor),
    statusProfitColor: cleanHex(val.statusProfitColor, fallback.statusProfitColor),
    statusLossColor: cleanHex(val.statusLossColor, fallback.statusLossColor),
    badgeBgColor: cleanHex(val.badgeBgColor, fallback.badgeBgColor),
    badgeBorderColor: cleanHex(val.badgeBorderColor, fallback.badgeBorderColor),
  };
}

function cleanAiTool(
  val: Partial<AiToolConfig> | undefined,
  base: AiToolConfig
): AiToolConfig {
  if (!val || typeof val !== 'object') return { ...base, params: { ...base.params } };
  const color = cleanHex(val.color, base.color);
  const paramsIn = val.params && typeof val.params === 'object' ? val.params : {};
  const calcEnabled = typeof val.calcEnabled === 'boolean' ? val.calcEnabled : base.calcEnabled;
  const renderEnabled = typeof val.renderEnabled === 'boolean' ? val.renderEnabled : base.renderEnabled;
  return {
    ...base,
    calcEnabled,
    renderEnabled,
    color,
    fillColor: cleanHex(val.fillColor, color),
    borderColor: cleanHex(val.borderColor, color),
    textColor: cleanHex(val.textColor, base.textColor),
    opacity: cleanAlpha(val.opacity, base.opacity, 0.05),
    fillOpacity: cleanAlpha(val.fillOpacity, base.fillOpacity, 0),
    lineThickness: cleanThickness(val.lineThickness, base.lineThickness),
    lineStyle: cleanLineStyle(val.lineStyle, base.lineStyle),
    borderVisible: typeof val.borderVisible === 'boolean' ? val.borderVisible : base.borderVisible,
    labelVisible: typeof val.labelVisible === 'boolean' ? val.labelVisible : base.labelVisible,
    extendLeft: typeof val.extendLeft === 'boolean' ? val.extendLeft : base.extendLeft,
    extendRight: typeof val.extendRight === 'boolean' ? val.extendRight : base.extendRight,
    params: {
      swingLookback:
        typeof paramsIn.swingLookback === 'number' && Number.isFinite(paramsIn.swingLookback)
          ? Math.max(2, Math.min(30, Math.round(paramsIn.swingLookback)))
          : base.params.swingLookback,
      minStrength:
        typeof paramsIn.minStrength === 'number' && Number.isFinite(paramsIn.minStrength)
          ? Math.max(0, Math.min(100, Math.round(paramsIn.minStrength)))
          : base.params.minStrength,
      maxCount:
        typeof paramsIn.maxCount === 'number' && Number.isFinite(paramsIn.maxCount)
          ? Math.max(1, Math.min(20, Math.round(paramsIn.maxCount)))
          : base.params.maxCount,
      extensionBars:
        typeof paramsIn.extensionBars === 'number' && Number.isFinite(paramsIn.extensionBars)
          ? Math.max(2, Math.min(100, Math.round(paramsIn.extensionBars)))
          : base.params.extensionBars,
    },
  };
}

function cleanBehavior(
  val: Partial<AiDrawingBehaviorConfig> | undefined,
  base: AiDrawingBehaviorConfig
): AiDrawingBehaviorConfig {
  if (!val || typeof val !== 'object') {
    return { ...base, visibleTimeframes: { ...base.visibleTimeframes } };
  }
  const density: AiLabelDensity =
    val.labelDensity === 'COMPACT' || val.labelDensity === 'STANDARD' || val.labelDensity === 'DETAILED'
      ? val.labelDensity
      : base.labelDensity;
  const cleanup: AiCleanupRule =
    val.cleanupRule === 'KEEP_ALL' ||
    val.cleanupRule === 'REPLACE_ON_ANALYSIS' ||
    val.cleanupRule === 'PRUNE_MITIGATED' ||
    val.cleanupRule === 'LIMIT_PER_CATEGORY'
      ? val.cleanupRule
      : base.cleanupRule;
  const tfMap: Record<string, boolean> = { ...base.visibleTimeframes };
  if (val.visibleTimeframes && typeof val.visibleTimeframes === 'object') {
    for (const tf of AI_CHART_TIMEFRAMES) {
      if (typeof val.visibleTimeframes[tf] === 'boolean') {
        tfMap[tf] = val.visibleTimeframes[tf];
      }
    }
  }
  return {
    autoTrendlines: typeof val.autoTrendlines === 'boolean' ? val.autoTrendlines : base.autoTrendlines,
    autoSupportResistance:
      typeof val.autoSupportResistance === 'boolean' ? val.autoSupportResistance : base.autoSupportResistance,
    autoOrderBlocks: typeof val.autoOrderBlocks === 'boolean' ? val.autoOrderBlocks : base.autoOrderBlocks,
    autoFvg: typeof val.autoFvg === 'boolean' ? val.autoFvg : base.autoFvg,
    autoLiquidity: typeof val.autoLiquidity === 'boolean' ? val.autoLiquidity : base.autoLiquidity,
    autoBosChoch: typeof val.autoBosChoch === 'boolean' ? val.autoBosChoch : base.autoBosChoch,
    maxObjectsPerChart:
      typeof val.maxObjectsPerChart === 'number' && Number.isFinite(val.maxObjectsPerChart)
        ? Math.max(5, Math.min(120, Math.round(val.maxObjectsPerChart)))
        : base.maxObjectsPerChart,
    visibleTimeframes: tfMap,
    showHistoricalDrawings:
      typeof val.showHistoricalDrawings === 'boolean' ? val.showHistoricalDrawings : base.showHistoricalDrawings,
    extendObjectsLeft: typeof val.extendObjectsLeft === 'boolean' ? val.extendObjectsLeft : base.extendObjectsLeft,
    extendObjectsRight: typeof val.extendObjectsRight === 'boolean' ? val.extendObjectsRight : base.extendObjectsRight,
    labelDensity: density,
    minZoneStrength:
      typeof val.minZoneStrength === 'number' && Number.isFinite(val.minZoneStrength)
        ? Math.max(0, Math.min(100, Math.round(val.minZoneStrength)))
        : base.minZoneStrength,
    cleanupRule: cleanup,
  };
}

export function getDefaultUserPreferences(traderId: string): UserVisualPreferences {
  const aiChartTools = getDefaultAiChartTools();
  const rrrThemes = getDefaultRrrThemes();
  const aiDrawingBehavior = getDefaultAiDrawingBehavior();
  const aiToolExecutionStats = getDefaultAiToolExecutionStats(aiChartTools);
  return {
    traderId,
    appThemeId: 'dark',
    customThemes: [],
    indicatorStyles: {},
    smcDrawingStyles: {
      bull_ob: { color: '#00D68F', fillColor: '#00D68F', borderColor: '#00D68F', lineThickness: 1, lineStyle: 'solid', opacity: 0.9, fillOpacity: 0.16, labelColor: '#00D68F', visible: true },
      bear_ob: { color: '#FF4D5A', fillColor: '#FF4D5A', borderColor: '#FF4D5A', lineThickness: 1, lineStyle: 'solid', opacity: 0.9, fillOpacity: 0.16, labelColor: '#FF4D5A', visible: true },
      bull_fvg: { color: '#22C55E', fillColor: '#22C55E', borderColor: '#22C55E', lineThickness: 1, lineStyle: 'solid', opacity: 0.85, fillOpacity: 0.13, labelColor: '#22C55E', visible: true },
      bear_fvg: { color: '#EF4444', fillColor: '#EF4444', borderColor: '#EF4444', lineThickness: 1, lineStyle: 'solid', opacity: 0.85, fillOpacity: 0.13, labelColor: '#EF4444', visible: true },
      ifvg: { color: '#A78BFA', fillColor: '#A78BFA', borderColor: '#A78BFA', lineThickness: 1, lineStyle: 'dotted', opacity: 0.85, fillOpacity: 0.12, labelColor: '#A78BFA', visible: true },
      bos: { color: '#00D68F', fillColor: '#00D68F', borderColor: '#00D68F', lineThickness: 2, lineStyle: 'dashed', opacity: 0.95, fillOpacity: 0.1, labelColor: '#00D68F', visible: true },
      choch: { color: '#38BDF8', fillColor: '#38BDF8', borderColor: '#38BDF8', lineThickness: 2, lineStyle: 'dashed', opacity: 0.95, fillOpacity: 0.1, labelColor: '#38BDF8', visible: true },
      idm: { color: '#F59E0B', fillColor: '#F59E0B', borderColor: '#F59E0B', lineThickness: 1, lineStyle: 'dotted', opacity: 0.9, fillOpacity: 0.1, labelColor: '#F59E0B', visible: true },
      bsl: { color: '#F5D76E', fillColor: '#F5D76E', borderColor: '#F5D76E', lineThickness: 1, lineStyle: 'dotted', opacity: 0.9, fillOpacity: 0.1, labelColor: '#F5D76E', visible: true },
      ssl: { color: '#A78BFA', fillColor: '#A78BFA', borderColor: '#A78BFA', lineThickness: 1, lineStyle: 'dotted', opacity: 0.9, fillOpacity: 0.1, labelColor: '#A78BFA', visible: true },
      eqh_eql: { color: '#F5D76E', fillColor: '#F5D76E', borderColor: '#F5D76E', lineThickness: 1, lineStyle: 'dotted', opacity: 0.85, fillOpacity: 0.08, labelColor: '#F5D76E', visible: true },
      premium: { color: '#FF4D5A', fillColor: '#FF4D5A', borderColor: '#FF4D5A', lineThickness: 1, lineStyle: 'solid', opacity: 0.5, fillOpacity: 0.06, labelColor: '#FF4D5A', visible: true },
      discount: { color: '#00D68F', fillColor: '#00D68F', borderColor: '#00D68F', lineThickness: 1, lineStyle: 'solid', opacity: 0.5, fillOpacity: 0.06, labelColor: '#00D68F', visible: true },
      ote: { color: '#D4AF37', fillColor: '#D4AF37', borderColor: '#D4AF37', lineThickness: 1, lineStyle: 'solid', opacity: 0.85, fillOpacity: 0.14, labelColor: '#D4AF37', visible: true },
      sr_zone: { color: '#D4AF37', fillColor: '#D4AF37', borderColor: '#D4AF37', lineThickness: 1, lineStyle: 'solid', opacity: 0.8, fillOpacity: 0.12, labelColor: '#F5D76E', visible: true },
      session: { color: '#D4AF37', fillColor: '#D4AF37', borderColor: '#D4AF37', lineThickness: 1, lineStyle: 'dashed', opacity: 0.65, fillOpacity: 0.08, labelColor: '#F5D76E', visible: true },
      pdh_pdl: { color: '#38BDF8', fillColor: '#38BDF8', borderColor: '#38BDF8', lineThickness: 1, lineStyle: 'dashed', opacity: 0.9, fillOpacity: 0.05, labelColor: '#38BDF8', visible: true },
      pwh_pwl: { color: '#A78BFA', fillColor: '#A78BFA', borderColor: '#A78BFA', lineThickness: 1, lineStyle: 'dotted', opacity: 0.9, fillOpacity: 0.05, labelColor: '#A78BFA', visible: true },
    },
    aiChartTools,
    rrrThemes,
    aiDrawingBehavior,
    aiToolExecutionStats,
    aiSyncEnabled: true,
    chartTheme: null,
    updatedAt: new Date().toISOString(),
  };
}

export function hasSavedUserPreferences(traderId: string): boolean {
  const all = ensureLoaded();
  return Boolean(all[traderId]);
}

export function getUserPreferences(traderId: string): UserVisualPreferences {
  const all = ensureLoaded();
  const base = getDefaultUserPreferences(traderId);
  const existing = all[traderId];
  if (!existing) return base;

  const mergedTools = { ...base.aiChartTools };
  if (existing.aiChartTools && typeof existing.aiChartTools === 'object') {
    for (const key of AI_TOOL_KEYS) {
      mergedTools[key] = cleanAiTool(existing.aiChartTools[key], base.aiChartTools[key]);
    }
  }

  const mergedStats = getDefaultAiToolExecutionStats(mergedTools);
  if (existing.aiToolExecutionStats && typeof existing.aiToolExecutionStats === 'object') {
    for (const key of AI_TOOL_KEYS) {
      const prevStat = existing.aiToolExecutionStats[key];
      if (prevStat && typeof prevStat === 'object') {
        mergedStats[key] = {
          ...mergedStats[key],
          ...prevStat,
          key,
          calcEnabled: mergedTools[key].calcEnabled,
          renderEnabled: mergedTools[key].renderEnabled,
        };
      }
    }
  }

  const defaultRrr = getDefaultRrrThemes();
  const rrrThemes: RrrThemesConfig = {
    long: cleanRrrSideTheme(existing.rrrThemes?.long, defaultRrr.long),
    short: cleanRrrSideTheme(existing.rrrThemes?.short, defaultRrr.short),
  };

  return {
    ...base,
    ...existing,
    indicatorStyles: { ...(existing.indicatorStyles || {}) },
    smcDrawingStyles: { ...base.smcDrawingStyles, ...(existing.smcDrawingStyles || {}) },
    aiChartTools: mergedTools,
    rrrThemes,
    aiDrawingBehavior: cleanBehavior(existing.aiDrawingBehavior, base.aiDrawingBehavior),
    aiToolExecutionStats: mergedStats,
    customThemes: Array.isArray(existing.customThemes) ? existing.customThemes.slice(0, 20) : [],
  };
}

export function updateUserPreferences(
  traderId: string,
  patch: Partial<UserVisualPreferences>
): UserVisualPreferences {
  const current = getUserPreferences(traderId);
  const next: UserVisualPreferences = {
    ...current,
    updatedAt: new Date().toISOString(),
  };

  if (typeof patch.appThemeId === 'string' && patch.appThemeId.trim()) {
    next.appThemeId = patch.appThemeId.trim().slice(0, 64);
  }
  if (typeof patch.aiSyncEnabled === 'boolean') {
    next.aiSyncEnabled = patch.aiSyncEnabled;
  }
  if (patch.chartTheme && typeof patch.chartTheme === 'object') {
    const cleanChart: Record<string, string> = {};
    for (const [k, v] of Object.entries(patch.chartTheme)) {
      if (typeof v === 'string' && (HEX_RE.test(v.trim()) || k === 'id' || k === 'name')) {
        cleanChart[k] = v.trim().slice(0, 64);
      }
    }
    next.chartTheme = cleanChart;
  }
  if (patch.indicatorStyles && typeof patch.indicatorStyles === 'object') {
    const merged = { ...current.indicatorStyles };
    for (const [key, val] of Object.entries(patch.indicatorStyles).slice(0, 120)) {
      if (!val || typeof val !== 'object') continue;
      const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (!safeKey) continue;
      merged[safeKey] = {
        color: cleanHex(val.color, '#D4AF37'),
        secondaryColor: val.secondaryColor ? cleanHex(val.secondaryColor, '#F5D76E') : undefined,
        lineThickness: cleanThickness(val.lineThickness),
        lineStyle: cleanLineStyle(val.lineStyle),
        opacity: cleanAlpha(val.opacity, 1),
        fillColor: val.fillColor ? cleanHex(val.fillColor, '#D4AF37') : undefined,
        fillOpacity: val.fillOpacity !== undefined ? cleanAlpha(val.fillOpacity, 0.14) : undefined,
        labelColor: val.labelColor ? cleanHex(val.labelColor, '#F5D76E') : undefined,
        showLabels: val.showLabels !== false,
        visible: val.visible !== false,
      };
    }
    next.indicatorStyles = merged;
  }

  // Merge smcDrawingStyles AND propagate to matching aiChartTools keys
  const nextTools = { ...current.aiChartTools };
  const nextSmc = { ...current.smcDrawingStyles };

  if (patch.smcDrawingStyles && typeof patch.smcDrawingStyles === 'object') {
    for (const [key, val] of Object.entries(patch.smcDrawingStyles).slice(0, 40)) {
      if (!val || typeof val !== 'object') continue;
      const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      if (!safeKey) continue;
      const baseColor = cleanHex(val.color, '#D4AF37');
      nextSmc[safeKey] = {
        color: baseColor,
        fillColor: cleanHex(val.fillColor, baseColor),
        borderColor: cleanHex(val.borderColor, baseColor),
        lineThickness: cleanThickness(val.lineThickness),
        lineStyle: cleanLineStyle(val.lineStyle),
        opacity: cleanAlpha(val.opacity, 0.9),
        fillOpacity: cleanAlpha(val.fillOpacity, 0.14),
        labelColor: cleanHex(val.labelColor, baseColor),
        visible: val.visible !== false,
      };
      // Sync back to aiChartTools if this smcKey matches
      for (const toolKey of AI_TOOL_KEYS) {
        if (AI_TOOL_TO_SMC_KEY[toolKey] === safeKey) {
          nextTools[toolKey] = {
            ...nextTools[toolKey],
            color: baseColor,
            fillColor: nextSmc[safeKey].fillColor,
            borderColor: nextSmc[safeKey].borderColor,
            textColor: nextSmc[safeKey].labelColor,
            lineThickness: nextSmc[safeKey].lineThickness,
            lineStyle: nextSmc[safeKey].lineStyle,
            opacity: nextSmc[safeKey].opacity,
            fillOpacity: nextSmc[safeKey].fillOpacity,
            renderEnabled: nextSmc[safeKey].visible,
          };
        }
      }
    }
  }

  if (patch.aiChartTools && typeof patch.aiChartTools === 'object') {
    for (const toolKey of AI_TOOL_KEYS) {
      const incoming = (patch.aiChartTools as Record<string, Partial<AiToolConfig>>)[toolKey];
      if (!incoming) continue;
      const cleaned = cleanAiTool(incoming, nextTools[toolKey]);
      nextTools[toolKey] = cleaned;
      const smcKey = AI_TOOL_TO_SMC_KEY[toolKey];
      if (smcKey) {
        nextSmc[smcKey] = {
          color: cleaned.color,
          fillColor: cleaned.fillColor,
          borderColor: cleaned.borderColor,
          lineThickness: cleaned.lineThickness,
          lineStyle: cleaned.lineStyle,
          opacity: cleaned.opacity,
          fillOpacity: cleaned.fillOpacity,
          labelColor: cleaned.textColor,
          visible: cleaned.renderEnabled,
        };
      }
      // Keep stats flags synchronized immediately
      if (next.aiToolExecutionStats[toolKey]) {
        next.aiToolExecutionStats[toolKey] = {
          ...next.aiToolExecutionStats[toolKey],
          calcEnabled: cleaned.calcEnabled,
          renderEnabled: cleaned.renderEnabled,
          lastStatus: !cleaned.calcEnabled
            ? 'CALC_DISABLED'
            : !cleaned.renderEnabled
            ? 'HIDDEN_RENDER'
            : next.aiToolExecutionStats[toolKey].lastStatus === 'CALC_DISABLED' ||
              next.aiToolExecutionStats[toolKey].lastStatus === 'HIDDEN_RENDER'
            ? 'IDLE'
            : next.aiToolExecutionStats[toolKey].lastStatus,
        };
      }
    }
  }

  next.aiChartTools = nextTools;
  next.smcDrawingStyles = nextSmc;

  // Independent LONG vs SHORT RRR updates (patching one NEVER mutates the other)
  if (patch.rrrThemes && typeof patch.rrrThemes === 'object') {
    next.rrrThemes = {
      long: patch.rrrThemes.long
        ? cleanRrrSideTheme(patch.rrrThemes.long, current.rrrThemes.long)
        : current.rrrThemes.long,
      short: patch.rrrThemes.short
        ? cleanRrrSideTheme(patch.rrrThemes.short, current.rrrThemes.short)
        : current.rrrThemes.short,
    };
  }

  if (patch.aiDrawingBehavior && typeof patch.aiDrawingBehavior === 'object') {
    next.aiDrawingBehavior = cleanBehavior(patch.aiDrawingBehavior, current.aiDrawingBehavior);
  }

  if (patch.aiToolExecutionStats && typeof patch.aiToolExecutionStats === 'object') {
    const mergedStats = { ...next.aiToolExecutionStats };
    for (const toolKey of AI_TOOL_KEYS) {
      const incoming = (patch.aiToolExecutionStats as Record<string, Partial<AiToolExecutionStatus>>)[toolKey];
      if (!incoming || typeof incoming !== 'object') continue;
      mergedStats[toolKey] = {
        ...mergedStats[toolKey],
        ...incoming,
        key: toolKey,
        calcEnabled: nextTools[toolKey].calcEnabled,
        renderEnabled: nextTools[toolKey].renderEnabled,
      };
    }
    next.aiToolExecutionStats = mergedStats;
  }

  if (Array.isArray(patch.customThemes)) {
    next.customThemes = patch.customThemes.slice(0, 16).map((t) => {
      const tk = (t?.tokens || {}) as Partial<CustomAppThemeTokens>;
      return {
        id: String(t?.id || `custom_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48),
        name: String(t?.name || 'Custom Theme').trim().slice(0, 48),
        isDark: t?.isDark !== false,
        updatedAt: new Date().toISOString(),
        tokens: {
          bgPrimary: cleanHex(tk.bgPrimary, '#050505'),
          bgSecondary: cleanHex(tk.bgSecondary, '#0D0D0D'),
          bgSidebar: cleanHex(tk.bgSidebar, '#0A0A0C'),
          bgHeader: cleanHex(tk.bgHeader, '#0B0B0D'),
          bgCard: cleanHex(tk.bgCard, '#111111'),
          bgInput: cleanHex(tk.bgInput, '#050505'),
          borderColor: cleanHex(tk.borderColor, '#302719'),
          accentPrimary: cleanHex(tk.accentPrimary, '#D4AF37'),
          accentSecondary: cleanHex(tk.accentSecondary, '#F5D76E'),
          textPrimary: cleanHex(tk.textPrimary, '#F5F5F5'),
          textSecondary: cleanHex(tk.textSecondary, '#A6A6A6'),
          headingColor: cleanHex(tk.headingColor, '#F5D76E'),
          buttonPrimaryBg: cleanHex(tk.buttonPrimaryBg, '#D4AF37'),
          buttonPrimaryText: cleanHex(tk.buttonPrimaryText, '#050505'),
          successColor: cleanHex(tk.successColor, '#00D68F'),
          warningColor: cleanHex(tk.warningColor, '#F59E0B'),
          errorColor: cleanHex(tk.errorColor, '#FF4D5A'),
        },
      };
    });
  }

  ensureLoaded()[traderId] = next;
  persist();
  return next;
}

export function recordUserAiToolExecutionStats(
  traderId: string,
  updates: Partial<Record<AiChartToolKey, Partial<AiToolExecutionStatus>>>
): UserVisualPreferences {
  const current = getUserPreferences(traderId);
  const ts = new Date().toISOString();
  const nextStats = { ...current.aiToolExecutionStats };
  for (const key of Object.keys(updates) as AiChartToolKey[]) {
    if (!nextStats[key]) continue;
    const item = updates[key];
    if (!item) continue;
    nextStats[key] = {
      ...nextStats[key],
      ...item,
      key,
      calcEnabled: current.aiChartTools[key].calcEnabled,
      renderEnabled: current.aiChartTools[key].renderEnabled,
      lastUpdatedAt: item.lastUpdatedAt ?? ts,
    };
  }
  const next: UserVisualPreferences = {
    ...current,
    aiToolExecutionStats: nextStats,
    updatedAt: ts,
  };
  ensureLoaded()[traderId] = next;
  persist();
  return next;
}

export function recordSnapshotToolExecution(
  traderId: string,
  snapshot: TechnicalSnapshot | null | undefined,
  signal?: TradeSignal | null
): UserVisualPreferences | null {
  if (!traderId || !snapshot?.structure) return null;
  const prefs = getUserPreferences(traderId);
  const st = snapshot.structure;
  const now = new Date().toISOString();

  const bullObCount = (st.orderBlockBoxes || []).filter((b) => b.type === 'BULLISH').length;
  const bearObCount = (st.orderBlockBoxes || []).filter((b) => b.type === 'BEARISH').length;
  const bullFvgCount = (st.fvgBoxes || []).filter((b) => b.type === 'BULLISH').length;
  const bearFvgCount = (st.fvgBoxes || []).filter((b) => b.type === 'BEARISH').length;
  const bosCount =
    st.structureEvents?.filter((e) => e.type === 'BOS').length ||
    (st.bos && !/none/i.test(st.bos) ? 1 : 0);
  const chochCount =
    st.structureEvents?.filter((e) => e.type === 'CHOCH').length ||
    (st.choch && !/none/i.test(st.choch) ? 1 : 0);
  const mssCount = st.mss && !/none/i.test(st.mss) ? 1 : 0;

  const counts: Partial<Record<AiChartToolKey, number>> = {
    bull_ob: bullObCount,
    bear_ob: bearObCount,
    order_block: st.orderBlockBoxes?.length || st.orderBlocks?.length || 0,
    breaker_block: st.breakerBlockBoxes?.length || st.breakerBlocks?.length || 0,
    mitigation_block: st.mitigationBlockBoxes?.length || st.mitigationBlocks?.length || 0,
    bull_fvg: bullFvgCount,
    bear_fvg: bearFvgCount,
    fvg: st.fvgBoxes?.length || st.fvgZones?.length || 0,
    ifvg: st.ifvgBoxes?.length || st.ifvgZones?.length || 0,
    supply: st.supplyZones?.length || 0,
    demand: st.demandZones?.length || 0,
    support: st.supportLevels?.length || 0,
    resistance: st.resistanceLevels?.length || 0,
    trendline: st.trendlines?.length || 0,
    rectangle:
      (st.supplyZones?.length || 0) +
      (st.demandZones?.length || 0) +
      (st.orderBlockBoxes?.length || 0),
    horizontal: (st.supportLevels?.length || 0) + (st.resistanceLevels?.length || 0),
    bos: bosCount,
    choch: chochCount,
    mss: mssCount,
    liquidity: st.liquidityLevels?.length || 0,
    eqh: st.equalHighs?.length || 0,
    eql: st.equalLows?.length || 0,
    bsl: typeof st.buyLiquidity === 'number' ? 1 : 0,
    ssl: typeof st.sellLiquidity === 'number' ? 1 : 0,
    fibonacci: st.fibSetup ? 1 : 0,
    premium_discount: st.dealingRange ? 1 : 0,
    ote: st.fibSetup || snapshot.smcPlaybook?.oteZone ? 1 : 0,
    idm: snapshot.smcPlaybook?.idmLevel ? 1 : 0,
    pdh_pdl: snapshot.masterStrategies?.pivots ? 1 : 0,
    pwh_pwl: snapshot.masterStrategies?.pivots ? 1 : 0,
    session: snapshot.masterStrategies?.nyKillzone || snapshot.smcPlaybook?.killzoneStatus ? 1 : 0,
  };

  if (signal !== undefined) {
    const hasTrade = Boolean(signal);
    counts.entry = hasTrade ? 1 : 0;
    counts.sl = hasTrade ? 1 : 0;
    counts.tp1 = signal?.tp1 ? 1 : 0;
    counts.tp2 = signal?.tp2 ? 1 : 0;
    counts.tp3 = signal?.tp3 ? 1 : 0;
  }

  const tfVisible = prefs.aiDrawingBehavior.visibleTimeframes?.[snapshot.timeframe] !== false;
  const updates: Partial<Record<AiChartToolKey, Partial<AiToolExecutionStatus>>> = {};
  for (const [k, rawCount] of Object.entries(counts) as [AiChartToolKey, number][]) {
    const eff = applyBehaviorToToolConfig(prefs.aiChartTools, prefs.aiDrawingBehavior, k);
    let lastStatus: AiToolExecutionStatus['lastStatus'] = 'IDLE';
    let detectedCount = rawCount;
    let renderedCount = 0;
    let detail = `${snapshot.symbol} ${snapshot.timeframe}: No active structure`;
    if (!eff.calcEnabled) {
      lastStatus = 'CALC_DISABLED';
      detectedCount = 0;
      detail = `${snapshot.symbol} ${snapshot.timeframe}: AI calculation disabled`;
    } else if (!tfVisible && rawCount > 0) {
      lastStatus = 'TIMEFRAME_FILTERED';
      detail = `${snapshot.symbol} ${snapshot.timeframe}: ${rawCount} detected (hidden on ${snapshot.timeframe})`;
    } else if (rawCount > 0 && !eff.renderEnabled) {
      lastStatus = 'HIDDEN_RENDER';
      detail = `${snapshot.symbol} ${snapshot.timeframe}: ${rawCount} evaluated by AI Brain (chart hidden)`;
    } else if (rawCount > 0) {
      lastStatus = 'DETECTED';
      renderedCount = Math.min(rawCount, eff.params?.maxCount ?? rawCount);
      detail = `${snapshot.symbol} ${snapshot.timeframe}: ${rawCount} detected · ${renderedCount} rendered`;
    }
    updates[k] = {
      lastStatus,
      detectedCount,
      renderedCount,
      detail,
      lastUpdatedAt: now,
    };
  }
  return recordUserAiToolExecutionStats(traderId, updates);
}

export function resetUserVisualScope(
  traderId: string,
  scope: 'all' | 'ai_tools' | 'rrr_long' | 'rrr_short' | 'behavior' | 'tool',
  toolKey?: string
): UserVisualPreferences {
  const freshDefaults = getDefaultUserPreferences(traderId);
  if (scope === 'all') {
    ensureLoaded()[traderId] = freshDefaults;
    persist();
    return freshDefaults;
  }
  const current = getUserPreferences(traderId);
  const next = { ...current, updatedAt: new Date().toISOString() };
  if (scope === 'tool' && toolKey && toolKey in freshDefaults.aiChartTools) {
    const k = toolKey as AiChartToolKey;
    next.aiChartTools = { ...current.aiChartTools, [k]: freshDefaults.aiChartTools[k] };
    const smcKey = AI_TOOL_TO_SMC_KEY[k];
    if (smcKey && freshDefaults.smcDrawingStyles[smcKey]) {
      next.smcDrawingStyles = {
        ...current.smcDrawingStyles,
        [smcKey]: freshDefaults.smcDrawingStyles[smcKey],
      };
    }
  } else if (scope === 'ai_tools') {
    next.aiChartTools = freshDefaults.aiChartTools;
    next.smcDrawingStyles = freshDefaults.smcDrawingStyles;
  } else if (scope === 'rrr_long') {
    next.rrrThemes = { ...current.rrrThemes, long: freshDefaults.rrrThemes.long };
  } else if (scope === 'rrr_short') {
    next.rrrThemes = { ...current.rrrThemes, short: freshDefaults.rrrThemes.short };
  } else if (scope === 'behavior') {
    next.aiDrawingBehavior = freshDefaults.aiDrawingBehavior;
  }
  ensureLoaded()[traderId] = next;
  persist();
  return next;
}

export function registerUserPreferencesRoutes(app: Express): void {
  app.get('/api/user/preferences/visual', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const prefs = getUserPreferences(traderId);
    res.json({ ok: true, preferences: prefs, hasSavedPreferences: hasSavedUserPreferences(traderId) });
  });

  app.patch('/api/user/preferences/visual', requireSession, (req: AuthedRequest, res) => {
    const updated = updateUserPreferences(req.session!.sub, req.body || {});
    res.json({ ok: true, preferences: updated, hasSavedPreferences: true });
  });

  app.post('/api/user/preferences/visual/reset', requireSession, (req: AuthedRequest, res) => {
    const scope = (req.body?.scope || 'all') as
      | 'all'
      | 'ai_tools'
      | 'rrr_long'
      | 'rrr_short'
      | 'behavior'
      | 'tool';
    const toolKey = typeof req.body?.toolKey === 'string' ? req.body.toolKey : undefined;
    const updated = resetUserVisualScope(req.session!.sub, scope, toolKey);
    res.json({ ok: true, preferences: updated });
  });
}
