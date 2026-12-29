import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  ConfluenceGroupId,
  MultiStrategyDecisionOutput,
  MultiStrategyId,
  StrategyEngineConfig,
} from '../../types/aiProviderDirectory';

const ALL_TIMEFRAMES = ['1M', '1W', '1D', '4H', '1H', '30M', '15M', '5M', '1m'];

const STRATEGY_LABELS: Record<MultiStrategyId, string> = {
  EMA_CROSSOVER: 'EMA Crossover (8/13/20/50/200)',
  SR_REJECTION: 'Support / Resistance Rejection',
  VOLUME_BREAKOUT: 'Volume Breakout',
  BREAKOUT_RETEST: 'Breakout & Retest',
  TREND_CONTINUATION: 'Trend Continuation',
  MEAN_REVERSION: 'Mean Reversion',
  MOMENTUM: 'Momentum & Impulse',
  BOLLINGER_SETUP: 'Bollinger 6-Setup',
  VWAP_MEAN_REV: 'VWAP Mean-Rev & Reclaim',
  ATR_BREAKOUT: 'ATR Volatility Breakout',
  WYCKOFF_STRUCTURE: 'Wyckoff Spring / UTAD',
  ICT_SMC: 'ICT / SMC (Optional)',
};

const GROUP_LABELS: Record<ConfluenceGroupId, string> = {
  TREND: 'Trend',
  SUPPORT_RESISTANCE: 'Support / Resistance',
  EMA_ALIGNMENT: 'EMA Alignment',
  VOLUME: 'Volume',
  MOMENTUM: 'Momentum',
  PRICE_ACTION: 'Price Action',
  MARKET_STRUCTURE: 'Market Structure',
  VOLATILITY: 'Volatility',
  ORDER_FLOW: 'Order Flow',
  ICT_SMC: 'ICT / SMC',
  MTF_ALIGNMENT: 'MTF Alignment',
  NEWS_SENTIMENT: 'News & Sentiment',
};

