import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Layers, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  IlieEvidenceStatus,
  IlieHistoryWindow,
  IlieSnapshotPayload,
  IlieWallStatus,
} from '../types/institutionalLiquidity';

interface IlieIntelligencePanelProps {
  symbol: string;
  timeframe: string;
}

const HISTORY_WINDOWS: IlieHistoryWindow[] = ['5m', '15m', '30m', '1H', '4H', '24H', '7d'];

function fmtUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'UNAVAILABLE';
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtPrice(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(4);
  return p.toFixed(6);
}

function statusPillClass(status: IlieEvidenceStatus): string {
  if (status === 'PASS') return 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]';
  if (status === 'ESTIMATED' || status === 'PENDING' || status === 'STALE') {
    return 'border-[#D4AF37]/60 bg-[#1A1710] text-[#F5D76E]';
  }
  if (status === 'FAIL') return 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]';
  return 'border-[#302719] bg-[#141414] text-[#A6A6A6]';
}

function wallStatusClass(status: IlieWallStatus): string {
  if (status === 'INCREASING' || status === 'REAPPEARED' || status === 'NEW') return 'text-[#00D68F]';
  if (status === 'CANCELLED' || status === 'SWEPT' || status === 'CONSUMED') return 'text-[#FF4D5A]';
  if (status === 'MOVED' || status === 'DECREASING') return 'text-[#F5D76E]';
  return 'text-[#D0D0D0]';
}

