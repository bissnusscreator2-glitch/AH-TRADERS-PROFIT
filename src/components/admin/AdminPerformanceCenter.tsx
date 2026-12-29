import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  Check,
  CheckCircle2,
  Cpu,
  Download,
  FileJson,
  FileSpreadsheet,
  GitBranch,
  History,
  Layers,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, getSessionToken } from '../../lib/api';

type PerfTab =
  | 'INVENTORY'
  | 'ENTRIES'
  | 'MODELS'
  | 'INDICATORS'
  | 'STRATEGIES'
  | 'HEATMAPS'
  | 'CONFLUENCE'
  | 'OPTIMIZER'
  | 'APPROVALS'
  | 'REPORTS';

interface HeatmapBucket {
  key: string;
  totalSignals: number;
  closedCount: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgRR: number | null;
  netR: number;
  expectancyR: number | null;
}

export default function AdminPerformanceCenter() {
  const [tab, setTab] = useState<PerfTab>('INVENTORY');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Real server data states
  const [inventory, setInventory] = useState<any>(null);
  const [entriesData, setEntriesData] = useState<any>(null);
  const [modelsData, setModelsData] = useState<any>(null);
  const [indicatorsData, setIndicatorsData] = useState<any>(null);
  const [strategiesData, setStrategiesData] = useState<any>(null);
  const [heatmapsData, setHeatmapsData] = useState<any>(null);
  const [proposals, setProposals] = useState<any[]>([]);
  const [versions, setVersions] = useState<any[]>([]);

  // Filters
  const [indSearch, setIndSearch] = useState('');
  const [indCat, setIndCat] = useState('ALL');
  const [entrySymbol, setEntrySymbol] = useState('ALL');
  const [entryDir, setEntryDir] = useState('ALL');
  const [hmSymbol, setHmSymbol] = useState('ALL');
  const [hmTf, setHmTf] = useState('ALL');
  const [hmSession, setHmSession] = useState('ALL');

  // Forms
  const [newStratName, setNewStratName] = useState('');
  const [newStratEntry, setNewStratEntry] = useState('');
  const [newStratExit, setNewStratExit] = useState('');
  const [newStratRR, setNewStratRR] = useState('2.0');
  const [newIndCode, setNewIndCode] = useState('');
  const [newIndName, setNewIndName] = useState('');
  const [newIndFormula, setNewIndFormula] = useState('');
  const [btSymbol, setBtSymbol] = useState('EURUSD');
  const [btTf, setBtTf] = useState('1H');
  const [btResult, setBtResult] = useState<any>(null);
  const [btRunning, setBtRunning] = useState(false);

  // Optimizer
  const [optFocus, setOptFocus] = useState('');
  const [optResult, setOptResult] = useState<any>(null);
  const [optRunning, setOptRunning] = useState(false);

  // Confluence Proposal Form
  const [cfgDraft, setCfgDraft] = useState<Record<string, any> | null>(null);

  const flash = useCallback((kind: 'ok' | 'err', text: string) => setBanner({ kind, text }), []);

  const loadTabData = useCallback(async (target: PerfTab) => {
    setLoading(true);
    try {
      if (target === 'INVENTORY' || target === 'REPORTS') {
        const res = await apiFetch<any>('/api/admin/performance/inventory');
        setInventory(res);
      }
      if (target === 'ENTRIES') {
        const qs = new URLSearchParams();
        if (entrySymbol !== 'ALL') qs.set('symbol', entrySymbol);
        if (entryDir !== 'ALL') qs.set('direction', entryDir);
        const res = await apiFetch<any>(`/api/admin/performance/entries?${qs}`);
        setEntriesData(res);
      }
      if (target === 'MODELS' || target === 'OPTIMIZER') {
        const res = await apiFetch<any>('/api/admin/performance/models');
        setModelsData(res);
      }
      if (target === 'INDICATORS') {
        const qs = new URLSearchParams();
        if (indSearch.trim()) qs.set('q', indSearch.trim());
        if (indCat !== 'ALL') qs.set('category', indCat);
        const res = await apiFetch<any>(`/api/admin/performance/indicators?${qs}`);
        setIndicatorsData(res);
      }
      if (target === 'STRATEGIES' || target === 'CONFLUENCE') {
        const res = await apiFetch<any>('/api/admin/performance/strategies');
        setStrategiesData(res);
        setCfgDraft(res.config || null);
      }
      if (target === 'HEATMAPS') {
        const qs = new URLSearchParams();
        if (hmSymbol !== 'ALL') qs.set('symbol', hmSymbol);
        if (hmTf !== 'ALL') qs.set('timeframe', hmTf);
        if (hmSession !== 'ALL') qs.set('session', hmSession);
        const res = await apiFetch<any>(`/api/admin/performance/heatmaps?${qs}`);
        setHeatmapsData(res);
      }
      if (target === 'APPROVALS') {
        const [pRes, vRes] = await Promise.all([
          apiFetch<{ proposals: any[] }>('/api/admin/performance/proposals'),
          apiFetch<{ versions: any[] }>('/api/admin/performance/versions'),
        ]);
        setProposals(pRes.proposals || []);
        setVersions(vRes.versions || []);
      }
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to load live performance data.');
    } finally {
      setLoading(false);
    }
  }, [entrySymbol, entryDir, indSearch, indCat, hmSymbol, hmTf, hmSession, flash]);

  useEffect(() => {
    void loadTabData(tab);
  }, [tab, loadTabData]);

  const handleToggleIndicator = async (id: string, nextEnabled: boolean) => {
    try {
      await apiFetch(`/api/admin/performance/indicators/${encodeURIComponent(id)}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      flash('ok', `Indicator "${id}" ${nextEnabled ? 'enabled' : 'disabled'} (backup version saved).`);
      void loadTabData('INDICATORS');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Toggle failed.');
    }
  };

  const handleAddIndicator = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/performance/indicators', {
        method: 'POST',
        body: JSON.stringify({
          id: newIndCode.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
          code: newIndCode.toUpperCase(),
          name: newIndName,
          description: newIndFormula || 'Custom registered indicator',
          formulaSummary: newIndFormula || 'Price vs SMA',
          evaluatorType: 'SMA_CROSS_PRICE',
        }),
      });
      setNewIndCode('');
      setNewIndName('');
      setNewIndFormula('');
      flash('ok', 'Custom indicator registered.');
      void loadTabData('INDICATORS');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to add indicator.');
    }
  };

  const handleCreateStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/performance/strategies', {
        method: 'POST',
        body: JSON.stringify({
          name: newStratName,
          version: '1.0.0',
          enabled: false,
          description: 'Custom strategy created in AI Performance Center',
          entryRules: newStratEntry,
          exitRules: newStratExit,
          confirmations: [],
          timeframes: ['15m', '1H', '4H'],
          riskRewardMin: Number(newStratRR) || 2.0,
        }),
      });
      setNewStratName('');
      setNewStratEntry('');
      setNewStratExit('');
      flash('ok', 'Custom strategy saved (disabled by default until reviewed).');
      void loadTabData('STRATEGIES');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create strategy.');
    }
  };

  const handleDeleteStrategy = async (id: string, name: string) => {
    if (!window.confirm(`Delete custom strategy "${name}"? A version backup is saved and historical trade signals are preserved.`)) return;
    try {
      const res = await apiFetch<{ preservedHistoricalSignals: number }>(`/api/admin/performance/strategies/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmed: true }),
      });
      flash('ok', `Deleted "${name}" (preserved ${res.preservedHistoricalSignals} historical signal(s)).`);
      void loadTabData('STRATEGIES');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleRunBacktest = async () => {
    setBtRunning(true);
    setBtResult(null);
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 45 * 24 * 60 * 60 * 1000);
      const res = await apiFetch<{ ok: boolean; result: any }>('/api/admin/performance/strategies/backtest', {
        method: 'POST',
        body: JSON.stringify({
          assetClass: btSymbol.includes('USD') && !btSymbol.includes('BTC') && !btSymbol.includes('XAU') ? 'FOREX' : btSymbol.includes('BTC') ? 'CRYPTO' : 'GOLD',
          symbol: btSymbol,
          timeframe: btTf,
          startDate: start.toISOString().slice(0, 10),
          endDate: end.toISOString().slice(0, 10),
          strategyId: 'AH_AI_INSTITUTIONAL',
          initialCapital: 10000,
          riskPerTradePct: 1,
          spreadPipsOrBps: 1,
          commissionPerLotOrPct: 0,
          slippagePipsOrBps: 0.5,
          partialTpEnabled: false,
          moveSlToBeOnTp1: true,
        }),
        signal: AbortSignal.timeout(90_000),
      });
      setBtResult(res.result);
      flash('ok', `Historical backtest finished for ${btSymbol} (${btTf}). Shown separately from live performance.`);
      void loadTabData('STRATEGIES');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Backtest failed.');
    } finally {
      setBtRunning(false);
    }
  };

  const handleProposeConfluence = async () => {
    if (!cfgDraft) return;
    try {
      await apiFetch('/api/admin/performance/proposals', {
        method: 'POST',
        body: JSON.stringify({
          source: 'MANUAL',
          title: 'Update Strategy Thresholds & Confluence Weights',
          targetType: 'STRATEGY_CONFIG',
          targetId: 'global',
          problem: 'Admin requested updated confluence/threshold parameters.',
          evidence: 'Manual review in AI Performance Analysis Center.',
          expectedBenefit: 'Align decision rules with reviewed market conditions.',
          risk: 'Changes future signal filtering after approval; rollback snapshot saved automatically.',
          proposedPatch: {
            buyThreshold: Number(cfgDraft.buyThreshold),
            sellThreshold: Number(cfgDraft.sellThreshold),
            minConflictGap: Number(cfgDraft.minConflictGap),
            minRiskReward: Number(cfgDraft.minRiskReward),
            maxRiskPct: Number(cfgDraft.maxRiskPct),
            maxSpreadAtrRatio: Number(cfgDraft.maxSpreadAtrRatio),
            requireIctForAllStrategies: Boolean(cfgDraft.requireIctForAllStrategies),
            groupWeights: cfgDraft.groupWeights,
          },
        }),
      });
      flash('ok', 'Change proposal created! Open Approvals & Versions to inspect diff and approve.');
      setTab('APPROVALS');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create proposal.');
    }
  };

  const handleRunOptimizer = async () => {
    setOptRunning(true);
    setOptResult(null);
    try {
      const res = await apiFetch<any>('/api/admin/performance/optimize', {
        method: 'POST',
        body: JSON.stringify({ focus: optFocus }),
        signal: AbortSignal.timeout(65_000),
      });
      setOptResult(res);
      flash('ok', `AI optimization review completed via ${res.providerName}/${res.modelId}.`);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'AI optimization failed.');
    } finally {
      setOptRunning(false);
    }
  };

  const handleCreateProposalFromAi = async (rec: any) => {
    try {
      await apiFetch('/api/admin/performance/proposals', {
        method: 'POST',
        body: JSON.stringify({
          source: 'AI_OPTIMIZER',
          title: rec.title,
          targetType: 'STRATEGY_CONFIG',
          targetId: 'global',
          problem: rec.problem,
          evidence: rec.evidence,
          expectedBenefit: rec.expectedBenefit,
          risk: rec.risk,
          proposedPatch: rec.strategyConfigPatch || {},
        }),
      });
      flash('ok', `Created pending approval proposal "${rec.title}".`);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to save proposal.');
    }
  };

  const handleDecideProposal = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    const note = window.prompt(`${decision === 'APPROVED' ? 'Approval' : 'Rejection'} note:`) || '';
    if (decision === 'APPROVED' && !window.confirm('Approve and apply this change to the live strategy configuration? A rollback backup is saved automatically.')) {
      return;
    }
    try {
      await apiFetch(`/api/admin/performance/proposals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision, note }),
      });
      flash('ok', `Proposal ${decision}.`);
      void loadTabData('APPROVALS');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Decision failed.');
    }
  };

  const handleRollback = async (versionId: string) => {
    if (!window.confirm('Restore this previous configuration version? Current state will be backed up first.')) return;
    try {
      await apiFetch(`/api/admin/performance/versions/${encodeURIComponent(versionId)}/rollback`, { method: 'POST' });
      flash('ok', `Rolled back to version ${versionId}.`);
      void loadTabData('APPROVALS');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Rollback failed.');
    }
  };

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      const token = getSessionToken();
      const resp = await fetch(`/api/admin/performance/export?format=${format}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error(`Export failed (HTTP ${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ah-performance-report.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      flash('ok', `Exported ${format.toUpperCase()} performance report.`);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const heatColor = (b: HeatmapBucket) => {
    if (b.closedCount === 0 || b.winRate === null) return 'bg-[#111111] border-[#262018] text-[#8E8E8E]';
    if (b.winRate >= 60) return 'bg-[#082419] border-[#00D68F]/50 text-[#00D68F]';
    if (b.winRate >= 45) return 'bg-[#211A0A] border-[#F59E0B]/50 text-[#FBBF24]';
    return 'bg-[#240B0E] border-[#FF4D5A]/50 text-[#FF8A92]';
  };

  const renderHeatmapGrid = (title: string, buckets: HeatmapBucket[]) => (
    <div className="p-3 rounded-lg bg-[#090909] border border-[#302719] space-y-2">
      <div className="text-[11px] font-bold text-[#F5D76E] uppercase tracking-wider">{title}</div>
      {buckets.length === 0 ? (
        <div className="text-[10px] text-[#777777]">No recorded signals for this filter (sample n=0).</div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {buckets.map((b) => (
            <div key={b.key} className={`p-2 rounded border text-[10px] space-y-0.5 ${heatColor(b)}`}>
              <div className="font-bold truncate" title={b.key}>{b.key}</div>
              <div>Win Rate: {b.winRate !== null ? `${b.winRate}%` : 'N/A'} (closed n={b.closedCount})</div>
              <div className="opacity-80">Total n={b.totalSignals} · W:{b.wins} / L:{b.losses}</div>
              <div className="opacity-80">Avg RR: {b.avgRR ?? '—'} · Net: {b.netR}R</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="w-full space-y-3 font-mono text-xs text-[#E5E5E5]">
      {/* Header */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base sm:text-lg font-bold text-[#F5D76E] flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-[#D4AF37]" />
            <span>AH AI Performance Analysis Center</span>
          </h2>
          <p className="text-[11px] text-[#A6A6A6] font-sans">
            Real inspection, attribution, heatmaps, versioned configuration &amp; approval-gated optimization across actual AH TRADING engines.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadTabData(tab)}
          className="h-8 px-3 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Live Data</span>
        </button>
      </div>

      {/* Tab Bar */}
      <div className="flex flex-wrap gap-1.5 border-b border-[#302719] pb-2">
        {(
          [
            { id: 'INVENTORY', label: 'Inventory', icon: Layers },
            { id: 'ENTRIES', label: 'Entries', icon: Activity },
            { id: 'MODELS', label: 'Models', icon: Cpu },
            { id: 'INDICATORS', label: 'Indicators', icon: Sliders },
            { id: 'STRATEGIES', label: 'Strategies', icon: GitBranch },
            { id: 'HEATMAPS', label: 'Heatmaps', icon: BarChart3 },
            { id: 'CONFLUENCE', label: 'Confluence', icon: ShieldCheck },
            { id: 'OPTIMIZER', label: 'AI Optimizer', icon: Sparkles },
            { id: 'APPROVALS', label: 'Approvals & Versions', icon: History },
            { id: 'REPORTS', label: 'Reports', icon: Download },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`h-8 px-2.5 rounded border text-[10px] font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                tab === t.id
                  ? 'bg-[#D4AF37] border-[#D4AF37] text-[#050505]'
                  : 'bg-[#0D0D0D] border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] hover:border-[#D4AF37]/50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {banner && (
        <div
          className={`px-3 py-2 rounded border text-[11px] flex items-center justify-between gap-2 ${
            banner.kind === 'ok'
              ? 'bg-[#0B1C16] border-[#00D68F]/40 text-[#00D68F]'
              : 'bg-[#1F0B0D] border-[#FF4D5A]/40 text-[#FF4D5A]'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      {/* TAB 1: INVENTORY */}
      {tab === 'INVENTORY' && inventory && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">AI Providers &amp; Models</div>
              <div className="text-xl font-bold text-[#F5D76E]">{inventory.ai.configuredProviderCount}/{inventory.ai.providerCount}</div>
              <div className="text-[10px] text-[#8E8E8E]">{inventory.ai.totalModels} models · {inventory.ai.openAiErrors} open error(s)</div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">Discovered Indicators</div>
              <div className="text-xl font-bold text-[#F5D76E]">{inventory.indicators.enabledCount}/{inventory.indicators.totalDiscovered}</div>
              <div className="text-[10px] text-[#8E8E8E]">{inventory.indicators.customCount} custom plugin(s)</div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">Strategies Active</div>
              <div className="text-xl font-bold text-[#F5D76E]">{inventory.strategies.builtInEnabledCount}/{inventory.strategies.builtInCount}</div>
              <div className="text-[10px] text-[#8E8E8E]">{inventory.strategies.customCount} custom · {inventory.strategies.confluenceGroupsCount} groups</div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">Recorded Signals / Backtests</div>
              <div className="text-xl font-bold text-[#F5D76E]">{inventory.records.signalCount} / {inventory.records.backtestCount}</div>
              <div className="text-[10px] text-[#8E8E8E]">Journal: {inventory.records.journalCount} · Paper closed: {inventory.records.paperClosedTrades}</div>
            </div>
          </div>

          {inventory.unavailableSources.length > 0 && (
            <div className="p-3 rounded-lg bg-[#1A1308] border border-[#F59E0B]/40 text-[#FBBF24] space-y-1 text-[11px]">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                <span>Unavailable / Empty Data Sources (No Data Fabricated)</span>
              </div>
              {inventory.unavailableSources.map((u: string, i: number) => (
                <div key={i} className="text-[#E5E5E5]">• {u}</div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1.5 text-[10px]">
              <div className="text-[#F5D76E] font-bold uppercase">Market Data &amp; Feeds</div>
              <div>Tracked Instruments: <span className="text-white">{inventory.marketData.instrumentCount}</span></div>
              <div>Timeframes: <span className="text-white">{inventory.marketData.enabledTimeframes.join(', ')}</span></div>
              <div>Exness API: <span className={inventory.marketData.exnessStatus.configured ? 'text-[#00D68F]' : 'text-[#FBBF24]'}>{inventory.marketData.exnessStatus.configured ? 'Configured' : 'Not Configured'}</span></div>
              <div>Live Execution Flag: <span className={inventory.strategies.liveExecutionEnabled ? 'text-[#FF4D5A] font-bold' : 'text-[#00D68F]'}>{inventory.strategies.liveExecutionEnabled ? 'ENABLED' : 'LOCKED OFF (Safe)'}</span></div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1.5 text-[10px]">
              <div className="text-[#F5D76E] font-bold uppercase">Core Indicator Periods</div>
              <div>EMA Periods: <span className="text-white">{inventory.indicators.emaPeriods.join(', ')}</span></div>
              <div>RSI / ADX / ATR: <span className="text-white">{inventory.indicators.corePeriods.rsi} / {inventory.indicators.corePeriods.adx} / {inventory.indicators.corePeriods.atr}</span></div>
              <div>MACD: <span className="text-white">{inventory.indicators.corePeriods.macdFast} / {inventory.indicators.corePeriods.macdSlow} / {inventory.indicators.corePeriods.macdSignal}</span></div>
              <div>Bollinger / Vol SMA: <span className="text-white">{inventory.indicators.corePeriods.bb} (σ={inventory.indicators.corePeriods.bbStdDev}) / {inventory.indicators.corePeriods.volumeSma}</span></div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ENTRIES */}
      {tab === 'ENTRIES' && entriesData && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 items-center">
            <select value={entryDir} onChange={(e) => setEntryDir(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
              <option value="ALL">All Decisions</option>
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
              <option value="WAIT">WAIT</option>
              <option value="NO_TRADE">NO TRADE</option>
            </select>
            <input value={entrySymbol === 'ALL' ? '' : entrySymbol} onChange={(e) => setEntrySymbol(e.target.value.toUpperCase() || 'ALL')} placeholder="Filter symbol..." className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
            <span className="text-[10px] text-[#A6A6A6]">
              Matched: {entriesData.totalMatched} · Wins: {entriesData.summary.wins} · Losses: {entriesData.summary.losses} · Win Rate: {entriesData.summary.winRate !== null ? `${entriesData.summary.winRate}%` : 'N/A'}
            </span>
          </div>
          {entriesData.entries.length === 0 ? (
            <div className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[#A6A6A6]">{entriesData.note}</div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[#302719]">
              <table className="w-full text-[10px]">
                <thead className="bg-[#0D0D0D] text-[#F5D76E]">
                  <tr>
                    <th className="p-2 text-left">Trade</th>
                    <th className="p-2 text-left">Symbol/TF</th>
                    <th className="p-2 text-left">Dir</th>
                    <th className="p-2 text-right">Entry / SL / TP1</th>
                    <th className="p-2 text-right">RR</th>
                    <th className="p-2 text-left">Strategy / AI Model</th>
                    <th className="p-2 text-left">Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {entriesData.entries.map((e: any) => (
                    <tr key={e.id} className="border-t border-[#1F1A12] bg-[#070707] hover:bg-[#11100C]">
                      <td className="p-2">{e.tradeCode}</td>
                      <td className="p-2">{e.symbol} · {e.timeframe}</td>
                      <td className={`p-2 font-bold ${String(e.direction).includes('BUY') ? 'text-[#00D68F]' : String(e.direction).includes('SELL') ? 'text-[#FF4D5A]' : 'text-[#FBBF24]'}`}>{e.direction}</td>
                      <td className="p-2 text-right">{e.entry} / {e.stopLoss} / {e.tp1}</td>
                      <td className="p-2 text-right">{e.riskReward}</td>
                      <td className="p-2">{e.strategy} · {e.aiModel}</td>
                      <td className="p-2">{e.outcome}{e.realizedPnl !== null ? ` ($${e.realizedPnl})` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MODELS */}
      {tab === 'MODELS' && modelsData && (
        <div className="space-y-2.5">
          <div className="p-2 rounded bg-[#0D0D0D] border border-[#302719] text-[10px] text-[#A6A6A6]">{modelsData.note}</div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {modelsData.profiles.map((m: any) => (
              <div key={m.uid} className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1.5 text-[10px]">
                <div className="flex justify-between gap-2">
                  <span className="font-bold text-[#F5D76E] truncate">{m.modelId}</span>
                  <span className={m.healthState === 'AVAILABLE' ? 'text-[#00D68F]' : 'text-[#FBBF24]'}>{m.healthState}</span>
                </div>
                <div className="text-[#A6A6A6]">{m.providerName} ({m.providerType})</div>
                <div className="pt-1 border-t border-[#1E1A12] grid grid-cols-2 gap-1">
                  <div>API Errors: <span className={m.openErrorCount > 0 ? 'text-[#FF4D5A]' : 'text-[#00D68F]'}>{m.openErrorCount} open</span></div>
                  <div>Trades (n): <span className="text-white">{m.tradeAttribution.sampleSize}</span></div>
                  <div>Win Rate: <span className="text-white">{m.tradeAttribution.winRate !== null ? `${m.tradeAttribution.winRate}%` : 'N/A'}</span></div>
                  <div>Expectancy: <span className="text-white">{m.tradeAttribution.expectancyR !== null ? `${m.tradeAttribution.expectancyR}R` : 'N/A'}</span></div>
                </div>
                {m.lastErrorMessage && <div className="text-[9px] text-[#FF8A92] break-words">{m.lastErrorMessage}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: INDICATORS */}
      {tab === 'INDICATORS' && indicatorsData && (
        <div className="space-y-3">
          <form onSubmit={handleAddIndicator} className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] flex flex-wrap gap-2 items-end text-[10px]">
            <div>
              <div className="text-[#A6A6A6] mb-1">Code</div>
              <input required value={newIndCode} onChange={(e) => setNewIndCode(e.target.value)} placeholder="MY_IND" className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] w-28" />
            </div>
            <div className="flex-1 min-w-[140px]">
              <div className="text-[#A6A6A6] mb-1">Indicator Name</div>
              <input required value={newIndName} onChange={(e) => setNewIndName(e.target.value)} placeholder="Custom Momentum Check" className="h-7 w-full px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
            </div>
            <div className="flex-1 min-w-[160px]">
              <div className="text-[#A6A6A6] mb-1">Formula Summary</div>
              <input value={newIndFormula} onChange={(e) => setNewIndFormula(e.target.value)} placeholder="Close > SMA(20)" className="h-7 w-full px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
            </div>
            <button type="submit" className="h-7 px-3 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </form>

          <div className="flex flex-wrap gap-2">
            <input value={indSearch} onChange={(e) => setIndSearch(e.target.value)} placeholder="Search discovered indicators..." className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] flex-1 min-w-[180px]" />
            <select value={indCat} onChange={(e) => setIndCat(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
              <option value="ALL">All Categories ({indicatorsData.totalCount})</option>
              {(indicatorsData.categories || []).map((c: any) => (
                <option key={c.category} value={c.category}>{c.category} ({c.count})</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {indicatorsData.items.slice(0, 60).map((ind: any) => (
              <div key={ind.id} className="p-2.5 rounded bg-[#0D0D0D] border border-[#302719] space-y-1 text-[10px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#F5D76E] truncate">{ind.code} · {ind.name}</span>
                  <button
                    type="button"
                    onClick={() => void handleToggleIndicator(ind.id, !ind.enabled)}
                    className={`px-2 py-0.5 rounded text-[9px] font-bold cursor-pointer ${ind.enabled ? 'bg-[#0B1C16] text-[#00D68F] border border-[#00D68F]/40' : 'bg-[#201A12] text-[#A6A6A6]'}`}
                  >
                    {ind.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="text-[#8E8E8E]">{ind.category} · {ind.isBuiltIn ? 'Built-in' : 'Custom'}</div>
                <div className="text-[#C8C8C8]">Signal mentions: {ind.signalUsage.totalMentions} (BUY:{ind.signalUsage.buyContribution} / SELL:{ind.signalUsage.sellContribution} / Conflicts:{ind.signalUsage.conflictingObservations})</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: STRATEGIES */}
      {tab === 'STRATEGIES' && strategiesData && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <form onSubmit={handleCreateStrategy} className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-2 text-[10px]">
              <div className="text-[#F5D76E] font-bold uppercase">Create Custom Strategy</div>
              <input required value={newStratName} onChange={(e) => setNewStratName(e.target.value)} placeholder="Strategy Name" className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
              <div className="grid grid-cols-2 gap-2">
                <input value={newStratEntry} onChange={(e) => setNewStratEntry(e.target.value)} placeholder="Entry Rules" className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
                <input value={newStratExit} onChange={(e) => setNewStratExit(e.target.value)} placeholder="Exit Rules" className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
              </div>
              <div className="flex gap-2 items-center">
                <input value={newStratRR} onChange={(e) => setNewStratRR(e.target.value)} type="number" step="0.1" className="w-24 h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
                <span className="text-[#A6A6A6]">Min RR</span>
                <button type="submit" className="ml-auto h-7 px-3 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer">Save Strategy</button>
              </div>
            </form>

            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-2 text-[10px]">
              <div className="text-[#F5D76E] font-bold uppercase">Run Historical Backtest (Separate from Live)</div>
              <div className="flex gap-2">
                <select value={btSymbol} onChange={(e) => setBtSymbol(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
                  <option value="EURUSD">EURUSD</option>
                  <option value="GBPUSD">GBPUSD</option>
                  <option value="XAUUSD">XAUUSD</option>
                  <option value="BTCUSDT">BTCUSDT</option>
                </select>
                <select value={btTf} onChange={(e) => setBtTf(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
                  <option value="15m">15m</option>
                  <option value="1H">1H</option>
                  <option value="4H">4H</option>
                </select>
                <button type="button" disabled={btRunning} onClick={() => void handleRunBacktest()} className="h-7 px-3 rounded bg-[#00D68F] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40">
                  <Play className="w-3 h-3" /> {btRunning ? 'Running...' : 'Run Backtest'}
                </button>
              </div>
              {btResult && (
                <div className="p-2 rounded bg-[#050505] border border-[#221D15] text-[#00D68F]">
                  Backtest Result (Historical Simulation Only): Trades={btResult.metrics?.totalTrades ?? '—'} · WinRate={btResult.metrics?.winRatePct ?? '—'}% · Net={btResult.metrics?.netProfitUsd ?? '—'} USD
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {strategiesData.builtInStrategies.map((s: any) => (
              <div key={s.id} className="p-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-[10px] space-y-1">
                <div className="flex justify-between font-bold">
                  <span className="text-[#F5D76E]">{s.name}</span>
                  <span className={s.enabled ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>{s.enabled ? 'ACTIVE' : 'OFF'} (w={s.weight})</span>
                </div>
                <div className="text-[#A6A6A6]">Live n={s.liveStats.totalSignals} · W:{s.liveStats.wins} / L:{s.liveStats.losses} · WR: {s.liveStats.winRate !== null ? `${s.liveStats.winRate}%` : 'N/A'}</div>
                <div className="text-[#8E8E8E]">Avg RR: {s.liveStats.avgRR ?? '—'} · PF: {s.liveStats.profitFactor ?? '—'} · DD: {s.liveStats.maxDrawdownR}R</div>
              </div>
            ))}
            {strategiesData.customStrategies.map((s: any) => (
              <div key={s.id} className="p-2.5 rounded bg-[#0F0D08] border border-[#D4AF37]/40 text-[10px] space-y-1">
                <div className="flex justify-between font-bold">
                  <span className="text-[#F5D76E]">{s.name} (Custom v{s.version})</span>
                  <button type="button" onClick={() => void handleDeleteStrategy(s.id, s.name)} className="text-[#FF4D5A] cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                </div>
                <div className="text-[#CCCCCC]">{s.entryRules || 'No entry rules noted'}</div>
                <div className="text-[#A6A6A6]">Live n={s.liveStats.totalSignals} · Min RR: {s.riskRewardMin}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 6: HEATMAPS */}
      {tab === 'HEATMAPS' && heatmapsData && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 items-center text-[10px]">
            <select value={hmSymbol} onChange={(e) => setHmSymbol(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
              <option value="ALL">All Symbols</option>
              {(heatmapsData.availableFilters.symbols || []).map((s: string) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select value={hmTf} onChange={(e) => setHmTf(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
              <option value="ALL">All Timeframes</option>
              {(heatmapsData.availableFilters.timeframes || []).map((t: string) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select value={hmSession} onChange={(e) => setHmSession(e.target.value)} className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
              <option value="ALL">All Sessions</option>
              {(heatmapsData.availableFilters.sessions || []).map((s: string) => <option key={s} value={s}>{s}</option>)}
            </select>
            <span className="text-[#F5D76E]">Total Sample Size: n={heatmapsData.totalSampleSize}</span>
          </div>
          {renderHeatmapGrid('Strategy Performance', heatmapsData.dimensions.byStrategy)}
          {renderHeatmapGrid('AI Model Performance', heatmapsData.dimensions.byModel)}
          {renderHeatmapGrid('Symbol Performance', heatmapsData.dimensions.bySymbol)}
          {renderHeatmapGrid('Timeframe Performance', heatmapsData.dimensions.byTimeframe)}
          {renderHeatmapGrid('Market Session Performance', heatmapsData.dimensions.bySession)}
          {renderHeatmapGrid('BUY vs SELL vs WAIT', heatmapsData.dimensions.byDirection)}
          {renderHeatmapGrid('Confluence / Confidence Buckets', heatmapsData.dimensions.byConfluence)}
          {renderHeatmapGrid('Risk/Reward Distribution', heatmapsData.dimensions.byRR)}
          {renderHeatmapGrid('Outcome Distribution', heatmapsData.dimensions.byOutcome)}
        </div>
      )}

      {/* TAB 7: CONFLUENCE */}
      {tab === 'CONFLUENCE' && cfgDraft && (
        <div className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3 text-[11px]">
          <div className="text-[#F5D76E] font-bold uppercase">Confluence Weights &amp; Decision Thresholds (Approval Required)</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {([
              ['buyThreshold', 'BUY Threshold'],
              ['sellThreshold', 'SELL Threshold'],
              ['minConflictGap', 'Min Conflict Gap'],
              ['minRiskReward', 'Min RR'],
              ['maxRiskPct', 'Max Risk %'],
              ['maxSpreadAtrRatio', 'Max Spread/ATR'],
            ] as const).map(([key, label]) => (
              <div key={key}>
                <div className="text-[10px] text-[#A6A6A6] mb-1">{label}</div>
                <input
                  type="number"
                  step="0.1"
                  value={cfgDraft[key]}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, [key]: e.target.value })}
                  className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {Object.entries(cfgDraft.groupWeights || {}).map(([g, w]) => (
              <div key={g} className="p-2 rounded bg-[#050505] border border-[#221D15] flex items-center justify-between gap-2 text-[10px]">
                <span className="truncate">{g}</span>
                <input
                  type="number"
                  value={String(w)}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, groupWeights: { ...cfgDraft.groupWeights, [g]: Number(e.target.value) } })}
                  className="w-14 h-6 px-1 rounded bg-[#0D0D0D] border border-[#302719] text-right"
                />
              </div>
            ))}
          </div>
          <button type="button" onClick={() => void handleProposeConfluence()} className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold cursor-pointer">
            Submit Change Proposal (No Silent Live Edit)
          </button>
        </div>
      )}

      {/* TAB 8: AI OPTIMIZER */}
      {tab === 'OPTIMIZER' && (
        <div className="space-y-3">
          <div className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-2.5">
            <div className="text-[#F5D76E] font-bold flex items-center gap-1.5">
              <Bot className="w-4 h-4" />
              <span>Evidence-Based AI Optimization (Uses Configured Providers)</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <input value={optFocus} onChange={(e) => setOptFocus(e.target.value)} placeholder="Optional focus (e.g. confluence weights, spread protection, AI reliability)..." className="flex-1 min-w-[220px] h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
              <button type="button" disabled={optRunning} onClick={() => void handleRunOptimizer()} className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold cursor-pointer disabled:opacity-40">
                {optRunning ? 'Analyzing Real Data...' : 'Run AI Optimization Review'}
              </button>
            </div>
          </div>

          {optResult && (
            <div className="space-y-2.5">
              {optResult.sampleSizeWarning && (
                <div className="p-2.5 rounded bg-[#1A1308] border border-[#F59E0B]/40 text-[#FBBF24] text-[10px]">{optResult.sampleSizeWarning}</div>
              )}
              <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1 text-[11px]">
                <div className="text-[#F5D76E] font-bold">Model: {optResult.providerName} / {optResult.modelId}</div>
                <div className="whitespace-pre-wrap leading-relaxed">{optResult.summary}</div>
              </div>
              {(optResult.recommendations || []).map((rec: any, idx: number) => (
                <div key={idx} className="p-3 rounded-lg bg-[#0B0B0B] border border-[#302719] space-y-1 text-[10px]">
                  <div className="font-bold text-[#F5D76E]">{rec.title}</div>
                  <div><span className="text-[#A6A6A6]">Problem:</span> {rec.problem}</div>
                  <div><span className="text-[#A6A6A6]">Evidence:</span> {rec.evidence}</div>
                  <div><span className="text-[#A6A6A6]">Proposal:</span> {rec.proposedImprovement}</div>
                  <div><span className="text-[#FBBF24]">Risk:</span> {rec.risk}</div>
                  {rec.strategyConfigPatch && (
                    <button type="button" onClick={() => void handleCreateProposalFromAi(rec)} className="mt-1 px-2.5 py-1 rounded bg-[#00D68F] text-[#050505] font-bold cursor-pointer">
                      Create Approval Proposal
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 9: APPROVALS & VERSIONS */}
      {tab === 'APPROVALS' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-2">
            <div className="text-[#F5D76E] font-bold uppercase">Pending &amp; Recent Change Proposals ({proposals.length})</div>
            {proposals.length === 0 ? (
              <div className="text-[10px] text-[#8E8E8E]">No change proposals queued yet.</div>
            ) : (
              proposals.map((p) => (
                <div key={p.id} className="p-2.5 rounded bg-[#050505] border border-[#221D15] space-y-1.5 text-[10px]">
                  <div className="flex justify-between gap-2 font-bold">
                    <span className="text-[#F5D76E]">{p.title}</span>
                    <span className={p.status === 'APPROVED' ? 'text-[#00D68F]' : p.status === 'REJECTED' ? 'text-[#FF4D5A]' : 'text-[#FBBF24]'}>{p.status}</span>
                  </div>
                  <div className="text-[#A6A6A6]">{p.source} · {p.createdBy} · {new Date(p.createdAt).toLocaleString()}</div>
                  <div>{p.problem}</div>
                  <pre className="p-1.5 rounded bg-[#0A0A0A] text-[9px] overflow-x-auto text-[#8ECAE6]">{JSON.stringify(p.proposedPatch, null, 2)}</pre>
                  {p.status === 'PENDING' && (
                    <div className="flex gap-1.5 pt-1">
                      <button type="button" onClick={() => void handleDecideProposal(p.id, 'APPROVED')} className="px-2.5 py-1 rounded bg-[#00D68F] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer">
                        <Check className="w-3 h-3" /> Approve
                      </button>
                      <button type="button" onClick={() => void handleDecideProposal(p.id, 'REJECTED')} className="px-2.5 py-1 rounded bg-[#FF4D5A]/20 text-[#FF4D5A] border border-[#FF4D5A]/40 font-bold cursor-pointer">
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-2">
            <div className="text-[#F5D76E] font-bold uppercase">Version History &amp; Rollback ({versions.length})</div>
            {versions.length === 0 ? (
              <div className="text-[10px] text-[#8E8E8E]">Backups are recorded automatically before every approved change or deletion.</div>
            ) : (
              versions.map((v) => (
                <div key={v.id} className="p-2 rounded bg-[#050505] border border-[#221D15] flex items-center justify-between gap-2 text-[10px]">
                  <div className="min-w-0">
                    <div className="text-[#F5D76E] font-bold truncate">{v.label}</div>
                    <div className="text-[#8E8E8E]">{v.reason} · {v.createdBy} · {new Date(v.createdAt).toLocaleString()}</div>
                  </div>
                  <button type="button" onClick={() => void handleRollback(v.id)} className="px-2 py-1 rounded border border-[#D4AF37]/50 text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0">
                    <RotateCcw className="w-3 h-3" /> Restore
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 10: REPORTS */}
      {tab === 'REPORTS' && (
        <div className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3">
          <div className="text-[#F5D76E] font-bold uppercase flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            <span>Export Real Performance Reports</span>
          </div>
          <p className="text-[11px] text-[#A6A6A6]">Exports contain only actual persisted signals, model health, strategy stats, and real heatmap buckets.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void handleExport('json')} className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center gap-2 cursor-pointer">
              <FileJson className="w-4 h-4" /> Export JSON Report
            </button>
            <button type="button" onClick={() => void handleExport('csv')} className="h-9 px-4 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] font-bold inline-flex items-center gap-2 cursor-pointer">
              <FileSpreadsheet className="w-4 h-4" /> Export Entries CSV
            </button>
            <button type="button" onClick={() => window.print()} className="h-9 px-4 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] font-bold inline-flex items-center gap-2 cursor-pointer">
              <Printer className="w-4 h-4" /> Print / Save PDF
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
