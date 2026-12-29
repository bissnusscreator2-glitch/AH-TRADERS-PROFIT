import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import type {
  Candle,
  ChartColorThemeConfig,
  MarketInstrument,
  MarketQuote,
  Timeframe,
} from '../types/trading';
import { apiFetch } from '../lib/api';
import { ALL_TIMEFRAMES, getCandleTiming, getSynchronizedNowMs } from '../lib/timezones';
import AssetLogo from './AssetLogo';

interface MiniChartPaneProps {
  paneId: string;
  symbol: string;
  timeframe: Timeframe;
  instruments: MarketInstrument[];
  availableTimeframes?: Timeframe[];
  theme: ChartColorThemeConfig;
  showGrid: boolean;
  onUpdatePane: (symbol: string, timeframe: Timeframe) => void;
  onPromotePrimary: (symbol: string, timeframe: Timeframe) => void;
}

export default function MiniChartPane({
  symbol,
  timeframe,
  instruments,
  availableTimeframes,
  theme,
  showGrid,
  onUpdatePane,
  onPromotePrimary,
}: MiniChartPaneProps) {
  const tfList = availableTimeframes && availableTimeframes.length > 0 ? availableTimeframes : ALL_TIMEFRAMES;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const initialFitDoneRef = useRef<string>('');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [quote, setQuote] = useState<MarketQuote | null>(null);

  const inst = useMemo(
    () => instruments.find((i) => i.symbol === symbol) || instruments[0],
    [instruments, symbol]
  );
  const decimals = inst?.decimals ?? 2;

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await apiFetch<{ candles: Candle[]; quote: MarketQuote }>(
          `/api/market/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}`
        );
        if (!active) return;
        setCandles(res.candles);
        setQuote(res.quote);
      } catch {
        // Silent pane error
      }
    };
    load();
    const timer = setInterval(load, timeframe === '1m' || timeframe === '5m' ? 10_000 : 20_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [symbol, timeframe]);

  const isDisposedRef = useRef<boolean>(true);
  const [chartReadyRev, setChartReadyRev] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let disposed = false;
    let chart: IChartApi | null = null;
    let series: ISeriesApi<'Candlestick'> | null = null;
    let resizeRafId: number | null = null;
    let lastW = 0;
    let lastH = 0;

    const initChart = (w: number, h: number) => {
      if (disposed || chart || w <= 0 || h <= 0 || !el.isConnected) return;
      lastW = w;
      lastH = h;
      isDisposedRef.current = false;

      const createdChart = createChart(el, {
        layout: {
          attributionLogo: false,
          background: { type: ColorType.Solid, color: theme.chartBg },
          textColor: theme.textColor,
          fontFamily: '"JetBrains Mono", monospace',
        },
        grid: {
          vertLines: { visible: showGrid, color: theme.gridLines },
          horzLines: { visible: showGrid, color: theme.gridLines },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: {
            color: theme.crosshairColor,
            labelBackgroundColor: theme.id === 'professional_light' ? '#7A5300' : '#0D0D0D',
          },
          horzLine: {
            color: theme.crosshairColor,
            labelBackgroundColor: theme.id === 'professional_light' ? '#7A5300' : '#0D0D0D',
          },
        },
        rightPriceScale: { borderColor: theme.gridLines },
        timeScale: {
          borderColor: theme.gridLines,
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 8,
          minBarSpacing: 0.4,
          maxBarSpacing: 64,
          fixLeftEdge: false,
          fixRightEdge: false,
          shiftVisibleRangeOnNewBar: false,
        },
        width: w,
        height: h,
      });
      const createdSeries = createdChart.addSeries(CandlestickSeries, {
        upColor: theme.bullishCandle,
        downColor: theme.bearishCandle,
        borderVisible: true,
        borderUpColor: theme.bullishBorder,
        borderDownColor: theme.bearishBorder,
        wickUpColor: theme.bullishWick,
        wickDownColor: theme.bearishWick,
        priceFormat: { type: 'price', precision: decimals, minMove: 1 / Math.pow(10, decimals) },
      });
      chart = createdChart;
      series = createdSeries;
      chartRef.current = createdChart;
      seriesRef.current = createdSeries;
      setChartReadyRev((r) => r + 1);
    };

    const syncSize = () => {
      if (disposed || !el || !el.isConnected) return;
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      if (w <= 0 || h <= 0) return;
      if (!chart) {
        initChart(w, h);
        return;
      }
      if (isDisposedRef.current || chartRef.current !== chart) return;
      if (w !== lastW || h !== lastH) {
        lastW = w;
        lastH = h;
        try {
          chart.resize(w, h, true);
        } catch {
          // ignore disposed chart
        }
      }
    };

    if (el.clientWidth > 0 && el.clientHeight > 0) {
      initChart(Math.floor(el.clientWidth), Math.floor(el.clientHeight));
    }

    const scheduleSync = () => {
      if (disposed || resizeRafId !== null) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        syncSize();
      });
    };

    const ro = new ResizeObserver(scheduleSync);
    ro.observe(el);
    window.addEventListener('resize', scheduleSync);
    window.addEventListener('orientationchange', scheduleSync);
    window.visualViewport?.addEventListener('resize', scheduleSync);
    scheduleSync();

    return () => {
      disposed = true;
      isDisposedRef.current = true;
      ro.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', scheduleSync);
      window.visualViewport?.removeEventListener('resize', scheduleSync);
      if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
      const activeChart = chart;
      chartRef.current = null;
      seriesRef.current = null;
      series = null;
      if (activeChart) {
        try {
          activeChart.remove();
        } catch {
          // ignore double-dispose
        }
      }
    };
  }, [decimals, showGrid, theme]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (isDisposedRef.current || !series || !chart || candles.length === 0) return;
    try {
      const fitKey = `${symbol}:${timeframe}`;
      const savedRange =
        initialFitDoneRef.current === fitKey ? chart.timeScale().getVisibleLogicalRange() : null;

      series.setData(
        candles.map((c) => ({
          time: c.time as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
      if (initialFitDoneRef.current !== fitKey) {
        initialFitDoneRef.current = fitKey;
        const total = candles.length;
        if (total > 60) {
          chart.timeScale().setVisibleLogicalRange({ from: total - 60, to: total + 6 });
        } else {
          chart.timeScale().fitContent();
        }
      } else if (savedRange) {
        chart.timeScale().setVisibleLogicalRange(savedRange);
      }
    } catch {
      // ignore disposed chart calls
    }
  }, [chartReadyRev, candles, symbol, timeframe]);

  const last = candles[candles.length - 1];
  const price = quote?.price || last?.close || 0;
  const timing = getCandleTiming(timeframe, last?.time, getSynchronizedNowMs());

  return (
    <div className="flex flex-col border border-[#302719] bg-[#050505] rounded overflow-hidden min-h-[220px]">
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[#0D0D0D] border-b border-[#302719] text-[11px] font-mono">
        <div className="flex items-center gap-1.5">
          <AssetLogo symbol={symbol} instrument={inst} size="xs" />
          <select
            value={symbol}
            onChange={(e) => onUpdatePane(e.target.value, timeframe)}
            className="bg-[#050505] border border-[#302719] rounded px-1.5 py-0.5 text-[#F5D76E] font-semibold focus:outline-none focus:border-[#D4AF37]"
          >
            {instruments.map((i) => (
              <option key={i.symbol} value={i.symbol}>
                {i.symbol}
              </option>
            ))}
          </select>
          <select
            value={timeframe}
            onChange={(e) => onUpdatePane(symbol, e.target.value as Timeframe)}
            className="bg-[#050505] border border-[#302719] rounded px-1.5 py-0.5 text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
          >
            {tfList.map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          {price > 0 && <span className="text-[#F5F5F5] tabular-nums">{price.toFixed(decimals)}</span>}
          <span className="text-[#A6A6A6] tabular-nums">{timing.countdownText}</span>
          <button
            type="button"
            onClick={() => onPromotePrimary(symbol, timeframe)}
            className="px-1.5 py-0.5 rounded bg-[#1A1710] border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer"
          >
            Focus
          </button>
        </div>
      </div>
      <div ref={containerRef} className="flex-1 w-full min-h-[180px]" />
    </div>
  );
}
