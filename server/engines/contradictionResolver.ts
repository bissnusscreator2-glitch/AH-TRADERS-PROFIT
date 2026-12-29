export type MtfClassification =
  | 'ALIGNED_BULLISH'
  | 'ALIGNED_BEARISH'
  | 'CONFIRMED_REVERSAL'
  | 'COUNTERTREND_PULLBACK'
  | 'TREND_CONTINUATION'
  | 'LIQUIDITY_SWEEP'
  | 'TEMPORARY_CANDLE_REACTION'
  | 'MIXED';

export interface MandatoryGateResult {
  gate:
    | 'CANDLE_CLOSE_CONFIRMATION'
    | 'DATA_FRESHNESS'
    | 'EMA_ALIGNMENT'
    | 'HTF_MTF_ALIGNMENT'
    | 'ORDER_FLOW_CONFLICT'
    | 'DEALING_RANGE'
    | 'CONTRADICTION_COUNT'
    | 'RISK_REWARD_AND_SL'
    | 'NEWS_SAFETY'
    | 'TRAP_GUARD';
  passed: boolean;
  mandatory: boolean;
  reason: string;
}

export interface CalibratedConfidenceBreakdown {
  confluenceScore: number;
  directionalConfidence: number;
  historicalWinProbability: number | null;
  historicalSampleSize: number;
  calibrationNote: string;
}

export interface ContradictionResolverInput {
  direction: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
  emaAlignment?: string | null; // e.g. 'GOLDEN_BULLISH' | 'GOLDEN_BEARISH' | 'MIXED'
  mtfAlignment?: {
    tf1m?: string;
    tf5m?: string;
    tf15m?: string;
    tf30m?: string;
    tf1h?: string;
    tf4h?: string;
    tf1d?: string;
    tf1w?: string;
  } | null;
  dealingRangeZone?: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' | string | null;
  dealingRangePassed?: boolean;
  inOteBand?: boolean;
  footprintBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE' | string | null;
  orderFlowBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE' | string | null;
  orderBookDominance?: 'BID' | 'ASK' | 'BALANCED' | 'UNAVAILABLE' | string | null;
  orderFlowFreshness?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNAVAILABLE' | string | null;
  hasSpotCvdOpposing?: boolean;
  hasFuturesCvdOpposing?: boolean;
  closedCandleConfirmed: boolean;
  closedCandleDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | string | null;
  hasLiquiditySweep?: boolean;
  hasStructureShift?: boolean; // CHoCH or BOS with displacement
  hasDisplacement?: boolean;
  dataFreshAndAvailable?: boolean;
  newsLockdown?: boolean;
  trapInvalidates?: boolean;
  riskReward?: number;
  minRiskReward?: number;
  slTooWide?: boolean;
  slValid?: boolean;
  weightedScore?: number;
  historicalWinRatePct?: number | null;
  historicalSampleSize?: number;
  signalLifecycleStatus?: string | null; // e.g. 'SL_HIT' | 'CLOSED' | 'TP3_HIT'
}

export interface ContradictionResolutionOutput {
  allowed: boolean;
  executionStatus: 'CONFIRMED' | 'PENDING CONFIRMATION' | 'INVALID PRICE' | 'RISK BLOCKED';
  finalAction: 'BUY NOW' | 'SELL NOW' | 'WAIT' | 'BLOCKED' | 'CLOSED_NO_ACTION';
  mtfClassification: MtfClassification;
  htfBearishCount: number;
  htfBullishCount: number;
  ltfBullishCount: number;
  ltfBearishCount: number;
  contradictions: string[];
  failedMandatoryGates: MandatoryGateResult[];
  gates: MandatoryGateResult[];
  orderBookNote: string;
  confidence: CalibratedConfidenceBreakdown;
  summaryReason: string;
}

function normalizeBias(raw?: string | null): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  if (!raw) return 'NEUTRAL';
  const s = String(raw).toUpperCase();
  if (s.includes('BULL') || s.includes('BUY') || s.includes('LONG')) return 'BULLISH';
  if (s.includes('BEAR') || s.includes('SELL') || s.includes('SHORT')) return 'BEARISH';
  return 'NEUTRAL';
}

