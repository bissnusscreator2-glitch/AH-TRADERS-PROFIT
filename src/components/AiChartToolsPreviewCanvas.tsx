import React, { useEffect, useMemo, useRef } from 'react';
import type { ISeriesApi } from 'lightweight-charts';
import type {
  AiChartToolKey,
  AiDrawingBehaviorConfig,
  AiToolConfig,
  RrrThemesConfig,
} from '../../shared/aiChartTools';
import {
  buildActiveAiTradeDrawing,
  buildAiDrawingsFromAnalysis,
  renderChartOverlay,
} from '../lib/chartDrawings';
import { DEFAULT_CHART_THEME } from '../lib/chartThemes';
import type {
  Candle,
  ChartColorThemeConfig,
  ChartDrawing,
  ChartLayersState,
  TechnicalSnapshot,
  TradeSignal,
} from '../types/trading';

interface AiChartToolsPreviewCanvasProps {
  aiChartTools: Record<AiChartToolKey, AiToolConfig>;
  rrrThemes: RrrThemesConfig;
  aiDrawingBehavior: AiDrawingBehaviorConfig;
  candleTheme?: ChartColorThemeConfig;
  focusedToolKey?: AiChartToolKey | null;
}

const PREVIEW_LAYERS: ChartLayersState = {
  supportResistance: true,
  supplyDemand: true,
  orderBlocks: true,
  fvgIfvg: true,
  liquidity: true,
  bosChoch: true,
  trendlines: true,
  fibonacci: true,
  aiTradeLevels: true,
  indicators: false,
  volume: false,
};

function buildPreviewCandles(): Candle[] {
  const baseTime = 1766000000;
  const step = 3600;
  const closes = [
    2632, 2635, 2631, 2628, 2625, 2627, 2634, 2641, 2646, 2642,
    2638, 2644, 2652, 2659, 2656, 2663, 2668, 2664, 2658, 2665,
    2672, 2678, 2675, 2669, 2674, 2681, 2686, 2682, 2677, 2683,
    2688, 2685, 2679, 2673, 2668, 2671, 2665, 2659, 2662, 2655,
    2649, 2653, 2647, 2643, 2648, 2651,
  ];
  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close - 2;
    const open = prev;
    const hiOffset = ((idx * 7) % 5) + 2.2;
    const loOffset = ((idx * 5) % 4) + 2.1;
    const high = Math.max(open, close) + hiOffset;
    const low = Math.min(open, close) - loOffset;
    return {
      time: baseTime + idx * step,
      open,
      high,
      low,
      close,
      volume: 1200 + idx * 45,
    };
  });
}

