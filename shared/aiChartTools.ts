export type AiChartToolCategory =
  | 'LINES'
  | 'ZONES'
  | 'ORDER_BLOCKS'
  | 'GAPS'
  | 'LIQUIDITY'
  | 'STRUCTURE'
  | 'FIB_RANGE'
  | 'TRADE_LEVELS';

export type AiChartToolKey =
  | 'trendline'
  | 'rectangle'
  | 'horizontal'
  | 'support'
  | 'resistance'
  | 'supply'
  | 'demand'
  | 'order_block'
  | 'bull_ob'
  | 'bear_ob'
  | 'fvg'
  | 'bull_fvg'
  | 'bear_fvg'
  | 'ifvg'
  | 'breaker_block'
  | 'mitigation_block'
  | 'liquidity'
  | 'eqh'
  | 'eql'
  | 'bos'
  | 'choch'
  | 'mss'
  | 'fibonacci'
  | 'premium_discount'
  | 'entry'
  | 'sl'
  | 'tp1'
  | 'tp2'
  | 'tp3'
  | 'idm'
  | 'bsl'
  | 'ssl'
  | 'ote'
  | 'pdh_pdl'
  | 'pwh_pwl'
  | 'session';

export type AiLineStyle = 'solid' | 'dashed' | 'dotted';
export type AiLabelDensity = 'COMPACT' | 'STANDARD' | 'DETAILED';
export type AiCleanupRule =
  | 'KEEP_ALL'
  | 'REPLACE_ON_ANALYSIS'
  | 'PRUNE_MITIGATED'
  | 'LIMIT_PER_CATEGORY';

export interface AiToolParameters {
  swingLookback?: number;
  minStrength?: number;
  maxCount?: number;
  extensionBars?: number;
}

export interface AiToolConfig {
  key: AiChartToolKey;
  label: string;
  description: string;
  category: AiChartToolCategory;
  calcEnabled: boolean;
  renderEnabled: boolean;
  color: string;
  fillColor: string;
  borderColor: string;
  textColor: string;
  opacity: number;
  fillOpacity: number;
  lineThickness: 1 | 2 | 3;
  lineStyle: AiLineStyle;
  borderVisible: boolean;
  labelVisible: boolean;
  extendLeft: boolean;
  extendRight: boolean;
  supportsExtend: boolean;
  supportsFill: boolean;
  params: AiToolParameters;
}

export interface RrrSideThemeConfig {
  entryColor: string;
  slColor: string;
  tpColor: string;
  profitZoneColor: string;
  riskZoneColor: string;
  borderColor: string;
  labelColor: string;
  bgOpacity: number;
  riskZoneOpacity: number;
  rewardZoneOpacity: number;
  lineThickness: 1 | 2 | 3;
  lineStyle: AiLineStyle;
  showEntry: boolean;
  showSl: boolean;
  showTp: boolean;
  rrrLabelColor: string;
  pnlProfitColor: string;
  pnlLossColor: string;
  statusProfitColor: string;
  statusLossColor: string;
  badgeBgColor: string;
  badgeBorderColor: string;
}

export interface RrrThemesConfig {
  long: RrrSideThemeConfig;
  short: RrrSideThemeConfig;
}

export interface AiDrawingBehaviorConfig {
  autoTrendlines: boolean;
  autoSupportResistance: boolean;
  autoOrderBlocks: boolean;
  autoFvg: boolean;
  autoLiquidity: boolean;
  autoBosChoch: boolean;
  maxObjectsPerChart: number;
  visibleTimeframes: Record<string, boolean>;
  showHistoricalDrawings: boolean;
  extendObjectsLeft: boolean;
  extendObjectsRight: boolean;
  labelDensity: AiLabelDensity;
  minZoneStrength: number;
  cleanupRule: AiCleanupRule;
}

export type AiToolExecState =
  | 'IDLE'
  | 'DETECTED'
  | 'NOT_FOUND'
  | 'CALC_DISABLED'
  | 'HIDDEN_RENDER'
  | 'TIMEFRAME_FILTERED';