export function resolveMultiEngineContradictions(
  input: ContradictionResolverInput
): ContradictionResolutionOutput {
  const lifecycle = String(input.signalLifecycleStatus || '').toUpperCase();
  const baseWeighted = Math.max(0, Math.min(100, Math.round(input.weightedScore ?? 0)));
  const hasHist =
    typeof input.historicalWinRatePct === 'number' &&
    Number.isFinite(input.historicalWinRatePct) &&
    (input.historicalSampleSize ?? 0) >= 10;

  if (lifecycle === 'SL_HIT' || lifecycle === 'CLOSED' || lifecycle === 'TP3_HIT' || lifecycle === 'INVALIDATED') {
    return {
      allowed: false,
      executionStatus: 'RISK BLOCKED',
      finalAction: 'CLOSED_NO_ACTION',
      mtfClassification: 'MIXED',
      htfBearishCount: 0,
      htfBullishCount: 0,
      ltfBullishCount: 0,
      ltfBearishCount: 0,
      contradictions: [`Trade lifecycle is ${lifecycle} — closed trade cannot remain actionable.`],
      failedMandatoryGates: [],
      gates: [],
      orderBookNote: 'Trade closed — run fresh market analysis before considering a new setup.',
      confidence: {
        confluenceScore: baseWeighted,
        directionalConfidence: 0,
        historicalWinProbability: hasHist ? Number(input.historicalWinRatePct!.toFixed(1)) : null,
        historicalSampleSize: input.historicalSampleSize ?? 0,
        calibrationNote: 'Historical closed trade snapshot preserved; fresh analysis required.',
      },
      summaryReason: `CLOSED (${lifecycle}) — original analysis preserved in history. Fresh analysis required before another setup.`,
    };
  }

  const targetDir: 'BUY' | 'SELL' | null =
    input.direction === 'BUY' ? 'BUY' : input.direction === 'SELL' ? 'SELL' : null;

  const mtf = input.mtfAlignment || {};
  const ltfBiases = [mtf.tf1m, mtf.tf5m, mtf.tf15m].map(normalizeBias);
  const htfBiases = [mtf.tf30m, mtf.tf1h, mtf.tf4h, mtf.tf1d, mtf.tf1w].map(normalizeBias);
  const ltfBullishCount = ltfBiases.filter((b) => b === 'BULLISH').length;
  const ltfBearishCount = ltfBiases.filter((b) => b === 'BEARISH').length;
  const htfBullishCount = htfBiases.filter((b) => b === 'BULLISH').length;
  const htfBearishCount = htfBiases.filter((b) => b === 'BEARISH').length;

  const emaNorm = String(input.emaAlignment || 'MIXED').toUpperCase();
  const emaIsBull = emaNorm.includes('BULL');
  const emaIsBear = emaNorm.includes('BEAR');
  const fpBias = normalizeBias(input.footprintBias);
  const ofBias = normalizeBias(input.orderFlowBias);
  const obDom = String(input.orderBookDominance || 'UNAVAILABLE').toUpperCase();
  const ofFresh = String(input.orderFlowFreshness || 'UNAVAILABLE').toUpperCase();
  const ofLive = ofFresh === 'LIVE' || ofFresh === 'VERIFIED' || ofFresh === 'DELAYED';
  const drZone = String(input.dealingRangeZone || 'EQUILIBRIUM').toUpperCase();

  // Order book imbalance alone NEVER confirms directional bias
  const orderBookNote =
    obDom === 'ASK'
      ? 'Ask-dominant order book noted as cautionary liquidity wall (never used alone as a directional signal).'
      : obDom === 'BID'
      ? 'Bid-dominant order book noted as cautionary liquidity wall (never used alone as a directional signal).'
      : 'Order book balanced/unavailable — cannot independently confirm direction.';

  const verifiedReversal = Boolean(
    input.hasLiquiditySweep &&
      input.hasStructureShift &&
      input.hasDisplacement &&
      input.closedCandleConfirmed &&
      targetDir &&
      ((targetDir === 'BUY' && fpBias !== 'BEARISH' && ofBias !== 'BEARISH') ||
        (targetDir === 'SELL' && fpBias !== 'BULLISH' && ofBias !== 'BULLISH'))
  );

  // Classify LTF vs HTF structure honestly
  let mtfClassification: MtfClassification = 'MIXED';
  if (targetDir === 'BUY') {
    if (htfBullishCount >= 3 && htfBearishCount === 0) mtfClassification = 'ALIGNED_BULLISH';
    else if (verifiedReversal && htfBearishCount >= 2) mtfClassification = 'CONFIRMED_REVERSAL';
    else if (htfBearishCount >= 2 && input.hasLiquiditySweep && !input.hasStructureShift) {
      mtfClassification = 'LIQUIDITY_SWEEP';
    } else if (htfBearishCount >= 2 && !input.hasStructureShift) {
      mtfClassification =
        ltfBullishCount <= 1 ? 'TEMPORARY_CANDLE_REACTION' : 'COUNTERTREND_PULLBACK';
    } else if (htfBullishCount >= 2 && emaIsBull) {
      mtfClassification = 'TREND_CONTINUATION';
    }
  } else if (targetDir === 'SELL') {
    if (htfBearishCount >= 3 && htfBullishCount === 0) mtfClassification = 'ALIGNED_BEARISH';
    else if (verifiedReversal && htfBullishCount >= 2) mtfClassification = 'CONFIRMED_REVERSAL';
    else if (htfBullishCount >= 2 && input.hasLiquiditySweep && !input.hasStructureShift) {
      mtfClassification = 'LIQUIDITY_SWEEP';
    } else if (htfBullishCount >= 2 && !input.hasStructureShift) {
      mtfClassification =
        ltfBearishCount <= 1 ? 'TEMPORARY_CANDLE_REACTION' : 'COUNTERTREND_PULLBACK';
    } else if (htfBearishCount >= 2 && emaIsBear) {
      mtfClassification = 'TREND_CONTINUATION';
    }
  }

  const contradictions: string[] = [];
  const gates: MandatoryGateResult[] = [];

  if (!targetDir) {
    return {
      allowed: false,
      executionStatus: 'PENDING CONFIRMATION',
      finalAction: 'WAIT',
      mtfClassification,
      htfBearishCount,
      htfBullishCount,
      ltfBullishCount,
      ltfBearishCount,
      contradictions: ['No directional BUY/SELL trigger active — awaiting clear setup.'],
      failedMandatoryGates: [],
      gates: [],
      orderBookNote,
      confidence: {
        confluenceScore: baseWeighted,
        directionalConfidence: Math.min(45, baseWeighted),
        historicalWinProbability: hasHist ? Number(input.historicalWinRatePct!.toFixed(1)) : null,
        historicalSampleSize: input.historicalSampleSize ?? 0,
        calibrationNote: hasHist
          ? `Calibrated against ${input.historicalSampleSize} historical trades (rule score is NOT win probability).`
          : 'No validated out-of-sample backtest (>=10 trades) — historical win probability unavailable.',
      },
      summaryReason: 'WAIT — no verified directional alignment.',
    };
  }

  const isBuy = targetDir === 'BUY';

  // Gate 1: Data freshness
  const dataPass = input.dataFreshAndAvailable !== false;
  gates.push({
    gate: 'DATA_FRESHNESS',
    passed: dataPass,
    mandatory: true,
    reason: dataPass ? 'Live market data available and fresh.' : 'Market data unavailable, stale, or invalid.',
  });
  if (!dataPass) contradictions.push('Market data unavailable or stale.');

  // Gate 2: Candle-close confirmation
  const candleDir = normalizeBias(input.closedCandleDirection);
  const candlePass =
    Boolean(input.closedCandleConfirmed) &&
    ((isBuy && candleDir === 'BULLISH') || (!isBuy && candleDir === 'BEARISH'));
  gates.push({
    gate: 'CANDLE_CLOSE_CONFIRMATION',
    passed: candlePass,
    mandatory: true,
    reason: candlePass
      ? `Closed candle confirms ${targetDir}.`
      : candleDir !== 'NEUTRAL'
      ? `Closed candle opposes ${targetDir} (${candleDir}).`
      : `Awaiting closed candle confirmation for ${targetDir}.`,
  });
  if (!candlePass && candleDir !== 'NEUTRAL') {
    contradictions.push(`Closed candle (${candleDir}) opposes ${targetDir}.`);
  }

  // Gate 3: EMA structure alignment
  const emaOpposes = (isBuy && emaIsBear) || (!isBuy && emaIsBull);
  const emaPass = !emaOpposes || verifiedReversal;
  gates.push({
    gate: 'EMA_ALIGNMENT',
    passed: emaPass,
    mandatory: true,
    reason: !emaOpposes
      ? `EMA structure (${emaNorm}) does not oppose ${targetDir}.`
      : verifiedReversal
      ? `EMA (${emaNorm}) opposed, overridden only by verified CHoCH+Sweep+OrderFlow reversal.`
      : `EMA structure is ${emaNorm}, directly opposing ${targetDir} without confirmed structural reversal.`,
  });
  if (emaOpposes) contradictions.push(`EMA structure (${emaNorm}) opposes ${targetDir}.`);

  // Gate 4: Higher-timeframe alignment (30m, 1H, 4H, 1D, 1W)
  const htfOpposes = isBuy
    ? htfBearishCount >= 2 && htfBearishCount > htfBullishCount
    : htfBullishCount >= 2 && htfBullishCount > htfBearishCount;
  const htfPass = !htfOpposes || verifiedReversal;
  gates.push({
    gate: 'HTF_MTF_ALIGNMENT',
    passed: htfPass,
    mandatory: true,
    reason: !htfOpposes
      ? `Higher timeframes aligned/neutral (${htfBullishCount} Bull / ${htfBearishCount} Bear).`
      : verifiedReversal
      ? `Countertrend reversal verified across sweep + structure shift + displacement + order flow.`
      : `HTF disagreement (${htfBullishCount} Bull / ${htfBearishCount} Bear) — classified as ${mtfClassification}, NOT confirmed reversal.`,
  });
  if (htfOpposes) {
    contradictions.push(
      `Higher timeframes mostly ${isBuy ? 'bearish' : 'bullish'} (${htfBullishCount}B vs ${htfBearishCount}S) — ${mtfClassification}.`
    );
  }

  // Gate 5: Order flow & footprint validation (weighted by freshness/quality)
  let flowOpposingCount = 0;
  if (ofLive) {
    if ((isBuy && fpBias === 'BEARISH') || (!isBuy && fpBias === 'BULLISH')) {
      flowOpposingCount++;
      contradictions.push(`Footprint (${fpBias}) opposes ${targetDir}.`);
    }
    if ((isBuy && ofBias === 'BEARISH') || (!isBuy && ofBias === 'BULLISH')) {
      flowOpposingCount++;
      contradictions.push(`Order flow (${ofBias}) opposes ${targetDir}.`);
    }
    if (input.hasSpotCvdOpposing) {
      flowOpposingCount++;
      contradictions.push(`Spot CVD opposes ${targetDir}.`);
    }
    if (input.hasFuturesCvdOpposing) {
      flowOpposingCount++;
      contradictions.push(`Futures CVD opposes ${targetDir}.`);
    }
    if ((isBuy && obDom === 'ASK') || (!isBuy && obDom === 'BID')) {
      contradictions.push(`${obDom}-dominant order book opposes ${targetDir} (cautionary depth imbalance).`);
    }
  }
  const orderFlowPass = flowOpposingCount < 2 && !(ofLive && ((isBuy && fpBias === 'BEARISH' && ofBias === 'BEARISH') || (!isBuy && fpBias === 'BULLISH' && ofBias === 'BULLISH')));
  gates.push({
    gate: 'ORDER_FLOW_CONFLICT',
    passed: orderFlowPass,
    mandatory: true,
    reason: !ofLive
      ? 'Live order flow/footprint unavailable or stale (non-blocking disclosure; verify price action).'
      : orderFlowPass
      ? `Order flow/footprint aligned or mixed (${flowOpposingCount} opposing signal).`
      : `Live order flow contradiction: ${flowOpposingCount} live flow feeds oppose ${targetDir} (Footprint=${fpBias}, Flow=${ofBias}).`,
  });

  // Gate 6: Dealing Range (Discount for BUY, Premium for SELL)
  const drExplicitFail = input.dealingRangePassed === false;
  const drZoneOpposes =
    (isBuy && drZone === 'PREMIUM' && !input.inOteBand) ||
    (!isBuy && drZone === 'DISCOUNT' && !input.inOteBand);
  const drPass = !(drExplicitFail || (drZoneOpposes && !verifiedReversal));
  gates.push({
    gate: 'DEALING_RANGE',
    passed: drPass,
    mandatory: true,
    reason: drPass
      ? `Dealing Range OK (${drZone}).`
      : `Dealing Range ${drZone} — FAIL for ${targetDir} (BUY requires DISCOUNT/OTE; SELL requires PREMIUM/OTE).`,
  });
  if (!drPass) contradictions.push(`Dealing Range ${drZone} — FAIL for ${targetDir}.`);

  // Gate 7: News safety & trap guard
  const newsPass = !input.newsLockdown;
  gates.push({
    gate: 'NEWS_SAFETY',
    passed: newsPass,
    mandatory: true,
    reason: newsPass ? 'No active high-impact news lockdown.' : 'High-impact macro event lockdown active.',
  });
  if (!newsPass) contradictions.push('High-impact macro news lockdown active.');

  const trapPass = !input.trapInvalidates;
  gates.push({
    gate: 'TRAP_GUARD',
    passed: trapPass,
    mandatory: true,
    reason: trapPass ? 'No confirmed opposing trap detected.' : `Confirmed ${isBuy ? 'Bull' : 'Bear'} trap invalidates ${targetDir}.`,
  });
  if (!trapPass) contradictions.push(`Confirmed ${isBuy ? 'Bull' : 'Bear'} trap invalidates ${targetDir}.`);

  // Gate 8: Risk-to-Reward & SL validation
  const minRr = input.minRiskReward ?? 1.5;
  const rrOk = input.riskReward === undefined || input.riskReward >= minRr;
  const slOk = input.slValid !== false && !input.slTooWide;
  const riskPass = rrOk && slOk;
  gates.push({
    gate: 'RISK_REWARD_AND_SL',
    passed: riskPass,
    mandatory: true,
    reason: riskPass
      ? `SL & R:R valid (${input.riskReward !== undefined ? `1:${input.riskReward}` : 'OK'}).`
      : !slOk
      ? 'Stop Loss invalid or exceeds volatility safety limit.'
      : `Risk-to-Reward (1:${input.riskReward}) is below minimum 1:${minRr}.`,
  });
  if (!riskPass) contradictions.push(!slOk ? 'Stop Loss invalid or too wide.' : `R:R 1:${input.riskReward} < 1:${minRr}.`);

  // Gate 9: Aggregate contradiction count (cannot allow BUY/SELL when >=3 opposing evidence categories)
  const hardContradictionPass = contradictions.length < 3 || verifiedReversal;
  gates.push({
    gate: 'CONTRADICTION_COUNT',
    passed: hardContradictionPass,
    mandatory: true,
    reason: hardContradictionPass
      ? `${contradictions.length} minor/manageable contradiction(s).`
      : `Too many contradictory signals (${contradictions.length}) against ${targetDir}: blocked to prevent low-quality entry.`,
  });

  const failedMandatoryGates = gates.filter((g) => g.mandatory && !g.passed);
  const allowed = failedMandatoryGates.length === 0;

  // Separate calibrated confidence scores (never claim uncalibrated weighted score as win probability!)
  const contradictionPenalty = Math.min(48, contradictions.length * 11 + failedMandatoryGates.length * 6);
  const directionalConfidence = Math.max(0, Math.min(95, Math.round(baseWeighted - contradictionPenalty)));

  let finalAction: ContradictionResolutionOutput['finalAction'];
  let executionStatus: ContradictionResolutionOutput['executionStatus'];
  if (allowed) {
    finalAction = isBuy ? 'BUY NOW' : 'SELL NOW';
    executionStatus = 'CONFIRMED';
  } else {
    const onlyCandlePending =
      failedMandatoryGates.length === 1 &&
      failedMandatoryGates[0].gate === 'CANDLE_CLOSE_CONFIRMATION' &&
      candleDir === 'NEUTRAL';
    finalAction = onlyCandlePending ? 'WAIT' : 'BLOCKED';
    const dataOrPriceInvalid = failedMandatoryGates.some(
      (g) => g.gate === 'DATA_FRESHNESS'
    );
    executionStatus = dataOrPriceInvalid
      ? 'INVALID PRICE'
      : onlyCandlePending
      ? 'PENDING CONFIRMATION'
      : 'RISK BLOCKED';
  }

  const summaryReason = allowed
    ? `All ${gates.length} mandatory gates PASSED (${mtfClassification}).`
    : `${executionStatus}: ${failedMandatoryGates.length} mandatory gate(s) failed — ${failedMandatoryGates
        .map((g) => `${g.gate}: ${g.reason}`)
        .join(' | ')}`;

  return {
    allowed,
    executionStatus,
    finalAction,
    mtfClassification,
    htfBearishCount,
    htfBullishCount,
    ltfBullishCount,
    ltfBearishCount,
    contradictions,
    failedMandatoryGates,
    gates,
    orderBookNote,
    confidence: {
      confluenceScore: baseWeighted,
      directionalConfidence,
      historicalWinProbability: hasHist ? Number(input.historicalWinRatePct!.toFixed(1)) : null,
      historicalSampleSize: input.historicalSampleSize ?? 0,
      calibrationNote: hasHist
        ? `Historical win rate (${input.historicalWinRatePct!.toFixed(1)}%) from ${input.historicalSampleSize} out-of-sample trades. Confluence (${baseWeighted}) & directional confidence (${directionalConfidence}) are distinct rule-based metrics.`
        : `No out-of-sample historical sample (>=10 trades). Do NOT interpret ${baseWeighted}% confluence score or ${directionalConfidence}% directional confidence as validated win probability.`,
    },
    summaryReason,
  };
}
