import type { AiRecoveryDiagnostics, TechnicalSnapshot } from '../src/types/trading.ts';
import type { StrictStructuredTradePayload } from './aiProviders.ts';
import { sanitizeAiSecretText, validateStrictStructuredTradeJson } from './aiProviders.ts';

export const REQUIRED_TRADE_STRING_FIELDS = [
  'model',
  'symbol',
  'timeframe',
  'market_structure',
  'liquidity_analysis',
  'ict_analysis',
  'order_flow_analysis',
  'confirmation',
  'reason',
  'invalidation_condition',
] as const;

export const REQUIRED_TRADE_NULLABLE_NUMBER_FIELDS = [
  'entry',
  'stop_loss',
  'take_profit_1',
  'take_profit_2',
  'risk_reward',
] as const;

export type ExtractionMethod = 'RAW_JSON' | 'MARKDOWN_FENCE' | 'BALANCED_EXTRACT' | 'FAILED';

export interface JsonExtractionResult {
  ok: boolean;
  method: ExtractionMethod;
  jsonText: string;
  parsed?: Record<string, unknown>;
  error?: string;
}

/**
 * Generates a concise, unambiguous JSON schema contract for OpenAI-compatible
 * providers (including OpenRouter / openrouter/free) where native responseSchema
 * is not forwarded directly as a structured-output API parameter.
 */
export function buildJsonSchemaSystemDirective(responseSchema?: Record<string, unknown>): string {
  if (!responseSchema || typeof responseSchema !== 'object') {
    return 'IMPORTANT: Return ONLY a single raw JSON object matching the requested schema. No markdown fences or prose outside JSON.';
  }
  const props =
    responseSchema.properties && typeof responseSchema.properties === 'object'
      ? (responseSchema.properties as Record<string, Record<string, unknown>>)
      : null;
  const reqList = Array.isArray(responseSchema.required)
    ? responseSchema.required.filter((k): k is string => typeof k === 'string')
    : [];

  if (!props || reqList.length === 0) {
    return 'IMPORTANT: Return ONLY a single raw JSON object matching the requested schema. No markdown fences or prose outside JSON.';
  }

  const lines = reqList.map((key) => {
    const spec = props[key];
    if (!spec) return `"${key}": required`;
    const rawType = spec.type;
    const typeLabel = Array.isArray(rawType)
      ? rawType.map((t) => String(t).toLowerCase()).join('|')
      : String(rawType || 'any').toLowerCase();
    const nullable = spec.nullable === true && !typeLabel.includes('null') ? '|null' : '';
    const enumPart = Array.isArray(spec.enum) ? ` (${spec.enum.map((v) => JSON.stringify(v)).join(' | ')})` : '';
    const nonEmptyNote = typeLabel === 'string' && !enumPart ? ' (non-empty string)' : '';
    return `"${key}": ${typeLabel}${nullable}${enumPart}${nonEmptyNote}`;
  });

  return [
    'IMPORTANT: Return ONLY a single raw JSON object (no markdown fences, no commentary outside JSON).',
    'ALL of the following keys are MANDATORY with exact snake_case names:',
    `{ ${lines.join(', ')} }`,
    'Always set decision to "BUY" or "SELL" representing the stronger directional bias. If executable price levels cannot be derived safely, set entry, stop_loss, take_profit_1, take_profit_2, risk_reward explicitly to null (never omit them).',
    'If market structure or any feed is uncertain/unavailable, write an explicit "UNKNOWN" or "INSUFFICIENT_DATA" explanation string — NEVER leave required string fields empty or omitted.',
  ].join('\n');
}

function scanFirstBalancedJsonObject(text: string): string | null {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const candidate = text.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return candidate;
          }
        } catch {
          // keep scanning subsequent objects
        }
        start = -1;
      }
    }
  }
  return null;
}

/**
 * Extracts a JSON object from:
 *  1. Normal raw JSON object text.
 *  2. Markdown code fences (```json ... ``` or ``` ... ```).
 *  3. Prose-wrapped JSON via balanced brace scanning.
 */
export function extractJsonObjectFromResponse(rawText: string): JsonExtractionResult {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { ok: false, method: 'FAILED', jsonText: '', error: 'Empty AI response' };
  }

  // 1. Direct raw JSON object
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          ok: true,
          method: 'RAW_JSON',
          jsonText: trimmed,
          parsed: parsed as Record<string, unknown>,
        };
      }
    } catch {
      // fall through to balanced scan / fence check
    }
  }

  // 2. Markdown code fence extraction (supports multiple fenced blocks)
  const fenceRegex = /```(?:json|JSON)?\s*([\s\S]*?)\s*```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const inside = (match[1] || '').trim();
    if (!inside) continue;
    try {
      const parsed = JSON.parse(inside) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          ok: true,
          method: 'MARKDOWN_FENCE',
          jsonText: inside,
          parsed: parsed as Record<string, unknown>,
        };
      }
    } catch {
      const balanced = scanFirstBalancedJsonObject(inside);
      if (balanced) {
        return {
          ok: true,
          method: 'MARKDOWN_FENCE',
          jsonText: balanced,
          parsed: JSON.parse(balanced) as Record<string, unknown>,
        };
      }
    }
  }

  // 3. Balanced JSON object extraction from surrounding text
  const balanced = scanFirstBalancedJsonObject(trimmed);
  if (balanced) {
    try {
      const parsed = JSON.parse(balanced) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          ok: true,
          method: 'BALANCED_EXTRACT',
          jsonText: balanced,
          parsed: parsed as Record<string, unknown>,
        };
      }
    } catch {
      // fall through
    }
  }

  return {
    ok: false,
    method: 'FAILED',
    jsonText: '',
    error: 'No valid JSON object could be extracted from AI response',
  };
}

