import type { Candle } from '../types/trading';
import type { OrderDirection, OrderExecutionKind } from '../types/mt5';

export type AutoSlMethod = 'ATR_STRUCTURE' | 'SWING_HL' | 'ATR_ONLY';

export interface AutoSlTpResult {
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  slDistance: number;
  tpDistance: number;
  rrRatio: number;
  atr: number;
  methodUsed: string;
  slExplanation: string;
  tpExplanation: string;
}

export interface OrderPreviewLevels {
  symbol: string;
  direction: OrderDirection;
  orderKind: OrderExecutionKind;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, Math.max(0, Math.min(8, decimals)));
  return Math.round(value * factor) / factor;
}

export function computeAtr14(candles: Candle[], fallbackPrice: number): number {
  if (!Array.isArray(candles) || candles.length < 3) {
    return Math.max(fallbackPrice * 0.0025, 0.0001);
  }
  const recent = candles.slice(-20);
  const trs: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    const c = recent[i];
    const prev = recent[i - 1];
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(prev.close)) continue;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close)
    );
    if (tr > 0 && Number.isFinite(tr)) trs.push(tr);
  }
  if (trs.length === 0) return Math.max(fallbackPrice * 0.0025, 0.0001);
  const slice = trs.slice(-14);
  return slice.reduce((acc, v) => acc + v, 0) / slice.length;
}

/**
 * Finds recent swing highs and swing lows from actual OHLC candles (3-bar pivots).
 */
export function findRecentSwings(candles: Candle[], lookback = 60): {
  swingHighs: number[];
  swingLows: number[];
} {
  const slice = candles.slice(-Math.max(10, lookback));
  const swingHighs: number[] = [];
  const swingLows: number[] = [];
  for (let i = 2; i < slice.length - 1; i++) {
    const prev2 = slice[i - 2];
    const prev = slice[i - 1];
    const cur = slice[i];
    const next = slice[i + 1];
    if (cur.high >= prev.high && cur.high >= prev2.high && cur.high >= next.high) {
      swingHighs.push(cur.high);
    }
    if (cur.low <= prev.low && cur.low <= prev2.low && cur.low <= next.low) {
      swingLows.push(cur.low);
    }
  }
  return { swingHighs, swingLows };
}

/**
 * Computes institutional-grade automatic SL and TP levels from real OHLC candles:
 * - Combines recent swing high/low structure, ATR(14) volatility buffer, and nearest liquidity/S&R targets.
 * - Falls back cleanly to ATR volatility multiples when fewer candles exist.
 */
export function calculateAutoSlTp(params: {
  direction: OrderDirection;
  entryPrice: number;
  decimals: number;
  candles?: Candle[];
  rrTarget?: number;
  method?: AutoSlMethod;
  spreadPrice?: number;
}): AutoSlTpResult | null {
  const { direction, entryPrice, decimals } = params;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) return null;

  const candles = Array.isArray(params.candles) ? params.candles : [];
  const rrTarget = Math.max(1.0, Math.min(6.0, params.rrTarget ?? 2.0));
  const method: AutoSlMethod = params.method || 'ATR_STRUCTURE';
  const spread = Math.max(0, params.spreadPrice || 0);
  const atr = computeAtr14(candles, entryPrice);
  const minStopDist = Math.max(spread * 2.5, atr * 0.45, Math.pow(10, -decimals) * 3);
  const maxStopDist = Math.max(minStopDist * 4, atr * 3.8);

  const { swingHighs, swingLows } = findRecentSwings(candles, 70);
  const isBuy = direction === 'BUY';

  let slDist = atr * 1.4;
  let slExplanation = `ATR(14) × 1.4 volatility stop`;
  let methodUsed = 'ATR(14)';

  if (method !== 'ATR_ONLY' && candles.length >= 10) {
    const buffer = Math.max(spread * 1.5, atr * 0.28);
    if (isBuy) {
      const belowSwings = swingLows
        .filter((low) => low < entryPrice - spread)
        .sort((a, b) => b - a);
      const nearestSwing = belowSwings[0];
      if (nearestSwing !== undefined) {
        const candidateSl = nearestSwing - buffer;
        const candidateDist = entryPrice - candidateSl;
        if (candidateDist >= minStopDist && candidateDist <= maxStopDist) {
          slDist = candidateDist;
          slExplanation = `Below recent swing low (${nearestSwing.toFixed(decimals)}) + ATR buffer`;
          methodUsed = 'Swing Low + ATR';
        } else if (method === 'SWING_HL' && candidateDist > 0) {
          slDist = Math.max(minStopDist, Math.min(maxStopDist, candidateDist));
          slExplanation = `Structure-clamped swing low (${nearestSwing.toFixed(decimals)})`;
          methodUsed = 'Swing Low';
        }
      }
    } else {
      const aboveSwings = swingHighs
        .filter((high) => high > entryPrice + spread)
        .sort((a, b) => a - b);
      const nearestSwing = aboveSwings[0];
      if (nearestSwing !== undefined) {
        const candidateSl = nearestSwing + buffer;
        const candidateDist = candidateSl - entryPrice;
        if (candidateDist >= minStopDist && candidateDist <= maxStopDist) {
          slDist = candidateDist;
          slExplanation = `Above recent swing high (${nearestSwing.toFixed(decimals)}) + ATR buffer`;
          methodUsed = 'Swing High + ATR';
        } else if (method === 'SWING_HL' && candidateDist > 0) {
          slDist = Math.max(minStopDist, Math.min(maxStopDist, candidateDist));
          slExplanation = `Structure-clamped swing high (${nearestSwing.toFixed(decimals)})`;
          methodUsed = 'Swing High';
        }
      }
    }
  }

  slDist = Math.max(minStopDist, Math.min(maxStopDist, slDist));
  let tpDist = slDist * rrTarget;
  let tpExplanation = `1:${rrTarget.toFixed(1)} Risk-to-Reward target`;

  // Snap TP near opposing liquidity/S&R swing if close to our R:R target (preserves >= 1.2R)
  if (method !== 'ATR_ONLY' && candles.length >= 16) {
    if (isBuy) {
      const targetSwings = swingHighs
        .filter((h) => h > entryPrice + slDist * 1.3 && h <= entryPrice + slDist * (rrTarget + 1.2))
        .sort((a, b) => Math.abs(a - (entryPrice + tpDist)) - Math.abs(b - (entryPrice + tpDist)));
      const liqTarget = targetSwings[0];
      if (liqTarget !== undefined && Math.abs(liqTarget - (entryPrice + tpDist)) <= slDist * 0.65) {
        tpDist = liqTarget - entryPrice;
        tpExplanation = `Opposing swing liquidity (${liqTarget.toFixed(decimals)})`;
      }
    } else {
      const targetSwings = swingLows
        .filter((l) => l < entryPrice - slDist * 1.3 && l >= entryPrice - slDist * (rrTarget + 1.2))
        .sort((a, b) => Math.abs(a - (entryPrice - tpDist)) - Math.abs(b - (entryPrice - tpDist)));
      const liqTarget = targetSwings[0];
      if (liqTarget !== undefined && Math.abs(liqTarget - (entryPrice - tpDist)) <= slDist * 0.65) {
        tpDist = entryPrice - liqTarget;
        tpExplanation = `Opposing swing liquidity (${liqTarget.toFixed(decimals)})`;
      }
    }
  }

  const rawSl = isBuy ? entryPrice - slDist : entryPrice + slDist;
  const rawTp = isBuy ? entryPrice + tpDist : entryPrice - tpDist;
  const stopLoss = roundTo(rawSl, decimals);
  const takeProfit = roundTo(rawTp, decimals);
  const finalSlDist = Math.abs(entryPrice - stopLoss);
  const finalTpDist = Math.abs(takeProfit - entryPrice);
  const rrRatio = finalSlDist > 0 ? finalTpDist / finalSlDist : rrTarget;

  return {
    entryPrice: roundTo(entryPrice, decimals),
    stopLoss,
    takeProfit,
    slDistance: roundTo(finalSlDist, decimals),
    tpDistance: roundTo(finalTpDist, decimals),
    rrRatio: roundTo(rrRatio, 2),
    atr: roundTo(atr, decimals),
    methodUsed,
    slExplanation,
    tpExplanation,
  };
}

