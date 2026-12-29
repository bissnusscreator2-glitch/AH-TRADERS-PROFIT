import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Cpu, RefreshCw } from 'lucide-react';
import type {
  AiChartToolKey,
  AiToolExecutionStatus,
  AiToolParameters,
} from '../../shared/aiChartTools';
import { apiFetch } from '../lib/api';

interface BrainToolStatusRow {
  key: AiChartToolKey;
  label: string;
  category: string;
  calcEnabled: boolean;
  renderEnabled: boolean;
  params: AiToolParameters;
  visual: {
    color: string;
    lineThickness: 1 | 2 | 3;
    lineStyle: 'solid' | 'dashed' | 'dotted';
    opacity: number;
  };
  execution: AiToolExecutionStatus;
}

interface AiBrainToolsSummaryCardProps {
  compact?: boolean;
}

export const AiBrainToolsSummaryCard: React.FC<AiBrainToolsSummaryCardProps> = ({
  compact = false,
}) => {
  const [expanded, setExpanded] = useState(!compact);
  const [tools, setTools] = useState<BrainToolStatusRow[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; tools?: BrainToolStatusRow[] }>(
        '/api/ai-brain/tools-status'
      );
      if (Array.isArray(res?.tools)) {
        setTools(res.tools);
      }
    } catch {
      // Ignore unauthorized or offline transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onVisualChanged = () => {
      refresh();
    };
    window.addEventListener('ah-user-visual-prefs-changed', onVisualChanged);
    return () => {
      window.removeEventListener('ah-user-visual-prefs-changed', onVisualChanged);
    };
  }, [refresh]);

  if (tools.length === 0 && loading) return null;

  const calcEnabledCount = tools.filter((t) => t.calcEnabled).length;
  const renderEnabledCount = tools.filter((t) => t.renderEnabled).length;
  const detectedToolsCount = tools.filter((t) => (t.execution?.detectedCount ?? 0) > 0).length;

  return (
    <div className="rounded border border-[#302719] bg-[#0B0B0B] p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Cpu className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] font-mono font-bold text-[#F5D76E] truncate">
              AI BRAIN DRAWING TOOLS ENGINE
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6] tabular-nums">
              Calc ON: {calcEnabledCount}/{tools.length} · Chart Render ON: {renderEnabledCount}/{tools.length} · Active Detections: {detectedToolsCount}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="h-6 px-2 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#E5E5E5] inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="h-6 px-2 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{expanded ? 'Hide Matrix' : 'Inspect All Tools'}</span>
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="max-h-[260px] overflow-y-auto overflow-x-auto rounded border border-[#1E1A14] bg-[#050505]">
          <table className="w-full text-left border-collapse text-[10px] font-mono">
            <thead>
              <tr className="border-b border-[#1E1A14] text-[#8A8A8A] uppercase">
                <th className="py-1.5 px-2">Tool</th>
                <th className="py-1.5 px-2">Calc</th>
                <th className="py-1.5 px-2">Render</th>
                <th className="py-1.5 px-2">Params</th>
                <th className="py-1.5 px-2">Visual</th>
                <th className="py-1.5 px-2">Last Status</th>
                <th className="py-1.5 px-2">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#14110C]">
              {tools.map((row) => (
                <tr key={row.key} className="hover:bg-[#100E0A]">
                  <td className="py-1.5 px-2 text-[#F5F5F5] whitespace-nowrap">{row.label}</td>
                  <td className="py-1.5 px-2 whitespace-nowrap">
                    <span className={row.calcEnabled ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
                      {row.calcEnabled ? 'ON' : 'OFF'}
                    </span>
                  </td>
                  <td className="py-1.5 px-2 whitespace-nowrap">
                    <span className={row.renderEnabled ? 'text-[#F5D76E]' : 'text-[#8A8A8A]'}>
                      {row.renderEnabled ? 'SHOW' : 'HIDE'}
                    </span>
                  </td>
                  <td className="py-1.5 px-2 text-[#A6A6A6] tabular-nums whitespace-nowrap">
                    LB:{row.params?.swingLookback ?? '-'} · Str≥{row.params?.minStrength ?? '-'}
                  </td>
                  <td className="py-1.5 px-2 text-[#E5E5E5] whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="inline-block h-2 w-2 rounded-xs border border-white/20"
                        style={{ backgroundColor: row.visual.color }}
                      />
                      {row.visual.color} · {row.visual.lineThickness}px {row.visual.lineStyle} · {Math.round(row.visual.opacity * 100)}%
                    </span>
                  </td>
                  <td className="py-1.5 px-2 text-[#E5E5E5] whitespace-nowrap">
                    {row.execution?.lastStatus || 'IDLE'} ({row.execution?.detectedCount ?? 0}/{row.execution?.renderedCount ?? 0})
                  </td>
                  <td className="py-1.5 px-2 text-[#8A8A8A] tabular-nums whitespace-nowrap">
                    {row.execution?.lastUpdatedAt
                      ? new Date(row.execution.lastUpdatedAt).toLocaleTimeString()
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default AiBrainToolsSummaryCard;
