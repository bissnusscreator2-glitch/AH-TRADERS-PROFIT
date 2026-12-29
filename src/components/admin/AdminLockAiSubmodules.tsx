import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  Download,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Trash2,
  TrendingUp,
  Unlock,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AiTradeSetup,
  ChartAiSettings,
  EconomicCalendarSettings,
  LockedChartValue,
  ManagedEconomicEvent,
  SentimentAnalysisSettings,
} from '../../types/lockAiConfig';

const ALL_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1H', '4H', '1D', '1W'];

// ---------------------------------------------------------------------------
// 1. CHART AI SETTINGS + CUSTOM LOCK SYSTEM
// ---------------------------------------------------------------------------
export function ChartAiSettingsPanel() {
  const [settings, setSettings] = useState<ChartAiSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Custom lock form
  const [lockCategory, setLockCategory] = useState<LockedChartValue['category']>('EMA_PERIOD');
  const [lockLabel, setLockLabel] = useState('');
  const [lockKey, setLockKey] = useState('');
  const [lockValue, setLockValue] = useState('');
  const [lockSymbol, setLockSymbol] = useState('');

  // Custom indicator form
  const [indName, setIndName] = useState('');
  const [indLogic, setIndLogic] = useState('');
  const [indInstructions, setIndInstructions] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ chartAi: ChartAiSettings }>('/api/admin/lock-ai/all');
      setSettings(res.chartAi);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load Chart AI settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{ chartAi: ChartAiSettings }>('/api/admin/lock-ai/chart-ai', {
        method: 'PATCH',
        body: JSON.stringify(settings),
      });
      setSettings(res.chartAi);
      setNotice('Chart AI settings saved and live in AI Analysis pipeline.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      const res = await apiFetch<{ chartAi: ChartAiSettings }>('/api/admin/lock-ai/chart-ai/reset', {
        method: 'POST',
      });
      setSettings(res.chartAi);
      setNotice('Reset to defaults (locked values preserved).');
    } finally {
      setSaving(false);
    }
  };

  const handleAddLock = async () => {
    if (!lockLabel.trim() || !lockKey.trim()) return;
    try {
      const res = await apiFetch<{ chartAi: ChartAiSettings }>('/api/admin/lock-ai/chart-ai/locks', {
        method: 'POST',
        body: JSON.stringify({
          category: lockCategory,
          label: lockLabel.trim(),
          key: lockKey.trim(),
          value: lockValue.trim(),
          symbol: lockSymbol.trim() || undefined,
          locked: true,
        }),
      });
      setSettings(res.chartAi);
      setLockLabel('');
      setLockKey('');
      setLockValue('');
      setLockSymbol('');
      setNotice('Locked value protected from automatic overwrites.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to add lock.');
    }
  };

  const handleToggleLock = async (lv: LockedChartValue) => {
    const res = await apiFetch<{ chartAi: ChartAiSettings }>('/api/admin/lock-ai/chart-ai/locks', {
      method: 'POST',
      body: JSON.stringify({ ...lv, locked: !lv.locked }),
    });
    setSettings(res.chartAi);
  };

  const handleDeleteLock = async (id: string) => {
    const res = await apiFetch<{ chartAi: ChartAiSettings }>(
      `/api/admin/lock-ai/chart-ai/locks/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    setSettings(res.chartAi);
  };

  const handleAddIndicator = async () => {
    if (!indName.trim()) return;
    const res = await apiFetch<{ chartAi: ChartAiSettings }>('/api/admin/lock-ai/chart-ai/indicators', {
      method: 'POST',
      body: JSON.stringify({
        name: indName.trim(),
        description: indLogic.trim(),
        logicSummary: indLogic.trim(),
        aiInstructions: indInstructions.trim() || indLogic.trim(),
        enabled: true,
      }),
    });
    setSettings(res.chartAi);
    setIndName('');
    setIndLogic('');
    setIndInstructions('');
    setNotice('Custom indicator registered for AI analysis.');
  };

  const handleDeleteIndicator = async (id: string) => {
    const res = await apiFetch<{ chartAi: ChartAiSettings }>(
      `/api/admin/lock-ai/chart-ai/indicators/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    setSettings(res.chartAi);
  };

  if (loading || !settings) {
    return <div className="p-6 text-xs font-mono text-[#A6A6A6]">Loading Chart AI Settings...</div>;
  }

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sliders className="w-5 h-5 text-[#D4AF37]" />
          <div>
            <h3 className="font-display text-base font-bold text-[#F5D76E]">CHART AI SETTINGS</h3>
            <p className="text-xs text-[#A6A6A6]">
              Control indicators, periods, strategy weights, price action, timeframes &amp; Custom Lock System
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleReset()}
            className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'SAVING...' : 'SAVE SETTINGS'}</span>
          </button>
        </div>
      </div>

      {notice && <div className="p-2.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-xs text-[#00D68F]">{notice}</div>}
      {error && <div className="p-2.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A]">{error}</div>}

      {/* Indicators Toggle & Periods */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">ENABLED INDICATORS</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {Object.entries(settings.enabledIndicators).map(([k, on]) => (
              <label
                key={k}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-[#302719] bg-[#050505] text-xs cursor-pointer"
              >
                <span className="font-mono uppercase text-[#F5F5F5]">{k}</span>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      enabledIndicators: { ...settings.enabledIndicators, [k]: e.target.checked },
                    })
                  }
                  className="accent-[#D4AF37]"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">INDICATOR PERIODS</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {Object.entries(settings.indicatorPeriods).map(([k, val]) => {
              const isLocked = settings.lockedValues.some(
                (lv) => lv.locked && (lv.key.toLowerCase() === k.toLowerCase() || lv.key.toLowerCase() === `period:${k.toLowerCase()}`)
              );
              return (
                <div key={k} className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6] uppercase">
                    <span>{k}</span>
                    {isLocked && <Lock className="w-3 h-3 text-[#F5D76E]" />}
                  </div>
                  <input
                    type="number"
                    disabled={isLocked}
                    value={val}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        indicatorPeriods: { ...settings.indicatorPeriods, [k]: Number(e.target.value) || val },
                      })
                    }
                    className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5] disabled:opacity-50"
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Strategies, Weights & Timeframes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">MULTI-STRATEGY WEIGHTS &amp; TOGGLES</div>
          <div className="space-y-2">
            {Object.entries(settings.strategyWeights).map(([k, w]) => (
              <div key={k} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={settings.enabledStrategies[k] !== false}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      enabledStrategies: { ...settings.enabledStrategies, [k]: e.target.checked },
                    })
                  }
                  className="accent-[#D4AF37]"
                />
                <span className="flex-1 font-mono text-[#F5F5F5]">{k}</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={w}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      strategyWeights: { ...settings.strategyWeights, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) },
                    })
                  }
                  className="w-16 h-7 px-2 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5D76E]"
                />
                <span className="text-[10px] font-mono text-[#A6A6A6]">%</span>
              </div>
            ))}
          </div>
          <div className="pt-2 border-t border-[#302719] flex items-center justify-between text-xs">
            <span className="text-[#A6A6A6]">Minimum Confirmations Required</span>
            <input
              type="number"
              min={1}
              max={10}
              value={settings.minConfirmationsRequired}
              onChange={(e) =>
                setSettings({ ...settings, minConfirmationsRequired: Math.max(1, Math.min(10, Number(e.target.value) || 3)) })
              }
              className="w-16 h-7 px-2 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5D76E]"
            />
          </div>
        </div>

        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">TIMEFRAMES &amp; PRICE ACTION PATTERNS</div>
          <div className="flex flex-wrap gap-1.5">
            {ALL_TIMEFRAMES.map((tf) => {
              const active = settings.enabledTimeframes.includes(tf);
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() =>
                    setSettings({
                      ...settings,
                      enabledTimeframes: active
                        ? settings.enabledTimeframes.filter((x) => x !== tf)
                        : [...settings.enabledTimeframes, tf],
                    })
                  }
                  className={`px-2.5 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                    active ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold' : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 pt-2">
            {Object.entries(settings.enabledPriceActionPatterns).map(([k, on]) => (
              <label key={k} className="flex items-center justify-between px-2 py-1 rounded border border-[#302719] bg-[#050505] text-xs cursor-pointer">
                <span className="font-mono text-[#F5F5F5]">{k}</span>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      enabledPriceActionPatterns: { ...settings.enabledPriceActionPatterns, [k]: e.target.checked },
                    })
                  }
                  className="accent-[#D4AF37]"
                />
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Custom Lock System */}
      <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-mono font-bold text-[#F5D76E]">
          <Lock className="w-4 h-4" />
          <span>CUSTOM LOCK SYSTEM (Protected from automated overwrites)</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
          <select
            value={lockCategory}
            onChange={(e) => setLockCategory(e.target.value as LockedChartValue['category'])}
            className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]"
          >
            <option value="EMA_PERIOD">EMA_PERIOD</option>
            <option value="INDICATOR">INDICATOR</option>
            <option value="PRICE_LEVEL">PRICE_LEVEL</option>
            <option value="SR_LEVEL">SR_LEVEL</option>
            <option value="LIQUIDITY_ZONE">LIQUIDITY_ZONE</option>
            <option value="PARAMETER">PARAMETER</option>
            <option value="STRATEGY">STRATEGY</option>
            <option value="TOOL">TOOL</option>
          </select>
          <input value={lockLabel} onChange={(e) => setLockLabel(e.target.value)} placeholder="Label (e.g. EMA 50)" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={lockKey} onChange={(e) => setLockKey(e.target.value)} placeholder="Key (e.g. ema50)" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={lockValue} onChange={(e) => setLockValue(e.target.value)} placeholder="Locked Value" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={lockSymbol} onChange={(e) => setLockSymbol(e.target.value)} placeholder="Symbol (optional)" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <button
            type="button"
            onClick={() => void handleAddLock()}
            className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>LOCK VALUE</span>
          </button>
        </div>
        <div className="space-y-1.5">
          {settings.lockedValues.length === 0 ? (
            <div className="text-[11px] font-mono text-[#777]">No locked values yet.</div>
          ) : (
            settings.lockedValues.map((lv) => (
              <div key={lv.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-[#302719] bg-[#050505] text-xs">
                <div className="min-w-0">
                  <span className="font-mono text-[#F5D76E] font-bold">[{lv.category}]</span>{' '}
                  <span className="text-[#F5F5F5]">{lv.label}</span>{' '}
                  <span className="font-mono text-[#A6A6A6]">({lv.key} = {lv.value}{lv.symbol ? ` · ${lv.symbol}` : ''})</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleLock(lv)}
                    className={`h-7 px-2 rounded border text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer ${
                      lv.locked ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]' : 'border-[#302719] text-[#A6A6A6]'
                    }`}
                  >
                    {lv.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                    <span>{lv.locked ? 'LOCKED' : 'UNLOCKED'}</span>
                  </button>
                  <button type="button" onClick={() => void handleDeleteLock(lv.id)} className="p-1 text-[#FF4D5A] cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Custom Indicator Registration */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="text-xs font-mono font-bold text-[#F5D76E]">CUSTOM INDICATOR REGISTRATION</div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input value={indName} onChange={(e) => setIndName(e.target.value)} placeholder="Indicator Name" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={indLogic} onChange={(e) => setIndLogic(e.target.value)} placeholder="Logic Summary" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={indInstructions} onChange={(e) => setIndInstructions(e.target.value)} placeholder="AI Usage Instructions" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <button
            type="button"
            onClick={() => void handleAddIndicator()}
            className="h-8 px-3 rounded border border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E] text-xs font-mono font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>ADD INDICATOR</span>
          </button>
        </div>
        {settings.customIndicators.map((ci) => (
          <div key={ci.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-[#302719] bg-[#050505] text-xs">
            <div>
              <div className="font-bold text-[#F5F5F5]">{ci.name}</div>
              <div className="text-[11px] text-[#A6A6A6]">{ci.aiInstructions}</div>
            </div>
            <button type="button" onClick={() => void handleDeleteIndicator(ci.id)} className="text-[#FF4D5A] cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. AI TRADES SETUPS
// ---------------------------------------------------------------------------
export function AiTradeSetupsPanel() {
  const [setups, setSetups] = useState<AiTradeSetup[]>([]);
  const [name, setName] = useState('');
  const [indicatorOrPattern, setIndicatorOrPattern] = useState('');
  const [aiInstructions, setAiInstructions] = useState('');
  const [longConditions, setLongConditions] = useState('');
  const [shortConditions, setShortConditions] = useState('');
  const [invalidationConditions, setInvalidationConditions] = useState('');
  const [priority, setPriority] = useState(80);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<{ tradeSetups: AiTradeSetup[] }>('/api/admin/lock-ai/all');
    setSetups(res.tradeSetups || []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!name.trim()) return;
    const res = await apiFetch<{ tradeSetups: AiTradeSetup[] }>('/api/admin/lock-ai/trade-setups', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        indicatorOrPattern: indicatorOrPattern.trim(),
        aiInstructions: aiInstructions.trim(),
        longConditions: longConditions.trim(),
        shortConditions: shortConditions.trim(),
        invalidationConditions: invalidationConditions.trim(),
        priority,
        enabled: true,
        applicableTimeframes: ['15m', '30m', '1H', '4H'],
      }),
    });
    setSetups(res.tradeSetups);
    setName('');
    setIndicatorOrPattern('');
    setAiInstructions('');
    setLongConditions('');
    setShortConditions('');
    setInvalidationConditions('');
    setNotice('Trade setup saved and injected into live AI analysis.');
  };

  const handleToggle = async (s: AiTradeSetup) => {
    const res = await apiFetch<{ tradeSetups: AiTradeSetup[] }>('/api/admin/lock-ai/trade-setups', {
      method: 'POST',
      body: JSON.stringify({ ...s, enabled: !s.enabled }),
    });
    setSetups(res.tradeSetups);
  };

  const handleDelete = async (id: string) => {
    const res = await apiFetch<{ tradeSetups: AiTradeSetup[] }>(
      `/api/admin/lock-ai/trade-setups/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    setSetups(res.tradeSetups);
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4">
        <h3 className="font-display text-base font-bold text-[#F5D76E]">AI TRADES SETUPS</h3>
        <p className="text-xs text-[#A6A6A6]">
          Define custom indicator &amp; pattern setup rules fed directly into AH TRADING AI Analysis
        </p>
      </div>
      {notice && <div className="p-2.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-xs text-[#00D68F]">{notice}</div>}

      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Setup Name (e.g. VWAP Reclaim)" className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={indicatorOrPattern} onChange={(e) => setIndicatorOrPattern(e.target.value)} placeholder="Indicator / Pattern" className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input type="number" min={1} max={100} value={priority} onChange={(e) => setPriority(Number(e.target.value) || 80)} placeholder="Priority 1-100" className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
        </div>
        <textarea value={aiInstructions} onChange={(e) => setAiInstructions(e.target.value)} rows={2} placeholder="AI Analysis Instructions..." className="w-full p-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input value={longConditions} onChange={(e) => setLongConditions(e.target.value)} placeholder="LONG conditions" className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={shortConditions} onChange={(e) => setShortConditions(e.target.value)} placeholder="SHORT conditions" className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={invalidationConditions} onChange={(e) => setInvalidationConditions(e.target.value)} placeholder="Invalidation conditions" className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
        </div>
        <button
          type="button"
          onClick={() => void handleSave()}
          className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>ADD TRADE SETUP</span>
        </button>
      </div>

      <div className="space-y-2.5">
        {setups.map((s) => (
          <div key={s.id} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-[#F5D76E]">{s.name}</span>
                <span className="px-1.5 py-0.5 rounded border border-[#302719] text-[10px] font-mono text-[#A6A6A6]">
                  P{s.priority} · {s.indicatorOrPattern}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggle(s)}
                  className={`h-7 px-2.5 rounded border text-[10px] font-mono font-bold cursor-pointer ${
                    s.enabled ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]' : 'border-[#302719] text-[#A6A6A6]'
                  }`}
                >
                  {s.enabled ? 'ENABLED' : 'DISABLED'}
                </button>
                <button type="button" onClick={() => void handleDelete(s.id)} className="text-[#FF4D5A] cursor-pointer">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="text-xs text-[#CCC]">{s.aiInstructions}</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono pt-1">
              <div className="text-[#00D68F]">LONG: {s.longConditions || '—'}</div>
              <div className="text-[#FF4D5A]">SHORT: {s.shortConditions || '—'}</div>
              <div className="text-[#A6A6A6]">INV: {s.invalidationConditions || '—'}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. SENTIMENT ANALYSIS SETTINGS (No raw secrets in UI!)
// ---------------------------------------------------------------------------
export function SentimentAnalysisSettingsPanel() {
  const [settings, setSettings] = useState<SentimentAnalysisSettings | null>(null);
  const [liveScore, setLiveScore] = useState<any>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Provider form (env var NAME only — never raw API keys)
  const [pName, setPName] = useState('');
  const [pType, setPType] = useState('Fear & Greed');
  const [pUrl, setPUrl] = useState('');
  const [pAuth, setPAuth] = useState<'NONE' | 'BEARER_ENV' | 'HEADER_ENV' | 'QUERY_ENV'>('NONE');
  const [pEnv, setPEnv] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<{ sentiment: SentimentAnalysisSettings }>('/api/admin/lock-ai/all');
    setSettings(res.sentiment);
  }, []);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; liveBundle: any }>('/api/admin/lock-ai/sentiment/dashboard?symbol=BTCUSDT');
      if (res.liveBundle) setLiveScore(res.liveBundle);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void load();
    void loadDashboard();
  }, [load, loadDashboard]);

  const handleSave = async () => {
    if (!settings) return;
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ sentiment: SentimentAnalysisSettings }>('/api/admin/lock-ai/sentiment', {
        method: 'PATCH',
        body: JSON.stringify(settings),
      });
      setSettings(res.sentiment);
      setNotice('Sentiment Analysis Settings saved and active in AI engine.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.');
    }
  };

  const handleAddProvider = async () => {
    if (!pName.trim() || !pUrl.trim()) return;
    setError('');
    try {
      const res = await apiFetch<{ sentiment: SentimentAnalysisSettings }>('/api/admin/lock-ai/sentiment/providers', {
        method: 'POST',
        body: JSON.stringify({
          name: pName.trim(),
          sourceType: pType,
          endpointUrl: pUrl.trim(),
          authMethod: pAuth,
          secretEnvName: pEnv.trim() || undefined,
          enabled: true,
        }),
      });
      setSettings(res.sentiment);
      setPName('');
      setPUrl('');
      setPEnv('');
      setNotice('Sentiment provider added (secret stays strictly in server env).');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to add provider.');
    }
  };

  const handleTestProvider = async (id: string) => {
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; httpStatus?: number; provider: any }>(
        `/api/admin/lock-ai/sentiment/providers/${encodeURIComponent(id)}/test`,
        { method: 'POST' }
      );
      setNotice(res.ok ? `Provider connected (HTTP ${res.httpStatus})` : 'Provider check failed');
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Provider test failed.');
      void load();
    }
  };

  const handleExport = () => {
    if (!settings) return;
    const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ah-sentiment-settings.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await apiFetch<{ sentiment: SentimentAnalysisSettings }>('/api/admin/lock-ai/sentiment', {
        method: 'PATCH',
        body: JSON.stringify(parsed),
      });
      setSettings(res.sentiment);
      setNotice('Sentiment configuration imported.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid JSON file.');
    }
  };

  if (!settings) {
    return <div className="p-6 text-xs font-mono text-[#A6A6A6]">Loading Sentiment Analysis Settings...</div>;
  }

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-[#D4AF37]" />
          <div>
            <h3 className="font-display text-base font-bold text-[#F5D76E]">SENTIMENT ANALYSIS SETTINGS</h3>
            <p className="text-xs text-[#A6A6A6]">
              Configure sentiment sources, thresholds, weights, custom indicators &amp; AI instructions
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleExport} className="h-8 px-2.5 rounded border border-[#302719] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer">
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>
          <label className="h-8 px-2.5 rounded border border-[#302719] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>Import</span>
            <input type="file" accept="application/json" className="hidden" onChange={(e) => void handleImport(e.target.files?.[0])} />
          </label>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>SAVE</span>
          </button>
        </div>
      </div>

      {notice && <div className="p-2.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-xs text-[#00D68F]">{notice}</div>}
      {error && <div className="p-2.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A]">{error}</div>}

      {liveScore && (
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
          <div>
            <div className="text-[10px] text-[#A6A6A6]">LIVE BTC BIAS</div>
            <div className="text-[#F5D76E] font-bold">{liveScore.overallSentiment?.label || liveScore.bias || 'NEUTRAL'}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#A6A6A6]">SCORE</div>
            <div className="text-[#00D68F] font-bold">{liveScore.overallSentiment?.score ?? liveScore.score ?? '—'}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#A6A6A6]">BULL THRESHOLD</div>
            <div className="text-[#F5F5F5]">{settings.bullishThreshold}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#A6A6A6]">BEAR THRESHOLD</div>
            <div className="text-[#F5F5F5]">{settings.bearishThreshold}</div>
          </div>
        </div>
      )}

      {/* Sources */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="text-xs font-mono font-bold text-[#F5D76E]">SENTIMENT SOURCES</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {Object.entries(settings.enabledSources).map(([k, on]) => (
            <label key={k} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-[#302719] bg-[#050505] text-[11px] cursor-pointer">
              <span className="font-mono text-[#F5F5F5] truncate">{k}</span>
              <input
                type="checkbox"
                checked={on}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    enabledSources: { ...settings.enabledSources, [k]: e.target.checked },
                  })
                }
                className="accent-[#D4AF37]"
              />
            </label>
          ))}
        </div>
      </div>

      {/* Thresholds & AI Instructions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5 text-xs">
          <div className="font-mono font-bold text-[#F5D76E]">THRESHOLDS &amp; CONFLICT HANDLING</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[10px] font-mono text-[#A6A6A6]">Bullish Threshold</span>
              <input type="number" value={settings.bullishThreshold} onChange={(e) => setSettings({ ...settings, bullishThreshold: Number(e.target.value) })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]" />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-mono text-[#A6A6A6]">Bearish Threshold</span>
              <input type="number" value={settings.bearishThreshold} onChange={(e) => setSettings({ ...settings, bearishThreshold: Number(e.target.value) })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]" />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-[10px] font-mono text-[#A6A6A6]">Conflicting Sentiment Handling</span>
            <select value={settings.conflictingHandling} onChange={(e) => setSettings({ ...settings, conflictingHandling: e.target.value as any })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]">
              <option value="REQUIRE_PRICE_ACTION">Require Price Action Confirmation</option>
              <option value="REDUCE_CONFIDENCE">Reduce Confidence</option>
              <option value="WAIT">Force WAIT / No Trade</option>
            </select>
          </label>
        </div>

        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2">
          <div className="text-xs font-mono font-bold text-[#F5D76E]">AI SENTIMENT INSTRUCTIONS</div>
          <textarea
            rows={4}
            value={settings.customAiInstructions}
            onChange={(e) => setSettings({ ...settings, customAiInstructions: e.target.value })}
            className="w-full p-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]"
          />
        </div>
      </div>

      {/* API Providers (env var reference only — NO raw secrets in UI) */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-mono font-bold text-[#F5D76E]">
          <ShieldCheck className="w-4 h-4" />
          <span>API PROVIDERS (Server Env Secret Name Only — Never Raw Keys)</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
          <input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="Provider Name" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={pType} onChange={(e) => setPType(e.target.value)} placeholder="Source Type" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <input value={pUrl} onChange={(e) => setPUrl(e.target.value)} placeholder="https://api.example.com/..." className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <select value={pAuth} onChange={(e) => setPAuth(e.target.value as any)} className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]">
            <option value="NONE">No Auth</option>
            <option value="BEARER_ENV">Bearer Env Var</option>
            <option value="HEADER_ENV">x-api-key Env Var</option>
            <option value="QUERY_ENV">Query Env Var</option>
          </select>
          <input value={pEnv} onChange={(e) => setPEnv(e.target.value)} placeholder="ENV_VAR_NAME (opt)" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <button type="button" onClick={() => void handleAddProvider()} className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold cursor-pointer">
            ADD PROVIDER
          </button>
        </div>
        {settings.providers.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-[#302719] bg-[#050505] text-xs">
            <div>
              <span className="font-bold text-[#F5F5F5]">{p.name}</span>{' '}
              <span className="font-mono text-[#A6A6A6]">({p.sourceType} · {p.endpointUrl})</span>
              {p.lastError && <div className="text-[10px] text-[#FF4D5A]">{p.lastError}</div>}
            </div>
            <div className="flex items-center gap-2">
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${p.lastStatus === 'CONNECTED' ? 'border-[#00D68F]/50 text-[#00D68F]' : p.lastStatus === 'ERROR' ? 'border-[#FF4D5A]/50 text-[#FF4D5A]' : 'border-[#302719] text-[#A6A6A6]'}`}>
                {p.lastStatus}
              </span>
              <button type="button" onClick={() => void handleTestProvider(p.id)} className="h-7 px-2 rounded border border-[#D4AF37]/50 text-[10px] font-mono text-[#F5D76E] cursor-pointer">
                TEST
              </button>
              <button
                type="button"
                onClick={async () => {
                  const r = await apiFetch<{ sentiment: SentimentAnalysisSettings }>(
                    `/api/admin/lock-ai/sentiment/providers/${encodeURIComponent(p.id)}`,
                    { method: 'DELETE' }
                  );
                  setSettings(r.sentiment);
                }}
                className="text-[#FF4D5A] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. ECONOMIC CALENDAR SETTINGS + AI NEWS GUARD
// ---------------------------------------------------------------------------
export function EconomicCalendarSettingsPanel() {
  const [settings, setSettings] = useState<EconomicCalendarSettings | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Custom event form
  const [evTitle, setEvTitle] = useState('');
  const [evCat, setEvCat] = useState('CPI');
  const [evCurrency, setEvCurrency] = useState('USD');
  const [evImpact, setEvImpact] = useState<ManagedEconomicEvent['impact']>('HIGH');
  const [evTime, setEvTime] = useState('');
  const [evForecast, setEvForecast] = useState('');
  const [evPrev, setEvPrev] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<{ economicCalendar: EconomicCalendarSettings }>('/api/admin/lock-ai/all');
    setSettings(res.economicCalendar);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!settings) return;
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ economicCalendar: EconomicCalendarSettings }>('/api/admin/lock-ai/economic-calendar', {
        method: 'PATCH',
        body: JSON.stringify(settings),
      });
      setSettings(res.economicCalendar);
      setNotice('Economic Calendar & AI News Guard settings saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.');
    }
  };

  const handleAddEvent = async () => {
    if (!evTitle.trim()) return;
    const res = await apiFetch<{ economicCalendar: EconomicCalendarSettings }>('/api/admin/lock-ai/economic-calendar/events', {
      method: 'POST',
      body: JSON.stringify({
        title: evTitle.trim(),
        category: evCat,
        currency: evCurrency.trim().toUpperCase() || 'USD',
        impact: evImpact,
        eventTimeIso: evTime ? new Date(evTime).toISOString() : new Date().toISOString(),
        forecastValue: evForecast.trim() || undefined,
        previousValue: evPrev.trim() || undefined,
        enabled: true,
      }),
    });
    setSettings(res.economicCalendar);
    setEvTitle('');
    setEvForecast('');
    setEvPrev('');
    setNotice('Custom economic event saved.');
  };

  if (!settings) {
    return <div className="p-6 text-xs font-mono text-[#A6A6A6]">Loading Economic Calendar Settings...</div>;
  }

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar className="w-5 h-5 text-[#D4AF37]" />
          <div>
            <h3 className="font-display text-base font-bold text-[#F5D76E]">ECONOMIC CALENDAR SETTINGS</h3>
            <p className="text-xs text-[#A6A6A6]">
              Manage AI News Guard buffers, high-impact events (CPI/NFP/FOMC/PCE), feeds &amp; custom news rules
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} className="h-8 px-2.5 rounded border border-[#302719] text-[#F5D76E] cursor-pointer">
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>SAVE</span>
          </button>
        </div>
      </div>

      {notice && <div className="p-2.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-xs text-[#00D68F]">{notice}</div>}
      {error && <div className="p-2.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A]">{error}</div>}

      {/* AI News Guard */}
      <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg p-4 space-y-3">
        <div className="text-xs font-mono font-bold text-[#F5D76E]">AI NEWS GUARD RULES</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-[10px] font-mono text-[#A6A6A6]">HIGH Before (min)</span>
            <input type="number" value={settings.newsGuard.highImpactBeforeMin} onChange={(e) => setSettings({ ...settings, newsGuard: { ...settings.newsGuard, highImpactBeforeMin: Number(e.target.value) } })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]" />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-mono text-[#A6A6A6]">HIGH After (min)</span>
            <input type="number" value={settings.newsGuard.highImpactAfterMin} onChange={(e) => setSettings({ ...settings, newsGuard: { ...settings.newsGuard, highImpactAfterMin: Number(e.target.value) } })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]" />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-mono text-[#A6A6A6]">MEDIUM Before (min)</span>
            <input type="number" value={settings.newsGuard.mediumImpactBeforeMin} onChange={(e) => setSettings({ ...settings, newsGuard: { ...settings.newsGuard, mediumImpactBeforeMin: Number(e.target.value) } })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]" />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-mono text-[#A6A6A6]">MEDIUM After (min)</span>
            <input type="number" value={settings.newsGuard.mediumImpactAfterMin} onChange={(e) => setSettings({ ...settings, newsGuard: { ...settings.newsGuard, mediumImpactAfterMin: Number(e.target.value) } })} className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]" />
          </label>
        </div>
        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={settings.newsGuard.requireFreshClosedCandle} onChange={(e) => setSettings({ ...settings, newsGuard: { ...settings.newsGuard, requireFreshClosedCandle: e.target.checked } })} className="accent-[#D4AF37]" />
            <span>Require fresh closed candle after release</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={settings.newsGuard.volatilityProtection} onChange={(e) => setSettings({ ...settings, newsGuard: { ...settings.newsGuard, volatilityProtection: e.target.checked } })} className="accent-[#D4AF37]" />
            <span>Volatility spike protection</span>
          </label>
        </div>
        <textarea
          rows={3}
          value={settings.customAiNewsInstructions}
          onChange={(e) => setSettings({ ...settings, customAiNewsInstructions: e.target.value })}
          className="w-full p-2.5 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]"
          placeholder="Custom AI news analysis instructions..."
        />
      </div>

      {/* Custom Economic Event CRUD */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="text-xs font-mono font-bold text-[#F5D76E]">ADD CUSTOM ECONOMIC EVENT</div>
        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
          <input value={evTitle} onChange={(e) => setEvTitle(e.target.value)} placeholder="Event Title (e.g. US CPI YoY)" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <select value={evCat} onChange={(e) => setEvCat(e.target.value)} className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]">
            {settings.categories.map((cat) => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
          <input value={evCurrency} onChange={(e) => setEvCurrency(e.target.value)} placeholder="Currency" className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <select value={evImpact} onChange={(e) => setEvImpact(e.target.value as any)} className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]">
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
            <option value="CUSTOM">CUSTOM</option>
          </select>
          <input type="datetime-local" value={evTime} onChange={(e) => setEvTime(e.target.value)} className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]" />
          <button type="button" onClick={() => void handleAddEvent()} className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold cursor-pointer">
            ADD EVENT
          </button>
        </div>
        <div className="space-y-1.5">
          {settings.customEvents.length === 0 ? (
            <div className="text-[11px] font-mono text-[#777]">No custom events added (live ForexFactory feed active).</div>
          ) : (
            settings.customEvents.map((ev) => (
              <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-[#302719] bg-[#050505] text-xs">
                <div>
                  <span className="font-mono font-bold text-[#F5D76E]">[{ev.impact}] {ev.currency}</span>{' '}
                  <span className="text-[#F5F5F5]">{ev.title}</span>{' '}
                  <span className="font-mono text-[#A6A6A6]">· {new Date(ev.eventTimeIso).toLocaleString()}</span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const r = await apiFetch<{ economicCalendar: EconomicCalendarSettings }>(
                      `/api/admin/lock-ai/economic-calendar/events/${encodeURIComponent(ev.id)}`,
                      { method: 'DELETE' }
                    );
                    setSettings(r.economicCalendar);
                  }}
                  className="text-[#FF4D5A] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