/**
 * Estimates USD value of a 1.0 price move for 1.0 lot/unit of a given instrument.
 * Matches standard Forex (100k contract), Metals (XAU=100, XAG=5000), Indices/Oil, and Crypto (1 unit).
 */
export function estimateUsdPerPriceUnit(params: {
  symbol: string;
  price: number;
  contractSize?: number;
  category?: string;
}): number {
  const sym = params.symbol.toUpperCase();
  const price = Math.max(0.00001, params.price || 1);
  const cs =
    params.contractSize && params.contractSize > 0
      ? params.contractSize
      : sym === 'XAUUSD'
      ? 100
      : sym === 'XAGUSD'
      ? 5000
      : params.category === 'CRYPTO'
      ? 1
      : params.category === 'INDEX'
      ? 1
      : 100_000;

  // For USD-base forex pairs (e.g. USDJPY, USDCHF, USDCAD), convert quote P&L back to USD
  if (sym.startsWith('USD') && !sym.endsWith('USD') && sym.length === 6) {
    return cs / price;
  }
  return cs;
}

export function calculateLotSizeFromRisk(params: {
  balanceUsd: number;
  riskPct: number;
  entryPrice: number;
  stopLoss: number;
  symbol: string;
  contractSize?: number;
  category?: string;
  minLot?: number;
  lotStep?: number;
}): number {
  const dist = Math.abs(params.entryPrice - params.stopLoss);
  if (!Number.isFinite(dist) || dist <= 0 || params.balanceUsd <= 0 || params.riskPct <= 0) {
    return params.minLot ?? 0.01;
  }
  const riskUsd = (params.balanceUsd * params.riskPct) / 100;
  const usdPerUnit = estimateUsdPerPriceUnit({
    symbol: params.symbol,
    price: params.entryPrice,
    contractSize: params.contractSize,
    category: params.category,
  });
  const lossPerLot = dist * usdPerUnit;
  if (!Number.isFinite(lossPerLot) || lossPerLot <= 0) return params.minLot ?? 0.01;

  const minLot = params.minLot ?? (params.category === 'CRYPTO' ? 0.0001 : 0.01);
  const step = params.lotStep ?? (params.category === 'CRYPTO' ? 0.0001 : 0.01);
  const raw = riskUsd / lossPerLot;
  const stepped = Math.floor(raw / step) * step;
  const maxLot = params.category === 'CRYPTO' ? 1000 : 100;
  return Number(Math.max(minLot, Math.min(maxLot, stepped)).toFixed(step < 0.001 ? 4 : 2));
}