export interface AiToolExecutionStatus {
  key: AiChartToolKey;
  calcEnabled: boolean;
  renderEnabled: boolean;
  lastStatus: AiToolExecState;
  lastUpdatedAt: string | null;
  detectedCount: number;
  renderedCount: number;
  detail: string;
}

export const AI_CHART_TIMEFRAMES = [
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1H',
  '2H',
  '4H',
  '1D',
  '1W',
  '1M',
] as const;

export const AI_TOOL_CATEGORY_LABELS: Record<AiChartToolCategory, string> = {
  LINES: 'Trendlines & Levels',
  ZONES: 'Zones & S/R',
  ORDER_BLOCKS: 'Order & Breaker Blocks',
  GAPS: 'FVG & Imbalances',
  LIQUIDITY: 'Liquidity & Sessions',
  STRUCTURE: 'BOS / CHoCH / MSS',
  FIB_RANGE: 'Fibonacci & Ranges',
  TRADE_LEVELS: 'Entry / SL / TP Levels',
};

function makeTool(
  key: AiChartToolKey,
  label: string,
  description: string,
  category: AiChartToolCategory,
  color: string,
  opts?: Partial<AiToolConfig>
): AiToolConfig {
  return {
    key,
    label,
    description,
    category,
    calcEnabled: true,
    renderEnabled: true,
    color,
    fillColor: opts?.fillColor ?? color,
    borderColor: opts?.borderColor ?? color,
    textColor: opts?.textColor ?? color,
    opacity: opts?.opacity ?? 0.92,
    fillOpacity: opts?.fillOpacity ?? 0.14,
    lineThickness: opts?.lineThickness ?? 2,
    lineStyle: opts?.lineStyle ?? 'solid',
    borderVisible: opts?.borderVisible ?? true,
    labelVisible: opts?.labelVisible ?? true,
    extendLeft: opts?.extendLeft ?? false,
    extendRight: opts?.extendRight ?? true,
    supportsExtend: opts?.supportsExtend ?? true,
    supportsFill: opts?.supportsFill ?? true,
    params: opts?.params ?? { swingLookback: 5, minStrength: 35, maxCount: 4, extensionBars: 14 },
  };
}

