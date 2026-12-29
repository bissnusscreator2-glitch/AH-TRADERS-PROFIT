import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Download,
  History,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import AdminStrategyEngineControl from './AdminStrategyEngineControl';

interface AiRule {
  id: string;
  section: string;
  name: string;
  description: string;
  enabled: boolean;
  direction: 'BUY' | 'SELL' | 'BOTH' | 'INVALIDATION';
  weight: number;
  priority: number;
  logicOperator: 'AND' | 'OR';
  conditions: Array<{ id: string; metric: string; operator: string; value: number | string }>;
}

interface ChartObj {
  id: string;
  symbol: string;
  timeframe: string;
  type: string;
  label: string;
  priceLow: number;
  priceHigh: number;
  role: string;
  source: string;
}

interface SmcCfg {
  enabled: boolean;
  bosWeight: number;
  chochWeight: number;
  mssWeight: number;
  orderBlockEnabled: boolean;
  breakerBlockEnabled: boolean;
  mitigationBlockEnabled: boolean;
  fvgEnabled: boolean;
  ifvgEnabled: boolean;
  liquiditySweepEnabled: boolean;
  eqhEqlEnabled: boolean;
  idmEnabled: boolean;
  oteEnabled: boolean;
  premiumDiscountEnabled: boolean;
  supplyDemandEnabled: boolean;
  swingLookback: number;
}

interface BrainResp {
  state: {
    version: number;
    updatedAt: string;
    waitOnConflictGap: number;
    requireChartDataFresh: boolean;
    rules: AiRule[];
    smc: SmcCfg;
    chartObjects: ChartObj[];
    versions: Array<{ version: number; label: string; savedAt: string; savedBy: string }>;
    decisionHistory: Array<{
      id: string;
      at: string;
      symbol: string;
      timeframe: string;
      decision: string;
      buyScore: number;
      sellScore: number;
      outcome?: string;
      evidence: string[];
      rejectedRules: string[];
      missingData: string[];
      chartObjectReactions: string[];
      smcFindings: string[];
    }>;
  };
  performance: {
    totalEvaluations: number;
    resolvedCount: number;
    wins: number;
    losses: number;
    winRatePct: number | null;
    profitFactor: number | null;
    expectancyR: number | null;
    maxDrawdownR: number | null;
    note: string;
  };
  marketIntelligence: {
    activeSession: string;
    economicCalendar: { available: boolean; count: number; updatedAt?: string };
    orderBookDepth: { available: boolean; note: string };
    openInterestFunding: { available: boolean; note: string };
    cvdTickOrderFlow: { available: boolean; note: string };
  };
}

type BrainTab = 'RULES' | 'STRATEGIES' | 'SMC' | 'OBJECTS' | 'INTEL' | 'EVALUATOR' | 'VERSIONS' | 'PERFORMANCE';

const METRICS = [
  'PRICE_VS_EMA',
  'RSI',
  'VOLUME_RATIO',
  'CHART_OBJECT_TOUCH',
  'CHART_OBJECT_BREAKOUT',
  'STRUCTURE_BOS',
  'SMC_OB_ZONE',
  'SMC_FVG_ZONE',
  'MULTI_STRATEGY_BIAS',
];