export const AiChartToolsPreviewCanvas: React.FC<AiChartToolsPreviewCanvasProps> = ({
  aiChartTools,
  rrrThemes,
  aiDrawingBehavior,
  candleTheme = DEFAULT_CHART_THEME,
  focusedToolKey,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const candles = useMemo(() => buildPreviewCandles(), []);

  const previewDrawings = useMemo(() => {
    const n = candles.length;
    const tAt = (i: number) => candles[Math.max(0, Math.min(n - 1, i))].time;

    const mockSnapshot = {
      symbol: 'XAUUSD',
      timeframe: '1H',
      structure: {
        orderBlockBoxes: [
          { type: 'BULLISH' as const, startTime: tAt(4), endTime: tAt(15), high: 2634, low: 2624, label: 'Bull OB' },
          { type: 'BEARISH' as const, startTime: tAt(29), endTime: tAt(40), high: 2690, low: 2681, label: 'Bear OB' },
        ],
        breakerBlockBoxes: [
          { type: 'BULLISH' as const, startTime: tAt(13), endTime: tAt(22), high: 2658, low: 2651, label: 'Breaker' },
        ],
        mitigationBlockBoxes: [
          { type: 'BEARISH' as const, startTime: tAt(33), endTime: tAt(41), high: 2677, low: 2670, label: 'Mitigation' },
        ],
        fvgBoxes: [
          { type: 'BULLISH' as const, startTime: tAt(6), endTime: tAt(18), high: 2642, low: 2636, label: 'Bull FVG' },
          { type: 'BEARISH' as const, startTime: tAt(35), endTime: tAt(44), high: 2667, low: 2660, label: 'Bear FVG' },
        ],
        ifvgBoxes: [
          { type: 'BULLISH' as const, startTime: tAt(17), endTime: tAt(26), high: 2663, low: 2658, label: 'IFVG' },
        ],
        supplyZones: [
          { startTime: tAt(26), endTime: tAt(45), high: 2691, low: 2684, label: 'Supply Zone' },
        ],
        demandZones: [
          { startTime: tAt(2), endTime: tAt(21), high: 2631, low: 2623, label: 'Demand Zone' },
        ],
        structureEvents: [
          { type: 'BOS' as const, direction: 'BULLISH' as const, time: tAt(16), price: 2662, label: 'BOS' },
          { type: 'CHOCH' as const, direction: 'BEARISH' as const, time: tAt(36), price: 2664, label: 'CHoCH' },
          { type: 'SWEEP' as const, direction: 'BEARISH' as const, time: tAt(30), price: 2690, label: 'BSL Sweep' },
        ],
        equalHighs: [2688.5],
        equalLows: [2625.5],
        majorSupportLevels: [2628.0],
        majorResistanceLevels: [2686.5],
        supportLevels: [2628.0],
        resistanceLevels: [2686.5],
        trendlines: [
          { direction: 'BULLISH' as const, p1: { time: tAt(3), price: 2624 }, p2: { time: tAt(24), price: 2667 }, label: 'Bull Trendline' },
          { direction: 'BEARISH' as const, p1: { time: tAt(30), price: 2690 }, p2: { time: tAt(44), price: 2655 }, label: 'Bear Trendline' },
        ],
      },
      methodologies: {
        sessionLevels: { pdh: 2689.0, pdl: 2626.0, pwh: 2694.0, pwl: 2620.0 },
      },
    } as unknown as TechnicalSnapshot;

    const drawings = buildAiDrawingsFromAnalysis({
      snapshot: mockSnapshot,
      signal: null,
      candles,
      decimals: 2,
      theme: candleTheme,
      symbol: 'XAUUSD',
      timeframe: '1H',
      aiChartTools,
      rrrThemes,
      aiDrawingBehavior,
      aiSyncEnabled: true,
    });

    // Ensure rectangle preview honors rectangle tool if user focused it or rectangle is enabled
    const rectCfg = aiChartTools.rectangle;
    if (rectCfg?.calcEnabled && rectCfg?.renderEnabled) {
      drawings.push({
        id: 'preview-rect-zone',
        type: 'rectangle',
        points: [
          { time: tAt(20), price: 2678 },
          { time: tAt(27), price: 2669 },
        ],
        color: rectCfg.color,
        fillColor: rectCfg.fillColor,
        borderColor: rectCfg.borderColor,
        textColor: rectCfg.textColor,
        opacity: rectCfg.opacity,
        fillOpacity: rectCfg.fillOpacity,
        thickness: rectCfg.lineThickness,
        lineStyle: rectCfg.lineStyle,
        borderEnabled: rectCfg.borderVisible,
        showLabel: rectCfg.labelVisible,
        showText: rectCfg.labelVisible,
        extendLeft: rectCfg.extendLeft || aiDrawingBehavior.extendObjectsLeft,
        extendRight: false,
        label: 'Rectangle Zone',
        isAiGenerated: true,
        aiCategory: 'supply_demand',
      });
    }

    // Add BOTH LONG RRR and SHORT RRR sample boxes on the same live canvas so user sees both independent themes instantaneously
    const nowIso = new Date(tAt(10) * 1000).toISOString();
    const longSignal: TradeSignal = {
      id: 'preview-long-rrr',
      tradeCode: 'PREV-L1',
      version: 1,
      symbol: 'XAUUSD',
      timeframe: '1H',
      direction: 'LONG',
      entry: 2642.0,
      stopLoss: 2630.0,
      tp1: 2654.0,
      tp2: 2666.0,
      tp3: 2678.0,
      riskReward: 3.0,
      confidenceScore: 88,
      status: 'ACTIVE',
      confirmationStatus: 'CONFIRMED BUY',
      analysisSummary: 'Live preview LONG setup',
      evidence: [],
      invalidationCondition: 'Close below SL',
      dataSource: 'PREVIEW',
      marketTimestamp: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const shortIso = new Date(tAt(32) * 1000).toISOString();
    const shortSignal: TradeSignal = {
      id: 'preview-short-rrr',
      tradeCode: 'PREV-S1',
      version: 1,
      symbol: 'XAUUSD',
      timeframe: '1H',
      direction: 'SHORT',
      entry: 2674.0,
      stopLoss: 2686.0,
      tp1: 2662.0,
      tp2: 2652.0,
      tp3: 2642.0,
      riskReward: 2.67,
      confidenceScore: 86,
      status: 'ACTIVE',
      confirmationStatus: 'CONFIRMED SELL',
      analysisSummary: 'Live preview SHORT setup',
      evidence: [],
      invalidationCondition: 'Close above SL',
      dataSource: 'PREVIEW',
      marketTimestamp: shortIso,
      createdAt: shortIso,
      updatedAt: shortIso,
    };

    const longDrawing = buildActiveAiTradeDrawing({
      signal: longSignal,
      candles,
      symbol: 'XAUUSD',
      timeframe: '1H',
      anchorStartOverride: tAt(10),
      anchorEndOverride: tAt(22),
      rrrThemes,
      aiChartTools,
      aiDrawingBehavior,
    });
    const shortDrawing = buildActiveAiTradeDrawing({
      signal: shortSignal,
      candles,
      symbol: 'XAUUSD',
      timeframe: '1H',
      anchorStartOverride: tAt(32),
      anchorEndOverride: tAt(44),
      rrrThemes,
      aiChartTools,
      aiDrawingBehavior,
    });
    if (longDrawing) drawings.push({ ...longDrawing, label: 'LONG RRR' });
    if (shortDrawing) drawings.push({ ...shortDrawing, label: 'SHORT RRR' });

    return drawings;
  }, [candles, aiChartTools, rrrThemes, aiDrawingBehavior, candleTheme]);

  useEffect(() => {
    const drawAll = () => {
      const container = containerRef.current;
      const baseCanvas = baseCanvasRef.current;
      const overlayCanvas = overlayCanvasRef.current;
      if (!container || !baseCanvas || !overlayCanvas) return;

      const rect = container.getBoundingClientRect();
      const width = Math.max(360, Math.floor(rect.width));
      const height = Math.max(260, Math.floor(rect.height));
      const dpr = window.devicePixelRatio || 1;

      if (baseCanvas.width !== Math.floor(width * dpr) || baseCanvas.height !== Math.floor(height * dpr)) {
        baseCanvas.width = Math.floor(width * dpr);
        baseCanvas.height = Math.floor(height * dpr);
      }
      const bctx = baseCanvas.getContext('2d');
      if (!bctx) return;
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const chartRight = Math.max(120, width - 74);
      const plotBottom = Math.max(120, height - 26);
      const padLeft = 18;
      const padTop = 14;
      const padBottom = 14;
      const plotH = Math.max(60, plotBottom - padTop - padBottom);
      const plotW = Math.max(80, chartRight - padLeft - 36);

      const minPrice = 2616;
      const maxPrice = 2698;
      const priceRange = maxPrice - minPrice;
      const priceToY = (price: number): number => {
        return padTop + ((maxPrice - price) / priceRange) * plotH;
      };

      const firstTime = candles[0].time;
      const lastTime = candles[candles.length - 1].time;
      const timeSpan = Math.max(3600, lastTime - firstTime);
      const coordForTime = (t: number): number | null => {
        const frac = (t - firstTime) / timeSpan;
        return padLeft + frac * plotW;
      };

      // 1. Background & Grid
      bctx.fillStyle = candleTheme.chartBg || '#050505';
      bctx.fillRect(0, 0, width, height);

      bctx.strokeStyle = candleTheme.gridLines || 'rgba(212, 175, 55, 0.08)';
      bctx.lineWidth = 1;
      for (let p = 2620; p <= 2695; p += 15) {
        const gy = Math.round(priceToY(p)) + 0.5;
        bctx.beginPath();
        bctx.moveTo(0, gy);
        bctx.lineTo(chartRight, gy);
        bctx.stroke();

        // Price axis label
        bctx.fillStyle = candleTheme.textColor || '#8A8A8A';
        bctx.font = '500 10px "JetBrains Mono", monospace';
        bctx.fillText(p.toFixed(2), chartRight + 8, gy + 3);
      }
      bctx.strokeStyle = 'rgba(212, 175, 55, 0.16)';
      bctx.beginPath();
      bctx.moveTo(chartRight + 0.5, 0);
      bctx.lineTo(chartRight + 0.5, plotBottom);
      bctx.moveTo(0, plotBottom + 0.5);
      bctx.lineTo(width, plotBottom + 0.5);
      bctx.stroke();

      // 2. Real Candlesticks
      const candleSlot = plotW / Math.max(1, candles.length);
      const bodyW = Math.max(3, Math.floor(candleSlot * 0.62));
      for (const c of candles) {
        const cx = coordForTime(c.time);
        if (cx === null) continue;
        const isBull = c.close >= c.open;
        const bodyCol = isBull ? candleTheme.bullishCandle || '#00D68F' : candleTheme.bearishCandle || '#FF4D5A';
        const borderCol = isBull ? candleTheme.bullishBorder || bodyCol : candleTheme.bearishBorder || bodyCol;
        const wickCol = isBull ? candleTheme.bullishWick || bodyCol : candleTheme.bearishWick || bodyCol;
        const yH = priceToY(c.high);
        const yL = priceToY(c.low);
        const yO = priceToY(c.open);
        const yC = priceToY(c.close);

        bctx.strokeStyle = wickCol;
        bctx.lineWidth = 1.2;
        bctx.beginPath();
        bctx.moveTo(Math.round(cx) + 0.5, yH);
        bctx.lineTo(Math.round(cx) + 0.5, yL);
        bctx.stroke();

        const topY = Math.min(yO, yC);
        const barH = Math.max(2, Math.abs(yC - yO));
        bctx.fillStyle = bodyCol;
        bctx.fillRect(Math.round(cx - bodyW / 2), topY, bodyW, barH);
        bctx.strokeStyle = borderCol;
        bctx.lineWidth = 0.8;
        bctx.strokeRect(Math.round(cx - bodyW / 2), topY, bodyW, barH);
      }

      // 3. Render real overlays through the exact production renderChartOverlay engine
      const seriesAdapter = {
        priceToCoordinate: (price: number) => priceToY(price),
      } as unknown as ISeriesApi<'Candlestick'>;

      renderChartOverlay({
        canvas: overlayCanvas,
        series: seriesAdapter,
        candles,
        technical: null,
        symbol: 'XAUUSD',
        decimals: 2,
        drawings: previewDrawings as ChartDrawing[],
        draftPoints: [],
        hoverPoint: null,
        brushPoints: [],
        drawTool: 'cursor',
        drawColor: '#D4AF37',
        layers: PREVIEW_LAYERS,
        hideAllDrawings: false,
        selectedDrawingId: null,
        hoveredDrawingId: null,
        coordForTime,
        theme: candleTheme,
        plotWidth: chartRight,
        plotHeight: plotBottom,
      });

      // Bottom time axis caption
      bctx.fillStyle = candleTheme.textColor || '#8A8A8A';
      bctx.font = '500 9.5px "JetBrains Mono", monospace';
      bctx.fillText('XAUUSD · 1H LIVE ENGINE PREVIEW · LONG RRR + SHORT RRR + ZONES + OB + FVG + TRENDLINES', 12, height - 9);
    };

    drawAll();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(drawAll) : null;
    if (ro && containerRef.current) ro.observe(containerRef.current);
    return () => ro?.disconnect();
  }, [candles, previewDrawings, candleTheme, focusedToolKey]);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#A6A6A6]">
        <span>LIVE CANVAS ENGINE PREVIEW · UPDATES INSTANTLY</span>
        <span>
          LONG TP/RISK ({rrrThemes.long.tpColor} / {rrrThemes.long.riskZoneColor}) · SHORT TP/RISK ({rrrThemes.short.tpColor} / {rrrThemes.short.riskZoneColor})
        </span>
      </div>
      <div
        ref={containerRef}
        className="relative w-full h-[340px] sm:h-[380px] rounded-md border border-[#302719] bg-[#050505] overflow-hidden"
      >
        <canvas ref={baseCanvasRef} className="absolute inset-0 w-full h-full block" />
        <canvas ref={overlayCanvasRef} className="absolute inset-0 w-full h-full block pointer-events-none" />
      </div>
    </div>
  );
};