export function getDefaultAiChartTools(): Record<AiChartToolKey, AiToolConfig> {
  return {
    trendline: makeTool('trendline', 'Trendlines', 'Auto-detected bullish & bearish trendline rays', 'LINES', '#D4AF37', {
      lineThickness: 2,
      lineStyle: 'solid',
      supportsFill: false,
      fillOpacity: 0,
      params: { swingLookback: 5, minStrength: 40, maxCount: 3, extensionBars: 16 },
    }),
    rectangle: makeTool('rectangle', 'Rectangle Zones', 'AI & institutional price box zones', 'ZONES', '#D4AF37', {
      lineThickness: 1,
      fillOpacity: 0.12,
      params: { minStrength: 30, maxCount: 6, extensionBars: 14 },
    }),
    horizontal: makeTool('horizontal', 'Horizontal Lines', 'Key horizontal reference price levels', 'LINES', '#F5D76E', {
      lineThickness: 1,
      lineStyle: 'dashed',
      supportsFill: false,
      fillOpacity: 0,
      extendLeft: true,
      extendRight: true,
      params: { minStrength: 35, maxCount: 6 },
    }),
    support: makeTool('support', 'Support Zones', 'Major structural support levels & floors', 'ZONES', '#00D68F', {
      lineThickness: 2,
      lineStyle: 'dashed',
      fillOpacity: 0.12,
      extendLeft: true,
      extendRight: true,
      params: { swingLookback: 6, minStrength: 40, maxCount: 3 },
    }),
    resistance: makeTool('resistance', 'Resistance Zones', 'Major structural resistance levels & ceilings', 'ZONES', '#FF4D5A', {
      lineThickness: 2,
      lineStyle: 'dashed',
      fillOpacity: 0.12,
      extendLeft: true,
      extendRight: true,
      params: { swingLookback: 6, minStrength: 40, maxCount: 3 },
    }),
    supply: makeTool('supply', 'Supply Zones', 'Institutional distribution / selling zones', 'ZONES', '#FF4D5A', {
      lineThickness: 1,
      fillOpacity: 0.15,
      params: { minStrength: 45, maxCount: 3, extensionBars: 14 },
    }),
    demand: makeTool('demand', 'Demand Zones', 'Institutional accumulation / buying zones', 'ZONES', '#00D68F', {
      lineThickness: 1,
      fillOpacity: 0.15,
      params: { minStrength: 45, maxCount: 3, extensionBars: 14 },
    }),
    order_block: makeTool('order_block', 'Order Blocks (OB)', 'Master control for institutional Order Blocks', 'ORDER_BLOCKS', '#D4AF37', {
      lineThickness: 1,
      fillOpacity: 0.16,
      params: { swingLookback: 5, minStrength: 40, maxCount: 4, extensionBars: 14 },
    }),
    bull_ob: makeTool('bull_ob', 'Bullish Order Blocks', 'Last bearish candle before bullish displacement', 'ORDER_BLOCKS', '#00D68F', {
      lineThickness: 1,
      fillOpacity: 0.16,
      params: { swingLookback: 5, minStrength: 40, maxCount: 4, extensionBars: 14 },
    }),
    bear_ob: makeTool('bear_ob', 'Bearish Order Blocks', 'Last bullish candle before bearish displacement', 'ORDER_BLOCKS', '#FF4D5A', {
      lineThickness: 1,
      fillOpacity: 0.16,
      params: { swingLookback: 5, minStrength: 40, maxCount: 4, extensionBars: 14 },
    }),
    fvg: makeTool('fvg', 'Fair Value Gaps (FVG)', 'Master control for 3-candle Fair Value Gaps', 'GAPS', '#38BDF8', {
      lineThickness: 1,
      fillOpacity: 0.13,
      params: { minStrength: 35, maxCount: 4, extensionBars: 14 },
    }),
    bull_fvg: makeTool('bull_fvg', 'Bullish FVG', 'Bullish imbalance / Fair Value Gap boxes', 'GAPS', '#22C55E', {
      lineThickness: 1,
      fillOpacity: 0.13,
      params: { minStrength: 35, maxCount: 4, extensionBars: 14 },
    }),
    bear_fvg: makeTool('bear_fvg', 'Bearish FVG', 'Bearish imbalance / Fair Value Gap boxes', 'GAPS', '#EF4444', {
      lineThickness: 1,
      fillOpacity: 0.13,
      params: { minStrength: 35, maxCount: 4, extensionBars: 14 },
    }),
    ifvg: makeTool('ifvg', 'Inverse Fair Value Gaps (IFVG)', 'Reclaimed / inverted Fair Value Gaps', 'GAPS', '#A78BFA', {
      lineThickness: 1,
      lineStyle: 'dotted',
      fillOpacity: 0.12,
      params: { minStrength: 35, maxCount: 2, extensionBars: 14 },
    }),
    breaker_block: makeTool('breaker_block', 'Breaker Blocks', 'Failed order blocks flipped to S/R polarity', 'ORDER_BLOCKS', '#D4AF37', {
      lineThickness: 1,
      fillOpacity: 0.14,
      params: { minStrength: 40, maxCount: 2, extensionBars: 14 },
    }),
    mitigation_block: makeTool('mitigation_block', 'Mitigation Blocks', 'Unmitigated institutional retest blocks', 'ORDER_BLOCKS', '#F5D76E', {
      lineThickness: 1,
      lineStyle: 'dashed',
      fillOpacity: 0.12,
      params: { minStrength: 40, maxCount: 2, extensionBars: 14 },
    }),
    liquidity: makeTool('liquidity', 'Liquidity Zones & Sweeps', 'Stop-hunt liquidity pools and sweep markers', 'LIQUIDITY', '#F5D76E', {
      lineThickness: 1,
      lineStyle: 'dotted',
      fillOpacity: 0.1,
      params: { swingLookback: 5, minStrength: 35, maxCount: 4 },
    }),
    eqh: makeTool('eqh', 'Equal Highs (EQH)', 'Buy-side equal highs liquidity resting level', 'LIQUIDITY', '#FF4D5A', {
      lineThickness: 1,
      lineStyle: 'dotted',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: true,
      params: { minStrength: 35, maxCount: 2 },
    }),
    eql: makeTool('eql', 'Equal Lows (EQL)', 'Sell-side equal lows liquidity resting level', 'LIQUIDITY', '#00D68F', {
      lineThickness: 1,
      lineStyle: 'dotted',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: true,
      params: { minStrength: 35, maxCount: 2 },
    }),
    bos: makeTool('bos', 'BOS Lines', 'Break of Structure trend continuation lines', 'STRUCTURE', '#00D68F', {
      lineThickness: 2,
      lineStyle: 'solid',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: false,
      params: { swingLookback: 5, minStrength: 40, maxCount: 4 },
    }),
    choch: makeTool('choch', 'CHoCH Lines', 'Change of Character reversal structure shifts', 'STRUCTURE', '#FFD700', {
      lineThickness: 2,
      lineStyle: 'dashed',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: false,
      params: { swingLookback: 5, minStrength: 40, maxCount: 4 },
    }),
    mss: makeTool('mss', 'MSS Markings', 'Market Structure Shift high-conviction break', 'STRUCTURE', '#38BDF8', {
      lineThickness: 2,
      lineStyle: 'dashed',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: false,
      params: { swingLookback: 5, minStrength: 45, maxCount: 3 },
    }),
    fibonacci: makeTool('fibonacci', 'Fibonacci Levels', 'Retracement ratios & golden pocket overlay', 'FIB_RANGE', '#D4AF37', {
      lineThickness: 1,
      lineStyle: 'solid',
      fillOpacity: 0.07,
      extendRight: false,
      params: { swingLookback: 8, minStrength: 35, maxCount: 1 },
    }),
    premium_discount: makeTool('premium_discount', 'Premium / Discount Zones', 'Dealing range 50% equilibrium & OTE shading', 'FIB_RANGE', '#D4AF37', {
      lineThickness: 1,
      lineStyle: 'dashed',
      fillOpacity: 0.1,
      extendRight: true,
      params: { swingLookback: 10, minStrength: 30, maxCount: 1 },
    }),
    entry: makeTool('entry', 'Entry Lines', 'AI Trade setup Entry line & anchor label', 'TRADE_LEVELS', '#D4AF37', {
      lineThickness: 2,
      lineStyle: 'solid',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: false,
    }),
    sl: makeTool('sl', 'Stop Loss Lines', 'AI Trade & SL Tool invalidation stop level', 'TRADE_LEVELS', '#FF4D5A', {
      lineThickness: 2,
      lineStyle: 'solid',
      fillOpacity: 0.12,
      extendRight: false,
    }),
    tp1: makeTool('tp1', 'Take Profit 1 (TP1)', 'First partial target line on RRR & TP ladder', 'TRADE_LEVELS', '#00D68F', {
      lineThickness: 1,
      lineStyle: 'dashed',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: false,
    }),
    tp2: makeTool('tp2', 'Take Profit 2 (TP2)', 'Second target line on RRR & TP ladder', 'TRADE_LEVELS', '#00D68F', {
      lineThickness: 1,
      lineStyle: 'dashed',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: false,
    }),
    tp3: makeTool('tp3', 'Take Profit 3 (TP3)', 'Final full take profit target line', 'TRADE_LEVELS', '#00D68F', {
      lineThickness: 2,
      lineStyle: 'solid',
      fillOpacity: 0.14,
      extendRight: false,
    }),
    idm: makeTool('idm', 'Inducement (IDM)', 'Internal liquidity trap before real OB move', 'LIQUIDITY', '#F59E0B', {
      lineThickness: 1,
      lineStyle: 'dotted',
      supportsFill: false,
      fillOpacity: 0,
    }),
    bsl: makeTool('bsl', 'Buy-Side Liquidity (BSL)', 'Stops resting above swing highs', 'LIQUIDITY', '#F5D76E', {
      lineThickness: 1,
      lineStyle: 'dotted',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: true,
    }),
    ssl: makeTool('ssl', 'Sell-Side Liquidity (SSL)', 'Stops resting below swing lows', 'LIQUIDITY', '#A78BFA', {
      lineThickness: 1,
      lineStyle: 'dotted',
      supportsFill: false,
      fillOpacity: 0,
      extendRight: true,
    }),
    ote: makeTool('ote', 'OTE (0.618–0.786)', 'Optimal Trade Entry Fibonacci discount/premium band', 'FIB_RANGE', '#D4AF37', {
      lineThickness: 1,
      fillOpacity: 0.14,
    }),
    pdh_pdl: makeTool('pdh_pdl', 'PDH / PDL Levels', 'Previous Day High & Previous Day Low reference lines', 'LIQUIDITY', '#F5D76E', {
      lineThickness: 1,
      lineStyle: 'dashed',
      supportsFill: false,
      fillOpacity: 0,
      extendLeft: true,
      extendRight: true,
    }),
    pwh_pwl: makeTool('pwh_pwl', 'PWH / PWL Levels', 'Previous Week High & Previous Week Low reference lines', 'LIQUIDITY', '#A78BFA', {
      lineThickness: 1,
      lineStyle: 'dotted',
      supportsFill: false,
      fillOpacity: 0,
      extendLeft: true,
      extendRight: true,
    }),
    session: makeTool('session', 'Session High / Low Boxes', 'Asia, London & New York killzone range boxes', 'LIQUIDITY', '#D4AF37', {
      lineThickness: 1,
      lineStyle: 'dashed',
      fillOpacity: 0.08,
    }),
  };
}

