import { findInstrumentMeta, INSTRUMENTS, resolveMarketSymbol } from '../marketData.ts';
import type { MarketQuote } from '../../src/types/trading.ts';
import type {
  OrderDirection,
  OrderExecutionKind,
  RealAccountSnapshot,
  TradingAccountType,
} from './types.ts';

// Prevent accidental double-tap duplicate order within 3 seconds
const recentOrderCache = new Map<string, number>();

export interface RiskValidationParams {
  traderId: string;
  accountType: TradingAccountType;
  symbol: string;
  orderKind: OrderExecutionKind;
  direction: OrderDirection;
  volume: number;
  entryPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  source: 'MANUAL' | 'AI_AUTO' | 'ON_TAP';
  quote: MarketQuote | null;
  realSnapshot?: RealAccountSnapshot | null;
  demoFreeMargin?: number;
  idempotencyKey?: string;
}

export function validateOrderRiskAndParams(params: RiskValidationParams): {
  symbol: string;
  decimals: number;
  volume: number;
  stopLoss: number | null;
  takeProfit: number | null;
  entryPrice: number | null;
} {
  const rawSymbol = params.symbol.trim().toUpperCase();
  const canonical = resolveMarketSymbol(rawSymbol);
  const inst =
    findInstrumentMeta(canonical) ||
    findInstrumentMeta(rawSymbol) ||
    INSTRUMENTS.find((i) => i.symbol === canonical || i.symbol === rawSymbol);
  if (!inst) {
    throw new Error(`Unsupported instrument "${rawSymbol}". Select a valid instrument.`);
  }
  const symbol = inst.symbol;

  // Idempotency / duplicate tap guard (3 seconds window)
  const dedupKey = params.idempotencyKey
    ? `idem:${params.traderId}:${params.idempotencyKey}`
    : `${params.traderId}:${params.accountType}:${symbol}:${params.orderKind}:${params.direction}:${params.volume}:${params.source}`;
  const now = Date.now();
  const lastAt = recentOrderCache.get(dedupKey);
  if (lastAt && now - lastAt < 3000) {
    throw new Error('Duplicate order blocked (already submitted within the last 3 seconds).');
  }

  // Volume validation & lot step check
  const rawVolume = Number(params.volume);
  const minVol = inst.category === 'CRYPTO' ? 0.0001 : 0.01;
  const maxVol = inst.category === 'CRYPTO' ? 1000 : 100;
  const lotStep = inst.category === 'CRYPTO' ? 0.0001 : 0.01;
  if (!Number.isFinite(rawVolume) || rawVolume < minVol || rawVolume > maxVol) {
    throw new Error(`Lot / Volume must be between ${minVol} and ${maxVol} for ${symbol}.`);
  }
  const stepRatio = rawVolume / lotStep;
  if (Math.abs(stepRatio - Math.round(stepRatio)) > 1e-4) {
    throw new Error(`Lot size ${rawVolume} must follow step increment ${lotStep} for ${symbol}.`);
  }
  const volume = Number((Math.round(stepRatio) * lotStep).toFixed(inst.category === 'CRYPTO' ? 4 : 2));

  // Quote & market freshness validation
  if (!params.quote || !Number.isFinite(params.quote.price) || params.quote.price <= 0) {
    throw new Error(`Live market quote unavailable for ${symbol}. Cannot validate order price.`);
  }
  const quoteTs = params.quote.timestamp ? Date.parse(params.quote.timestamp) : NaN;
  if (Number.isFinite(quoteTs) && Date.now() - quoteTs > 120_000) {
    throw new Error(`Market quote for ${symbol} is stale (>120s). Refresh market data before trading.`);
  }

  let bid = Number.isFinite(params.quote.bid) && params.quote.bid > 0 ? params.quote.bid : params.quote.price;
  let ask = Number.isFinite(params.quote.ask) && params.quote.ask > 0 ? params.quote.ask : params.quote.price;
  if (bid > ask) {
    const mid = (bid + ask) / 2;
    bid = mid;
    ask = mid;
  }
  const refEntry =
    params.orderKind === 'MARKET'
      ? params.direction === 'BUY'
        ? ask
        : bid
      : Number(params.entryPrice);

  if (params.orderKind !== 'MARKET') {
    if (!Number.isFinite(refEntry) || refEntry <= 0) {
      throw new Error('Pending order requires a valid Entry Price.');
    }
    if (params.orderKind === 'BUY_LIMIT' && refEntry >= ask) {
      throw new Error(`BUY LIMIT price (${refEntry}) must be strictly below current Ask (${ask}).`);
    }
    if (params.orderKind === 'SELL_LIMIT' && refEntry <= bid) {
      throw new Error(`SELL LIMIT price (${refEntry}) must be strictly above current Bid (${bid}).`);
    }
    if (params.orderKind === 'BUY_STOP' && refEntry <= ask) {
      throw new Error(`BUY STOP price (${refEntry}) must be strictly above current Ask (${ask}).`);
    }
    if (params.orderKind === 'SELL_STOP' && refEntry >= bid) {
      throw new Error(`SELL STOP price (${refEntry}) must be strictly below current Bid (${bid}).`);
    }
  }

  const effectiveDirection: OrderDirection =
    params.orderKind === 'BUY_LIMIT' || params.orderKind === 'BUY_STOP'
      ? 'BUY'
      : params.orderKind === 'SELL_LIMIT' || params.orderKind === 'SELL_STOP'
      ? 'SELL'
      : params.direction;

  const sl =
    params.stopLoss !== undefined && params.stopLoss !== null && Number(params.stopLoss) > 0
      ? Number(Number(params.stopLoss).toFixed(inst.decimals))
      : null;
  const tp =
    params.takeProfit !== undefined && params.takeProfit !== null && Number(params.takeProfit) > 0
      ? Number(Number(params.takeProfit).toFixed(inst.decimals))
      : null;

  // Mandatory SL rule for Real Account AI Auto Trades
  if (params.accountType === 'REAL' && params.source === 'AI_AUTO' && sl === null) {
    throw new Error('Broker risk rule: Mandatory Stop Loss is required for Real Account AI Auto Trades.');
  }

  const minTick = Math.pow(10, -inst.decimals);
  if (sl !== null && tp !== null && Math.abs(sl - tp) < minTick) {
    throw new Error('Stop Loss and Take Profit must be distinct price levels.');
  }

  if (sl !== null) {
    if (Math.abs(sl - refEntry) < minTick) {
      throw new Error(`Stop Loss (${sl}) must be distinct from Entry (${refEntry.toFixed(inst.decimals)}).`);
    }
    if (effectiveDirection === 'BUY' && sl >= refEntry) {
      throw new Error(`Invalid Stop Loss (${sl}): Must be strictly below BUY price (${refEntry.toFixed(inst.decimals)}).`);
    }
    if (effectiveDirection === 'SELL' && sl <= refEntry) {
      throw new Error(`Invalid Stop Loss (${sl}): Must be strictly above SELL price (${refEntry.toFixed(inst.decimals)}).`);
    }
  }

  if (tp !== null) {
    if (Math.abs(tp - refEntry) < minTick) {
      throw new Error(`Take Profit (${tp}) must be distinct from Entry (${refEntry.toFixed(inst.decimals)}).`);
    }
    if (effectiveDirection === 'BUY' && tp <= refEntry) {
      throw new Error(`Invalid Take Profit (${tp}): Must be strictly above BUY price (${refEntry.toFixed(inst.decimals)}).`);
    }
    if (effectiveDirection === 'SELL' && tp >= refEntry) {
      throw new Error(`Invalid Take Profit (${tp}): Must be strictly below SELL price (${refEntry.toFixed(inst.decimals)}).`);
    }
  }

  // Account Free Margin check
  if (params.accountType === 'REAL') {
    if (!params.realSnapshot) {
      throw new Error('Real account snapshot is unavailable. Sync your Exness MT5 account.');
    }
    if (!params.realSnapshot.tradeAllowed) {
      throw new Error('Trading is disabled on this Exness MT5 account (check Investor Password vs Master Trading Password).');
    }
    if (params.realSnapshot.freeMargin <= 0) {
      throw new Error('Insufficient Free Margin on Real Exness MT5 account.');
    }
    // Check netting conflict for AI auto trades (never fight an open opposite manual trade on a NETTING account)
    if (params.source === 'AI_AUTO' && params.realSnapshot.marginMode === 'NETTING') {
      const opposingManual = params.realSnapshot.openPositions.find(
        (p) => p.symbol === symbol && p.direction !== effectiveDirection && p.source !== 'AI_AUTO'
      );
      if (opposingManual) {
        throw new Error(
          `Skipped AI order on NETTING account because an opposing Manual ${opposingManual.direction} position exists on ${symbol}.`
        );
      }
    }
  } else if (typeof params.demoFreeMargin === 'number' && params.demoFreeMargin <= 0) {
    throw new Error('Insufficient virtual margin on Demo account.');
  }

  recentOrderCache.set(dedupKey, now);
  if (recentOrderCache.size > 400) {
    const oldest = recentOrderCache.keys().next().value;
    if (oldest) recentOrderCache.delete(oldest);
  }

  return {
    symbol,
    decimals: inst.decimals,
    volume,
    stopLoss: sl,
    takeProfit: tp,
    entryPrice: params.orderKind === 'MARKET' ? null : Number(refEntry.toFixed(inst.decimals)),
  };
}