export default function AdminStrategyEngineControl() {
  const [config, setConfig] = useState<StrategyEngineConfig | null>(null);
  const [defaults, setDefaults] = useState<StrategyEngineConfig | null>(null);
  const [emaText, setEmaText] = useState('8, 13, 20, 50, 100, 200, 500');
  const [confluenceThreshold, setConfluenceThreshold] = useState<number>(65);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Live deterministic evaluator
  const [evalSymbol, setEvalSymbol] = useState('BTCUSDT');
  const [evalTf, setEvalTf] = useState('15m');
  const [evaluating, setEvaluating] = useState(false);
  const [evalResult, setEvalResult] = useState<{
    source: string;
    candleCount: number;
    evaluation: MultiStrategyDecisionOutput;
  } | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const [res, overviewRes] = await Promise.all([
        apiFetch<{
          ok: boolean;
          config: StrategyEngineConfig;
          defaults: StrategyEngineConfig;
        }>('/api/admin/strategy-engine/config'),
        apiFetch<{ settings?: { confluenceThreshold?: number } }>('/api/admin/overview').catch(() => null),
      ]);
      setConfig(res.config);
      setDefaults(res.defaults);
      setEmaText((res.config.emaPeriods || []).join(', '));
      const savedThreshold = Number(overviewRes?.settings?.confluenceThreshold);
      if (Number.isFinite(savedThreshold) && savedThreshold >= 40 && savedThreshold <= 95) {
        setConfluenceThreshold(Math.round(savedThreshold));
      } else {
        setConfluenceThreshold(65);
      }
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : 'Failed to load strategy config.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    setNotice(null);
    try {
      const parsedEmas = emaText
        .split(',')
        .map((x) => Math.round(Number(x.trim())))
        .filter((n) => Number.isFinite(n) && n >= 2 && n <= 1000);
      const payload: StrategyEngineConfig = {
        ...config,
        emaPeriods: parsedEmas.length >= 2 ? parsedEmas : [8, 13, 20, 50, 100, 200, 500],
      };
      const clampedThreshold = Math.max(40, Math.min(95, Math.round(Number(confluenceThreshold) || 65)));
      const [res] = await Promise.all([
        apiFetch<{ ok: boolean; config: StrategyEngineConfig; message?: string }>(
          '/api/admin/strategy-engine/config',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          }
        ),
        apiFetch<{ settings?: { confluenceThreshold?: number } }>('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({ confluenceThreshold: clampedThreshold }),
        }),
      ]);
      setConfig(res.config);
      setConfluenceThreshold(clampedThreshold);
      setEmaText((res.config.emaPeriods || []).join(', '));
      setNotice({
        ok: true,
        text: `${res.message || 'Strategy engine configuration saved.'} Validation threshold: ${clampedThreshold}/100.`,
      });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : 'Failed to save config.' });
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    if (!defaults) return;
    setConfig(defaults);
    setConfluenceThreshold(65);
    setEmaText((defaults.emaPeriods || []).join(', '));
    setNotice({ ok: true, text: 'Defaults loaded locally. Click Save Changes to persist.' });
  };

  const handleEvaluate = async () => {
    setEvaluating(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        source: string;
        candleCount: number;
        evaluation: MultiStrategyDecisionOutput;
      }>('/api/admin/strategy-engine/evaluate', {
        method: 'POST',
        body: JSON.stringify({ symbol: evalSymbol, timeframe: evalTf }),
      });
      setEvalResult({
        source: res.source,
        candleCount: res.candleCount,
        evaluation: res.evaluation,
      });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : 'Evaluation failed.' });
    } finally {
      setEvaluating(false);
    }
  };

  const toggleTimeframe = (tf: string) => {
    if (!config) return;
    const set = new Set(config.enabledTimeframes || []);
    if (set.has(tf)) {
      if (set.size > 1) set.delete(tf);
    } else {
      set.add(tf);
    }
    setConfig({ ...config, enabledTimeframes: Array.from(set) });
  };

  if (loading && !config) {
    return (
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-6 text-xs text-[#A6A6A6]">
        Loading Multi-Strategy Institutional Engine controls...
      </div>
    );
  }

  if (!config) return null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#302719] bg-[#0D0D0D] p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F5D76E]">
            <SlidersHorizontal className="h-4 w-4 text-[#D4AF37]" />
            <span>MULTI-STRATEGY ENGINE & SAFETY CONTROLS</span>
          </div>
          <p className="mt-1 text-xs text-[#A6A6A6]">
            Deterministic 12-strategy &amp; 12-confluence-group engine. ICT/SMC is optional and never forced on non-ICT strategies.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#141414] px-3 py-1.5 text-xs text-[#E5E5E5] hover:border-[#D4AF37]/60 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5 text-[#D4AF37]" /> Defaults
          </button>
          <button
            type="button"
            onClick={() => void loadConfig()}
            className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#141414] px-3 py-1.5 text-xs text-[#E5E5E5] hover:border-[#D4AF37]/60 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5 text-[#D4AF37]" /> Reload
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded border border-[#D4AF37] bg-[#D4AF37]/20 px-3 py-1.5 text-xs font-semibold text-[#F5D76E] hover:bg-[#D4AF37]/30 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            notice.ok
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Safety & Risk Controls */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#F5D76E]">
          <ShieldAlert className="h-4 w-4 text-[#F59E0B]" />
          <span>DECISION THRESHOLDS, RISK & EXECUTION SAFETY</span>
        </div>
        <div className="grid gap-3 md:grid-cols-6">
          <label className="space-y-1 text-[11px] text-[#F5D76E]">
            <span>Confluence Min (40–95)</span>
            <input
              type="number"
              min={40}
              max={95}
              value={confluenceThreshold}
              onChange={(e) => setConfluenceThreshold(Number(e.target.value))}
              className="w-full rounded border border-[#D4AF37]/60 bg-[#141414] px-2 py-1 text-xs font-mono text-[#F5D76E]"
            />
          </label>
          <label className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>BUY Threshold (0–100)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={config.buyThreshold}
              onChange={(e) => setConfig({ ...config, buyThreshold: Number(e.target.value) })}
              className="w-full rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
            />
          </label>
          <label className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>SELL Threshold (0–100)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={config.sellThreshold}
              onChange={(e) => setConfig({ ...config, sellThreshold: Number(e.target.value) })}
              className="w-full rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
            />
          </label>
          <label className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>Min Conflict Gap</span>
            <input
              type="number"
              min={0}
              max={60}
              value={config.minConflictGap}
              onChange={(e) => setConfig({ ...config, minConflictGap: Number(e.target.value) })}
              className="w-full rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
            />
          </label>
          <label className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>Min Risk:Reward</span>
            <input
              type="number"
              step="0.1"
              min={1}
              max={10}
              value={config.minRiskReward}
              onChange={(e) => setConfig({ ...config, minRiskReward: Number(e.target.value) })}
              className="w-full rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
            />
          </label>
          <label className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>Max Risk % / Trade</span>
            <input
              type="number"
              step="0.1"
              min={0.1}
              max={5}
              value={config.maxRiskPct}
              onChange={(e) => setConfig({ ...config, maxRiskPct: Number(e.target.value) })}
              className="w-full rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
            />
          </label>
        </div>

        <div className="grid gap-3 md:grid-cols-3 pt-1">
          <label className="flex items-center gap-2 rounded border border-[#302719] bg-[#141414] px-3 py-2 text-xs text-[#E5E5E5] cursor-pointer">
            <input
              type="checkbox"
              checked={config.newsLockoutEnabled}
              onChange={(e) => setConfig({ ...config, newsLockoutEnabled: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            <span>High-Impact News Lockout</span>
          </label>
          <label className="flex items-center gap-2 rounded border border-[#302719] bg-[#141414] px-3 py-2 text-xs text-[#E5E5E5] cursor-pointer">
            <input
              type="checkbox"
              checked={config.requireIctForAllStrategies}
              onChange={(e) => setConfig({ ...config, requireIctForAllStrategies: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            <span>Require ICT For All Strategies (Default OFF)</span>
          </label>
          <label
            className={`flex items-center gap-2 rounded border px-3 py-2 text-xs cursor-pointer ${
              config.liveExecutionEnabled
                ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                : 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
            }`}
          >
            <input
              type="checkbox"
              checked={config.liveExecutionEnabled}
              onChange={(e) => setConfig({ ...config, liveExecutionEnabled: e.target.checked })}
              className="accent-[#FF4D5A]"
            />
            <span>
              {config.liveExecutionEnabled
                ? 'LIVE EXECUTION ENABLED (Admin Override)'
                : 'Live Execution Locked OFF (Paper/Signal Safe)'}
            </span>
          </label>
        </div>

        <div className="grid gap-3 md:grid-cols-2 pt-1">
          <label className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>EMA Intelligence Periods (comma-separated)</span>
            <input
              value={emaText}
              onChange={(e) => setEmaText(e.target.value)}
              className="w-full rounded border border-[#302719] bg-[#141414] px-2 py-1.5 text-xs font-mono text-[#F5D76E]"
            />
          </label>
          <div className="space-y-1 text-[11px] text-[#A6A6A6]">
            <span>Enabled Timeframes (9-TF Matrix)</span>
            <div className="flex flex-wrap gap-1.5">
              {ALL_TIMEFRAMES.map((tf) => {
                const active = (config.enabledTimeframes || []).includes(tf);
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => toggleTimeframe(tf)}
                    className={`rounded border px-2 py-1 text-[10px] font-mono cursor-pointer ${
                      active
                        ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E]'
                        : 'border-[#302719] bg-[#141414] text-[#6B6B6B]'
                    }`}
                  >
                    {tf}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* 8 Independent Strategies & 12 Confluence Groups */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-2.5">
          <div className="text-xs font-semibold text-[#F5D76E]">8 INDEPENDENT STRATEGIES</div>
          {(Object.keys(STRATEGY_LABELS) as MultiStrategyId[]).map((sid) => {
            const enabled = config.enabledStrategies?.[sid] !== false;
            const weight = config.strategyWeights?.[sid] ?? 1;
            return (
              <div
                key={sid}
                className="flex items-center justify-between gap-3 rounded border border-[#302719] bg-[#141414] px-3 py-2"
              >
                <label className="flex items-center gap-2 text-xs text-[#FFFFFF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        enabledStrategies: { ...config.enabledStrategies, [sid]: e.target.checked },
                      })
                    }
                    className="accent-[#D4AF37]"
                  />
                  <span>{STRATEGY_LABELS[sid]}</span>
                </label>
                <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#A6A6A6]">
                  <span>Wt</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={5}
                    value={weight}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        strategyWeights: { ...config.strategyWeights, [sid]: Number(e.target.value) },
                      })
                    }
                    className="w-16 rounded border border-[#302719] bg-[#0D0D0D] px-1.5 py-0.5 text-right text-xs text-[#F5D76E]"
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-2.5">
          <div className="text-xs font-semibold text-[#F5D76E]">12 CONFLUENCE EVIDENCE GROUPS</div>
          {(Object.keys(GROUP_LABELS) as ConfluenceGroupId[]).map((gid) => {
            const enabled = config.enabledGroups?.[gid] !== false;
            const weight = config.groupWeights?.[gid] ?? 1;
            return (
              <div
                key={gid}
                className="flex items-center justify-between gap-3 rounded border border-[#302719] bg-[#141414] px-3 py-1.5"
              >
                <label className="flex items-center gap-2 text-xs text-[#FFFFFF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        enabledGroups: { ...config.enabledGroups, [gid]: e.target.checked },
                      })
                    }
                    className="accent-[#D4AF37]"
                  />
                  <span>{GROUP_LABELS[gid]}</span>
                </label>
                <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#A6A6A6]">
                  <span>Wt</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={5}
                    value={weight}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        groupWeights: { ...config.groupWeights, [gid]: Number(e.target.value) },
                      })
                    }
                    className="w-16 rounded border border-[#302719] bg-[#0D0D0D] px-1.5 py-0.5 text-right text-xs text-[#F5D76E]"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Deterministic Evaluator (0 AI Tokens!) */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-[#F5D76E]">LIVE DETERMINISTIC EVALUATOR (0 AI TOKENS)</div>
            <div className="text-[11px] text-[#A6A6A6]">
              Verify live OHLCV, EMA 8–500 intelligence, all 12 strategies, and 12 confluence groups directly on server data.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={evalSymbol}
              onChange={(e) => setEvalSymbol(e.target.value.toUpperCase())}
              className="w-28 rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
              placeholder="BTCUSDT"
            />
            <select
              value={evalTf}
              onChange={(e) => setEvalTf(e.target.value)}
              className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-[#FFFFFF]"
            >
              {['1m', '5m', '15m', '30m', '1H', '4H', '1D'].map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleEvaluate()}
              disabled={evaluating}
              className="inline-flex items-center gap-1 rounded border border-[#D4AF37] bg-[#D4AF37]/20 px-3 py-1 text-xs font-semibold text-[#F5D76E] hover:bg-[#D4AF37]/30 disabled:opacity-50 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" /> {evaluating ? 'Running...' : 'Evaluate'}
            </button>
          </div>
        </div>

        {evalResult && (
          <div className="space-y-3 rounded border border-[#302719] bg-[#141414] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono">
                <span
                  className={`rounded border px-2 py-0.5 font-semibold ${
                    evalResult.evaluation.direction === 'BUY'
                      ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                      : evalResult.evaluation.direction === 'SELL'
                      ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                      : evalResult.evaluation.direction === 'WAIT'
                      ? 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]'
                      : 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]'
                  }`}
                >
                  {evalResult.evaluation.direction}
                </span>
                <span className="text-[#FFFFFF]">{evalResult.evaluation.strategyName}</span>
                <span className="text-[#A6A6A6]">
                  ({evalResult.source} · {evalResult.candleCount} bars)
                </span>
              </div>
              <div className="font-mono text-[11px] space-x-3">
                <span className="text-[#00D68F]">BUY {evalResult.evaluation.buyScore}</span>
                <span className="text-[#FF4D5A]">SELL {evalResult.evaluation.sellScore}</span>
                <span className="text-[#F5D76E]">EMA: {evalResult.evaluation.emaIntelligence.alignment}</span>
              </div>
            </div>
            <div className="grid gap-2 md:grid-cols-4">
              {evalResult.evaluation.independentStrategies.map((s) => (
                <div key={s.strategyId} className="rounded border border-[#302719] bg-[#0D0D0D] p-2">
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className="text-[#A6A6A6] truncate">{s.strategyName}</span>
                    <span
                      className={
                        s.signal === 'BUY'
                          ? 'text-[#00D68F]'
                          : s.signal === 'SELL'
                          ? 'text-[#FF4D5A]'
                          : 'text-[#6B6B6B]'
                      }
                    >
                      {s.signal} ({s.confidence})
                    </span>
                  </div>
                </div>
              ))}
            </div>
            {evalResult.evaluation.blockingReasons.length > 0 && (
              <div className="text-[11px] text-[#F59E0B]">
                Blocking Reasons: {evalResult.evaluation.blockingReasons.join(' | ')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