export function getDefaultRrrThemes(): RrrThemesConfig {
  return {
    long: {
      entryColor: '#D4AF37',
      slColor: '#FF4D5A',
      tpColor: '#00D68F',
      profitZoneColor: '#00D68F',
      riskZoneColor: '#FF4D5A',
      borderColor: '#D4AF37',
      labelColor: '#F5D76E',
      bgOpacity: 0.9,
      riskZoneOpacity: 0.16,
      rewardZoneOpacity: 0.15,
      lineThickness: 2,
      lineStyle: 'solid',
      showEntry: true,
      showSl: true,
      showTp: true,
      rrrLabelColor: '#F5D76E',
      pnlProfitColor: '#00D68F',
      pnlLossColor: '#FF4D5A',
      statusProfitColor: '#00D68F',
      statusLossColor: '#FF4D5A',
      badgeBgColor: '#0D0D0D',
      badgeBorderColor: '#D4AF37',
    },
    short: {
      entryColor: '#F5D76E',
      slColor: '#FF4D5A',
      tpColor: '#00D68F',
      profitZoneColor: '#00D68F',
      riskZoneColor: '#FF4D5A',
      borderColor: '#FF4D5A',
      labelColor: '#F5D76E',
      bgOpacity: 0.9,
      riskZoneOpacity: 0.16,
      rewardZoneOpacity: 0.15,
      lineThickness: 2,
      lineStyle: 'solid',
      showEntry: true,
      showSl: true,
      showTp: true,
      rrrLabelColor: '#F5D76E',
      pnlProfitColor: '#00D68F',
      pnlLossColor: '#FF4D5A',
      statusProfitColor: '#00D68F',
      statusLossColor: '#FF4D5A',
      badgeBgColor: '#0D0D0D',
      badgeBorderColor: '#FF4D5A',
    },
  };
}