function getNestedValue(obj: Record<string, unknown>, dottedPath: string): unknown {
  const parts = dottedPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function coerceNonEmptyText(val: unknown): string | null {
  if (typeof val === 'string') {
    const clean = val.replace(/\s+/g, ' ').trim();
    return clean.length > 0 ? clean : null;
  }
  if (Array.isArray(val)) {
    const items = val
      .map((item) => coerceNonEmptyText(item))
      .filter((s): s is string => Boolean(s));
    return items.length > 0 ? items.join(' | ') : null;
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => {
        const s = coerceNonEmptyText(v);
        return s ? `${k}: ${s}` : null;
      })
      .filter((s): s is string => Boolean(s));
    return entries.length > 0 ? entries.join(' | ') : null;
  }
  return null;
}

function coerceFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/,/g, '').replace(/%$/, '').trim();
    if (!cleaned || /^null$/i.test(cleaned) || /^none$/i.test(cleaned) || /^n\/a$/i.test(cleaned)) {
      return null;
    }
    if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
      const n = Number(cleaned);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function normalizeDecisionEnum(val: unknown): 'BUY' | 'SELL' | 'WAIT' | null {
  if (typeof val !== 'string') return null;
  const upper = val.trim().toUpperCase().replace(/\s+/g, ' ');
  if (upper === 'BUY' || upper === 'STRONG BUY' || upper === 'LONG' || upper === 'BUY NOW') return 'BUY';
  if (upper === 'SELL' || upper === 'STRONG SELL' || upper === 'SHORT' || upper === 'SELL NOW') return 'SELL';
  if (upper === 'WAIT' || upper === 'HOLD' || upper === 'NO TRADE' || upper === 'NO_TRADE' || upper === 'NEUTRAL') {
    return 'WAIT';
  }
  return null;
}

/**
 * Schema-aware normalization that preserves every valid canonical field while
 * safely mapping common camelCase or nested aliases (e.g. ictReport.marketStructure).
 * NEVER invents market structure, trade direction, or trade price levels.
 */
export function normalizeTradeJsonObject(
  input: Record<string, unknown>
): { normalized: Record<string, unknown>; normalizedAliases: string[] } {
  const out: Record<string, unknown> = { ...input };
  const normalizedAliases: string[] = [];

  const stringAliases: Record<string, string[]> = {
    model: ['modelId', 'model_id', 'selectedModel'],
    symbol: ['pair', 'asset', 'instrument', 'ticker'],
    timeframe: ['tf', 'time_frame', 'period'],
    market_structure: [
      'marketStructure',
      'marketStructureExplanation',
      'structure_analysis',
      'structure',
      'ictReport.marketStructure',
      'analysis.market_structure',
      'analysis.marketStructure',
      'summary.market_structure',
    ],
    liquidity_analysis: [
      'liquidityAnalysis',
      'liquidityExplanation',
      'liquidity',
      'ictReport.liquidityTarget',
      'analysis.liquidity_analysis',
      'analysis.liquidityAnalysis',
    ],
    ict_analysis: [
      'ictAnalysis',
      'ictSetupExplanation',
      'ict_setup',
      'ict',
      'smc_analysis',
      'smart_money_analysis',
      'analysis.ict_analysis',
    ],
    order_flow_analysis: [
      'orderFlowAnalysis',
      'order_flow',
      'orderFlow',
      'volume_analysis',
      'flow_analysis',
      'heatmapOrderFlow',
      'analysis.order_flow_analysis',
    ],
    confirmation: [
      'entry_confirmation',
      'candle_confirmation',
      'candleConfirmationType',
      'setup_confirmation',
      'confirmationStatus',
      'brainSummary.requiredConfirmation',
      'analysis.confirmation',
    ],
    reason: [
      'rationale',
      'reasoning',
      'explanation',
      'analysis_summary',
      'thesis',
      'reasonForEntry',
      'summary',
    ],
    invalidation_condition: [
      'invalidationCondition',
      'invalidation',
      'tradeInvalidation',
      'void_condition',
      'ictReport.tradeInvalidation',
    ],
  };

  for (const [canonical, aliases] of Object.entries(stringAliases)) {
    const existing = coerceNonEmptyText(out[canonical]);
    if (existing) {
      if (typeof out[canonical] !== 'string' || (out[canonical] as string).trim() !== existing) {
        out[canonical] = existing;
        normalizedAliases.push(`${canonical}(coerced)`);
      }
      continue;
    }
    for (const path of aliases) {
      const candidate = coerceNonEmptyText(getNestedValue(out, path));
      if (candidate) {
        out[canonical] = candidate;
        normalizedAliases.push(`${canonical}<-${path}`);
        break;
      }
    }
  }

  // Decision normalization
  const rawDecision =
    out.decision ??
    out.action ??
    out.signal ??
    out.trade_decision ??
    getNestedValue(out, 'ictReport.finalDecision');
  const normDecision = normalizeDecisionEnum(rawDecision);
  if (normDecision && out.decision !== normDecision) {
    out.decision = normDecision;
    normalizedAliases.push(`decision->${normDecision}`);
  }

  // Confidence normalization (accepts "72", "72%", or confidenceScore)
  const rawConf =
    out.confidence ??
    out.confidenceScore ??
    out.confidence_score ??
    getNestedValue(out, 'brainSummary.confluenceScore');
  if (typeof out.confidence !== 'number' || !Number.isFinite(out.confidence)) {
    const numConf = coerceFiniteNumber(rawConf);
    if (numConf !== null && numConf >= 0 && numConf <= 100) {
      out.confidence = numConf;
      normalizedAliases.push('confidence(coerced)');
    }
  }

  // Nullable numeric trade fields — ONLY coerce explicit numeric strings or null markers
  const numAliases: Record<string, string[]> = {
    entry: ['entry_price', 'entryPrice'],
    stop_loss: ['stopLoss', 'sl'],
    take_profit_1: ['takeProfit1', 'tp1'],
    take_profit_2: ['takeProfit2', 'tp2'],
    take_profit_3: ['takeProfit3', 'tp3'],
    risk_reward: ['riskReward', 'rr', 'risk_reward_ratio'],
  };

  for (const [canonical, aliases] of Object.entries(numAliases)) {
    let val = out[canonical];
    if (val === undefined) {
      for (const alias of aliases) {
        if (alias in out && out[alias] !== undefined) {
          val = out[alias];
          out[canonical] = val;
          normalizedAliases.push(`${canonical}<-${alias}`);
          break;
        }
      }
    }
    if (typeof val === 'string') {
      const s = val.trim();
      if (!s || /^null$/i.test(s) || /^none$/i.test(s) || /^n\/a$/i.test(s)) {
        out[canonical] = null;
        normalizedAliases.push(`${canonical}->null`);
      } else {
        const parsedNum = coerceFiniteNumber(s);
        if (parsedNum !== null) {
          out[canonical] = parsedNum;
          normalizedAliases.push(`${canonical}(numeric)`);
        }
      }
    }
  }

  return { normalized: out, normalizedAliases };
}

