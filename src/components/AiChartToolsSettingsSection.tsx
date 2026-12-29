import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Layers,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
} from 'lucide-react';
import {
  AI_CHART_TIMEFRAMES,
  AI_TOOL_CATEGORY_LABELS,
  AI_TOOL_KEYS,
  getDefaultAiChartTools,
  getDefaultAiDrawingBehavior,
  getDefaultAiToolExecutionStats,
  getDefaultRrrThemes,
  type AiChartToolCategory,
  type AiChartToolKey,
  type AiCleanupRule,
  type AiDrawingBehaviorConfig,
  type AiLabelDensity,
  type AiLineStyle,
  type AiToolConfig,
  type AiToolExecutionStatus,
  type RrrSideThemeConfig,
  type RrrThemesConfig,
} from '../../shared/aiChartTools';
import { DEFAULT_CHART_THEME } from '../lib/chartThemes';
import { apiFetch } from '../lib/api';
import { normalizeHex } from '../lib/drawingCustomization';
import type { ChartColorThemeConfig } from '../types/trading';
import { AiChartToolsPreviewCanvas } from './AiChartToolsPreviewCanvas';

interface AiChartToolsSettingsSectionProps {
  candleTheme?: ChartColorThemeConfig;
  onOpenCharts?: () => void;
}

type SettingsSubTab = 'TOOLS' | 'RRR' | 'BEHAVIOR' | 'AI_BRAIN';

interface ColorFieldProps {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}