export default function AdminAiBrainControl() {
  const [data, setData] = useState<BrainResp | null>(null);
  const [tab, setTab] = useState<BrainTab>('RULES');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  // Rule creator
  const [ruleSection, setRuleSection] = useState('Custom Analysis');
  const [ruleName, setRuleName] = useState('');
  const [ruleDir, setRuleDir] = useState<AiRule['direction']>('BOTH');
  const [ruleWeight, setRuleWeight] = useState('12');
  const [ruleLogic, setRuleLogic] = useState<'AND' | 'OR'>('AND');
  const [ruleMetric, setRuleMetric] = useState('RSI');
  const [ruleValue, setRuleValue] = useState('55');

  // Chart object creator
  const [objSymbol, setObjSymbol] = useState('BTCUSDT');
  const [objTf, setObjTf] = useState('15m');
  const [objType, setObjType] = useState('SUPPLY_DEMAND');
  const [objRole, setObjRole] = useState('DEMAND');
  const [objLabel, setObjLabel] = useState('');
  const [objLow, setObjLow] = useState('');
  const [objHigh, setObjHigh] = useState('');

  // Evaluator
  const [evalSymbol, setEvalSymbol] = useState('BTCUSDT');
  const [evalTf, setEvalTf] = useState('15m');
  const [lastEval, setLastEval] = useState<any>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<BrainResp>('/api/admin/ai-brain');
      setData(res);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : 'Unable to load AI Brain.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const onSync = () => void load();
    window.addEventListener('ah:admin-state-updated', onSync);
    return () => window.removeEventListener('ah:admin-state-updated', onSync);
  }, [load]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim()) return;
    try {
      await apiFetch('/api/admin/ai-brain/rules', {
        method: 'POST',
        body: JSON.stringify({
          section: ruleSection.trim() || 'Custom Rules',
          name: ruleName.trim(),
          direction: ruleDir,
          weight: Number(ruleWeight) || 10,
          logicOperator: ruleLogic,
          enabled: true,
          conditions: [{ id: `c_${Date.now()}`, metric: ruleMetric, operator: '>', value: Number(ruleValue) || 0 }],
        }),
      });
      setRuleName('');
      setNotice({ ok: true, text: 'AI Brain rule saved and versioned.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Save failed.' });
    }
  };

  const toggleRule = async (r: AiRule) => {
    await apiFetch('/api/admin/ai-brain/rules', {
      method: 'POST',
      body: JSON.stringify({ ...r, enabled: !r.enabled }),
    });
    await load();
  };

  const handleSaveSmc = async (patch: Partial<SmcCfg>, conflictGap?: number) => {
    if (!data) return;
    await apiFetch('/api/admin/ai-brain/smc', {
      method: 'PATCH',
      body: JSON.stringify({
        smc: { ...data.state.smc, ...patch },
        ...(typeof conflictGap === 'number' ? { waitOnConflictGap: conflictGap } : {}),
      }),
    });
    setNotice({ ok: true, text: 'SMC / ICT controls updated.' });
    await load();
  };

  const handleAddObject = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/chart/objects', {
        method: 'POST',
        body: JSON.stringify({
          symbol: objSymbol,
          timeframe: objTf,
          type: objType,
          role: objRole,
          label: objLabel || `${objRole} Zone`,
          priceLow: Number(objLow),
          priceHigh: Number(objHigh),
        }),
      });
      setObjLabel('');
      setObjLow('');
      setObjHigh('');
      setNotice({ ok: true, text: 'Shared chart object registered for AI Brain intelligence.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to register object.' });
    }
  };

  const handleEvaluate = async () => {
    setNotice(null);
    try {
      const res = await apiFetch<any>('/api/admin/ai-brain/evaluate', {
        method: 'POST',
        body: JSON.stringify({ symbol: evalSymbol, timeframe: evalTf }),
      });
      setLastEval(res);
      setNotice({ ok: true, text: `AI Brain evaluated ${evalSymbol} (${evalTf}) → ${res.decision?.decision}` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Evaluation failed.' });
    }
  };

  const handleExport = async () => {
    const exp = await apiFetch<any>('/api/admin/ai-brain/export');
    const blob = new Blob([JSON.stringify(exp, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ah-ai-brain-v${exp.version || 1}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text());
      await apiFetch('/api/admin/ai-brain/import', { method: 'POST', body: JSON.stringify(parsed) });
      setNotice({ ok: true, text: 'AI Brain config imported & versioned.' });
      await load();
    } catch {
      setNotice({ ok: false, text: 'Invalid JSON import file.' });
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E] flex items-center gap-2">
            <Brain className="w-5 h-5 text-[#D4AF37]" />
            <span>AI BRAIN — Intelligence &amp; Strategy Control Center</span>
          </h2>
          <p className="text-xs text-[#A6A6A6]">
            Version v{data?.state.version ?? 1} · Editable rules, SMC/ICT switches, shared chart-object intelligence, honest market-data status &amp; zero fake signals.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void handleExport()} className="h-8 px-3 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer">
            <Download className="w-3.5 h-3.5" /> Export
          </button>
          <label className="h-8 px-3 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer">
            <Upload className="w-3.5 h-3.5" /> Import
            <input
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportFile(f);
              }}
            />
          </label>
          <button type="button" onClick={() => void load()} className="h-8 px-3 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className={`p-2.5 rounded border text-xs font-mono ${notice.ok ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]' : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'}`}>
          {notice.text}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['RULES', 'Rules & Sections'],
            ['STRATEGIES', 'Strategies & EMAs'],
            ['SMC', 'SMC / ICT Control'],
            ['OBJECTS', 'Chart Objects'],
            ['INTEL', 'Market Intel'],
            ['EVALUATOR', 'Decision Evaluator'],
            ['VERSIONS', 'Versions'],
            ['PERFORMANCE', 'Performance'],
          ] as Array<[BrainTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`h-8 px-3 rounded text-xs font-mono border cursor-pointer ${
              tab === id ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold' : 'bg-[#0D0D0D] border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'STRATEGIES' && <AdminStrategyEngineControl />}

      {data && tab === 'RULES' && (
        <div className="space-y-4">
          <form onSubmit={handleAddRule} className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3 text-xs">
            <div className="font-mono font-bold text-[#F5D76E] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> Add Custom Analysis Rule (AND/OR Visual Builder)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input value={ruleSection} onChange={(e) => setRuleSection(e.target.value)} placeholder="Section" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
              <input value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="Rule Name" required className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
              <select value={ruleDir} onChange={(e) => setRuleDir(e.target.value as AiRule['direction'])} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5D76E]">
                <option value="BOTH">BOTH</option>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
                <option value="INVALIDATION">INVALIDATION</option>
              </select>
              <input type="number" min="0" max="50" value={ruleWeight} onChange={(e) => setRuleWeight(e.target.value)} placeholder="Weight" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <select value={ruleLogic} onChange={(e) => setRuleLogic(e.target.value as 'AND' | 'OR')} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]">
                <option value="AND">Logic: AND</option>
                <option value="OR">Logic: OR</option>
              </select>
              <select value={ruleMetric} onChange={(e) => setRuleMetric(e.target.value)} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]">
                {METRICS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
              <input value={ruleValue} onChange={(e) => setRuleValue(e.target.value)} placeholder="Threshold / EMA Period" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
              <button type="submit" className="h-9 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center justify-center gap-1 cursor-pointer">
                <Save className="w-3.5 h-3.5" /> Save Rule
              </button>
            </div>
          </form>

          <div className="space-y-2">
            {data.state.rules.map((r) => (
              <div key={r.id} className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-bold text-[#F5F5F5]">
                    {r.name} <span className="font-mono text-[10px] text-[#D4AF37]">[{r.section} · {r.direction} · Wt {r.weight} · {r.logicOperator}]</span>
                  </div>
                  <div className="text-[11px] text-[#A6A6A6] font-mono">
                    {r.conditions.map((c) => `${c.metric} ${c.operator} ${c.value}`).join(` ${r.logicOperator} `)}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={() => void toggleRule(r)} className={`h-7 px-2.5 rounded text-[10px] font-mono border cursor-pointer ${r.enabled ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]' : 'border-[#302719] text-[#A6A6A6]'}`}>
                    {r.enabled ? 'ENABLED' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/admin/ai-brain/rules/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
                      await load();
                    }}
                    className="p-1.5 rounded border border-[#FF4D5A]/40 text-[#FF4D5A] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data && tab === 'SMC' && (
        <div className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 font-bold text-[#F5D76E] cursor-pointer">
              <input type="checkbox" checked={data.state.smc.enabled} onChange={(e) => void handleSaveSmc({ enabled: e.target.checked })} className="accent-[#D4AF37]" />
              <span>Enable SMC / ICT Engine inside AI Brain</span>
            </label>
            <div className="flex items-center gap-2 font-mono">
              <span className="text-[#A6A6A6]">Conflict WAIT Gap:</span>
              <input
                type="number"
                min="0"
                max="40"
                defaultValue={data.state.waitOnConflictGap}
                onBlur={(e) => void handleSaveSmc({}, Number(e.target.value))}
                className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
            {(
              [
                ['orderBlockEnabled', 'Order Blocks'],
                ['breakerBlockEnabled', 'Breaker Blocks'],
                ['mitigationBlockEnabled', 'Mitigation Blocks'],
                ['fvgEnabled', 'FVG'],
                ['ifvgEnabled', 'IFVG'],
                ['liquiditySweepEnabled', 'Liquidity Sweeps'],
                ['eqhEqlEnabled', 'EQH / EQL'],
                ['idmEnabled', 'Inducement (IDM)'],
                ['oteEnabled', 'OTE Zone'],
                ['premiumDiscountEnabled', 'Premium / Discount'],
                ['supplyDemandEnabled', 'Supply & Demand'],
              ] as Array<[keyof SmcCfg, string]>
            ).map(([k, label]) => (
              <label key={k} className="p-2.5 rounded bg-[#050505] border border-[#302719] flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={Boolean(data.state.smc[k])} onChange={(e) => void handleSaveSmc({ [k]: e.target.checked } as Partial<SmcCfg>)} className="accent-[#D4AF37]" />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {data && tab === 'OBJECTS' && (
        <div className="space-y-3">
          <form onSubmit={handleAddObject} className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <input value={objSymbol} onChange={(e) => setObjSymbol(e.target.value.toUpperCase())} placeholder="Symbol" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
            <input value={objTf} onChange={(e) => setObjTf(e.target.value)} placeholder="TF (e.g. 15m)" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
            <select value={objType} onChange={(e) => setObjType(e.target.value)} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]">
              {['RECTANGLE', 'SUPPLY_DEMAND', 'SUPPORT_RESISTANCE', 'TRENDLINE', 'CHANNEL', 'FIBONACCI', 'LABEL'].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <select value={objRole} onChange={(e) => setObjRole(e.target.value)} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5D76E]">
              {['SUPPORT', 'RESISTANCE', 'SUPPLY', 'DEMAND', 'LIQUIDITY', 'NEUTRAL'].map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            <input value={objLabel} onChange={(e) => setObjLabel(e.target.value)} placeholder="Zone Label" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
            <input type="number" step="any" required value={objLow} onChange={(e) => setObjLow(e.target.value)} placeholder="Low Price" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
            <input type="number" step="any" required value={objHigh} onChange={(e) => setObjHigh(e.target.value)} placeholder="High Price" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
            <button type="submit" className="h-9 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer inline-flex items-center justify-center gap-1">
              <Layers className="w-3.5 h-3.5" /> Register Zone
            </button>
          </form>
          <div className="space-y-1.5">
            {data.state.chartObjects.map((o) => (
              <div key={o.id} className="p-2.5 rounded bg-[#0D0D0D] border border-[#302719] flex items-center justify-between gap-2 text-xs font-mono">
                <span>
                  <strong className="text-[#F5D76E]">{o.symbol}</strong> ({o.timeframe}) · {o.type} · {o.role} · "{o.label}" [{o.priceLow} – {o.priceHigh}] ({o.source})
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch(`/api/chart/objects/${encodeURIComponent(o.id)}`, { method: 'DELETE' });
                    await load();
                  }}
                  className="text-[#FF4D5A] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {data && tab === 'INTEL' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
          <div className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[#F5D76E] font-bold">Active Market Session</div>
            <div className="text-[#00D68F] mt-1">{data.marketIntelligence.activeSession}</div>
          </div>
          <div className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[#F5D76E] font-bold">Economic Calendar / News</div>
            <div className={`mt-1 ${data.marketIntelligence.economicCalendar.available ? 'text-[#00D68F]' : 'text-[#F59E0B]'}`}>
              {data.marketIntelligence.economicCalendar.available
                ? `LIVE · ${data.marketIntelligence.economicCalendar.count} events`
                : 'UNAVAILABLE'}
            </div>
          </div>
          <div className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[#F5D76E] font-bold">Order Book / Liquidity Heatmaps</div>
            <div className="text-[#A6A6A6] mt-1">{data.marketIntelligence.orderBookDepth.note}</div>
          </div>
          <div className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[#F5D76E] font-bold">OI / Funding &amp; Tick CVD</div>
            <div className="text-[#A6A6A6] mt-1">{data.marketIntelligence.openInterestFunding.note} · {data.marketIntelligence.cvdTickOrderFlow.note}</div>
          </div>
        </div>
      )}

      {tab === 'EVALUATOR' && (
        <div className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <input value={evalSymbol} onChange={(e) => setEvalSymbol(e.target.value.toUpperCase())} className="w-28 h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
            <select value={evalTf} onChange={(e) => setEvalTf(e.target.value)} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]">
              {['1m', '5m', '15m', '30m', '1H', '4H', '1D'].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <button type="button" onClick={() => void handleEvaluate()} className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer">
              <Play className="w-3.5 h-3.5" /> Run AI Brain Evaluation
            </button>
          </div>
          {lastEval?.decision && (
            <div className="p-3 rounded bg-[#050505] border border-[#302719] font-mono space-y-1.5">
              <div className="font-bold text-[#F5D76E]">
                DECISION: {lastEval.decision.decision} · BUY {lastEval.decision.buyScore} / SELL {lastEval.decision.sellScore} · {lastEval.decision.kind}
              </div>
              <div className="text-[#00D68F]">Evidence: {lastEval.decision.evidence.join(' | ') || 'None'}</div>
              <div className="text-[#F59E0B]">Rejected / Wait Reasons: {lastEval.decision.rejectedRules.join(' | ') || 'None'}</div>
              <div className="text-[#A6A6A6]">Chart Reactions: {lastEval.decision.chartObjectReactions.join(' | ') || 'None'}</div>
              <div className="text-[#A6A6A6]">SMC Findings: {lastEval.decision.smcFindings.join(' | ') || 'None'}</div>
              <div className="text-[#A6A6A6]">Missing Data: {lastEval.decision.missingData.join(' | ') || 'None'}</div>
            </div>
          )}
        </div>
      )}

      {data && tab === 'VERSIONS' && (
        <div className="space-y-2 text-xs font-mono">
          {data.state.versions.map((v) => (
            <div key={v.version} className="p-3 rounded bg-[#0D0D0D] border border-[#302719] flex items-center justify-between gap-2">
              <div>
                <div className="text-[#F5D76E] font-bold flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" /> v{v.version} — {v.label}
                </div>
                <div className="text-[10px] text-[#A6A6A6]">{new Date(v.savedAt).toLocaleString()} · {v.savedBy}</div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await apiFetch(`/api/admin/ai-brain/rollback/${v.version}`, { method: 'POST' });
                  setNotice({ ok: true, text: `Rolled back to v${v.version}.` });
                  await load();
                }}
                className="h-7 px-2.5 rounded border border-[#D4AF37]/50 text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> Rollback
              </button>
            </div>
          ))}
        </div>
      )}

      {data && tab === 'PERFORMANCE' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
            <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">WIN RATE</div>
              <div className="text-lg font-bold text-[#00D68F]">{data.performance.winRatePct !== null ? `${data.performance.winRatePct}%` : 'N/A'}</div>
            </div>
            <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">PROFIT FACTOR</div>
              <div className="text-lg font-bold text-[#F5D76E]">{data.performance.profitFactor !== null ? data.performance.profitFactor : 'N/A'}</div>
            </div>
            <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">EXPECTANCY (R)</div>
              <div className="text-lg font-bold text-[#F5F5F5]">{data.performance.expectancyR !== null ? data.performance.expectancyR : 'N/A'}</div>
            </div>
            <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
              <div className="text-[10px] text-[#A6A6A6]">MAX DRAWDOWN (R)</div>
              <div className="text-lg font-bold text-[#FF4D5A]">{data.performance.maxDrawdownR !== null ? data.performance.maxDrawdownR : 'N/A'}</div>
            </div>
          </div>
          <div className="text-[11px] font-mono text-[#A6A6A6] flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#00D68F]" /> {data.performance.note}
          </div>
          <div className="space-y-1.5 max-h-64 overflow-y-auto text-[11px] font-mono">
            {data.state.decisionHistory.slice(0, 25).map((d) => (
              <div key={d.id} className="p-2.5 rounded bg-[#0D0D0D] border border-[#302719] flex flex-wrap items-center justify-between gap-2">
                <span>
                  {d.id} · {d.symbol} {d.timeframe} · <strong>{d.decision}</strong> ({d.buyScore}/{d.sellScore}) · Outcome: {d.outcome || 'PENDING'}
                </span>
                {(!d.outcome || d.outcome === 'PENDING') && d.decision !== 'WAIT' && (
                  <div className="flex gap-1">
                    {(['WIN', 'LOSS', 'BREAKEVEN'] as const).map((o) => (
                      <button
                        key={o}
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/admin/ai-brain/decisions/${encodeURIComponent(d.id)}/outcome`, {
                            method: 'POST',
                            body: JSON.stringify({ outcome: o }),
                          });
                          await load();
                        }}
                        className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] text-[10px] cursor-pointer hover:border-[#D4AF37]"
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