export function detectMissingOrInvalidFields(obj: Record<string, unknown>): string[] {
  const missing: string[] = [];

  for (const field of REQUIRED_TRADE_STRING_FIELDS) {
    const v = obj[field];
    if (typeof v !== 'string' || !v.trim()) {
      missing.push(field);
    }
  }

  if (obj.decision !== 'BUY' && obj.decision !== 'SELL' && obj.decision !== 'WAIT') {
    missing.push('decision');
  }

  if (
    typeof obj.confidence !== 'number' ||
    !Number.isFinite(obj.confidence) ||
    obj.confidence < 0 ||
    obj.confidence > 100
  ) {
    missing.push('confidence');
  }

  const isActionable = obj.decision === 'BUY' || obj.decision === 'SELL';
  for (const field of REQUIRED_TRADE_NULLABLE_NUMBER_FIELDS) {
    if (!(field in obj)) {
      missing.push(field);
      continue;
    }
    const v = obj[field];
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) {
      missing.push(field);
    } else if (isActionable && (v === null || (v as number) <= 0)) {
      missing.push(field);
    }
  }

  if ('take_profit_3' in obj && obj.take_profit_3 !== undefined && obj.take_profit_3 !== null) {
    if (typeof obj.take_profit_3 !== 'number' || !Number.isFinite(obj.take_profit_3)) {
      missing.push('take_profit_3');
    }
  }

  return Array.from(new Set(missing));
}