const ColorField: React.FC<ColorFieldProps> = ({ label, value, onChange }) => {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleHexChange = (raw: string) => {
    setDraft(raw);
    const norm = normalizeHex(raw);
    if (norm) onChange(norm);
  };

  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium text-[#A6A6A6]">{label}</div>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label={label}
          value={normalizeHex(value) || '#D4AF37'}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-8 w-10 shrink-0 cursor-pointer rounded border border-[#302719] bg-[#050505] p-0.5"
        />
        <input
          type="text"
          aria-label={`${label} HEX`}
          value={draft}
          onChange={(e) => handleHexChange(e.target.value)}
          onBlur={() => setDraft(value)}
          maxLength={7}
          className="h-8 w-full min-w-0 rounded border border-[#302719] bg-[#050505] px-2 text-xs font-mono uppercase text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
        />
      </div>
    </div>
  );
};

export const AiChartToolsSettingsSection: React.FC<AiChartToolsSettingsSectionProps> = ({
  candleTheme = DEFAULT_CHART_THEME,
  onOpenCharts,
}) => {
  const [subTab, setSubTab] = useState<SettingsSubTab>('TOOLS');
  const [aiChartTools, setAiChartTools] = useState<Record<AiChartToolKey, AiToolConfig>>(() =>
    getDefaultAiChartTools()
  );
  const [rrrThemes, setRrrThemes] = useState<RrrThemesConfig>(() => getDefaultRrrThemes());
  const [aiDrawingBehavior, setAiDrawingBehavior] = useState<AiDrawingBehaviorConfig>(() =>
    getDefaultAiDrawingBehavior()
  );
  const [toolStats, setToolStats] = useState<Record<AiChartToolKey, AiToolExecutionStatus>>(() =>
    getDefaultAiToolExecutionStats()
  );

  const [selectedToolKey, setSelectedToolKey] = useState<AiChartToolKey>('trendline');
  const [categoryFilter, setCategoryFilter] = useState<AiChartToolCategory | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [showLivePreview, setShowLivePreview] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const loadPreferences = useCallback(async () => {
    setLoading(true);
    try {
      const [prefRes, statusRes] = await Promise.all([
        apiFetch<{ ok: boolean; preferences?: any }>('/api/user/preferences/visual').catch(() => null),
        apiFetch<{ ok: boolean; tools?: Array<{ key: AiChartToolKey; execution?: AiToolExecutionStatus }> }>('/api/ai-brain/tools-status').catch(() => null),
      ]);
      const prefs = prefRes?.preferences;
      if (prefs) {
        if (prefs.aiChartTools) setAiChartTools(prefs.aiChartTools);
        if (prefs.rrrThemes) setRrrThemes(prefs.rrrThemes);
        if (prefs.aiDrawingBehavior) setAiDrawingBehavior(prefs.aiDrawingBehavior);
        if (prefs.aiToolExecutionStats) setToolStats(prefs.aiToolExecutionStats);
      }
      if (Array.isArray(statusRes?.tools)) {
        const map = getDefaultAiToolExecutionStats(prefs?.aiChartTools);
        for (const row of statusRes.tools) {
          if (row?.key && row.execution) map[row.key] = row.execution;
        }
        setToolStats(map);
      }
    } catch {
      // Keep initialized defaults gracefully
    } finally {
      setLoading(false);
      setHasUnsavedChanges(false);
    }
  }, []);

  useEffect(() => {
    loadPreferences();
  }, [loadPreferences]);

  const broadcastVisualPrefs = (prefs: any) => {
    window.dispatchEvent(
      new CustomEvent('ah-user-visual-prefs-changed', {
        detail: prefs,
      })
    );
  };

  const handleSaveAndApply = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; preferences?: any; error?: string }>(
        '/api/user/preferences/visual',
        {
          method: 'PATCH',
          body: JSON.stringify({
            aiChartTools,
            rrrThemes,
            aiDrawingBehavior,
          }),
        }
      );
      const prefs = res?.preferences;
      if (!prefs) {
        setNotice({ kind: 'error', text: res?.error || 'Failed to save AI Chart Tools configuration.' });
        return;
      }
      if (prefs.aiChartTools) setAiChartTools(prefs.aiChartTools);
      if (prefs.rrrThemes) setRrrThemes(prefs.rrrThemes);
      if (prefs.aiDrawingBehavior) setAiDrawingBehavior(prefs.aiDrawingBehavior);
      if (prefs.aiToolExecutionStats) setToolStats(prefs.aiToolExecutionStats);
      broadcastVisualPrefs(prefs);
      setHasUnsavedChanges(false);
      setNotice({
        kind: 'success',
        text: 'Saved to your user profile & applied live to all active charts and AI Brain engines.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Network error while saving AI Chart Tools configuration.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleResetScope = async (
    scope: 'all' | 'ai_tools' | 'rrr_long' | 'rrr_short' | 'behavior' | 'tool',
    toolKey?: AiChartToolKey
  ) => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; preferences?: any; error?: string }>(
        '/api/user/preferences/visual/reset',
        {
          method: 'POST',
          body: JSON.stringify({ scope, toolKey }),
        }
      );
      const prefs = res?.preferences;
      if (!prefs) {
        setNotice({ kind: 'error', text: res?.error || 'Reset failed.' });
        return;
      }
      if (prefs.aiChartTools) setAiChartTools(prefs.aiChartTools);
      if (prefs.rrrThemes) setRrrThemes(prefs.rrrThemes);
      if (prefs.aiDrawingBehavior) setAiDrawingBehavior(prefs.aiDrawingBehavior);
      if (prefs.aiToolExecutionStats) setToolStats(prefs.aiToolExecutionStats);
      broadcastVisualPrefs(prefs);
      setHasUnsavedChanges(false);
      const label =
        scope === 'all'
          ? 'Restored default theme and all AI Chart Tool settings.'
          : scope === 'rrr_long'
          ? 'Restored LONG RRR theme defaults (SHORT preserved).'
          : scope === 'rrr_short'
          ? 'Restored SHORT RRR theme defaults (LONG preserved).'
          : scope === 'tool' && toolKey
          ? `Restored defaults for ${aiChartTools[toolKey]?.label || toolKey}.`
          : 'Restored AI Drawing Behaviour defaults.';
      setNotice({ kind: 'success', text: label });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Network error while resetting configuration.',
      });
    } finally {
      setSaving(false);
    }
  };

  const updateTool = (key: AiChartToolKey, patch: Partial<AiToolConfig>) => {
    setAiChartTools((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        ...patch,
        params: patch.params ? { ...prev[key].params, ...patch.params } : prev[key].params,
      },
    }));
    setHasUnsavedChanges(true);
  };

  const updateRrrSide = (side: 'long' | 'short', patch: Partial<RrrSideThemeConfig>) => {
    setRrrThemes((prev) => ({
      ...prev,
      [side]: {
        ...prev[side],
        ...patch,
      },
    }));
    setHasUnsavedChanges(true);
  };

  const updateBehavior = (patch: Partial<AiDrawingBehaviorConfig>) => {
    setAiDrawingBehavior((prev) => ({
      ...prev,
      ...patch,
    }));
    setHasUnsavedChanges(true);
  };

  const filteredTools = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return AI_TOOL_KEYS.map((k) => aiChartTools[k]).filter((t) => {
      if (!t) return false;
      if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        t.label.toLowerCase().includes(q) ||
        t.key.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [aiChartTools, categoryFilter, searchQuery]);

  const activeTool = aiChartTools[selectedToolKey] || aiChartTools.trendline;
  const activeToolStat = toolStats[activeTool.key];

  const renderRrrEditorCard = (side: 'long' | 'short') => {
    const cfg = rrrThemes[side];
    const isLong = side === 'long';
    return (
      <div className="rounded-lg border border-[#302719] bg-[#0B0B0B] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E1A14] pb-3">
          <div>
            <h4 className="text-sm font-semibold text-[#F5F5F5] flex items-center gap-2">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: isLong ? '#00D68F' : '#FF4D5A' }}
              />
              {isLong ? 'LONG RRR Tool Theme' : 'SHORT RRR Tool Theme'}
            </h4>
            <p className="text-xs text-[#8A8A8A]">
              Independent styling for {isLong ? 'LONG' : 'SHORT'} Risk-Reward setups. Does not affect{' '}
              {isLong ? 'SHORT' : 'LONG'} setups.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleResetScope(isLong ? 'rrr_long' : 'rrr_short')}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#050505] px-2.5 py-1.5 text-xs font-medium text-[#A6A6A6] hover:border-[#D4AF37]/50 hover:text-[#F5D76E]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset {isLong ? 'LONG' : 'SHORT'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <ColorField
            label="Entry Line Color"
            value={cfg.entryColor}
            onChange={(v) => updateRrrSide(side, { entryColor: v })}
          />
          <ColorField
            label="Stop Loss (SL) Color"
            value={cfg.slColor}
            onChange={(v) => updateRrrSide(side, { slColor: v })}
          />
          <ColorField
            label="Take Profit (TP) Color"
            value={cfg.tpColor}
            onChange={(v) => updateRrrSide(side, { tpColor: v })}
          />
          <ColorField
            label="Profit Zone Background"
            value={cfg.profitZoneColor}
            onChange={(v) => updateRrrSide(side, { profitZoneColor: v })}
          />
          <ColorField
            label="Risk Zone Background"
            value={cfg.riskZoneColor}
            onChange={(v) => updateRrrSide(side, { riskZoneColor: v })}
          />
          <ColorField
            label="Border Color"
            value={cfg.borderColor}
            onChange={(v) => updateRrrSide(side, { borderColor: v })}
          />
          <ColorField
            label="Label Text Color"
            value={cfg.labelColor}
            onChange={(v) => updateRrrSide(side, { labelColor: v })}
          />
          <ColorField
            label="R:R Ratio Label Color"
            value={cfg.rrrLabelColor}
            onChange={(v) => updateRrrSide(side, { rrrLabelColor: v })}
          />
          <ColorField
            label="Live P/L Profit Color"
            value={cfg.pnlProfitColor}
            onChange={(v) => updateRrrSide(side, { pnlProfitColor: v })}
          />
          <ColorField
            label="Live P/L Loss Color"
            value={cfg.pnlLossColor}
            onChange={(v) => updateRrrSide(side, { pnlLossColor: v })}
          />
          <ColorField
            label="Status Profit Color"
            value={cfg.statusProfitColor}
            onChange={(v) => updateRrrSide(side, { statusProfitColor: v })}
          />
          <ColorField
            label="Status Loss Color"
            value={cfg.statusLossColor}
            onChange={(v) => updateRrrSide(side, { statusLossColor: v })}
          />
          <ColorField
            label="Badge Background Color"
            value={cfg.badgeBgColor}
            onChange={(v) => updateRrrSide(side, { badgeBgColor: v })}
          />
          <ColorField
            label="Badge Border Color"
            value={cfg.badgeBorderColor}
            onChange={(v) => updateRrrSide(side, { badgeBorderColor: v })}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-mono text-[#A6A6A6]">
              <span>Badge Bg Opacity</span>
              <span className="tabular-nums text-[#F5D76E]">{Math.round(cfg.bgOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={cfg.bgOpacity}
              onChange={(e) => updateRrrSide(side, { bgOpacity: parseFloat(e.target.value) })}
              className="w-full accent-[#D4AF37]"
            />
          </div>
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-mono text-[#A6A6A6]">
              <span>Risk Zone Opacity</span>
              <span className="tabular-nums text-[#F5D76E]">{Math.round(cfg.riskZoneOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.02}
              value={cfg.riskZoneOpacity}
              onChange={(e) => updateRrrSide(side, { riskZoneOpacity: parseFloat(e.target.value) })}
              className="w-full accent-[#D4AF37]"
            />
          </div>
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-mono text-[#A6A6A6]">
              <span>Reward Zone Opacity</span>
              <span className="tabular-nums text-[#F5D76E]">{Math.round(cfg.rewardZoneOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.02}
              value={cfg.rewardZoneOpacity}
              onChange={(e) => updateRrrSide(side, { rewardZoneOpacity: parseFloat(e.target.value) })}
              className="w-full accent-[#D4AF37]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-[#A6A6A6]">Line Thickness</div>
            <div className="flex gap-1.5">
              {([1, 2, 3] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => updateRrrSide(side, { lineThickness: w })}
                  className={`flex-1 rounded border py-1.5 text-xs font-mono ${
                    cfg.lineThickness === w
                      ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  {w}px
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-medium text-[#A6A6A6]">Line Style</div>
            <div className="flex gap-1.5">
              {(['solid', 'dashed', 'dotted'] as AiLineStyle[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => updateRrrSide(side, { lineStyle: st })}
                  className={`flex-1 rounded border py-1.5 text-xs font-medium capitalize ${
                    cfg.lineStyle === st
                      ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-4 pt-1 border-t border-[#1E1A14]">
          <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.showEntry}
              onChange={(e) => updateRrrSide(side, { showEntry: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            Show Entry Line
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.showSl}
              onChange={(e) => updateRrrSide(side, { showSl: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            Show Stop Loss Line
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.showTp}
              onChange={(e) => updateRrrSide(side, { showTp: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            Show Take Profit Lines
          </label>
        </div>
      </div>
    );
  };

  return (
    <section
      id="ai-chart-tools-settings"
      className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 sm:p-5 space-y-5"
    >
      {/* Header + Save / Apply Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-[#1E1A14] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-[#D4AF37]" />
            <h3 className="text-base font-bold tracking-wide text-[#F5D76E]">
              AI CHART TOOLS SETTINGS
            </h3>
            {hasUnsavedChanges && (
              <span className="text-[11px] font-mono text-[#F59E0B]">· UNSAVED EDITS</span>
            )}
          </div>
          <p className="mt-1 text-xs text-[#8A8A8A]">
            Customize every AI chart drawing tool, independent LONG & SHORT RRR themes, line weights, transparency, and AI calculation vs visual rendering rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowLivePreview((p) => !p)}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#050505] px-3 py-2 text-xs font-medium text-[#E5E5E5] hover:border-[#D4AF37]/50"
          >
            {showLivePreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {showLivePreview ? 'Hide Preview' : 'Show Live Preview'}
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleResetScope('all')}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#050505] px-3 py-2 text-xs font-medium text-[#A6A6A6] hover:border-[#FF4D5A]/60 hover:text-[#FF4D5A]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Restore Default Theme
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAndApply}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#D4AF37] bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#050505] hover:bg-[#F5D76E]"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save & Apply to Chart'}
          </button>

          {onOpenCharts && (
            <button
              type="button"
              onClick={onOpenCharts}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#D4AF37]/50 bg-[#14110B] px-3 py-2 text-xs font-medium text-[#F5D76E] hover:bg-[#1E1910]"
            >
              Open Live Chart
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded border px-3 py-2 text-xs ${
            notice.kind === 'success'
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice.text}</span>
        </div>
      )}

      {/* Real Chart Renderer Live Preview */}
      {showLivePreview && (
        <AiChartToolsPreviewCanvas
          aiChartTools={aiChartTools}
          rrrThemes={rrrThemes}
          aiDrawingBehavior={aiDrawingBehavior}
          candleTheme={candleTheme}
          focusedToolKey={selectedToolKey}
        />
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1E1A14]">
        {[
          { id: 'TOOLS' as const, label: `AI Chart Tools (${AI_TOOL_KEYS.length})`, icon: Layers },
          { id: 'RRR' as const, label: 'RRR LONG / SHORT Themes', icon: Sparkles },
          { id: 'BEHAVIOR' as const, label: 'AI Drawing Behaviour', icon: Activity },
          { id: 'AI_BRAIN' as const, label: 'AI Brain Integration', icon: Cpu },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition-colors ${
                active
                  ? 'border-[#D4AF37] text-[#F5D76E]'
                  : 'border-transparent text-[#8A8A8A] hover:text-[#E5E5E5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-10 text-center text-xs font-mono text-[#8A8A8A]">
          Loading AI Chart Tools & Visual Configuration...
        </div>
      ) : subTab === 'TOOLS' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Every AI Drawing Tool */}
          <div className="lg:col-span-5 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter AI tools (OB, FVG, SL, Trendline...)"
                className="h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5] placeholder-[#666666] focus:border-[#D4AF37] focus:outline-none"
              />
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as AiChartToolCategory | 'ALL')}
                className="h-8 rounded border border-[#302719] bg-[#050505] px-2 text-xs text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
              >
                <option value="ALL">All Categories ({AI_TOOL_KEYS.length})</option>
                {(Object.keys(AI_TOOL_CATEGORY_LABELS) as AiChartToolCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {AI_TOOL_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>

            <div className="max-h-[540px] overflow-y-auto rounded border border-[#302719] bg-[#050505] divide-y divide-[#18140F]">
              {filteredTools.map((tool) => {
                const isSelected = tool.key === activeTool.key;
                return (
                  <div
                    key={tool.key}
                    onClick={() => setSelectedToolKey(tool.key)}
                    className={`flex items-center justify-between gap-2 px-3 py-2 cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#19150E] border-l-2 border-l-[#D4AF37]' : 'hover:bg-[#100E0A]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-sm border border-white/15"
                        style={{ backgroundColor: tool.color, opacity: tool.opacity }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#F5F5F5] truncate">{tool.label}</div>
                        <div className="text-[10px] font-mono text-[#8A8A8A] truncate">
                          {AI_TOOL_CATEGORY_LABELS[tool.category]} · {tool.lineThickness}px {tool.lineStyle}
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        title="Toggle AI Calculation (independent from visual rendering)"
                        onClick={() => updateTool(tool.key, { calcEnabled: !tool.calcEnabled })}
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-mono ${
                          tool.calcEnabled
                            ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                            : 'border-[#302719] bg-[#0B0B0B] text-[#666666]'
                        }`}
                      >
                        CALC {tool.calcEnabled ? 'ON' : 'OFF'}
                      </button>
                      <button
                        type="button"
                        title="Toggle Chart Visual Rendering (keeps AI calculation intact)"
                        onClick={() => updateTool(tool.key, { renderEnabled: !tool.renderEnabled })}
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-mono ${
                          tool.renderEnabled
                            ? 'border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#F5D76E]'
                            : 'border-[#302719] bg-[#0B0B0B] text-[#666666]'
                        }`}
                      >
                        SHOW {tool.renderEnabled ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Per-Tool Complete Inspector */}
          <div className="lg:col-span-7 rounded-lg border border-[#302719] bg-[#0B0B0B] p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#1E1A14] pb-3">
              <div>
                <div className="text-[11px] font-mono uppercase text-[#D4AF37]">
                  {AI_TOOL_CATEGORY_LABELS[activeTool.category]} · {activeTool.key}
                </div>
                <h4 className="text-base font-bold text-[#F5F5F5]">{activeTool.label}</h4>
                <p className="text-xs text-[#8A8A8A]">{activeTool.description}</p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleResetScope('tool', activeTool.key)}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#050505] px-2.5 py-1.5 text-xs font-medium text-[#A6A6A6] hover:border-[#D4AF37]/60 hover:text-[#F5D76E]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Tool
              </button>
            </div>

            {/* Calculation vs Rendering Explicit Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded border border-[#1E1A14] bg-[#050505] p-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTool.calcEnabled}
                  onChange={(e) => updateTool(activeTool.key, { calcEnabled: e.target.checked })}
                  className="mt-0.5 accent-[#00D68F]"
                />
                <div>
                  <div className="text-xs font-semibold text-[#F5F5F5]">AI Analytical Calculation</div>
                  <div className="text-[11px] text-[#8A8A8A]">
                    Compute & score this concept inside AI Brain analysis.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTool.renderEnabled}
                  onChange={(e) => updateTool(activeTool.key, { renderEnabled: e.target.checked })}
                  className="mt-0.5 accent-[#D4AF37]"
                />
                <div>
                  <div className="text-xs font-semibold text-[#F5F5F5]">Chart Visual Rendering</div>
                  <div className="text-[11px] text-[#8A8A8A]">
                    Show/hide on chart canvas without disabling AI calculations.
                  </div>
                </div>
              </label>
            </div>

            {/* Colours */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <ColorField
                label="Primary Color"
                value={activeTool.color}
                onChange={(v) =>
                  updateTool(activeTool.key, {
                    color: v,
                    fillColor: activeTool.fillColor === activeTool.color ? v : activeTool.fillColor,
                    borderColor: activeTool.borderColor === activeTool.color ? v : activeTool.borderColor,
                    textColor: activeTool.textColor === activeTool.color ? v : activeTool.textColor,
                  })
                }
              />
              <ColorField
                label="Label / Text Color"
                value={activeTool.textColor}
                onChange={(v) => updateTool(activeTool.key, { textColor: v })}
              />
              <ColorField
                label="Border Color"
                value={activeTool.borderColor}
                onChange={(v) => updateTool(activeTool.key, { borderColor: v })}
              />
              <ColorField
                label="Fill / Background Color"
                value={activeTool.fillColor}
                onChange={(v) => updateTool(activeTool.key, { fillColor: v })}
              />
            </div>

            {/* Opacity & Style */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono text-[#A6A6A6]">
                  <span>Line / Object Opacity</span>
                  <span className="tabular-nums text-[#F5D76E]">{Math.round(activeTool.opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.02}
                  value={activeTool.opacity}
                  onChange={(e) => updateTool(activeTool.key, { opacity: parseFloat(e.target.value) })}
                  className="w-full accent-[#D4AF37]"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono text-[#A6A6A6]">
                  <span>Fill / Zone Transparency</span>
                  <span className="tabular-nums text-[#F5D76E]">
                    {Math.round(activeTool.fillOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.9}
                  step={0.02}
                  disabled={!activeTool.supportsFill}
                  value={activeTool.fillOpacity}
                  onChange={(e) => updateTool(activeTool.key, { fillOpacity: parseFloat(e.target.value) })}
                  className="w-full accent-[#D4AF37] disabled:opacity-40"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[#A6A6A6]">Line Thickness</div>
                <div className="flex gap-1.5">
                  {([1, 2, 3] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => updateTool(activeTool.key, { lineThickness: w })}
                      className={`flex-1 rounded border py-1.5 text-xs font-mono ${
                        activeTool.lineThickness === w
                          ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                          : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                      }`}
                    >
                      {w}px
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[#A6A6A6]">Line Style</div>
                <div className="flex gap-1.5">
                  {(['solid', 'dashed', 'dotted'] as AiLineStyle[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => updateTool(activeTool.key, { lineStyle: st })}
                      className={`flex-1 rounded border py-1.5 text-xs font-medium capitalize ${
                        activeTool.lineStyle === st
                          ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                          : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Visibility & Extension Flags */}
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTool.borderVisible}
                  onChange={(e) => updateTool(activeTool.key, { borderVisible: e.target.checked })}
                  className="accent-[#D4AF37]"
                />
                Border Visible
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTool.labelVisible}
                  onChange={(e) => updateTool(activeTool.key, { labelVisible: e.target.checked })}
                  className="accent-[#D4AF37]"
                />
                Label Visible
              </label>
              {activeTool.supportsExtend && (
                <>
                  <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeTool.extendLeft}
                      onChange={(e) => updateTool(activeTool.key, { extendLeft: e.target.checked })}
                      className="accent-[#D4AF37]"
                    />
                    Extend Left
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeTool.extendRight}
                      onChange={(e) => updateTool(activeTool.key, { extendRight: e.target.checked })}
                      className="accent-[#D4AF37]"
                    />
                    Extend Right
                  </label>
                </>
              )}
            </div>

            {/* Algorithm Parameters */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-[#1E1A14]">
              <div className="space-y-1">
                <label className="text-[10px] font-mono text-[#8A8A8A]">Swing Lookback</label>
                <input
                  type="number"
                  min={2}
                  max={50}
                  value={activeTool.params?.swingLookback ?? 5}
                  onChange={(e) =>
                    updateTool(activeTool.key, {
                      params: { swingLookback: Math.max(2, Math.min(50, Number(e.target.value) || 5)) },
                    })
                  }
                  className="h-8 w-full rounded border border-[#302719] bg-[#050505] px-2 text-xs font-mono text-[#F5F5F5]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-mono text-[#8A8A8A]">Min Strength</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={activeTool.params?.minStrength ?? 35}
                  onChange={(e) =>
                    updateTool(activeTool.key, {
                      params: { minStrength: Math.max(0, Math.min(100, Number(e.target.value) || 0)) },
                    })
                  }
                  className="h-8 w-full rounded border border-[#302719] bg-[#050505] px-2 text-xs font-mono text-[#F5F5F5]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-mono text-[#8A8A8A]">Max Objects</label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={activeTool.params?.maxCount ?? 4}
                  onChange={(e) =>
                    updateTool(activeTool.key, {
                      params: { maxCount: Math.max(1, Math.min(25, Number(e.target.value) || 1)) },
                    })
                  }
                  className="h-8 w-full rounded border border-[#302719] bg-[#050505] px-2 text-xs font-mono text-[#F5F5F5]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-mono text-[#8A8A8A]">Extend Bars</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={activeTool.params?.extensionBars ?? 14}
                  onChange={(e) =>
                    updateTool(activeTool.key, {
                      params: { extensionBars: Math.max(1, Math.min(100, Number(e.target.value) || 14)) },
                    })
                  }
                  className="h-8 w-full rounded border border-[#302719] bg-[#050505] px-2 text-xs font-mono text-[#F5F5F5]"
                />
              </div>
            </div>

            {/* Tool AI Brain Execution Snapshot */}
            <div className="rounded border border-[#1E1A14] bg-[#050505] px-3 py-2 text-[11px] font-mono text-[#A6A6A6] flex flex-wrap items-center justify-between gap-2">
              <span>
                AI Brain Status:{' '}
                <strong className="text-[#F5D76E]">
                  {activeToolStat?.lastStatus || (activeTool.calcEnabled ? 'READY' : 'CALC_DISABLED')}
                </strong>{' '}
                · Detected {activeToolStat?.detectedCount ?? 0} / Rendered {activeToolStat?.renderedCount ?? 0}
              </span>
              <span>
                Updated:{' '}
                {activeToolStat?.lastUpdatedAt
                  ? new Date(activeToolStat.lastUpdatedAt).toLocaleTimeString()
                  : 'Pending next run'}
              </span>
            </div>
          </div>
        </div>
      ) : subTab === 'RRR' ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {renderRrrEditorCard('long')}
          {renderRrrEditorCard('short')}
        </div>
      ) : subTab === 'BEHAVIOR' ? (
        <div className="rounded-lg border border-[#302719] bg-[#0B0B0B] p-4 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E1A14] pb-3">
            <div>
              <h4 className="text-sm font-bold text-[#F5F5F5]">AI Drawing Behaviour Settings</h4>
              <p className="text-xs text-[#8A8A8A]">
                Control automatic chart detection, per-timeframe visibility, object caps, and label density. Hiding visual overlays never disables AI Brain calculation.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleResetScope('behavior')}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#050505] px-2.5 py-1.5 text-xs font-medium text-[#A6A6A6] hover:border-[#D4AF37]/60 hover:text-[#F5D76E]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Behaviour
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {[
              { key: 'autoTrendlines' as const, label: 'Auto Trendlines', desc: 'Swing-anchored bullish & bearish rays' },
              { key: 'autoSupportResistance' as const, label: 'Auto Support / Resistance', desc: 'Major structural S/R & session levels' },
              { key: 'autoOrderBlocks' as const, label: 'Auto Order Blocks', desc: 'Bullish, Bearish, Breaker & Mitigation OBs' },
              { key: 'autoFvg' as const, label: 'Auto FVG / IFVG', desc: 'Imbalance and Inverse FVG boxes' },
              { key: 'autoLiquidity' as const, label: 'Auto Liquidity', desc: 'EQH, EQL, BSL, SSL & sweeps' },
              { key: 'autoBosChoch' as const, label: 'Auto BOS / CHoCH / MSS', desc: 'Structural continuation & reversal shifts' },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-start gap-2.5 rounded border border-[#1E1A14] bg-[#050505] p-3 cursor-pointer hover:border-[#302719]"
              >
                <input
                  type="checkbox"
                  checked={aiDrawingBehavior[item.key]}
                  onChange={(e) => updateBehavior({ [item.key]: e.target.checked })}
                  className="mt-0.5 accent-[#D4AF37]"
                />
                <div>
                  <div className="text-xs font-semibold text-[#F5F5F5]">{item.label}</div>
                  <div className="text-[11px] text-[#8A8A8A]">{item.desc}</div>
                </div>
              </label>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-[#A6A6A6]">
                <span>Max Objects Per Chart</span>
                <span className="font-mono tabular-nums text-[#F5D76E]">{aiDrawingBehavior.maxObjectsPerChart}</span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                step={1}
                value={aiDrawingBehavior.maxObjectsPerChart}
                onChange={(e) => updateBehavior({ maxObjectsPerChart: parseInt(e.target.value, 10) })}
                className="w-full accent-[#D4AF37]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-[#A6A6A6]">
                <span>Minimum Zone Strength</span>
                <span className="font-mono tabular-nums text-[#F5D76E]">{aiDrawingBehavior.minZoneStrength}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={aiDrawingBehavior.minZoneStrength}
                onChange={(e) => updateBehavior({ minZoneStrength: parseInt(e.target.value, 10) })}
                className="w-full accent-[#D4AF37]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-[#A6A6A6]">Label Density</label>
              <select
                value={aiDrawingBehavior.labelDensity}
                onChange={(e) => updateBehavior({ labelDensity: e.target.value as AiLabelDensity })}
                className="h-9 w-full rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
              >
                <option value="COMPACT">Compact (Labels only)</option>
                <option value="STANDARD">Standard (Labels + Prices)</option>
                <option value="DETAILED">Detailed (Full Measurements)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-[#A6A6A6]">Auto Cleanup Rule</label>
              <select
                value={aiDrawingBehavior.cleanupRule}
                onChange={(e) => updateBehavior({ cleanupRule: e.target.value as AiCleanupRule })}
                className="h-9 w-full rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
              >
                <option value="REPLACE_ON_ANALYSIS">Replace Previous AI Drawings on Re-Analyze</option>
                <option value="PRUNE_MITIGATED">Prune Mitigated Zones</option>
                <option value="LIMIT_PER_CATEGORY">Limit Per Category Cap</option>
                <option value="KEEP_ALL">Keep All Session Drawings</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap gap-5 pt-2 border-t border-[#1E1A14]">
            <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
              <input
                type="checkbox"
                checked={aiDrawingBehavior.showHistoricalDrawings}
                onChange={(e) => updateBehavior({ showHistoricalDrawings: e.target.checked })}
                className="accent-[#D4AF37]"
              />
              Show Historical Drawings
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
              <input
                type="checkbox"
                checked={aiDrawingBehavior.extendObjectsLeft}
                onChange={(e) => updateBehavior({ extendObjectsLeft: e.target.checked })}
                className="accent-[#D4AF37]"
              />
              Extend Objects Left
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
              <input
                type="checkbox"
                checked={aiDrawingBehavior.extendObjectsRight}
                onChange={(e) => updateBehavior({ extendObjectsRight: e.target.checked })}
                className="accent-[#D4AF37]"
              />
              Extend Objects Right
            </label>
          </div>

          <div className="space-y-2 pt-2 border-t border-[#1E1A14]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F5F5F5]">Visible Timeframes for AI Overlays</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {};
                    AI_CHART_TIMEFRAMES.forEach((tf) => {
                      next[tf] = true;
                    });
                    updateBehavior({ visibleTimeframes: next });
                  }}
                  className="text-[11px] font-mono text-[#D4AF37] hover:underline"
                >
                  Enable All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {};
                    AI_CHART_TIMEFRAMES.forEach((tf) => {
                      next[tf] = ['15m', '1H', '4H', '1D'].includes(tf);
                    });
                    updateBehavior({ visibleTimeframes: next });
                  }}
                  className="text-[11px] font-mono text-[#A6A6A6] hover:underline"
                >
                  HTF / Intraday Only
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {AI_CHART_TIMEFRAMES.map((tf) => {
                const enabled = aiDrawingBehavior.visibleTimeframes?.[tf] !== false;
                return (
                  <label
                    key={tf}
                    className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-mono cursor-pointer ${
                      enabled
                        ? 'border-[#D4AF37]/60 bg-[#D4AF37]/10 text-[#F5D76E]'
                        : 'border-[#302719] bg-[#050505] text-[#666666]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) =>
                        updateBehavior({
                          visibleTimeframes: {
                            ...aiDrawingBehavior.visibleTimeframes,
                            [tf]: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#D4AF37]"
                    />
                    {tf}
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* AI Brain Integration Matrix */
        <div className="rounded-lg border border-[#302719] bg-[#0B0B0B] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E1A14] pb-3">
            <div>
              <h4 className="text-sm font-bold text-[#F5F5F5]">AI Brain Tool Integration & Execution Ledger</h4>
              <p className="text-xs text-[#8A8A8A]">
                Live visibility into every drawing tool connected to the AI Brain analytical engine and chart overlay renderer.
              </p>
            </div>
            <button
              type="button"
              onClick={loadPreferences}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#050505] px-2.5 py-1.5 text-xs font-medium text-[#E5E5E5] hover:border-[#D4AF37]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Status
            </button>
          </div>

          <div className="overflow-x-auto rounded border border-[#1E1A14]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1E1A14] bg-[#050505] text-[10px] font-mono uppercase text-[#8A8A8A]">
                  <th className="py-2 px-3">Tool</th>
                  <th className="py-2 px-3">AI Calc</th>
                  <th className="py-2 px-3">Chart Render</th>
                  <th className="py-2 px-3">Parameters</th>
                  <th className="py-2 px-3">Visual Style</th>
                  <th className="py-2 px-3">Last Execution Status</th>
                  <th className="py-2 px-3">Last Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#16130E]">
                {AI_TOOL_KEYS.map((key) => {
                  const t = aiChartTools[key];
                  const st = toolStats[key];
                  return (
                    <tr key={key} className="hover:bg-[#110F0B]">
                      <td className="py-2 px-3 font-medium text-[#F5F5F5]">{t.label}</td>
                      <td className="py-2 px-3 font-mono">
                        <span className={t.calcEnabled ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
                          {t.calcEnabled ? 'ENABLED' : 'DISABLED'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono">
                        <span className={t.renderEnabled ? 'text-[#F5D76E]' : 'text-[#8A8A8A]'}>
                          {t.renderEnabled ? 'VISIBLE' : 'HIDDEN'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-[#A6A6A6] tabular-nums">
                        LB:{t.params?.swingLookback ?? '-'} · Str≥{t.params?.minStrength ?? '-'} · Max:{t.params?.maxCount ?? '-'}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-[#E5E5E5]">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-sm border border-white/20"
                            style={{ backgroundColor: t.color }}
                          />
                          {t.color} · {t.lineThickness}px {t.lineStyle} · {Math.round(t.opacity * 100)}%
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-[#E5E5E5]">
                        {st?.lastStatus || 'IDLE'} ({st?.detectedCount ?? 0} det / {st?.renderedCount ?? 0} ren)
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-[#8A8A8A] tabular-nums">
                        {st?.lastUpdatedAt ? new Date(st.lastUpdatedAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
