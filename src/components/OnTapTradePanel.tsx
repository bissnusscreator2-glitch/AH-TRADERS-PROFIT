import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  calculateAutoSlTp,
  calculateLotSizeFromRisk,
  estimateUsdPerPriceUnit,
  type AutoSlMethod,
  type OrderPreviewLevels,
} from '../lib/autoSlTp';
import type { Candle } from '../types/trading';
import type {
  OrderDirection,
  OrderExecutionKind,
  TradingAccountType,
  TradingOverviewResponse,
} from '../types/mt5';

export interface OnTapTradePanelProps {
  open: boolean;
  onClose: () => void;
  symbol: string;
  decimals: number;
  contractSize?: number;
  category?: string;
  bidPrice: number;
  askPrice: number;
  candles?: Candle[];
  initialDirection?: OrderDirection;
  initialOrderKind?: OrderExecutionKind;
  initialEntryPrice?: number | null;
  activeTradingAccount: TradingAccountType;
  onActiveTradingAccountChange?: (mode: TradingAccountType) => void;
  tradingOverview?: TradingOverviewResponse | null;
  onOrderSuccess?: (overview: TradingOverviewResponse | null, message?: string) => void;
  onPreviewChange?: (preview: OrderPreviewLevels | null) => void;
}

type OrderCategory = 'MARKET' | 'LIMIT' | 'STOP';

const LOT_PRESETS = [0.01, 0.05, 0.1, 0.5, 1.0];
const RISK_PRESETS = [0.5, 1, 2, 3];
const RR_PRESETS = [1.5, 2, 3, 4];

function categoryFromKind(kind?: OrderExecutionKind): OrderCategory {
  if (kind === 'BUY_LIMIT' || kind === 'SELL_LIMIT') return 'LIMIT';
  if (kind === 'BUY_STOP' || kind === 'SELL_STOP') return 'STOP';
  return 'MARKET';
}

function directionFromKind(kind?: OrderExecutionKind): OrderDirection | null {
  if (kind === 'BUY_LIMIT' || kind === 'BUY_STOP') return 'BUY';
  if (kind === 'SELL_LIMIT' || kind === 'SELL_STOP') return 'SELL';
  return null;
}

function resolveOrderKind(category: OrderCategory, direction: OrderDirection): OrderExecutionKind {
  if (category === 'LIMIT') return direction === 'BUY' ? 'BUY_LIMIT' : 'SELL_LIMIT';
  if (category === 'STOP') return direction === 'BUY' ? 'BUY_STOP' : 'SELL_STOP';
  return 'MARKET';
}

function confirmButtonLabel(orderKind: OrderExecutionKind, direction: OrderDirection): string {
  if (orderKind === 'BUY_LIMIT') return 'PLACE BUY LIMIT';
  if (orderKind === 'SELL_LIMIT') return 'PLACE SELL LIMIT';
  if (orderKind === 'BUY_STOP') return 'PLACE BUY STOP';
  if (orderKind === 'SELL_STOP') return 'PLACE SELL STOP';
  return direction === 'BUY' ? 'BUY NOW' : 'SELL NOW';
}