function hasContradictoryStructure(snapshot: TechnicalSnapshot): boolean {
  const st = snapshot.structure;
  if (!st) return false;
  const trend = String(st.trend || '').toUpperCase();
  const isMeaningful = (raw?: string) => {
    const t = String(raw || '').trim().toUpperCase();
    return Boolean(t) && !/^(NONE|N\/A|NA|NO\s+CHOCH|NO\s+MSS|-|—)$/.test(t);
  };
  const activeSignals = [
    isMeaningful(st.choch) ? String(st.choch).toUpperCase() : '',
    isMeaningful(st.mss) ? String(st.mss).toUpperCase() : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (!activeSignals) return false;
  if (trend === 'BULLISH' && /BEARISH/.test(activeSignals)) return true;
  if (trend === 'BEARISH' && /BULLISH/.test(activeSignals)) return true;
  return false;
}

function buildVerifiedMarketStructureText(snapshot?: TechnicalSnapshot): {
  text: string;
  usedSources: string[];
} {
  if (!snapshot || !snapshot.structure || !Number.isFinite(snapshot.price) || snapshot.price <= 0) {
    return {
      text: 'INSUFFICIENT_DATA: Verified market structure and OHLC candle data unavailable.',
      usedSources: [],
    };
  }
  const st = snapshot.structure;
  const trend = String(st.trend || '').trim().toUpperCase();
  const bos = String(st.bos || '').trim();
  const choch = String(st.choch || '').trim();
  const mss = String(st.mss || '').trim();
  const zone = st.dealingRange?.zone || snapshot.ictTelemetry?.dealingRangeZone;

  const hasVerifiedStructure =
    trend === 'BULLISH' || trend === 'BEARISH' || trend === 'RANGING' || Boolean(bos) || Boolean(choch);
  if (!hasVerifiedStructure) {
    return {
      text: 'UNKNOWN: Market structure could not be determined from available verified candle data.',
      usedSources: ['snapshot.price'],
    };
  }

  const usedSources = ['snapshot.structure.trend'];
  if (bos) usedSources.push('snapshot.structure.bos');
  if (choch) usedSources.push('snapshot.structure.choch');
  if (mss) usedSources.push('snapshot.structure.mss');
  if (zone) usedSources.push('snapshot.structure.dealingRange');

  const parts: string[] = [];
  if (hasContradictoryStructure(snapshot)) {
    parts.push(`MIXED/UNCLEAR structure (contradictory trend vs CHoCH/MSS): Trend=${trend}`);
  } else if (trend === 'BULLISH') {
    parts.push('Verified BULLISH market structure');
  } else if (trend === 'BEARISH') {
    parts.push('Verified BEARISH market structure');
  } else {
    parts.push('UNKNOWN/RANGING market structure');
  }

  if (bos && bos !== 'N/A') parts.push(`BOS: ${bos}`);
  if (choch && choch !== 'N/A') parts.push(`CHoCH: ${choch}`);
  if (mss && mss !== 'N/A') parts.push(`MSS: ${mss}`);
  if (zone) parts.push(`Dealing Range: ${zone}`);

  return {
    text: `${parts.join(' | ')} (recovered from verified ICT engine data).`,
    usedSources,
  };
}

function buildVerifiedLiquidityText(snapshot?: TechnicalSnapshot): {
  text: string;
  usedSources: string[];
} {
  if (!snapshot || !snapshot.structure) {
    return {
      text: 'INSUFFICIENT_DATA: Verified liquidity levels unavailable.',
      usedSources: [],
    };
  }
  const levels = (snapshot.structure.liquidityLevels || []).filter(Boolean).slice(0, 3);
  const draw = snapshot.ictTelemetry?.drawOnLiquidity;
  const usedSources: string[] = [];
  const parts: string[] = [];

  if (levels.length > 0) {
    parts.push(`Pools: ${levels.join('; ')}`);
    usedSources.push('snapshot.structure.liquidityLevels');
  }
  if (draw) {
    parts.push(`Draw: ${draw}`);
    usedSources.push('snapshot.ictTelemetry.drawOnLiquidity');
  }
  if (typeof snapshot.structure.buyLiquidity === 'number') {
    parts.push(`BSL: ${snapshot.structure.buyLiquidity}`);
    usedSources.push('snapshot.structure.buyLiquidity');
  }
  if (typeof snapshot.structure.sellLiquidity === 'number') {
    parts.push(`SSL: ${snapshot.structure.sellLiquidity}`);
    usedSources.push('snapshot.structure.sellLiquidity');
  }

  if (parts.length === 0) {
    return {
      text: 'INSUFFICIENT_DATA: No verified BSL/SSL liquidity pools reported in current snapshot.',
      usedSources: [],
    };
  }
  return {
    text: `${parts.join(' | ')} (recovered from verified market snapshot).`,
    usedSources,
  };
}

function buildVerifiedIctText(snapshot?: TechnicalSnapshot): {
  text: string;
  usedSources: string[];
} {
  if (!snapshot || !snapshot.structure) {
    return {
      text: 'INSUFFICIENT_DATA: Verified ICT engine calculations unavailable.',
      usedSources: [],
    };
  }
  const st = snapshot.structure;
  const parts: string[] = [];
  const usedSources: string[] = [];

  if (st.orderBlocks && st.orderBlocks.length > 0) {
    parts.push(`OB: ${st.orderBlocks[0]}`);
    usedSources.push('snapshot.structure.orderBlocks');
  }
  if (st.fvgZones && st.fvgZones.length > 0) {
    parts.push(`FVG: ${st.fvgZones[0]}`);
    usedSources.push('snapshot.structure.fvgZones');
  }
  if (st.ifvgZones && st.ifvgZones.length > 0) {
    parts.push(`IFVG: ${st.ifvgZones[0]}`);
    usedSources.push('snapshot.structure.ifvgZones');
  }
  if (st.dealingRange?.zone) {
    parts.push(`Zone: ${st.dealingRange.zone}`);
    usedSources.push('snapshot.structure.dealingRange');
  }
  if (snapshot.ictTelemetry?.po3Phase) {
    parts.push(`PO3: ${snapshot.ictTelemetry.po3Phase}`);
    usedSources.push('snapshot.ictTelemetry.po3Phase');
  }
  if (snapshot.ictTelemetry?.smtDivergence) {
    parts.push(`SMT: ${snapshot.ictTelemetry.smtDivergence}`);
    usedSources.push('snapshot.ictTelemetry.smtDivergence');
  }

  if (parts.length === 0) {
    return {
      text: 'UNKNOWN: No verified active Order Block or Fair Value Gap identified in snapshot.',
      usedSources: [],
    };
  }
  return {
    text: `${parts.join(' | ')} (recovered from verified ICT engine data).`,
    usedSources,
  };
}

function buildVerifiedOrderFlowText(snapshot?: TechnicalSnapshot): {
  text: string;
  usedSources: string[];
} {
  if (!snapshot) {
    return {
      text: 'INSUFFICIENT_DATA: Live order flow and volume telemetry unavailable.',
      usedSources: [],
    };
  }
  const parts: string[] = [];
  const usedSources: string[] = [];

  if (typeof snapshot.volumeRatio === 'number' && Number.isFinite(snapshot.volumeRatio)) {
    parts.push(`Volume Ratio: ${snapshot.volumeRatio.toFixed(2)}x`);
    usedSources.push('snapshot.volumeRatio');
  }
  if (snapshot.sentimentAnalysis?.available) {
    parts.push(`Sentiment: ${snapshot.sentimentAnalysis.score}/100 (${snapshot.sentimentAnalysis.bias})`);
    usedSources.push('snapshot.sentimentAnalysis');
  }
  if (snapshot.marketIntelligence?.available) {
    parts.push(
      `Market Data Verdict: ${snapshot.marketIntelligence.verdictLabel || snapshot.marketIntelligence.sentiment || 'AVAILABLE'}`
    );
    usedSources.push('snapshot.marketIntelligence');
  }
  if (parts.length === 0) {
    return {
      text: 'INSUFFICIENT_DATA: Live order flow / CVD feed unavailable in current snapshot.',
      usedSources: [],
    };
  }
  return {
    text: `${parts.join(' | ')} (recovered from verified snapshot telemetry).`,
    usedSources,
  };
}

function buildVerifiedConfirmationText(snapshot?: TechnicalSnapshot): {
  text: string;
  usedSources: string[];
} {
  if (!snapshot) {
    return {
      text: 'UNKNOWN: Closed-candle confirmation unavailable.',
      usedSources: [],
    };
  }
  const cc = snapshot.closedCandleConfirmation;
  if (cc && cc.confirmationType) {
    return {
      text: `${cc.isClosedConfirmed ? 'Closed-candle confirmed' : 'Pending close'}: ${cc.confirmationType} (${cc.confirmationDirection})`,
      usedSources: ['snapshot.closedCandleConfirmation'],
    };
  }
  if (snapshot.structure?.candlePatterns && snapshot.structure.candlePatterns.length > 0) {
    return {
      text: `Observed pattern(s): ${snapshot.structure.candlePatterns.slice(0, 2).join(', ')} (confirmation unverified by AI).`,
      usedSources: ['snapshot.structure.candlePatterns'],
    };
  }
  return {
    text: 'UNKNOWN: No verified closed-candle confirmation available.',
    usedSources: [],
  };
}

/**
 * Safely recovers missing descriptive/metadata fields using ONLY verified
 * market snapshot and existing ICT engine calculations.
 *
 * SAFETY:
 * - Never fabricates BUY/SELL decision, confidence, entry, stop_loss, take_profit_*, or risk_reward.
 * - Never fabricates reason or invalidation_condition for actionable BUY/SELL signals.
 */
export function recoverMissingFieldsFromSnapshot(params: {
  obj: Record<string, unknown>;
  snapshot?: TechnicalSnapshot;
  modelId: string;
  symbolFallback?: string;
  timeframeFallback?: string;
}): {
  recovered: Record<string, unknown>;
  recoveredFields: string[];
  marketDataUsed: string[];
} {
  const out: Record<string, unknown> = { ...params.obj };
  const recoveredFields: string[] = [];
  const marketDataUsed = new Set<string>();
  const { snapshot, modelId, symbolFallback, timeframeFallback } = params;

  const isEmptyStr = (v: unknown) => typeof v !== 'string' || !v.trim();
  const isActionable = out.decision === 'BUY' || out.decision === 'SELL';
  const isWait = out.decision === 'WAIT';

  if (isEmptyStr(out.model) && modelId.trim()) {
    out.model = modelId.trim();
    recoveredFields.push('model');
  }
  if (isEmptyStr(out.symbol) && (snapshot?.symbol || symbolFallback)) {
    out.symbol = snapshot?.symbol || symbolFallback;
    recoveredFields.push('symbol');
    if (snapshot?.symbol) marketDataUsed.add('snapshot.symbol');
  }
  if (isEmptyStr(out.timeframe) && (snapshot?.timeframe || timeframeFallback)) {
    out.timeframe = snapshot?.timeframe || timeframeFallback;
    recoveredFields.push('timeframe');
    if (snapshot?.timeframe) marketDataUsed.add('snapshot.timeframe');
  }

  if (isEmptyStr(out.market_structure)) {
    const r = buildVerifiedMarketStructureText(snapshot);
    out.market_structure = r.text;
    recoveredFields.push('market_structure');
    for (const s of r.usedSources) marketDataUsed.add(s);
  }

  if (isEmptyStr(out.liquidity_analysis)) {
    const r = buildVerifiedLiquidityText(snapshot);
    out.liquidity_analysis = r.text;
    recoveredFields.push('liquidity_analysis');
    for (const s of r.usedSources) marketDataUsed.add(s);
  }

  if (isEmptyStr(out.ict_analysis)) {
    const r = buildVerifiedIctText(snapshot);
    out.ict_analysis = r.text;
    recoveredFields.push('ict_analysis');
    for (const s of r.usedSources) marketDataUsed.add(s);
  }

  if (isEmptyStr(out.order_flow_analysis)) {
    const r = buildVerifiedOrderFlowText(snapshot);
    out.order_flow_analysis = r.text;
    recoveredFields.push('order_flow_analysis');
    for (const s of r.usedSources) marketDataUsed.add(s);
  }

  if (isEmptyStr(out.confirmation)) {
    const r = buildVerifiedConfirmationText(snapshot);
    out.confirmation = r.text;
    recoveredFields.push('confirmation');
    for (const s of r.usedSources) marketDataUsed.add(s);
  }

  // Only recover reason / invalidation_condition / null trade levels for WAIT — NEVER for BUY/SELL!
  if (isWait) {
    if (isEmptyStr(out.reason)) {
      const ctx = coerceNonEmptyText(out.market_structure) || 'Insufficient confluence';
      out.reason = `WAIT — AI response omitted explicit rationale; capital preserved. Context: ${ctx.slice(0, 180)}`;
      recoveredFields.push('reason');
    }
    if (isEmptyStr(out.invalidation_condition)) {
      out.invalidation_condition =
        'Re-evaluate on next closed candle with verified market structure, liquidity sweep, and risk confirmation.';
      recoveredFields.push('invalidation_condition');
    }
    for (const field of REQUIRED_TRADE_NULLABLE_NUMBER_FIELDS) {
      if (!(field in out) || out[field] === undefined) {
        out[field] = null;
        recoveredFields.push(field);
      }
    }
  }

  // Do NOT fabricate BUY/SELL action, confidence, entry, SL, TP, or R:R.
  if (isActionable) {
    // intentionally untouched — strict validation will require all real numeric levels from AI
  }

  return {
    recovered: out,
    recoveredFields,
    marketDataUsed: Array.from(marketDataUsed),
  };
}

/**
 * Verifies price ordering consistency for actionable BUY/SELL signals.
 * Never bypasses trading safety checks.
 */
export function validateTradeLevelConsistency(payload: StrictStructuredTradePayload): string | null {
  if (payload.decision === 'WAIT') return null;
  const entry = payload.entry;
  const sl = payload.stop_loss;
  const tp1 = payload.take_profit_1;
  const tp2 = payload.take_profit_2;
  const rr = payload.risk_reward;

  if (entry === null || sl === null || tp1 === null || tp2 === null || rr === null) {
    return `Actionable ${payload.decision} requires non-null entry, stop_loss, take_profit_1, take_profit_2, and risk_reward`;
  }
  if (entry <= 0 || sl <= 0 || tp1 <= 0 || tp2 <= 0 || rr <= 0) {
    return `Actionable ${payload.decision} levels and risk_reward must be positive finite numbers`;
  }

  if (payload.decision === 'BUY') {
    if (!(sl < entry && entry < tp1 && tp1 < tp2)) {
      return `Inconsistent BUY levels: expected stop_loss (${sl}) < entry (${entry}) < take_profit_1 (${tp1}) < take_profit_2 (${tp2})`;
    }
  } else if (payload.decision === 'SELL') {
    if (!(sl > entry && entry > tp1 && tp1 > tp2)) {
      return `Inconsistent SELL levels: expected stop_loss (${sl}) > entry (${entry}) > take_profit_1 (${tp1}) > take_profit_2 (${tp2})`;
    }
  }
  return null;
}

export function buildRepairPrompt(params: {
  incompleteRawText: string;
  missingFields: string[];
  validationError: string;
  snapshot?: TechnicalSnapshot;
  modelId: string;
}): string {
  const safeRaw = sanitizeAiSecretText(params.incompleteRawText || '').slice(0, 2200);
  const sym = params.snapshot?.symbol || 'UNKNOWN';
  const tf = params.snapshot?.timeframe || 'UNKNOWN';
  const price = params.snapshot?.price ?? null;
  const marketCtx = params.snapshot?.structure
    ? `Symbol: ${sym} | Timeframe: ${tf} | Price: ${price ?? 'N/A'} | Trend: ${params.snapshot.structure.trend} | BOS: ${params.snapshot.structure.bos || 'N/A'} | CHoCH: ${params.snapshot.structure.choch || 'N/A'} | Dealing Range: ${params.snapshot.structure.dealingRange?.zone || 'N/A'}`
    : `Symbol: ${sym} | Timeframe: ${tf} | Price: ${price ?? 'N/A'} | Market structure data unavailable.`;

  return [
    'Your previous JSON response failed strict schema validation and must be repaired.',
    `Validation error: ${params.validationError}`,
    `Missing or invalid required fields: ${params.missingFields.join(', ') || 'malformed JSON'}`,
    `Verified market context: ${marketCtx}`,
    `Previous incomplete response:\n${safeRaw || '(empty)'}`,
    'Return ONLY ONE valid JSON object (no markdown fences, no prose outside JSON) containing ALL mandatory keys:',
    `model ("${params.modelId}"), symbol ("${sym}"), timeframe ("${tf}"), decision ("BUY"|"SELL"), confidence (0..100 number), entry (number|null), stop_loss (number|null), take_profit_1 (number|null), take_profit_2 (number|null), risk_reward (number|null), market_structure (non-empty string), liquidity_analysis (non-empty string), ict_analysis (non-empty string), order_flow_analysis (non-empty string), confirmation (non-empty string), reason (non-empty string), invalidation_condition (non-empty string).`,
    'Always pick the stronger directional bias ("BUY" or "SELL"). If reliable execution confirmation or valid price levels are missing, keep decision as "BUY" or "SELL" and set entry/stop_loss/take_profit_1/take_profit_2/risk_reward to null. Do NOT invent prices, sweeps, BOS, or CHoCH.',
  ].join('\n\n');
}

export interface IctRecoveryPipelineResult {
  ok: boolean;
  payload?: StrictStructuredTradePayload;
  serializedJson?: string;
  needsAiRepair: boolean;
  repairPrompt?: string;
  diagnostics: AiRecoveryDiagnostics;
}

/**
 * Full shared ICT AI JSON recovery pipeline:
 *  RAW -> EXTRACT -> NORMALIZE -> VALIDATE -> DETECT -> SAFE RECOVER -> STRICT FINAL VALIDATE
 */
export function runIctJsonRecoveryPipeline(params: {
  rawText: string;
  providerName: string;
  selectedModel: string;
  resolvedModel?: string;
  httpStatus?: number;
  snapshot?: TechnicalSnapshot;
  symbolFallback?: string;
  timeframeFallback?: string;
  aiRepairAttempted?: boolean;
  priorOriginalError?: string | null;
  priorMissingFields?: string[];
}): IctRecoveryPipelineResult {
  const aiRepairAttempted = Boolean(params.aiRepairAttempted);
  const rawSnippet = sanitizeAiSecretText(String(params.rawText || '')).slice(0, 320);

  // Stage 1: Direct strict validation check (fast path for completely clean responses)
  const directCheck = validateStrictStructuredTradeJson(params.rawText);
  if (directCheck.valid && directCheck.parsed) {
    const consistencyErr = validateTradeLevelConsistency(directCheck.parsed);
    if (!consistencyErr) {
      return {
        ok: true,
        payload: directCheck.parsed,
        serializedJson: JSON.stringify(directCheck.parsed),
        needsAiRepair: false,
        diagnostics: {
          originalProvider: params.providerName,
          selectedModel: params.selectedModel,
          resolvedModel: params.resolvedModel,
          originalHttpStatus: params.httpStatus,
          extractionMethod: 'RAW_JSON',
          originalValidationError: params.priorOriginalError ?? null,
          missingFields: params.priorMissingFields ?? [],
          recoveredFields: [],
          normalizedAliases: [],
          recoveryMethod: aiRepairAttempted ? 'AI_REPAIR_RETRY' : 'DIRECT_VALID',
          marketDataUsed: [],
          aiRepairAttempted,
          aiRepairSucceeded: aiRepairAttempted,
          finalValidationResult: aiRepairAttempted ? 'RECOVERED' : 'VALID',
          finalValidationError: null,
          success: true,
          rawSnippet,
        },
      };
    }
  }

  const originalValidationError =
    params.priorOriginalError || directCheck.error || 'Malformed or incomplete JSON response';

  // Stage 2: Extract JSON object (raw, markdown fence, or balanced scan)
  const extracted = extractJsonObjectFromResponse(params.rawText);
  if (!extracted.ok || !extracted.parsed) {
    const missingFields = params.priorMissingFields?.length
      ? params.priorMissingFields
      : ['valid_json_object'];
    return {
      ok: false,
      needsAiRepair: !aiRepairAttempted,
      repairPrompt: buildRepairPrompt({
        incompleteRawText: params.rawText,
        missingFields,
        validationError: extracted.error || originalValidationError,
        snapshot: params.snapshot,
        modelId: params.selectedModel,
      }),
      diagnostics: {
        originalProvider: params.providerName,
        selectedModel: params.selectedModel,
        resolvedModel: params.resolvedModel,
        originalHttpStatus: params.httpStatus,
        extractionMethod: 'FAILED',
        originalValidationError,
        missingFields,
        recoveredFields: [],
        normalizedAliases: [],
        recoveryMethod: 'UNRECOVERABLE',
        marketDataUsed: [],
        aiRepairAttempted,
        aiRepairSucceeded: false,
        finalValidationResult: 'FAILED',
        finalValidationError: extracted.error || originalValidationError,
        success: false,
        rawSnippet,
      },
    };
  }

  // Stage 3: Schema-aware normalization (aliases, nested fields, type cleanup)
  const { normalized, normalizedAliases } = normalizeTradeJsonObject(extracted.parsed);

  // Stage 4: Check strict validity after extraction + normalization alone
  const afterNormSerialized = JSON.stringify(normalized);
  const afterNormCheck = validateStrictStructuredTradeJson(afterNormSerialized);
  const afterNormConsistencyErr =
    afterNormCheck.valid && afterNormCheck.parsed
      ? validateTradeLevelConsistency(afterNormCheck.parsed)
      : null;

  if (afterNormCheck.valid && afterNormCheck.parsed && !afterNormConsistencyErr) {
    return {
      ok: true,
      payload: afterNormCheck.parsed,
      serializedJson: afterNormSerialized,
      needsAiRepair: false,
      diagnostics: {
        originalProvider: params.providerName,
        selectedModel: params.selectedModel,
        resolvedModel: params.resolvedModel,
        originalHttpStatus: params.httpStatus,
        extractionMethod: extracted.method,
        originalValidationError,
        missingFields: params.priorMissingFields ?? [],
        recoveredFields: [],
        normalizedAliases,
        recoveryMethod: aiRepairAttempted ? 'AI_REPAIR_RETRY' : 'EXTRACTION_AND_NORMALIZATION',
        marketDataUsed: [],
        aiRepairAttempted,
        aiRepairSucceeded: aiRepairAttempted,
        finalValidationResult: 'RECOVERED',
        finalValidationError: null,
        success: true,
        rawSnippet,
      },
    };
  }

  // Stage 5: Detect missing/invalid fields before snapshot recovery
  const detectedMissing = detectMissingOrInvalidFields(normalized);

  // Stage 6: Safe recovery from verified snapshot & ICT engine calculations
  const { recovered, recoveredFields, marketDataUsed } = recoverMissingFieldsFromSnapshot({
    obj: normalized,
    snapshot: params.snapshot,
    modelId: params.selectedModel,
    symbolFallback: params.symbolFallback,
    timeframeFallback: params.timeframeFallback,
  });

  // Stage 7: Strict final validation against the ORIGINAL existing schema
  const finalSerialized = JSON.stringify(recovered);
  const finalCheck = validateStrictStructuredTradeJson(finalSerialized);
  const finalConsistencyErr =
    finalCheck.valid && finalCheck.parsed
      ? validateTradeLevelConsistency(finalCheck.parsed)
      : null;

  if (finalCheck.valid && finalCheck.parsed && !finalConsistencyErr) {
    const method = aiRepairAttempted
      ? 'AI_REPAIR_RETRY'
      : recoveredFields.length > 0
      ? 'SNAPSHOT_RECOVERY'
      : 'EXTRACTION_AND_NORMALIZATION';
    return {
      ok: true,
      payload: finalCheck.parsed,
      serializedJson: finalSerialized,
      needsAiRepair: false,
      diagnostics: {
        originalProvider: params.providerName,
        selectedModel: params.selectedModel,
        resolvedModel: params.resolvedModel,
        originalHttpStatus: params.httpStatus,
        extractionMethod: extracted.method,
        originalValidationError,
        missingFields: params.priorMissingFields?.length ? params.priorMissingFields : detectedMissing,
        recoveredFields,
        normalizedAliases,
        recoveryMethod: method,
        marketDataUsed,
        aiRepairAttempted,
        aiRepairSucceeded: aiRepairAttempted,
        finalValidationResult: 'RECOVERED',
        finalValidationError: null,
        success: true,
        rawSnippet,
      },
    };
  }

  // Unrecoverable after local normalization + snapshot recovery
  const remainingMissing = detectMissingOrInvalidFields(recovered);
  const finalErr =
    finalConsistencyErr || finalCheck.error || afterNormConsistencyErr || originalValidationError;

  return {
    ok: false,
    needsAiRepair: !aiRepairAttempted,
    repairPrompt: buildRepairPrompt({
      incompleteRawText: params.rawText,
      missingFields: remainingMissing.length > 0 ? remainingMissing : detectedMissing,
      validationError: finalErr,
      snapshot: params.snapshot,
      modelId: params.selectedModel,
    }),
    diagnostics: {
      originalProvider: params.providerName,
      selectedModel: params.selectedModel,
      resolvedModel: params.resolvedModel,
      originalHttpStatus: params.httpStatus,
      extractionMethod: extracted.method,
      originalValidationError,
      missingFields: remainingMissing.length > 0 ? remainingMissing : detectedMissing,
      recoveredFields,
      normalizedAliases,
      recoveryMethod: 'UNRECOVERABLE',
      marketDataUsed,
      aiRepairAttempted,
      aiRepairSucceeded: false,
      finalValidationResult: 'FAILED',
      finalValidationError: finalErr,
      success: false,
      rawSnippet,
    },
  };
}

export function buildRecoveryDiagnosticSummary(diag: AiRecoveryDiagnostics): string {
  const parts = [
    `Provider=${diag.originalProvider}`,
    `Model=${diag.selectedModel}${diag.resolvedModel ? `->${diag.resolvedModel}` : ''}`,
    diag.originalHttpStatus ? `HTTP=${diag.originalHttpStatus}` : null,
    `Method=${diag.recoveryMethod}`,
    diag.missingFields.length > 0 ? `Missing=[${diag.missingFields.join(',')}]` : null,
    diag.recoveredFields.length > 0 ? `Recovered=[${diag.recoveredFields.join(',')}]` : null,
    diag.marketDataUsed.length > 0 ? `Data=[${diag.marketDataUsed.join(',')}]` : null,
    diag.aiRepairAttempted ? `Repair=${diag.aiRepairSucceeded ? 'OK' : 'FAILED'}` : null,
    `Final=${diag.finalValidationResult}`,
  ].filter(Boolean);
  return sanitizeAiSecretText(parts.join(' | '));
}