export function getDefaultAiDrawingBehavior(): AiDrawingBehaviorConfig {
  const tfMap: Record<string, boolean> = {};
  for (const tf of AI_CHART_TIMEFRAMES) tfMap[tf] = true;
  return {
    autoTrendlines: true,
    autoSupportResistance: true,
    autoOrderBlocks: true,
    autoFvg: true,
    autoLiquidity: true,
    autoBosChoch: true,
    maxObjectsPerChart: 40,
    visibleTimeframes: tfMap,
    showHistoricalDrawings: true,
    extendObjectsLeft: false,
    extendObjectsRight: true,
    labelDensity: 'STANDARD',
    minZoneStrength: 35,
    cleanupRule: 'REPLACE_ON_ANALYSIS',
  };
}

export function getDefaultAiToolExecutionStats(
  tools?: Record<AiChartToolKey, AiToolConfig>
): Record<AiChartToolKey, AiToolExecutionStatus> {
  const cfg = tools || getDefaultAiChartTools();
  const out = {} as Record<AiChartToolKey, AiToolExecutionStatus>;
  for (const key of Object.keys(cfg) as AiChartToolKey[]) {
    const t = cfg[key];
    out[key] = {
      key,
      calcEnabled: t.calcEnabled,
      renderEnabled: t.renderEnabled,
      lastStatus: t.calcEnabled ? (t.renderEnabled ? 'IDLE' : 'HIDDEN_RENDER') : 'CALC_DISABLED',
      lastUpdatedAt: null,
      detectedCount: 0,
      renderedCount: 0,
      detail: t.calcEnabled
        ? t.renderEnabled
          ? 'Ready for next AI evaluation'
          : 'Calculating in AI Brain · chart rendering hidden'
        : 'AI calculation disabled by user',
    };
  }
  return out;
}

