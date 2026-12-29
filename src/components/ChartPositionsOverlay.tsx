import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LineStyle, type IChartApi, type IPriceLine, type ISeriesApi } from 'lightweight-charts';
import { Bot, Check, ChevronDown, ChevronUp, GripHorizontal, RefreshCw, Scissors, Share2, ShieldCheck, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { OrderPreviewLevels } from '../lib/autoSlTp';
import TradeShareCardModal, { type ShareableTradeData } from './TradeShareCardModal';
import type {
  TradingAccountType,
  TradingOverviewResponse,
  UnifiedPosition,
} from '../types/mt5';

interface ChartPositionsOverlayProps {
  symbol: string;
  decimals: number;
  activeTradingAccount: TradingAccountType;
  tradingOverview?: TradingOverviewResponse | null;
  chartRef: React.RefObject<IChartApi | null>;
  candleSeriesRef: React.RefObject<ISeriesApi<'Candlestick'> | null>;
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  chartRev: number;
  onTradingOverviewChange?: (ov: TradingOverviewResponse | null) => void;
  orderPreview?: OrderPreviewLevels | null;
}

interface DraggableLineHandle {
  key: string;
  position: UnifiedPosition;
  kind: 'SL' | 'TP';
  price: number;
  y: number;
}

interface EntryBadgeCoord {
  key: string;
  position: UnifiedPosition;
  y: number;
}

interface PendingConfirmEdit {
  position: UnifiedPosition;
  kind: 'SL' | 'TP';
  oldPrice: number | null;
  newPrice: number | null; // null means delete SL/TP
  y: number;
}

interface RightLabelCoord {
  key: string;
  position: UnifiedPosition;
  kind: 'ENTRY' | 'SL' | 'TP' | 'TP1' | 'TP2' | 'TP3';
  price: number;
  y: number;
  displayY: number;
}

function deOverlapRightLabels<T extends { y: number }>(items: T[], minGap = 24, maxY = 500): Array<T & { displayY: number }> {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  const placed: Array<T & { displayY: number }> = [];
  for (const item of sorted) {
    let nextY = Math.max(14, Math.min(maxY, item.y));
    if (placed.length > 0 && nextY - placed[placed.length - 1].displayY < minGap) {
      nextY = Math.min(maxY, placed[placed.length - 1].displayY + minGap);
    }
    placed.push({ ...item, displayY: nextY });
  }
  return placed;
}

function formatSlState(status?: string): string {
  switch (status) {
    case 'MOVED_TO_BE':
      return 'Break Even';
    case 'MOVED_TO_TP1':
      return 'Protected @ TP1';
    case 'TRAILING_ACTIVE':
      return 'Trailing Active';
    case 'MANUAL_OVERRIDE':
      return 'Manual Override';
    default:
      return 'Initial SL';
  }
}

interface SlTpPreviewMetrics {
  statusLabel: string;
  isWarning: boolean;
  distance: number;
  rrText: string | null;
  estPnlText: string | null;
}

function computeSlTpPreviewMetrics(
  pos: UnifiedPosition,
  kind: 'SL' | 'TP',
  previewPrice: number,
  decimals: number
): SlTpPreviewMetrics {
  const isBuy = pos.direction === 'BUY';
  const signedDelta = isBuy ? previewPrice - pos.entryPrice : pos.entryPrice - previewPrice;
  const distance = Math.abs(signedDelta);
  const tol = Math.pow(10, -decimals) * 0.5;

  let statusLabel = '';
  let isWarning = false;
  if (kind === 'SL') {
    if (Math.abs(signedDelta) <= tol) {
      statusLabel = 'BREAK EVEN';
    } else if (signedDelta > 0) {
      statusLabel = 'LOCKED PROFIT';
    } else {
      statusLabel = 'RISK';
    }
    const curRef = pos.currentPrice > 0 ? pos.currentPrice : pos.entryPrice;
    if ((isBuy && previewPrice >= curRef) || (!isBuy && previewPrice <= curRef)) {
      isWarning = true;
      statusLabel = isBuy ? 'SL ≥ PRICE (INVALID)' : 'SL ≤ PRICE (INVALID)';
    }
  } else {
    if (signedDelta > tol) {
      statusLabel = 'TARGET PROFIT';
    } else {
      isWarning = true;
      statusLabel = isBuy ? 'TP ≤ ENTRY' : 'TP ≥ ENTRY';
    }
    const curRef = pos.currentPrice > 0 ? pos.currentPrice : pos.entryPrice;
    if ((isBuy && previewPrice <= curRef) || (!isBuy && previewPrice >= curRef)) {
      isWarning = true;
      statusLabel = isBuy ? 'TP ≤ PRICE (INVALID)' : 'TP ≥ PRICE (INVALID)';
    }
  }

  let rrText: string | null = null;
  const effSl = kind === 'SL' ? previewPrice : pos.stopLoss;
  const effTp = kind === 'TP' ? previewPrice : pos.takeProfit;
  if (effSl !== null && effSl > 0 && effTp !== null && effTp > 0) {
    const riskDist = isBuy ? pos.entryPrice - effSl : effSl - pos.entryPrice;
    const rewardDist = isBuy ? effTp - pos.entryPrice : pos.entryPrice - effTp;
    if (riskDist > tol && rewardDist > 0) {
      rrText = `1:${(rewardDist / riskDist).toFixed(2)}`;
    } else if (riskDist <= 0 && rewardDist > 0) {
      rrText = 'RISK-FREE';
    }
  }

  let estPnlText: string | null = null;
  const curDelta = isBuy ? pos.currentPrice - pos.entryPrice : pos.entryPrice - pos.currentPrice;
  if (Math.abs(curDelta) >= Math.pow(10, -decimals) * 2 && Number.isFinite(pos.unrealizedPnl) && pos.unrealizedPnl !== 0) {
    const unitValue = pos.unrealizedPnl / curDelta;
    if (Number.isFinite(unitValue) && unitValue > 0) {
      const est = signedDelta * unitValue;
      if (Number.isFinite(est) && Math.abs(est) < 1e9) {
        estPnlText = `${est >= 0 ? '+' : ''}$${est.toFixed(2)}`;
      }
    }
  }

  return { statusLabel, isWarning, distance, rrText, estPnlText };
}

export default function ChartPositionsOverlay({
  symbol,
  decimals,
  activeTradingAccount,
  tradingOverview,
  chartRef,
  candleSeriesRef,
  chartContainerRef,
  chartRev,
  onTradingOverviewChange,
  orderPreview = null,
}: ChartPositionsOverlayProps) {
  const [handles, setHandles] = useState<Array<DraggableLineHandle & { displayY: number }>>([]);
  const [entryBadges, setEntryBadges] = useState<Array<EntryBadgeCoord & { displayY: number }>>([]);
  const [tpMilestones, setTpMilestones] = useState<RightLabelCoord[]>([]);
  const [previewBands, setPreviewBands] = useState<{
    entryY: number;
    slY: number | null;
    tpY: number | null;
  } | null>(null);
  const [shareTrade, setShareTrade] = useState<ShareableTradeData | null>(null);
  const [dragState, setDragState] = useState<{
    pointerId: number;
    position: UnifiedPosition;
    kind: 'SL' | 'TP';
    oldPrice: number;
    previewPrice: number;
    y: number;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmEdit | null>(null);
  const [selectedPosId, setSelectedPosId] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [partialVolInput, setPartialVolInput] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const previewLinesRef = useRef<IPriceLine[]>([]);
  const activeDragPointerIdRef = useRef<number | null>(null);
  const activeDragElementRef = useRef<HTMLElement | null>(null);
  const savedChartNavRef = useRef<{
    handleScroll: ReturnType<IChartApi['options']>['handleScroll'];
    handleScale: ReturnType<IChartApi['options']>['handleScale'];
  } | null>(null);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showSuccessFeedback = useCallback((msg: string) => {
    setActionSuccess(msg);
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    successTimerRef.current = setTimeout(() => setActionSuccess(null), 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
    };
  }, []);

  const { positions, pendingOrders } = useMemo(() => {
    if (activeTradingAccount === 'REAL') {
      const snap = tradingOverview?.real.connected ? tradingOverview.real.snapshot : null;
      return {
        positions: (snap?.openPositions || []).filter((p) => p.symbol === symbol),
        pendingOrders: (snap?.pendingOrders || []).filter((o) => o.symbol === symbol),
      };
    }
    const snap = tradingOverview?.demo.snapshot;
    return {
      positions: (snap?.openPositions || []).filter((p) => p.symbol === symbol),
      pendingOrders: (snap?.pendingOrders || []).filter((o) => o.symbol === symbol),
    };
  }, [activeTradingAccount, tradingOverview, symbol]);

  const selectedPos = useMemo(
    () => (selectedPosId ? positions.find((p) => p.id === selectedPosId) || null : null),
    [positions, selectedPosId]
  );

  // Clear selection if selected position closed or account switched
  useEffect(() => {
    if (selectedPosId && !positions.some((p) => p.id === selectedPosId)) {
      setSelectedPosId(null);
      setConfirmClose(false);
    }
  }, [positions, selectedPosId]);

  const openPositionManager = (pos: UnifiedPosition) => {
    setSelectedPosId(pos.id);
    setSlInput(pos.stopLoss !== null ? String(pos.stopLoss) : '');
    setTpInput(pos.takeProfit !== null ? String(pos.takeProfit) : '');
    setPartialVolInput(String(Number((pos.volume * 0.5).toFixed(4))));
    setConfirmClose(false);
    setActionError(null);
    setActionSuccess(null);
    setShowDetails(false);
  };

  // Draw FIXED native price lines: Entry=GOLD, SL=RED, TP/TP1/TP2/TP3=GREEN, Pending=Muted Gold
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    for (const pl of priceLinesRef.current) {
      try {
        series.removePriceLine(pl);
      } catch {
        // Ignore if chart recreated/disposed
      }
    }
    priceLinesRef.current = [];

    const created: IPriceLine[] = [];
    const tol = Math.pow(10, -decimals) * 0.5;

    try {
      for (const pos of positions) {
        const pnlSign = pos.unrealizedPnl >= 0 ? '+' : '';
        created.push(
          series.createPriceLine({
            price: pos.entryPrice,
            color: '#D4AF37',
            lineWidth: 2,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: `${pos.direction} ${pos.volume} (${pnlSign}$${pos.unrealizedPnl.toFixed(2)})`,
          })
        );

        if (pos.stopLoss !== null && pos.stopLoss > 0) {
          const slTag =
            pos.aiManagement?.slStatus === 'MOVED_TO_BE'
              ? 'SL→BE'
              : pos.aiManagement?.slStatus === 'MOVED_TO_TP1'
              ? 'SL→TP1'
              : pos.aiManagement?.trailingActive
              ? 'TRAIL SL'
              : 'SL';
          created.push(
            series.createPriceLine({
              price: pos.stopLoss,
              color: '#FF4D5A',
              lineWidth: 1,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: true,
              title: slTag,
            })
          );
        }

        const drawnTpPrices: number[] = [];
        const addTpLine = (price: number | null | undefined, label: string, dashed: boolean) => {
          if (!price || !Number.isFinite(price) || price <= 0) return;
          if (drawnTpPrices.some((p) => Math.abs(p - price) <= tol)) return;
          drawnTpPrices.push(price);
          created.push(
            series.createPriceLine({
              price,
              color: '#00D68F',
              lineWidth: 1,
              lineStyle: dashed ? LineStyle.Dashed : LineStyle.Dotted,
              axisLabelVisible: true,
              title: label,
            })
          );
        };

        addTpLine(pos.takeProfit, 'TP', true);
        addTpLine(pos.tp1, pos.aiManagement?.tp1Status === 'HIT' ? 'TP1 ✓' : 'TP1', false);
        addTpLine(pos.tp2, pos.aiManagement?.tp2Status === 'HIT' ? 'TP2 ✓' : 'TP2', false);
        addTpLine(pos.tp3, pos.aiManagement?.tp3Status === 'HIT' ? 'TP3 ✓' : 'TP3', false);
      }

      for (const ord of pendingOrders) {
        created.push(
          series.createPriceLine({
            price: ord.entryPrice,
            color: '#A88C3D',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: `${ord.orderKind} ${ord.volume}`,
          })
        );
      }
    } catch {
      // Ignore if series was disposed mid-update
    }

    priceLinesRef.current = created;

    return () => {
      for (const pl of created) {
        try {
          series.removePriceLine(pl);
        } catch {
          // Ignore cleanup when chart disposes
        }
      }
      priceLinesRef.current = [];
    };
  }, [candleSeriesRef, positions, pendingOrders, decimals, chartRev]);

  // Draw preview Entry / SL / TP lines while sliding order panel is open
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    for (const pl of previewLinesRef.current) {
      try {
        series.removePriceLine(pl);
      } catch {
        // Ignore disposed series
      }
    }
    previewLinesRef.current = [];

    if (!orderPreview || orderPreview.symbol !== symbol || !Number.isFinite(orderPreview.entryPrice) || orderPreview.entryPrice <= 0) {
      return;
    }

    const created: IPriceLine[] = [];
    try {
      const kindTag =
        orderPreview.orderKind === 'MARKET'
          ? orderPreview.direction
          : orderPreview.orderKind.replace('_', ' ');
      created.push(
        series.createPriceLine({
          price: orderPreview.entryPrice,
          color: '#F5D76E',
          lineWidth: 1,
          lineStyle: LineStyle.LargeDashed,
          axisLabelVisible: true,
          title: `PREVIEW ${kindTag}`,
        })
      );
      if (orderPreview.stopLoss && Number.isFinite(orderPreview.stopLoss) && orderPreview.stopLoss > 0) {
        created.push(
          series.createPriceLine({
            price: orderPreview.stopLoss,
            color: '#FF4D5A',
            lineWidth: 1,
            lineStyle: LineStyle.SparseDotted,
            axisLabelVisible: true,
            title: 'PREVIEW SL',
          })
        );
      }
      if (orderPreview.takeProfit && Number.isFinite(orderPreview.takeProfit) && orderPreview.takeProfit > 0) {
        created.push(
          series.createPriceLine({
            price: orderPreview.takeProfit,
            color: '#00D68F',
            lineWidth: 1,
            lineStyle: LineStyle.SparseDotted,
            axisLabelVisible: true,
            title: 'PREVIEW TP',
          })
        );
      }
    } catch {
      // Ignore disposed series
    }

    previewLinesRef.current = created;

    return () => {
      for (const pl of created) {
        try {
          series.removePriceLine(pl);
        } catch {
          // Ignore disposed series
        }
      }
      previewLinesRef.current = [];
    };
  }, [candleSeriesRef, orderPreview, symbol, chartRev]);

  const activeOrderPreview = orderPreview && orderPreview.symbol === symbol ? orderPreview : null;

  useEffect(() => {
    if (!activeOrderPreview) {
      setPreviewBands(null);
      return;
    }
    const calc = () => {
      const series = candleSeriesRef.current;
      if (!series || !Number.isFinite(activeOrderPreview.entryPrice) || activeOrderPreview.entryPrice <= 0) {
        setPreviewBands(null);
        return;
      }
      try {
        const entryY = series.priceToCoordinate(activeOrderPreview.entryPrice);
        if (entryY === null || !Number.isFinite(entryY)) {
          setPreviewBands(null);
          return;
        }
        const slYRaw =
          activeOrderPreview.stopLoss && activeOrderPreview.stopLoss > 0
            ? series.priceToCoordinate(activeOrderPreview.stopLoss)
            : null;
        const tpYRaw =
          activeOrderPreview.takeProfit && activeOrderPreview.takeProfit > 0
            ? series.priceToCoordinate(activeOrderPreview.takeProfit)
            : null;
        setPreviewBands({
          entryY,
          slY: slYRaw !== null && Number.isFinite(slYRaw) ? slYRaw : null,
          tpY: tpYRaw !== null && Number.isFinite(tpYRaw) ? tpYRaw : null,
        });
      } catch {
        setPreviewBands(null);
      }
    };
    calc();
    const chart = chartRef.current;
    const ts = chart?.timeScale();
    ts?.subscribeVisibleLogicalRangeChange(calc);
    const interval = setInterval(calc, 250);
    return () => {
      clearInterval(interval);
      try {
        ts?.unsubscribeVisibleLogicalRangeChange(calc);
      } catch {
        // Ignore disposed chart
      }
    };
  }, [activeOrderPreview, candleSeriesRef, chartRef, chartRev]);

  const recomputeCoords = useCallback(() => {
    const series = candleSeriesRef.current;
    const container = chartContainerRef.current;
    if (!series || !container || positions.length === 0) {
      setHandles((prev) => (prev.length === 0 ? prev : []));
      setEntryBadges((prev) => (prev.length === 0 ? prev : []));
      setTpMilestones((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const maxH = Math.max(80, container.clientHeight - 36);
    const tol = Math.pow(10, -decimals) * 0.5;
    const rawItems: Array<{
      kind: 'ENTRY' | 'SL' | 'TP' | 'TP1' | 'TP2' | 'TP3';
      key: string;
      position: UnifiedPosition;
      price: number;
      y: number;
    }> = [];

    try {
      for (const pos of positions) {
        const entryY = series.priceToCoordinate(pos.entryPrice);
        if (entryY !== null && Number.isFinite(entryY) && entryY >= 8 && entryY <= maxH) {
          rawItems.push({ kind: 'ENTRY', key: `${pos.id}:ENTRY`, position: pos, price: pos.entryPrice, y: entryY });
        }
        if (pos.stopLoss !== null && pos.stopLoss > 0) {
          const y = series.priceToCoordinate(pos.stopLoss);
          if (y !== null && Number.isFinite(y) && y >= 8 && y <= maxH) {
            rawItems.push({ kind: 'SL', key: `${pos.id}:SL`, position: pos, price: pos.stopLoss, y });
          }
        }
        if (pos.takeProfit !== null && pos.takeProfit > 0) {
          const y = series.priceToCoordinate(pos.takeProfit);
          if (y !== null && Number.isFinite(y) && y >= 8 && y <= maxH) {
            rawItems.push({ kind: 'TP', key: `${pos.id}:TP`, position: pos, price: pos.takeProfit, y });
          }
        }
        const pushMilestone = (mKind: 'TP1' | 'TP2' | 'TP3', price?: number | null) => {
          if (!price || !Number.isFinite(price) || price <= 0) return;
          if (pos.takeProfit && Math.abs(pos.takeProfit - price) <= tol) return;
          const y = series.priceToCoordinate(price);
          if (y !== null && Number.isFinite(y) && y >= 8 && y <= maxH) {
            rawItems.push({ kind: mKind, key: `${pos.id}:${mKind}`, position: pos, price, y });
          }
        };
        pushMilestone('TP1', pos.tp1);
        pushMilestone('TP2', pos.tp2);
        pushMilestone('TP3', pos.tp3);
      }
    } catch {
      return;
    }

    const spaced = deOverlapRightLabels(rawItems, 23, maxH);
    const nextEntries: Array<EntryBadgeCoord & { displayY: number }> = [];
    const nextHandles: Array<DraggableLineHandle & { displayY: number }> = [];
    const nextMilestones: RightLabelCoord[] = [];

    for (const item of spaced) {
      if (item.kind === 'ENTRY') {
        nextEntries.push({ key: item.key, position: item.position, y: item.y, displayY: item.displayY });
      } else if (item.kind === 'SL' || item.kind === 'TP') {
        nextHandles.push({
          key: item.key,
          position: item.position,
          kind: item.kind,
          price: item.price,
          y: item.y,
          displayY: item.displayY,
        });
      } else {
        nextMilestones.push(item);
      }
    }

    setEntryBadges(nextEntries);
    setHandles(nextHandles);
    setTpMilestones(nextMilestones);
  }, [candleSeriesRef, chartContainerRef, positions, decimals]);

  useEffect(() => {
    recomputeCoords();
    const chart = chartRef.current;
    const container = chartContainerRef.current;
    if (!chart || positions.length === 0) return;

    const onRangeChange = () => recomputeCoords();
    const ts = chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(onRangeChange);
    const ro = container ? new ResizeObserver(() => recomputeCoords()) : null;
    if (ro && container) ro.observe(container);
    const interval = setInterval(recomputeCoords, 250);

    return () => {
      clearInterval(interval);
      ro?.disconnect();
      try {
        ts.unsubscribeVisibleLogicalRangeChange(onRangeChange);
      } catch {
        // ignore chart disposal
      }
    };
  }, [chartRef, chartContainerRef, positions.length, recomputeCoords, chartRev]);

  // Global pointer drag handling for active SL/TP drag (pauses chart pan/zoom & keeps touch capture safe)
  useEffect(() => {
    if (!dragState) return;
    const chart = chartRef.current;
    if (chart && !savedChartNavRef.current) {
      try {
        const opts = chart.options();
        savedChartNavRef.current = {
          handleScroll: opts.handleScroll,
          handleScale: opts.handleScale,
        };
        chart.applyOptions({
          handleScroll: false,
          handleScale: false,
        });
      } catch {
        // Ignore if chart is disposed
      }
    }

    const restoreChartNav = () => {
      const targetChart = chartRef.current;
      const saved = savedChartNavRef.current;
      savedChartNavRef.current = null;
      if (targetChart && saved) {
        try {
          targetChart.applyOptions({
            handleScroll: saved.handleScroll,
            handleScale: saved.handleScale,
          });
        } catch {
          // Ignore if chart is disposed
        }
      }
      const el = activeDragElementRef.current;
      const pid = activeDragPointerIdRef.current;
      activeDragElementRef.current = null;
      activeDragPointerIdRef.current = null;
      if (el && pid !== null) {
        try {
          if (el.hasPointerCapture?.(pid)) el.releasePointerCapture(pid);
        } catch {
          // Ignore release failure
        }
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (activeDragPointerIdRef.current !== null && ev.pointerId !== activeDragPointerIdRef.current) {
        return;
      }
      if (ev.cancelable) ev.preventDefault();
      const container = chartContainerRef.current;
      const series = candleSeriesRef.current;
      if (!container || !series) return;
      const rect = container.getBoundingClientRect();
      const y = Math.max(8, Math.min(rect.height - 28, ev.clientY - rect.top));
      const price = series.coordinateToPrice(y);
      if (price === null || !Number.isFinite(price)) return;
      const rounded = Number(price.toFixed(decimals));
      setDragState((prev) =>
        prev && prev.pointerId === ev.pointerId ? { ...prev, previewPrice: rounded, y } : prev
      );
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (activeDragPointerIdRef.current !== null && ev.pointerId !== activeDragPointerIdRef.current) {
        return;
      }
      setDragState((current) => {
        if (!current) return null;
        if (Math.abs(current.previewPrice - current.oldPrice) > 0) {
          setPendingConfirm({
            position: current.position,
            kind: current.kind,
            oldPrice: current.oldPrice,
            newPrice: current.previewPrice,
            y: current.y,
          });
        }
        return null;
      });
    };

    const onPointerCancel = (ev: PointerEvent) => {
      if (activeDragPointerIdRef.current !== null && ev.pointerId !== activeDragPointerIdRef.current) {
        return;
      }
      setDragState(null);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      restoreChartNav();
    };
  }, [dragState !== null, chartRef, chartContainerRef, candleSeriesRef, decimals]); // eslint-disable-line react-hooks/exhaustive-deps

  const commitConfirmEdit = async () => {
    if (!pendingConfirm) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const payload: Record<string, unknown> = {
        accountType: pendingConfirm.position.accountType,
        ...(pendingConfirm.kind === 'SL'
          ? { stopLoss: pendingConfirm.newPrice }
          : { takeProfit: pendingConfirm.newPrice }),
      };
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(pendingConfirm.position.id)}/sl-tp`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      const updatedKind = pendingConfirm.kind;
      const updatedPrice = pendingConfirm.newPrice;
      setPendingConfirm(null);
      showSuccessFeedback(
        updatedPrice === null
          ? `${updatedKind} removed (confirmed).`
          : `${updatedKind} updated to ${updatedPrice.toFixed(decimals)} (confirmed).`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Broker/Server rejected SL/TP change.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplySlTpFromPanel = async (kind: 'SL' | 'TP') => {
    if (!selectedPos) return;
    const raw = kind === 'SL' ? slInput.trim() : tpInput.trim();
    const parsed = raw === '' ? null : Number(raw);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
      setActionError(`Enter a valid ${kind} price or leave blank to remove.`);
      return;
    }
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const payload: Record<string, unknown> = {
        accountType: selectedPos.accountType,
        ...(kind === 'SL' ? { stopLoss: parsed } : { takeProfit: parsed }),
      };
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(selectedPos.id)}/sl-tp`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setActionSuccess(
        parsed === null ? `${kind} removed (confirmed).` : `${kind} updated to ${parsed.toFixed(decimals)} (confirmed).`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to update ${kind}.`);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePartialCloseFromPanel = async () => {
    if (!selectedPos) return;
    const vol = Number(partialVolInput);
    if (!Number.isFinite(vol) || vol <= 0) {
      setActionError('Enter a valid partial close volume.');
      return;
    }
    if (vol > selectedPos.volume) {
      setActionError(`Volume cannot exceed open size (${selectedPos.volume}).`);
      return;
    }
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        overview?: TradingOverviewResponse;
      }>(`/api/trading/positions/${encodeURIComponent(selectedPos.id)}/partial-close`, {
        method: 'POST',
        body: JSON.stringify({
          accountType: selectedPos.accountType,
          volume: vol,
        }),
      });
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setActionSuccess(res.message || `Partial close confirmed: ${vol} lots.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Partial close rejected by broker/server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClosePositionFromPanel = async () => {
    if (!selectedPos) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(selectedPos.id)}/close`,
        {
          method: 'POST',
          body: JSON.stringify({ accountType: selectedPos.accountType }),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setSelectedPosId(null);
      setConfirmClose(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Broker/Server rejected close.');
    } finally {
      setSubmitting(false);
    }
  };

  if (
    entryBadges.length === 0 &&
    handles.length === 0 &&
    tpMilestones.length === 0 &&
    !previewBands &&
    !dragState &&
    !pendingConfirm &&
    !selectedPos &&
    !shareTrade &&
    !actionError &&
    !actionSuccess
  ) {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-25 overflow-hidden">
      {/* Shaded Risk / Reward Preview Zones for Sliding Order Panel */}
      {previewBands && activeOrderPreview && (
        <>
          {previewBands.slY !== null && (
            <div
              style={{
                top: `${Math.min(previewBands.entryY, previewBands.slY)}px`,
                height: `${Math.max(1, Math.abs(previewBands.slY - previewBands.entryY))}px`,
              }}
              className="pointer-events-none absolute left-0 right-[68px] sm:right-[72px] bg-[#FF4D5A]/12 border-y border-[#FF4D5A]/30"
            />
          )}
          {previewBands.tpY !== null && (
            <div
              style={{
                top: `${Math.min(previewBands.entryY, previewBands.tpY)}px`,
                height: `${Math.max(1, Math.abs(previewBands.tpY - previewBands.entryY))}px`,
              }}
              className="pointer-events-none absolute left-0 right-[68px] sm:right-[72px] bg-[#00D68F]/12 border-y border-[#00D68F]/30"
            />
          )}
        </>
      )}

      {/* Clickable Active Position Entry Badges — RIGHT SIDE beside price scale (GOLD + Green/Red P/L) */}
      {entryBadges.map(({ key, position: pos, displayY }) => {
        const isProfit = pos.unrealizedPnl >= 0;
        const pnlSign = isProfit ? '+' : '';
        const isAiManaged = Boolean(pos.aiManagement?.active || pos.source === 'AI_AUTO');
        return (
          <button
            key={key}
            type="button"
            style={{ top: `${Math.round(displayY - 11)}px` }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openPositionManager(pos);
            }}
            title="Click to manage position (Modify SL/TP, Partial Close, Close, AI Status)"
            className="pointer-events-auto touch-manipulation absolute right-[68px] sm:right-[72px] min-h-[30px] sm:h-[21px] px-2 rounded-l border border-r-0 border-[#D4AF37] bg-[#14110A]/95 hover:bg-[#241E10] font-mono text-[10px] font-bold flex items-center gap-1.5 shadow-md cursor-pointer select-none whitespace-nowrap"
          >
            <span className="text-[#F5D76E]">
              {pos.direction} {pos.volume}
            </span>
            <span className="text-[#D4AF37] tabular-nums">{pos.entryPrice.toFixed(decimals)}</span>
            <span className={isProfit ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
              {pnlSign}${pos.unrealizedPnl.toFixed(2)}
            </span>
            {isAiManaged && (
              <span className="inline-flex items-center gap-0.5 px-1 rounded bg-[#D4AF37]/20 text-[#F5D76E] text-[9px]">
                <Bot className="w-2.5 h-2.5" />
                {pos.aiManagement?.extendedProfitMode
                  ? 'EXT'
                  : pos.aiManagement?.tp2Status === 'HIT'
                  ? 'TP2'
                  : pos.aiManagement?.tp1Status === 'HIT'
                  ? 'TP1'
                  : 'AI'}
              </span>
            )}
          </button>
        );
      })}

      {/* Fixed TP1 / TP2 / TP3 Milestone Labels — RIGHT SIDE beside price scale (GREEN) */}
      {tpMilestones.map((m) => {
        const hit =
          (m.kind === 'TP1' && m.position.aiManagement?.tp1Status === 'HIT') ||
          (m.kind === 'TP2' && m.position.aiManagement?.tp2Status === 'HIT') ||
          (m.kind === 'TP3' && m.position.aiManagement?.tp3Status === 'HIT');
        return (
          <div
            key={m.key}
            style={{ top: `${Math.round(m.displayY - 10)}px` }}
            className="pointer-events-none absolute right-[72px] h-[20px] px-2 rounded-l border border-r-0 border-[#00D68F]/75 bg-[#071D15]/95 font-mono text-[10px] font-bold text-[#00D68F] flex items-center gap-1.5 shadow-md whitespace-nowrap"
          >
            <span>{hit ? `${m.kind} ✓` : m.kind}</span>
            <span className="tabular-nums text-[#E8FFF6]">{m.price.toFixed(decimals)}</span>
          </div>
        );
      })}

      {/* Draggable SL & TP Handles — RIGHT SIDE beside price scale */}
      {handles.map((h) => {
        const isDraggingThis =
          dragState?.position.id === h.position.id && dragState.kind === h.kind;
        const topY = isDraggingThis ? dragState.y : h.displayY;
        const displayPrice = isDraggingThis ? dragState.previewPrice : h.price;

        return (
          <div
            key={h.key}
            style={{ top: `${Math.round(topY - 17)}px` }}
            className={`pointer-events-auto absolute right-[68px] sm:right-[72px] flex items-center gap-1.5 sm:gap-1 select-none ${
              isDraggingThis ? 'z-30' : 'z-20'
            }`}
          >
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setActionError(null);
                setActionSuccess(null);
                setPendingConfirm({
                  position: h.position,
                  kind: h.kind,
                  oldPrice: h.price,
                  newPrice: null,
                  y: h.y,
                });
              }}
              title={`Remove ${h.kind}`}
              aria-label={`Remove ${h.kind}`}
              className={`touch-manipulation min-h-[34px] min-w-[34px] sm:min-h-[21px] sm:min-w-[21px] sm:h-[21px] sm:w-[21px] rounded border flex items-center justify-center cursor-pointer shadow-md ${
                h.kind === 'SL'
                  ? 'border-[#FF4D5A]/70 bg-[#1F0B0D]/95 text-[#FF4D5A] hover:bg-[#FF4D5A] hover:text-white'
                  : 'border-[#00D68F]/70 bg-[#071D15]/95 text-[#00D68F] hover:bg-[#00D68F] hover:text-[#050505]'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
            </button>

            <div
              role="slider"
              aria-label={`Drag ${h.kind} for ${h.position.symbol} ${h.position.direction}`}
              aria-valuenow={displayPrice}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                if (activeDragPointerIdRef.current !== null) return;
                activeDragPointerIdRef.current = e.pointerId;
                activeDragElementRef.current = e.currentTarget;
                try {
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                } catch {
                  // Ignore capture failure on unsupported pointers
                }
                setActionError(null);
                setActionSuccess(null);
                setPendingConfirm(null);
                setDragState({
                  pointerId: e.pointerId,
                  position: h.position,
                  kind: h.kind,
                  oldPrice: h.price,
                  previewPrice: h.price,
                  y: h.y,
                });
              }}
              title={`Drag ${h.kind} line up/down to modify`}
              className={`touch-none min-h-[36px] sm:min-h-[21px] sm:h-[21px] px-2.5 sm:px-2 rounded-l border border-r-0 font-mono text-[11px] sm:text-[10px] font-bold flex items-center gap-1.5 sm:gap-1 cursor-ns-resize shadow-md whitespace-nowrap ${
                h.kind === 'SL'
                  ? 'border-[#FF4D5A] bg-[#1F0B0D]/95 text-[#FF4D5A]'
                  : 'border-[#00D68F] bg-[#071D15]/95 text-[#00D68F]'
              } ${isDraggingThis ? 'ring-2 ring-[#D4AF37] scale-[1.03]' : ''}`}
            >
              <GripHorizontal className="w-3.5 h-3.5 sm:w-3 sm:h-3 opacity-85" />
              <span>
                {h.kind} {displayPrice.toFixed(decimals)}
              </span>
            </div>
          </div>
        );
      })}

      {/* Live Preview Dashed Line While Dragging */}
      {dragState && (() => {
        const metrics = computeSlTpPreviewMetrics(
          dragState.position,
          dragState.kind,
          dragState.previewPrice,
          decimals
        );
        return (
          <div
            style={{ top: `${Math.round(dragState.y)}px` }}
            className={`pointer-events-none absolute left-0 right-[68px] sm:right-[72px] z-30 border-t-2 border-dashed ${
              metrics.isWarning
                ? 'border-[#F59E0B]'
                : dragState.kind === 'SL'
                ? 'border-[#FF4D5A]'
                : 'border-[#00D68F]'
            }`}
          >
            <div
              className={`absolute left-2 sm:left-40 -top-7 px-2 py-0.5 rounded font-mono text-[10px] font-bold shadow-lg flex flex-wrap items-center gap-x-2 gap-y-0.5 max-w-[calc(100%-8px)] ${
                metrics.isWarning
                  ? 'bg-[#F59E0B] text-[#050505]'
                  : dragState.kind === 'SL'
                  ? 'bg-[#FF4D5A] text-white'
                  : 'bg-[#00D68F] text-[#050505]'
              }`}
            >
              <span>
                {dragState.position.direction} {dragState.kind}: {dragState.previewPrice.toFixed(decimals)}
              </span>
              <span className="opacity-90">Δ{metrics.distance.toFixed(decimals)}</span>
              {metrics.rrText && <span className="opacity-95">R:R {metrics.rrText}</span>}
              {metrics.estPnlText && <span className="opacity-95">Est {metrics.estPnlText}</span>}
              <span className="px-1 rounded bg-black/20 text-[9px]">{metrics.statusLabel}</span>
            </div>
          </div>
        );
      })()}

      {/* Clickable Position Management Panel (opens left so right-side labels remain visible) */}
      {selectedPos && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute left-3 top-3 z-40 w-[calc(100%-24px)] sm:w-[340px] max-w-[340px] max-h-[88%] overflow-y-auto rounded-lg border border-[#D4AF37] bg-[#0B0B0B]/95 backdrop-blur-md shadow-2xl p-3 font-mono text-[11px] space-y-2.5"
        >
          <div className="flex items-start justify-between gap-2 border-b border-[#302719] pb-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#D4AF37]/20 text-[#F5D76E]">
                  {selectedPos.accountType}
                </span>
                <span className="font-bold text-[#F5F5F5]">{selectedPos.symbol}</span>
                <span
                  className={`font-bold ${
                    selectedPos.direction === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                  }`}
                >
                  {selectedPos.direction} {selectedPos.volume}
                </span>
              </div>
              <div className="text-[10px] text-[#A6A6A6] mt-0.5">
                ID #{selectedPos.ticket.slice(-8)} · {new Date(selectedPos.openedAt).toLocaleTimeString()}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedPosId(null)}
              className="w-6 h-6 rounded hover:bg-[#1A1710] text-[#A6A6A6] hover:text-[#F5F5F5] flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Core Live Metrics */}
          <div className="grid grid-cols-2 gap-1.5 text-[10px]">
            <div className="rounded border border-[#302719] bg-[#111111] px-2 py-1">
              <div className="text-[#A6A6A6]">Entry Price</div>
              <div className="text-[#F5D76E] font-bold tabular-nums">{selectedPos.entryPrice.toFixed(decimals)}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#111111] px-2 py-1">
              <div className="text-[#A6A6A6]">Current Price</div>
              <div className="text-[#F5F5F5] font-bold tabular-nums">{selectedPos.currentPrice.toFixed(decimals)}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#111111] px-2 py-1">
              <div className="text-[#A6A6A6]">Floating P/L</div>
              <div
                className={`font-bold tabular-nums ${
                  selectedPos.unrealizedPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                }`}
              >
                {selectedPos.unrealizedPnl >= 0 ? '+' : ''}${selectedPos.unrealizedPnl.toFixed(2)}
              </div>
            </div>
            <div className="rounded border border-[#302719] bg-[#111111] px-2 py-1">
              <div className="text-[#A6A6A6]">SL / TP</div>
              <div className="tabular-nums">
                <span className="text-[#FF4D5A]">{selectedPos.stopLoss?.toFixed(decimals) ?? '—'}</span>
                <span className="text-[#A6A6A6]"> / </span>
                <span className="text-[#00D68F]">{selectedPos.takeProfit?.toFixed(decimals) ?? '—'}</span>
              </div>
            </div>
          </div>

          {/* AI Trade Management Visual Status (Part 22) */}
          {selectedPos.aiManagement && (
            <div className="rounded border border-[#D4AF37]/40 bg-[#14110A] p-2 space-y-1.5 text-[10px]">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[#F5D76E] font-bold">
                  <ShieldCheck className="w-3 h-3" /> AI TRADE MANAGEMENT
                </span>
                {selectedPos.aiManagement.extendedProfitMode && (
                  <span className="px-1.5 py-0.5 rounded bg-[#00D68F]/20 text-[#00D68F] text-[9px] font-bold">
                    EXTENDED PROFIT
                  </span>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1 text-center text-[9px]">
                <div className="rounded bg-[#0B0B0B] border border-[#302719] py-1">
                  <div className="text-[#A6A6A6]">ENTRY</div>
                  <div className="text-[#F5D76E] font-bold">{selectedPos.aiManagement.entryStatus}</div>
                </div>
                <div className="rounded bg-[#0B0B0B] border border-[#302719] py-1">
                  <div className="text-[#A6A6A6]">TP1</div>
                  <div
                    className={`font-bold ${
                      selectedPos.aiManagement.tp1Status === 'HIT' ? 'text-[#00D68F]' : 'text-[#A6A6A6]'
                    }`}
                  >
                    {selectedPos.aiManagement.tp1Status}
                  </div>
                </div>
                <div className="rounded bg-[#0B0B0B] border border-[#302719] py-1">
                  <div className="text-[#A6A6A6]">TP2</div>
                  <div
                    className={`font-bold ${
                      selectedPos.aiManagement.tp2Status === 'HIT' ? 'text-[#00D68F]' : 'text-[#A6A6A6]'
                    }`}
                  >
                    {selectedPos.aiManagement.tp2Status}
                  </div>
                </div>
                <div className="rounded bg-[#0B0B0B] border border-[#302719] py-1">
                  <div className="text-[#A6A6A6]">TP3</div>
                  <div
                    className={`font-bold ${
                      selectedPos.aiManagement.tp3Status !== 'PENDING' ? 'text-[#00D68F]' : 'text-[#A6A6A6]'
                    }`}
                  >
                    {selectedPos.aiManagement.tp3Status}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1 text-[9px]">
                <span className="text-[#A6A6A6]">
                  SL State: <strong className="text-[#F5D76E]">{formatSlState(selectedPos.aiManagement.slStatus)}</strong>
                </span>
                <span className="text-[#A6A6A6]">
                  Trailing:{' '}
                  <strong className={selectedPos.aiManagement.trailingActive ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                    {selectedPos.aiManagement.trailingActive
                      ? `${selectedPos.aiManagement.trailingMode} @ ${selectedPos.aiManagement.trailingStopPrice?.toFixed(decimals) ?? '—'}`
                      : 'OFF'}
                  </strong>
                </span>
              </div>
              {selectedPos.aiManagement.lastDecisionReason && (
                <div className="text-[9px] text-[#D4D4D4] leading-snug">
                  {selectedPos.aiManagement.lastDecisionReason}
                </div>
              )}
            </div>
          )}

          {/* Modify SL & TP */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="any"
                value={slInput}
                onChange={(e) => setSlInput(e.target.value)}
                placeholder="Stop Loss price"
                className="flex-1 h-7 px-2 rounded bg-[#050505] border border-[#FF4D5A]/60 text-[#F5F5F5] text-[10px]"
              />
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleApplySlTpFromPanel('SL')}
                className="h-7 px-2.5 rounded bg-[#FF4D5A]/20 hover:bg-[#FF4D5A]/30 border border-[#FF4D5A]/60 text-[#FF4D5A] text-[10px] font-bold cursor-pointer disabled:opacity-50"
              >
                Modify SL
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="any"
                value={tpInput}
                onChange={(e) => setTpInput(e.target.value)}
                placeholder="Take Profit price"
                className="flex-1 h-7 px-2 rounded bg-[#050505] border border-[#00D68F]/60 text-[#F5F5F5] text-[10px]"
              />
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleApplySlTpFromPanel('TP')}
                className="h-7 px-2.5 rounded bg-[#00D68F]/20 hover:bg-[#00D68F]/30 border border-[#00D68F]/60 text-[#00D68F] text-[10px] font-bold cursor-pointer disabled:opacity-50"
              >
                Modify TP
              </button>
            </div>
          </div>

          {/* Partial Close */}
          {selectedPos.partialCloseSupported !== false && (
            <div className="rounded border border-[#302719] bg-[#111111] p-2 space-y-1.5">
              <div className="text-[10px] text-[#F5D76E] font-bold flex items-center gap-1">
                <Scissors className="w-3 h-3" /> Partial Close (Open: {selectedPos.volume})
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  max={selectedPos.volume}
                  value={partialVolInput}
                  onChange={(e) => setPartialVolInput(e.target.value)}
                  className="flex-1 h-7 px-2 rounded bg-[#050505] border border-[#D4AF37]/50 text-[#F5F5F5] text-[10px]"
                />
                <button
                  type="button"
                  onClick={() => setPartialVolInput(String(Number((selectedPos.volume * 0.5).toFixed(4))))}
                  className="h-7 px-2 rounded border border-[#302719] bg-[#1A1710] text-[#F5D76E] text-[10px] cursor-pointer"
                >
                  50%
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handlePartialCloseFromPanel()}
                  className="h-7 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[10px] font-bold cursor-pointer disabled:opacity-50"
                >
                  Close Part
                </button>
              </div>
            </div>
          )}

          {/* Feedback */}
          {actionSuccess && (
            <div className="rounded border border-[#00D68F]/50 bg-[#071D15] px-2 py-1 text-[10px] text-[#00D68F]">
              {actionSuccess}
            </div>
          )}
          {actionError && (
            <div className="rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] px-2 py-1 text-[10px] text-[#FF4D5A]">
              {actionError}
            </div>
          )}

          {/* Close Position, Share Card & Details */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-[#302719]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowDetails((v) => !v)}
                className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5] text-[10px] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Details</span>
                {showDetails ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
              <button
                type="button"
                onClick={() =>
                  setShareTrade({
                    tradeId: selectedPos.ticket || selectedPos.id,
                    accountType: selectedPos.accountType,
                    symbol: selectedPos.symbol,
                    direction: selectedPos.direction,
                    entryPrice: selectedPos.entryPrice,
                    currentPrice: selectedPos.currentPrice,
                    stopLoss: selectedPos.stopLoss,
                    takeProfit: selectedPos.takeProfit,
                    lotSize: selectedPos.volume,
                    pnlUsd: selectedPos.unrealizedPnl,
                    isClosed: false,
                    openedAt: selectedPos.openedAt,
                    decimals,
                  })
                }
                title="Share P&L Card"
                className="h-7 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#2A2315] text-[#F5D76E] text-[10px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Share2 className="w-3 h-3" />
                <span>Share</span>
              </button>
            </div>

            {confirmClose ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleClosePositionFromPanel()}
                  className="h-7 px-2.5 rounded bg-[#FF4D5A] text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'Closing...' : 'Confirm Close'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClose(false)}
                  className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] text-[10px] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClose(true)}
                className="h-7 px-2.5 rounded border border-[#FF4D5A]/60 bg-[#1F0B0D] hover:bg-[#FF4D5A]/25 text-[#FF4D5A] text-[10px] font-bold cursor-pointer"
              >
                Close Position
              </button>
            )}
          </div>

          {showDetails && (
            <div className="rounded border border-[#302719] bg-[#070707] p-2 space-y-1 text-[10px] text-[#A6A6A6]">
              <div>Ticket / ID: <span className="text-[#F5F5F5]">{selectedPos.ticket}</span></div>
              <div>Origin: <span className="text-[#F5D76E]">{selectedPos.source}</span></div>
              <div>TP1 / TP2 / TP3: <span className="text-[#00D68F]">{selectedPos.tp1 ?? '—'} / {selectedPos.tp2 ?? '—'} / {selectedPos.tp3 ?? '—'}</span></div>
              <div>Commission / Swap: <span className="text-[#F5F5F5]">${selectedPos.commission.toFixed(2)} / ${selectedPos.swap.toFixed(2)}</span></div>
              <div>Open Time: <span className="text-[#F5F5F5]">{new Date(selectedPos.openedAt).toLocaleString()}</span></div>
              {selectedPos.comment && <div>Comment: <span className="text-[#F5F5F5]">{selectedPos.comment}</span></div>}
            </div>
          )}
        </div>
      )}

      {/* Release Confirmation Pill (Waits for Broker/Server Confirmation Before Committing) */}
      {pendingConfirm && (() => {
        const preview =
          pendingConfirm.newPrice !== null
            ? computeSlTpPreviewMetrics(
                pendingConfirm.position,
                pendingConfirm.kind,
                pendingConfirm.newPrice,
                decimals
              )
            : null;
        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{ top: `${Math.max(12, Math.min(260, Math.round(pendingConfirm.y - 24)))}px` }}
            className="pointer-events-auto absolute left-1/2 -translate-x-1/2 z-40 w-[92%] sm:w-auto max-w-[440px] rounded-lg border border-[#D4AF37] bg-[#0D0D0D]/95 backdrop-blur-md px-3 py-2 shadow-2xl flex flex-wrap items-center justify-center gap-2 font-mono text-xs"
          >
            <span className="text-[#F5D76E] font-bold">
              {pendingConfirm.newPrice === null
                ? `Remove ${pendingConfirm.kind} (${pendingConfirm.oldPrice?.toFixed(decimals)})?`
                : `Move ${pendingConfirm.position.direction} ${pendingConfirm.kind} → ${pendingConfirm.newPrice.toFixed(decimals)}?`}
            </span>
            {preview?.rrText && (
              <span className="px-1.5 py-0.5 rounded bg-[#1A1710] border border-[#302719] text-[#F5F5F5] text-[10px]">
                R:R {preview.rrText}
              </span>
            )}
            {preview?.estPnlText && (
              <span className="text-[10px] text-[#D4D4D4]">Est {preview.estPnlText}</span>
            )}
            {preview?.isWarning && (
              <span className="px-1.5 py-0.5 rounded bg-[#F59E0B]/20 text-[#F59E0B] text-[10px] font-bold">
                {preview.statusLabel}
              </span>
            )}
            <button
              type="button"
              disabled={submitting}
              onClick={() => void commitConfirmEdit()}
              className="touch-manipulation min-h-[34px] sm:min-h-[28px] sm:h-7 px-3 sm:px-2.5 rounded bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              {submitting ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              <span>{submitting ? 'Confirming...' : 'Confirm'}</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setPendingConfirm(null);
                setActionError(null);
              }}
              className="touch-manipulation min-h-[34px] sm:min-h-[28px] sm:h-7 px-3 sm:px-2 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Cancel</span>
            </button>
          </div>
        );
      })()}

      {actionSuccess && !selectedPos && (
        <div className="pointer-events-auto absolute left-1/2 -translate-x-1/2 top-3 z-40 rounded border border-[#00D68F] bg-[#071D15] px-3 py-1.5 text-xs font-mono text-[#00D68F] flex items-center gap-2 shadow-xl">
          <Check className="w-3.5 h-3.5 shrink-0" />
          <span>{actionSuccess}</span>
          <button type="button" onClick={() => setActionSuccess(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {actionError && !selectedPos && (
        <div className="pointer-events-auto absolute left-1/2 -translate-x-1/2 top-3 z-40 rounded border border-[#FF4D5A] bg-[#1F0B0D] px-3 py-1.5 text-xs font-mono text-[#FF4D5A] flex items-center gap-2 shadow-xl">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <TradeShareCardModal trade={shareTrade} onClose={() => setShareTrade(null)} />
    </div>
  );
}