export default function OnTapTradePanel({
  open,
  onClose,
  symbol,
  decimals,
  contractSize,
  category,
  bidPrice,
  askPrice,
  candles = [],
  initialDirection = 'BUY',
  initialOrderKind = 'MARKET',
  initialEntryPrice = null,
  activeTradingAccount,
  onActiveTradingAccountChange,
  tradingOverview,
  onOrderSuccess,
  onPreviewChange,
}: OnTapTradePanelProps) {
  const [direction, setDirection] = useState<OrderDirection>(
    directionFromKind(initialOrderKind) || initialDirection
  );
  const [orderCategory, setOrderCategory] = useState<OrderCategory>(
    categoryFromKind(initialOrderKind)
  );
  const [entryPriceInput, setEntryPriceInput] = useState<string>('');
  const [volumeInput, setVolumeInput] = useState<string>('0.01');
  const [riskPctInput, setRiskPctInput] = useState<string>('1');
  const [autoLot, setAutoLot] = useState<boolean>(false);
  const [autoSlTp, setAutoSlTp] = useState<boolean>(true);
  const [autoMethod, setAutoMethod] = useState<AutoSlMethod>('ATR_STRUCTURE');
  const [rrTarget, setRrTarget] = useState<number>(2);
  const [slInput, setSlInput] = useState<string>('');
  const [tpInput, setTpInput] = useState<string>('');
  const [slTouched, setSlTouched] = useState<boolean>(false);
  const [tpTouched, setTpTouched] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [rendered, setRendered] = useState<boolean>(open);
  const [visible, setVisible] = useState<boolean>(false);
  const [sheetDragY, setSheetDragY] = useState<number>(0);

  const dragStartYRef = useRef<number | null>(null);
  const lastSymbolRef = useRef<string>(symbol);
  const submittingLockRef = useRef<boolean>(false);

  const effOrderKind: OrderExecutionKind = useMemo(
    () => resolveOrderKind(orderCategory, direction),
    [orderCategory, direction]
  );
  const isPending = orderCategory !== 'MARKET';

  const isReal = activeTradingAccount === 'REAL';
  const liveEnabled = Boolean(tradingOverview?.liveIntegrationEnabled);
  const realConnected = Boolean(tradingOverview?.real.connected);
  const snapshot = isReal ? tradingOverview?.real.snapshot : tradingOverview?.demo.snapshot;
  const balance = snapshot?.balance ?? 0;
  const freeMargin = snapshot?.freeMargin ?? 0;
  const spreadPrice = bidPrice > 0 && askPrice > bidPrice ? askPrice - bidPrice : 0;

  // Smooth enter/exit slide animation
  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = requestAnimationFrame(() => {
        setVisible(true);
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    setSheetDragY(0);
    const t = window.setTimeout(() => setRendered(false), 260);
    return () => clearTimeout(t);
  }, [open]);

  // Sync direction / order kind / entry price when panel opens or chart symbol changes
  useEffect(() => {
    if (!open) return;
    const nextDir = directionFromKind(initialOrderKind) || initialDirection;
    setDirection(nextDir);
    setOrderCategory(categoryFromKind(initialOrderKind));
    setFeedback(null);
    if (initialEntryPrice && initialEntryPrice > 0) {
      setEntryPriceInput(initialEntryPrice.toFixed(decimals));
    } else if (lastSymbolRef.current !== symbol) {
      setEntryPriceInput('');
      setSlTouched(false);
      setTpTouched(false);
    }
    lastSymbolRef.current = symbol;
  }, [open, initialDirection, initialOrderKind, initialEntryPrice, symbol, decimals]);

  // Escape key closes drawer
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const effectiveEntryPrice = useMemo(() => {
    if (isPending) {
      const parsed = Number(entryPriceInput);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    if (direction === 'BUY') return askPrice > 0 ? askPrice : bidPrice;
    return bidPrice > 0 ? bidPrice : askPrice;
  }, [isPending, entryPriceInput, direction, askPrice, bidPrice]);

  // Default smart pending offset when switching to LIMIT or STOP
  const seedPendingEntry = useCallback(
    (nextCat: OrderCategory, nextDir: OrderDirection) => {
      if (nextCat === 'MARKET') return;
      const baseRef = nextDir === 'BUY' ? askPrice : bidPrice;
      if (baseRef <= 0) return;
      const lastBar = candles[candles.length - 1];
      const barMove = lastBar ? Math.abs(lastBar.high - lastBar.low) : 0;
      const step = Math.max(spreadPrice * 5, barMove * 0.8, baseRef * 0.0012, Math.pow(10, -decimals) * 10);
      let suggested = baseRef;
      if (nextCat === 'LIMIT') {
        suggested = nextDir === 'BUY' ? baseRef - step : baseRef + step;
      } else {
        suggested = nextDir === 'BUY' ? baseRef + step : baseRef - step;
      }
      setEntryPriceInput(suggested.toFixed(decimals));
    },
    [askPrice, bidPrice, candles, decimals, spreadPrice]
  );

  // Auto SL/TP calculation from real chart candles
  const autoPlan = useMemo(() => {
    if (effectiveEntryPrice <= 0) return null;
    return calculateAutoSlTp({
      direction,
      entryPrice: effectiveEntryPrice,
      decimals,
      candles,
      rrTarget,
      method: autoMethod,
      spreadPrice,
    });
  }, [autoMethod, candles, decimals, direction, effectiveEntryPrice, rrTarget, spreadPrice]);

  // Keep SL/TP inputs synchronized whenever Auto SL/TP is ON and user hasn't manually overridden them
  useEffect(() => {
    if (!open || !autoSlTp || !autoPlan) return;
    if (!slTouched) setSlInput(autoPlan.stopLoss.toFixed(decimals));
    if (!tpTouched) setTpInput(autoPlan.takeProfit.toFixed(decimals));
  }, [autoPlan, autoSlTp, decimals, open, slTouched, tpTouched]);

  const recalcAutoSlTpNow = () => {
    setSlTouched(false);
    setTpTouched(false);
    setAutoSlTp(true);
    if (autoPlan) {
      setSlInput(autoPlan.stopLoss.toFixed(decimals));
      setTpInput(autoPlan.takeProfit.toFixed(decimals));
    }
  };

  // Auto Lot Sizing from Risk %
  const parsedSl = slInput.trim() ? Number(slInput) : null;
  const parsedTp = tpInput.trim() ? Number(tpInput) : null;
  const riskPct = Number(riskPctInput);

  useEffect(() => {
    if (!open || !autoLot) return;
    if (!parsedSl || !Number.isFinite(parsedSl) || effectiveEntryPrice <= 0 || balance <= 0) return;
    if (!Number.isFinite(riskPct) || riskPct <= 0) return;
    const computedLot = calculateLotSizeFromRisk({
      balanceUsd: balance,
      riskPct,
      entryPrice: effectiveEntryPrice,
      stopLoss: parsedSl,
      symbol,
      contractSize,
      category,
    });
    setVolumeInput(String(computedLot));
  }, [autoLot, balance, category, contractSize, effectiveEntryPrice, open, parsedSl, riskPct, symbol]);

  const vol = Number(volumeInput);

  const financials = useMemo(() => {
    const usdPerUnit = estimateUsdPerPriceUnit({
      symbol,
      price: effectiveEntryPrice || askPrice || bidPrice || 1,
      contractSize,
      category,
    });
    const safeVol = Number.isFinite(vol) && vol > 0 ? vol : 0;
    const leverage =
      snapshot && 'leverage' in snapshot && typeof snapshot.leverage === 'number' && snapshot.leverage > 0
        ? snapshot.leverage
        : 100;
    const estMargin =
      safeVol > 0 && effectiveEntryPrice > 0
        ? (safeVol * (contractSize && contractSize > 0 ? contractSize : category === 'CRYPTO' ? 1 : symbol === 'XAUUSD' ? 100 : symbol === 'XAGUSD' ? 5000 : category === 'INDEX' ? 1 : 100_000) * effectiveEntryPrice) / leverage
        : null;

    const slDist =
      parsedSl && Number.isFinite(parsedSl) && effectiveEntryPrice > 0
        ? direction === 'BUY'
          ? effectiveEntryPrice - parsedSl
          : parsedSl - effectiveEntryPrice
        : null;
    const tpDist =
      parsedTp && Number.isFinite(parsedTp) && effectiveEntryPrice > 0
        ? direction === 'BUY'
          ? parsedTp - effectiveEntryPrice
          : effectiveEntryPrice - parsedTp
        : null;

    const estLossUsd = slDist !== null && slDist > 0 && safeVol > 0 ? slDist * usdPerUnit * safeVol : null;
    const estProfitUsd = tpDist !== null && tpDist > 0 && safeVol > 0 ? tpDist * usdPerUnit * safeVol : null;
    const rrRatio = slDist !== null && slDist > 0 && tpDist !== null && tpDist > 0 ? tpDist / slDist : null;
    const effRiskPct =
      estLossUsd !== null && balance > 0 ? (estLossUsd / balance) * 100 : null;

    return { estMargin, estLossUsd, estProfitUsd, rrRatio, effRiskPct };
  }, [askPrice, balance, bidPrice, category, contractSize, direction, effectiveEntryPrice, parsedSl, parsedTp, snapshot, symbol, vol]);

  // Real-time chart preview sync (Entry / SL / TP lines + R:R shaded zones)
  useEffect(() => {
    if (!onPreviewChange) return;
    if (!open || effectiveEntryPrice <= 0) {
      onPreviewChange(null);
      return;
    }
    onPreviewChange({
      symbol,
      direction,
      orderKind: effOrderKind,
      entryPrice: effectiveEntryPrice,
      stopLoss: parsedSl && Number.isFinite(parsedSl) && parsedSl > 0 ? parsedSl : null,
      takeProfit: parsedTp && Number.isFinite(parsedTp) && parsedTp > 0 ? parsedTp : null,
    });
  }, [direction, effOrderKind, effectiveEntryPrice, onPreviewChange, open, parsedSl, parsedTp, symbol]);

  useEffect(() => {
    return () => {
      onPreviewChange?.(null);
    };
  }, [onPreviewChange]);

  const realBlockedMessage = isReal
    ? !liveEnabled
      ? 'Live integration is disabled by Admin. Switch to DEMO to trade.'
      : !realConnected
      ? 'REAL account is not connected. Verify & connect your Real account first (no Demo fallback).'
      : null
    : null;

  // Strict real-time validation
  const validationError = useMemo<string | null>(() => {
    if (realBlockedMessage) return realBlockedMessage;
    const minLot = category === 'CRYPTO' ? 0.0001 : 0.01;
    const maxLot = category === 'CRYPTO' ? 1000 : 100;
    if (!Number.isFinite(vol) || vol < minLot || vol > maxLot) {
      return `Lot size must be between ${minLot} and ${maxLot}.`;
    }
    if (effectiveEntryPrice <= 0) {
      return 'Live market price unavailable for this symbol.';
    }
    if (isPending) {
      const p = Number(entryPriceInput);
      if (!Number.isFinite(p) || p <= 0) return 'Enter a valid trigger Entry Price.';
      if (effOrderKind === 'BUY_LIMIT' && askPrice > 0 && p >= askPrice) {
        return `Buy Limit (${p.toFixed(decimals)}) must be below Ask (${askPrice.toFixed(decimals)}).`;
      }
      if (effOrderKind === 'SELL_LIMIT' && bidPrice > 0 && p <= bidPrice) {
        return `Sell Limit (${p.toFixed(decimals)}) must be above Bid (${bidPrice.toFixed(decimals)}).`;
      }
      if (effOrderKind === 'BUY_STOP' && askPrice > 0 && p <= askPrice) {
        return `Buy Stop (${p.toFixed(decimals)}) must be above Ask (${askPrice.toFixed(decimals)}).`;
      }
      if (effOrderKind === 'SELL_STOP' && bidPrice > 0 && p >= bidPrice) {
        return `Sell Stop (${p.toFixed(decimals)}) must be below Bid (${bidPrice.toFixed(decimals)}).`;
      }
    }
    const minTick = Math.pow(10, -decimals);
    if (parsedSl !== null && parsedTp !== null && Math.abs(parsedSl - parsedTp) < minTick) {
      return 'Stop Loss and Take Profit must be distinct prices.';
    }
    if (parsedSl !== null) {
      if (!Number.isFinite(parsedSl) || parsedSl <= 0) return 'Invalid Stop Loss price.';
      if (direction === 'BUY' && parsedSl >= effectiveEntryPrice) {
        return `BUY Stop Loss must be below entry (${effectiveEntryPrice.toFixed(decimals)}).`;
      }
      if (direction === 'SELL' && parsedSl <= effectiveEntryPrice) {
        return `SELL Stop Loss must be above entry (${effectiveEntryPrice.toFixed(decimals)}).`;
      }
    }
    if (parsedTp !== null) {
      if (!Number.isFinite(parsedTp) || parsedTp <= 0) return 'Invalid Take Profit price.';
      if (direction === 'BUY' && parsedTp <= effectiveEntryPrice) {
        return `BUY Take Profit must be above entry (${effectiveEntryPrice.toFixed(decimals)}).`;
      }
      if (direction === 'SELL' && parsedTp >= effectiveEntryPrice) {
        return `SELL Take Profit must be below entry (${effectiveEntryPrice.toFixed(decimals)}).`;
      }
    }
    if (snapshot && snapshot.freeMargin <= 0) {
      return 'Insufficient Free Margin available.';
    }
    return null;
  }, [
    askPrice,
    bidPrice,
    category,
    decimals,
    direction,
    effOrderKind,
    effectiveEntryPrice,
    entryPriceInput,
    isPending,
    parsedSl,
    parsedTp,
    realBlockedMessage,
    snapshot,
    vol,
  ]);

  const handleConfirmExecute = async () => {
    if (submittingLockRef.current || submitting) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setFeedback({ ok: false, text: 'You are offline. Order execution disabled.' });
      return;
    }
    if (validationError) {
      setFeedback({ ok: false, text: validationError });
      return;
    }

    submittingLockRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    try {
      const payload = {
        accountType: activeTradingAccount,
        symbol,
        orderKind: effOrderKind,
        direction,
        volume: vol,
        ...(isPending ? { entryPrice: Number(entryPriceInput) } : {}),
        stopLoss: parsedSl && Number.isFinite(parsedSl) && parsedSl > 0 ? parsedSl : null,
        takeProfit: parsedTp && Number.isFinite(parsedTp) && parsedTp > 0 ? parsedTp : null,
        idempotencyKey: `ah_ord_${activeTradingAccount}_${symbol}_${effOrderKind}_${direction}_${vol}_${Date.now()}`,
      };

      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        overview?: TradingOverviewResponse;
      }>('/api/trading/order', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(res.message || 'Order was not confirmed by trading backend.');
      }

      const okMsg =
        res.message ||
        `${activeTradingAccount} ${confirmButtonLabel(effOrderKind, direction)} ${vol} ${symbol} confirmed.`;
      onOrderSuccess?.(res.overview || null, okMsg);
      onPreviewChange?.(null);
      setSlTouched(false);
      setTpTouched(false);
      onClose();
    } catch (err) {
      // Stay open and surface actual backend error
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Order execution failed.',
      });
    } finally {
      setSubmitting(false);
      submittingLockRef.current = false;
    }
  };

  if (!rendered) return null;

  const isBuy = direction === 'BUY';
  const finalLabel = confirmButtonLabel(effOrderKind, direction);

  const handleSheetTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    dragStartYRef.current = e.touches[0].clientY;
  };
  const handleSheetTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const dy = e.touches[0].clientY - dragStartYRef.current;
    if (dy > 0) setSheetDragY(dy);
  };
  const handleSheetTouchEnd = () => {
    if (sheetDragY > 90) onClose();
    setSheetDragY(0);
    dragStartYRef.current = null;
  };

  const panelContent = (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="flex flex-col h-full max-h-full overflow-hidden bg-[#0B0B0D] text-[#F5F5F5]"
    >
      {/* Mobile Drag Handle */}
      <div
        className="md:hidden pt-2 pb-1 flex justify-center shrink-0 cursor-grab active:cursor-grabbing touch-none"
        onTouchStart={handleSheetTouchStart}
        onTouchMove={handleSheetTouchMove}
        onTouchEnd={handleSheetTouchEnd}
      >
        <div className="w-11 h-1.5 rounded-full bg-[#3A301F]" />
      </div>

      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-[#302719] flex items-center justify-between gap-2 shrink-0 bg-[#0F0F12]">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-display text-sm sm:text-base font-bold text-[#F5D76E] truncate">
              {symbol}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded font-mono text-[9px] font-bold ${
                isBuy ? 'bg-[#00D68F] text-[#050505]' : 'bg-[#FF4D5A] text-white'
              }`}
            >
              {isPending ? effOrderKind.replace('_', ' ') : `MARKET ${direction}`}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-[#A6A6A6] tabular-nums">
            <span>
              Bid <strong className="text-[#FF7A85]">{bidPrice > 0 ? bidPrice.toFixed(decimals) : '—'}</strong>
            </span>
            <span>
              Ask <strong className="text-[#00D68F]">{askPrice > 0 ? askPrice.toFixed(decimals) : '—'}</strong>
            </span>
            <span>
              Sprd {spreadPrice > 0 ? spreadPrice.toFixed(decimals) : '—'}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close order panel"
          className="w-8 h-8 rounded-lg bg-[#16161A] border border-[#302719] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5F5F5] flex items-center justify-center cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Order Form */}
      <div className="flex-1 overflow-y-auto overscroll-contain px-3.5 py-3 space-y-3 text-xs">
        {/* Account Switcher (Demo vs Real) */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#A6A6A6]">Trading Account</span>
          <div className="inline-flex rounded-lg border border-[#302719] bg-[#050505] p-0.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => {
                onActiveTradingAccountChange?.('DEMO');
                setFeedback(null);
              }}
              className={`h-7 px-3 rounded cursor-pointer font-bold transition-colors ${
                activeTradingAccount === 'DEMO'
                  ? 'bg-[#D4AF37] text-[#050505]'
                  : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              DEMO
            </button>
            <button
              type="button"
              onClick={() => {
                onActiveTradingAccountChange?.('REAL');
                setFeedback(null);
              }}
              className={`h-7 px-3 rounded cursor-pointer font-bold inline-flex items-center gap-1 transition-colors ${
                activeTradingAccount === 'REAL'
                  ? realBlockedMessage
                    ? 'bg-[#FF4D5A]/20 text-[#FF4D5A] border border-[#FF4D5A]/50'
                    : 'bg-[#00D68F] text-[#050505]'
                  : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              {(!liveEnabled || !realConnected) && <Lock className="w-2.5 h-2.5" />}
              <span>REAL</span>
            </button>
          </div>
        </div>

        {/* Account Metrics Strip */}
        <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
          <div className="rounded-lg bg-[#050505] border border-[#302719] px-2 py-1.5">
            <div className="text-[#8E8E8E] text-[9px]">BALANCE</div>
            <div className="font-bold text-[#F5F5F5] tabular-nums truncate">
              {snapshot ? `$${snapshot.balance.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#050505] border border-[#302719] px-2 py-1.5">
            <div className="text-[#8E8E8E] text-[9px]">AVAIL MARGIN</div>
            <div className="font-bold text-[#00D68F] tabular-nums truncate">
              {snapshot ? `$${freeMargin.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#050505] border border-[#302719] px-2 py-1.5">
            <div className="text-[#8E8E8E] text-[9px]">EST. MARGIN</div>
            <div className="font-bold text-[#F5D76E] tabular-nums truncate">
              {financials.estMargin !== null ? `$${financials.estMargin.toFixed(2)}` : '—'}
            </div>
          </div>
        </div>

        {/* BUY / SELL Direction Selector */}
        <div className="grid grid-cols-2 gap-1.5 font-mono">
          <button
            type="button"
            onClick={() => {
              setDirection('BUY');
              setSlTouched(false);
              setTpTouched(false);
              setFeedback(null);
              if (orderCategory !== 'MARKET') seedPendingEntry(orderCategory, 'BUY');
            }}
            className={`h-10 rounded-lg border font-bold text-xs flex flex-col items-center justify-center cursor-pointer transition-colors ${
              isBuy
                ? 'border-[#00D68F] bg-[#00D68F]/18 text-[#00D68F]'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
            }`}
          >
            <span className="inline-flex items-center gap-1 leading-none">
              <TrendingUp className="w-3.5 h-3.5" />
              <span>BUY</span>
            </span>
            <span className="text-[10px] tabular-nums mt-0.5">
              {askPrice > 0 ? askPrice.toFixed(decimals) : '—'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDirection('SELL');
              setSlTouched(false);
              setTpTouched(false);
              setFeedback(null);
              if (orderCategory !== 'MARKET') seedPendingEntry(orderCategory, 'SELL');
            }}
            className={`h-10 rounded-lg border font-bold text-xs flex flex-col items-center justify-center cursor-pointer transition-colors ${
              !isBuy
                ? 'border-[#FF4D5A] bg-[#FF4D5A]/18 text-[#FF4D5A]'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
            }`}
          >
            <span className="inline-flex items-center gap-1 leading-none">
              <TrendingDown className="w-3.5 h-3.5" />
              <span>SELL</span>
            </span>
            <span className="text-[10px] tabular-nums mt-0.5">
              {bidPrice > 0 ? bidPrice.toFixed(decimals) : '—'}
            </span>
          </button>
        </div>

        {/* Order Type Selector: MARKET / LIMIT / STOP */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
            <span>ORDER TYPE</span>
            <span className="text-[#F5D76E]">
              {isPending ? `${direction} ${orderCategory}` : `MARKET ${direction}`}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
            {(
              [
                ['MARKET', `Market ${direction}`],
                ['LIMIT', `${direction} Limit`],
                ['STOP', `${direction} Stop`],
              ] as Array<[OrderCategory, string]>
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setOrderCategory(cat);
                  setFeedback(null);
                  setSlTouched(false);
                  setTpTouched(false);
                  if (cat !== 'MARKET') seedPendingEntry(cat, direction);
                }}
                className={`h-8 rounded-lg border font-semibold cursor-pointer transition-colors ${
                  orderCategory === cat
                    ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                    : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Entry Price */}
        <div className="space-y-1 font-mono">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[#A6A6A6]">
              {isPending ? 'ENTRY PRICE (TRIGGER)' : 'EST. EXECUTION PRICE'}
            </span>
            {isPending && (
              <span className="text-[#F5D76E]">
                {effOrderKind === 'BUY_LIMIT'
                  ? `< ${askPrice.toFixed(decimals)}`
                  : effOrderKind === 'SELL_LIMIT'
                  ? `> ${bidPrice.toFixed(decimals)}`
                  : effOrderKind === 'BUY_STOP'
                  ? `> ${askPrice.toFixed(decimals)}`
                  : `< ${bidPrice.toFixed(decimals)}`}
              </span>
            )}
          </div>
          {isPending ? (
            <input
              type="number"
              step="any"
              value={entryPriceInput}
              onChange={(e) => {
                setEntryPriceInput(e.target.value);
                setFeedback(null);
              }}
              placeholder={effectiveEntryPrice.toFixed(decimals)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#050505] border border-[#D4AF37]/60 focus:border-[#D4AF37] text-xs text-[#F5D76E] font-bold tabular-nums focus:outline-none"
            />
          ) : (
            <div className="h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] flex items-center justify-between text-xs tabular-nums">
              <span className="text-[#F5D76E] font-bold">
                {effectiveEntryPrice > 0 ? effectiveEntryPrice.toFixed(decimals) : '—'}
              </span>
              <span className="text-[10px] text-[#8E8E8E]">
                {isBuy ? 'Ask Fill' : 'Bid Fill'}
              </span>
            </div>
          )}
        </div>

        {/* Lot Size + Risk % Auto Sizing */}
        <div className="space-y-1.5 font-mono">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[#A6A6A6]">LOT SIZE / RISK %</span>
            <button
              type="button"
              onClick={() => setAutoLot((v) => !v)}
              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold cursor-pointer ${
                autoLot
                  ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                  : 'border-[#302719] bg-[#050505] text-[#8E8E8E]'
              }`}
            >
              AUTO LOT {autoLot ? 'ON' : 'OFF'}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <input
                type="number"
                step={category === 'CRYPTO' ? '0.0001' : '0.01'}
                min={category === 'CRYPTO' ? '0.0001' : '0.01'}
                value={volumeInput}
                onChange={(e) => {
                  setAutoLot(false);
                  setVolumeInput(e.target.value);
                  setFeedback(null);
                }}
                aria-label="Lot size"
                className="w-full h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-xs text-[#F5F5F5] font-bold tabular-nums focus:outline-none"
              />
              <div className="mt-1 grid grid-cols-5 gap-1">
                {LOT_PRESETS.map((lot) => (
                  <button
                    key={lot}
                    type="button"
                    onClick={() => {
                      setAutoLot(false);
                      setVolumeInput(String(lot));
                    }}
                    className={`h-6 rounded border text-[9px] cursor-pointer ${
                      Number(volumeInput) === lot
                        ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                        : 'border-[#302719] bg-[#050505] text-[#8E8E8E]'
                    }`}
                  >
                    {lot}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="relative">
                <input
                  type="number"
                  step="0.25"
                  min="0.1"
                  max="20"
                  value={riskPctInput}
                  onChange={(e) => {
                    setRiskPctInput(e.target.value);
                    setAutoLot(true);
                  }}
                  aria-label="Risk percentage"
                  className="w-full h-9 pl-2.5 pr-6 rounded-lg bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-xs text-[#F5D76E] font-bold tabular-nums focus:outline-none"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-[#8E8E8E]">%</span>
              </div>
              <div className="mt-1 grid grid-cols-4 gap-1">
                {RISK_PRESETS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setRiskPctInput(String(r));
                      setAutoLot(true);
                    }}
                    className={`h-6 rounded border text-[9px] cursor-pointer ${
                      Number(riskPctInput) === r && autoLot
                        ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                        : 'border-[#302719] bg-[#050505] text-[#8E8E8E]'
                    }`}
                  >
                    {r}%
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Automatic & Manual SL / TP Section */}
        <div className="rounded-xl border border-[#302719] bg-[#08080A] p-2.5 space-y-2 font-mono">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[10px] font-bold text-[#F5D76E] inline-flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-[#D4AF37]" />
              <span>SL / TP PROTECTION</span>
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const next = !autoSlTp;
                  setAutoSlTp(next);
                  if (next) recalcAutoSlTpNow();
                }}
                className={`h-6 px-2 rounded border text-[9px] font-bold cursor-pointer ${
                  autoSlTp
                    ? 'border-[#00D68F]/60 bg-[#071D15] text-[#00D68F]'
                    : 'border-[#302719] bg-[#050505] text-[#8E8E8E]'
                }`}
              >
                AUTO {autoSlTp ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={recalcAutoSlTpNow}
                title="Recalculate Auto SL & TP from current chart structure"
                className="h-6 px-1.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            </div>
          </div>

          {autoSlTp && (
            <div className="flex flex-wrap items-center justify-between gap-1 text-[9px]">
              <div className="inline-flex gap-1">
                {(
                  [
                    ['ATR_STRUCTURE', 'Swing+ATR'],
                    ['SWING_HL', 'Swing H/L'],
                    ['ATR_ONLY', 'ATR(14)'],
                  ] as Array<[AutoSlMethod, string]>
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setAutoMethod(m);
                      setSlTouched(false);
                      setTpTouched(false);
                    }}
                    className={`px-1.5 py-0.5 rounded border cursor-pointer ${
                      autoMethod === m
                        ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                        : 'border-[#302719] bg-[#050505] text-[#8E8E8E]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="inline-flex gap-1">
                {RR_PRESETS.map((rr) => (
                  <button
                    key={rr}
                    type="button"
                    onClick={() => {
                      setRrTarget(rr);
                      setTpTouched(false);
                    }}
                    className={`px-1.5 py-0.5 rounded border cursor-pointer ${
                      rrTarget === rr
                        ? 'border-[#00D68F] bg-[#071D15] text-[#00D68F]'
                        : 'border-[#302719] bg-[#050505] text-[#8E8E8E]'
                    }`}
                  >
                    1:{rr}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[#FF4D5A] font-semibold">Stop Loss</span>
                <button
                  type="button"
                  onClick={() => {
                    setSlTouched(true);
                    setSlInput('');
                  }}
                  className="text-[9px] text-[#8E8E8E] hover:text-[#FF4D5A] cursor-pointer"
                >
                  Clear
                </button>
              </div>
              <input
                type="number"
                step="any"
                value={slInput}
                onChange={(e) => {
                  setSlTouched(true);
                  setSlInput(e.target.value);
                  setFeedback(null);
                }}
                placeholder="Manual SL"
                className="w-full h-9 px-2.5 rounded-lg bg-[#050505] border border-[#FF4D5A]/50 focus:border-[#FF4D5A] text-xs text-[#F5F5F5] tabular-nums focus:outline-none"
              />
            </label>

            <label className="space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[#00D68F] font-semibold">Take Profit</span>
                <button
                  type="button"
                  onClick={() => {
                    setTpTouched(true);
                    setTpInput('');
                  }}
                  className="text-[9px] text-[#8E8E8E] hover:text-[#00D68F] cursor-pointer"
                >
                  Clear
                </button>
              </div>
              <input
                type="number"
                step="any"
                value={tpInput}
                onChange={(e) => {
                  setTpTouched(true);
                  setTpInput(e.target.value);
                  setFeedback(null);
                }}
                placeholder="Manual TP"
                className="w-full h-9 px-2.5 rounded-lg bg-[#050505] border border-[#00D68F]/50 focus:border-[#00D68F] text-xs text-[#F5F5F5] tabular-nums focus:outline-none"
              />
            </label>
          </div>

          {autoSlTp && autoPlan && !slTouched && !tpTouched && (
            <div className="text-[9px] text-[#A6A6A6] leading-snug">
              SL: {autoPlan.slExplanation} · TP: {autoPlan.tpExplanation}
            </div>
          )}
        </div>

        {/* Live Risk / Reward Summary Card */}
        <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
          <div className="rounded-lg border border-[#FF4D5A]/35 bg-[#1A0B0D] px-2 py-1.5">
            <div className="text-[9px] text-[#FF8A93]">EST. LOSS</div>
            <div className="font-bold text-[#FF4D5A] tabular-nums">
              {financials.estLossUsd !== null ? `-$${financials.estLossUsd.toFixed(2)}` : '—'}
            </div>
            <div className="text-[9px] text-[#A6A6A6]">
              {financials.effRiskPct !== null ? `${financials.effRiskPct.toFixed(2)}% bal` : 'No SL'}
            </div>
          </div>

          <div className="rounded-lg border border-[#D4AF37]/40 bg-[#17130A] px-2 py-1.5 text-center">
            <div className="text-[9px] text-[#F5D76E]">R : R RATIO</div>
            <div className="font-bold text-sm text-[#F5D76E] tabular-nums">
              {financials.rrRatio !== null ? `1:${financials.rrRatio.toFixed(2)}` : '—'}
            </div>
            <div className="text-[9px] text-[#A6A6A6]">{vol || 0} lots</div>
          </div>

          <div className="rounded-lg border border-[#00D68F]/35 bg-[#071D15] px-2 py-1.5 text-right">
            <div className="text-[9px] text-[#6EE7B7]">EST. PROFIT</div>
            <div className="font-bold text-[#00D68F] tabular-nums">
              {financials.estProfitUsd !== null ? `+$${financials.estProfitUsd.toFixed(2)}` : '—'}
            </div>
            <div className="text-[9px] text-[#A6A6A6]">
              {financials.estProfitUsd !== null && balance > 0
                ? `+${((financials.estProfitUsd / balance) * 100).toFixed(2)}%`
                : 'No TP'}
            </div>
          </div>
        </div>

        {/* Inline Validation Warning or Backend Error */}
        {validationError && !feedback && (
          <div className="p-2 rounded-lg border border-[#F59E0B]/50 bg-[#1A1306] text-[10px] font-mono text-[#F5D76E] flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#F59E0B]" />
            <span>{validationError}</span>
          </div>
        )}

        {feedback && (
          <div
            className={`p-2 rounded-lg border text-[11px] font-mono flex items-start gap-1.5 ${
              feedback.ok
                ? 'border-[#00D68F]/50 bg-[#071D15] text-[#00D68F]'
                : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </div>

      {/* Fixed Final Confirmation Footer */}
      <div className="px-3.5 py-2.5 border-t border-[#302719] bg-[#0F0F12] space-y-1.5 shrink-0">
        <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="w-3 h-3 text-[#D4AF37]" />
            <span>{activeTradingAccount} · Backend Verified</span>
          </span>
          <span className="tabular-nums text-[#F5D76E]">
            {symbol} {vol || 0} @ {effectiveEntryPrice > 0 ? effectiveEntryPrice.toFixed(decimals) : '—'}
          </span>
        </div>
        <button
          type="button"
          disabled={Boolean(validationError) || submitting}
          onClick={() => void handleConfirmExecute()}
          className={`w-full h-11 rounded-xl font-mono text-sm font-extrabold tracking-wide inline-flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-45 disabled:cursor-not-allowed shadow-lg ${
            isBuy
              ? 'bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505]'
              : 'bg-[#FF4D5A] hover:bg-[#FF6470] text-white'
          }`}
        >
          {submitting && <RefreshCw className="w-4 h-4 animate-spin" />}
          <span>{submitting ? 'EXECUTING...' : finalLabel}</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Mobile Bottom Sheet (slides above fixed 48px mobile bottom navigation bar) */}
      <div
        className={`md:hidden fixed inset-0 z-[70] transition-opacity duration-200 ${
          visible ? 'opacity-100 pointer-events-auto bg-black/60 backdrop-blur-[2px]' : 'opacity-0 pointer-events-none'
        }`}
        onClick={onClose}
      >
        <div
          style={{
            transform: visible ? `translateY(${sheetDragY}px)` : 'translateY(100%)',
          }}
          className="fixed left-0 right-0 bottom-[calc(48px+env(safe-area-inset-bottom))] max-h-[calc(86dvh-48px)] h-[min(78dvh,640px)] rounded-t-3xl border-t border-[#D4AF37]/70 overflow-hidden shadow-2xl transition-transform duration-250 ease-out"
        >
          {panelContent}
        </div>
      </div>

      {/* Desktop Right Slide-In Drawer (chart remains visible & untouched behind it) */}
      <aside
        aria-label="BUY/SELL Order Panel"
        style={{
          transform: visible ? 'translateX(0)' : 'translateX(100%)',
        }}
        className="hidden md:flex flex-col fixed top-0 right-0 bottom-0 z-[65] w-[360px] lg:w-[390px] border-l border-[#D4AF37]/60 bg-[#0B0B0D] shadow-[-16px_0_48px_rgba(0,0,0,0.72)] transition-transform duration-250 ease-out"
      >
        {panelContent}
      </aside>
    </>
  );
}