export const AI_TOOL_KEYS = Object.keys(getDefaultAiChartTools()) as AiChartToolKey[];

/** Maps a tool key to its backwards-compatible SMC style key when one exists */
export const AI_TOOL_TO_SMC_KEY: Partial<Record<AiChartToolKey, string>> = {
  bull_ob: 'bull_ob',
  bear_ob: 'bear_ob',
  bull_fvg: 'bull_fvg',
  bear_fvg: 'bear_fvg',
  ifvg: 'ifvg',
  bos: 'bos',
  choch: 'choch',
  idm: 'idm',
  bsl: 'bsl',
  ssl: 'ssl',
  eqh: 'eqh_eql',
  eql: 'eqh_eql',
  ote: 'ote',
  support: 'sr_zone',
  resistance: 'sr_zone',
  session: 'session',
  pdh_pdl: 'pdh_pdl',
  pwh_pwl: 'pwh_pwl',
};

export function applyBehaviorToToolConfig(
  tools: Record<AiChartToolKey, AiToolConfig>,
  behavior: AiDrawingBehaviorConfig,
  key: AiChartToolKey
): AiToolConfig {
  const t = tools[key];
  let autoFlag = true;
  if (key === 'trendline') autoFlag = behavior.autoTrendlines;
  else if (key === 'support' || key === 'resistance' || key === 'horizontal' || key === 'pdh_pdl' || key === 'pwh_pwl') {
    autoFlag = behavior.autoSupportResistance;
  } else if (key === 'order_block' || key === 'bull_ob' || key === 'bear_ob' || key === 'breaker_block' || key === 'mitigation_block') {
    autoFlag = behavior.autoOrderBlocks && (key === 'order_block' || tools.order_block.calcEnabled);
  } else if (key === 'fvg' || key === 'bull_fvg' || key === 'bear_fvg' || key === 'ifvg') {
    autoFlag = behavior.autoFvg && (key === 'fvg' || tools.fvg.calcEnabled);
  } else if (key === 'liquidity' || key === 'eqh' || key === 'eql' || key === 'bsl' || key === 'ssl' || key === 'idm') {
    autoFlag = behavior.autoLiquidity && (key === 'liquidity' || tools.liquidity.calcEnabled);
  } else if (key === 'bos' || key === 'choch' || key === 'mss') {
    autoFlag = behavior.autoBosChoch;
  }
  return {
    ...t,
    calcEnabled: t.calcEnabled && autoFlag,
  };
}