export default function IlieIntelligencePanel({ symbol, timeframe }: IlieIntelligencePanelProps) {
  const [windowKey, setWindowKey] = useState<IlieHistoryWindow>('1H');
  const [data, setData] = useState<IlieSnapshotPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const loadData = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      else setLoading((prev) => (data ? prev : true));
      try {
        const res = await apiFetch<IlieSnapshotPayload>(
          `/api/liquidity/intelligence?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(
            timeframe
          )}&window=${encodeURIComponent(windowKey)}${force ? '&refresh=1' : ''}`
        );
        setData(res);
        setError('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to fetch ILIE liquidity intelligence.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [symbol, timeframe, windowKey] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  if (loading && !data) {
    return (
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-10 text-center text-xs font-mono text-[#A6A6A6]">
        <RefreshCw className="w-5 h-5 text-[#D4AF37] animate-spin mx-auto mb-2" />
        Aggregating live order books across Binance Spot, Binance USD-M, Bybit Linear &amp; OKX Spot…
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-lg border border-[#FF4D5A]/50 bg-[#1F0B0D] p-4 flex items-center gap-2 text-xs text-[#FF4D5A]">
        <ShieldAlert className="w-4 h-4 shrink-0" />
        <span>{error}</span>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-4 font-mono">
      {/* Header strip */}
      <div className="rounded-lg border border-[#D4AF37]/45 bg-[#0D0D0D] p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="w-4 h-4 text-[#D4AF37]" />
            <h2 className="font-display text-base font-bold text-[#F5D76E]">
              INSTITUTIONAL LIQUIDITY INTELLIGENCE ENGINE (ILIE)
            </h2>
            <span className="px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[10px] text-[#F5D76E]">
              {data.symbol} · {data.assetClass} · {data.combinedOrderBook.connectedVenues} venues live
            </span>
          </div>
          <div className="text-[11px] text-[#A6A6A6] mt-1">
            History coverage: <span className="text-[#F5F5F5]">{data.historicalCoverageWindow}</span> ({data.historicalSnapshotsCount} snapshots)
            {data.collectionStartedAt ? ` · Started ${new Date(data.collectionStartedAt).toLocaleString()}` : ''}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {HISTORY_WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setWindowKey(w)}
              className={`h-7 px-2 rounded border text-[10px] cursor-pointer ${
                windowKey === w
                  ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold'
                  : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5D76E]'
              }`}
            >
              {w}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={refreshing}
            className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1 text-[10px] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Separated Evidence Scoring */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-2 text-xs">
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[10px] text-[#A6A6A6]">Buyer Pressure</div>
          <div className="text-base font-bold text-[#00D68F] tabular-nums mt-0.5">
            {data.scoring.buyerPressureScore ?? '—'}<span className="text-[10px] text-[#A6A6A6]">/100</span>
          </div>
        </div>
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[10px] text-[#A6A6A6]">Seller Pressure</div>
          <div className="text-base font-bold text-[#FF4D5A] tabular-nums mt-0.5">
            {data.scoring.sellerPressureScore ?? '—'}<span className="text-[10px] text-[#A6A6A6]">/100</span>
          </div>
        </div>
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[10px] text-[#A6A6A6]">Book Imbalance</div>
          <div
            className={`text-base font-bold tabular-nums mt-0.5 ${
              (data.scoring.buySellImbalancePct || 0) >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
            }`}
          >
            {data.scoring.buySellImbalancePct !== null
              ? `${data.scoring.buySellImbalancePct >= 0 ? '+' : ''}${data.scoring.buySellImbalancePct.toFixed(1)}%`
              : '—'}
          </div>
        </div>
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[10px] text-[#A6A6A6]">Data Confidence</div>
          <div className="text-base font-bold text-[#F5D76E] tabular-nums mt-0.5">
            {data.scoring.dataConfidence}<span className="text-[10px] text-[#A6A6A6]">/100</span>
          </div>
        </div>
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[10px] text-[#A6A6A6]">Directional Bias</div>
          <div className="text-xs font-bold text-[#F5F5F5] mt-1.5">{data.scoring.directionalBias}</div>
        </div>
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[10px] text-[#A6A6A6]">Executed CVD</div>
          <div
            className={`text-xs font-bold tabular-nums mt-1.5 ${
              data.cvdSummary.status === 'PASS'
                ? (data.cvdSummary.deltaUsd || 0) >= 0
                  ? 'text-[#00D68F]'
                  : 'text-[#FF4D5A]'
                : 'text-[#A6A6A6]'
            }`}
          >
            {data.cvdSummary.status === 'PASS' ? `${fmtUsd(data.cvdSummary.deltaUsd)} (${data.cvdSummary.slope})` : 'UNAVAILABLE'}
          </div>
        </div>
      </div>

      {/* Multi-Exchange Comparison (normalized separately) */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden">
        <div className="px-3 py-2 border-b border-[#302719] text-xs font-semibold text-[#F5D76E]">
          Normalized Multi-Exchange Order Book Comparison
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] tabular-nums">
            <thead className="bg-[#050505] text-[#A6A6A6] border-b border-[#302719]">
              <tr>
                <th className="py-2 px-3 text-left">Exchange</th>
                <th className="py-2 px-3 text-left">Type</th>
                <th className="py-2 px-3 text-left">Status</th>
                <th className="py-2 px-3 text-right">Bid Depth</th>
                <th className="py-2 px-3 text-right">Ask Depth</th>
                <th className="py-2 px-3 text-right">Top Imb.</th>
                <th className="py-2 px-3 text-right">Near Imb.</th>
                <th className="py-2 px-3 text-right">Spread %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#302719]/50">
              {data.exchanges.map((ex) => (
                <tr key={`${ex.exchange}-${ex.marketType}`} className="hover:bg-[#141414]">
                  <td className="py-2 px-3 font-semibold text-[#F5F5F5]">{ex.exchange}</td>
                  <td className="py-2 px-3 text-[#A6A6A6]">{ex.marketType}</td>
                  <td className="py-2 px-3">
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold ${
                        ex.connected ? 'border-[#00D68F]/40 text-[#00D68F]' : 'border-[#FF4D5A]/40 text-[#FF4D5A]'
                      }`}
                    >
                      {ex.dataQuality}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-right text-[#00D68F]">{fmtUsd(ex.bidDepthNotionalUsd)}</td>
                  <td className="py-2 px-3 text-right text-[#FF4D5A]">{fmtUsd(ex.askDepthNotionalUsd)}</td>
                  <td className="py-2 px-3 text-right text-[#F5F5F5]">
                    {ex.topOfBookImbalancePct !== null ? `${ex.topOfBookImbalancePct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2 px-3 text-right text-[#F5F5F5]">
                    {ex.nearMarketImbalancePct !== null ? `${ex.nearMarketImbalancePct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2 px-3 text-right text-[#A6A6A6]">
                    {ex.spreadPct !== null ? `${ex.spreadPct.toFixed(4)}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Buyer vs Seller 4-Layer Concentration */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-[11px]">
        <div className="rounded-lg border border-[#00D68F]/35 bg-[#0D0D0D] p-3 space-y-1.5">
          <div className="text-xs font-bold text-[#00D68F]">Buyer Concentration (4 Separated Layers)</div>
          <div className="grid grid-cols-2 gap-2">
            <div>Resting Bid Orders: <span className="text-[#F5F5F5]">{fmtUsd(data.buyerConcentration.restingOrderNotionalUsd)}</span></div>
            <div>Executed Market Buys: <span className="text-[#F5F5F5]">{fmtUsd(data.buyerConcentration.executedMarketVolumeUsd)}</span></div>
            <div>Passive Absorption: <span className="text-[#F5D76E]">{data.buyerConcentration.passiveAbsorptionCount}</span></div>
            <div>Response / Migration: <span className="text-[#F5F5F5]">{data.buyerConcentration.confirmedPriceResponse} / {data.buyerConcentration.migrationDirection}</span></div>
          </div>
          <div className="text-[#A6A6A6] text-[10px]">{data.buyerConcentration.summary}</div>
        </div>
        <div className="rounded-lg border border-[#FF4D5A]/35 bg-[#0D0D0D] p-3 space-y-1.5">
          <div className="text-xs font-bold text-[#FF4D5A]">Seller Concentration (4 Separated Layers)</div>
          <div className="grid grid-cols-2 gap-2">
            <div>Resting Ask Orders: <span className="text-[#F5F5F5]">{fmtUsd(data.sellerConcentration.restingOrderNotionalUsd)}</span></div>
            <div>Executed Market Sells: <span className="text-[#F5F5F5]">{fmtUsd(data.sellerConcentration.executedMarketVolumeUsd)}</span></div>
            <div>Passive Absorption: <span className="text-[#F5D76E]">{data.sellerConcentration.passiveAbsorptionCount}</span></div>
            <div>Response / Migration: <span className="text-[#F5F5F5]">{data.sellerConcentration.confirmedPriceResponse} / {data.sellerConcentration.migrationDirection}</span></div>
          </div>
          <div className="text-[#A6A6A6] text-[10px]">{data.sellerConcentration.summary}</div>
        </div>
      </div>

      {/* Tracked Liquidity Walls */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden">
        <div className="px-3 py-2 border-b border-[#302719] flex items-center justify-between text-xs">
          <span className="font-semibold text-[#F5D76E]">Tracked Liquidity Walls ({data.walls.length})</span>
          <span className="text-[10px] text-[#A6A6A6]">Distinguishes CANCELLED vs CONSUMED vs SWEPT vs MOVED</span>
        </div>
        {data.walls.length === 0 ? (
          <div className="p-4 text-[11px] text-[#A6A6A6]">No live walls detected for {data.symbol} (or global order book unavailable).</div>
        ) : (
          <div className="overflow-x-auto max-h-64 overflow-y-auto">
            <table className="w-full text-[11px] tabular-nums">
              <thead className="bg-[#050505] text-[#A6A6A6] border-b border-[#302719] sticky top-0">
                <tr>
                  <th className="py-1.5 px-3 text-left">Exchange</th>
                  <th className="py-1.5 px-3 text-left">Side</th>
                  <th className="py-1.5 px-3 text-right">Price</th>
                  <th className="py-1.5 px-3 text-right">Notional</th>
                  <th className="py-1.5 px-3 text-right">Dist %</th>
                  <th className="py-1.5 px-3 text-right">Persist</th>
                  <th className="py-1.5 px-3 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/40">
                {data.walls.slice(0, 18).map((w) => (
                  <tr key={w.wallId}>
                    <td className="py-1.5 px-3 text-[#F5F5F5]">{w.exchange}</td>
                    <td className={`py-1.5 px-3 font-semibold ${w.side === 'BID' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                      {w.side}
                    </td>
                    <td className="py-1.5 px-3 text-right text-[#F5F5F5]">{fmtPrice(w.price)}</td>
                    <td className="py-1.5 px-3 text-right text-[#F5D76E]">{fmtUsd(w.notionalUsd)}</td>
                    <td className="py-1.5 px-3 text-right text-[#A6A6A6]">{w.distancePct.toFixed(2)}%</td>
                    <td className="py-1.5 px-3 text-right text-[#A6A6A6]">{w.persistenceSec}s</td>
                    <td className={`py-1.5 px-3 font-semibold ${wallStatusClass(w.status)}`}>{w.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Separated Liquidations: ACTUAL vs ESTIMATED */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-[11px]">
        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#F5F5F5]">ACTUAL Reported Liquidations</span>
            <span className={`px-2 py-0.5 rounded border text-[9px] font-semibold ${statusPillClass(data.liquidations.actualReportedStatus)}`}>
              {data.liquidations.actualReportedStatus}
            </span>
          </div>
          <div className="text-[#A6A6A6] text-[10px]">{data.liquidations.actualReportedReason}</div>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>Long Liqs: <span className="text-[#F5F5F5]">{fmtUsd(data.liquidations.actualLongLiquidationsUsd)}</span></div>
            <div>Short Liqs: <span className="text-[#F5F5F5]">{fmtUsd(data.liquidations.actualShortLiquidationsUsd)}</span></div>
          </div>
        </div>
        <div className="rounded-lg border border-[#D4AF37]/40 bg-[#0D0D0D] p-3 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#F5D76E]">ESTIMATED Liquidation Model Clusters</span>
            <span className={`px-2 py-0.5 rounded border text-[9px] font-semibold ${statusPillClass(data.liquidations.estimatedStatus)}`}>
              ESTIMATED_MODEL
            </span>
          </div>
          <div className="text-[10px] text-[#A6A6A6]">Squeeze Risk: <span className="text-[#F5F5F5]">{data.liquidations.squeezeRisk}</span></div>
          <div className="max-h-24 overflow-y-auto space-y-1 pt-1">
            {data.liquidations.estimatedClusters.slice(0, 6).map((c, i) => (
              <div key={i} className="flex items-center justify-between text-[10px]">
                <span className={c.side === 'SHORT_LIQ' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
                  {c.side} ({c.leverageBand})
                </span>
                <span className="text-[#F5F5F5]">{fmtPrice(c.price)} · {fmtUsd(c.estimatedNotionalUsd)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Standardized 25-Item ILIE Evidence Report */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden">
        <div className="px-3 py-2 border-b border-[#302719] flex items-center justify-between text-xs">
          <span className="font-semibold text-[#F5D76E]">Standardized 25-Point ILIE Evidence Report</span>
          <span className="text-[10px] text-[#A6A6A6]">{data.reportItems.length} items</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 p-3 text-[10px]">
          {data.reportItems.map((item) => (
            <div key={item.key} className="rounded border border-[#302719] bg-[#050505] p-2 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#D0D0D0] font-semibold truncate">
                  {item.index}. {item.label}
                </span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold shrink-0 inline-flex items-center gap-1 ${statusPillClass(item.status)}`}>
                  {item.status === 'PASS' ? (
                    <CheckCircle2 className="w-2.5 h-2.5" />
                  ) : item.status === 'PENDING' || item.status === 'STALE' ? (
                    <Clock className="w-2.5 h-2.5" />
                  ) : (
                    <AlertTriangle className="w-2.5 h-2.5" />
                  )}
                  {item.status}
                </span>
              </div>
              <div className="text-[#F5D76E] font-semibold truncate">{item.value}</div>
              <div className="text-[#8E8E8E] leading-tight">{item.explanation}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
