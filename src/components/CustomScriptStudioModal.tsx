import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Code2,
  Copy,
  FileCode2,
  FolderOpen,
  Layers,
  Play,
  Plus,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  INDIE_V5_OVERLAY_TEMPLATE,
  INDIE_V5_PANE_RSI_TEMPLATE,
  validateAndCompileIndieV5,
  type IndieCompileResult,
} from '../../shared/indieV5';
import { IndieCodeEditor } from './IndieCodeEditor';
import type { PublishedCustomIndicatorRuntime } from '../types/admin';
import type { Timeframe } from '../types/trading';
import {
  getEffectiveCustomIndicatorPref,
  saveUserCustomIndicatorPref,
} from '../lib/indicatorSandbox';

export interface CustomIndicatorAttachmentInfo {
  attached: boolean;
  paneIndex: number;
  seriesCount: number;
  pointsCount: number;
  placement: 'OVERLAY' | 'PANE';
  error?: string;
}

interface CustomScriptStudioModalProps {
  open: boolean;
  onClose: () => void;
  symbol: string;
  timeframe: Timeframe;
  userIndicators: PublishedCustomIndicatorRuntime[];
  initialEditIndicatorId?: string | null;
  attachmentStatus?: Record<string, CustomIndicatorAttachmentInfo>;
  indicatorErrors?: Record<string, string>;
  onScriptsChanged: () => void;
}

export const CustomScriptStudioModal: React.FC<CustomScriptStudioModalProps> = ({
  open,
  onClose,
  symbol,
  timeframe,
  userIndicators,
  initialEditIndicatorId,
  attachmentStatus = {},
  indicatorErrors = {},
  onScriptsChanged,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [scriptName, setScriptName] = useState<string>('');
  const [sourceCode, setSourceCode] = useState<string>(INDIE_V5_OVERLAY_TEMPLATE);
  const [busyAction, setBusyAction] = useState<'validate' | 'compile' | 'save' | null>(null);
  const [serverResult, setServerResult] = useState<{
    ok: boolean;
    message: string;
    compile?: IndieCompileResult;
    seriesCount?: number;
    pointsCount?: number;
    sampleBars?: number;
    durationMs?: number;
  } | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialEditIndicatorId) {
      const target = userIndicators.find((i) => i.id === initialEditIndicatorId);
      if (target) {
        setEditingId(target.id);
        setScriptName(target.name);
        setSourceCode(target.source || INDIE_V5_OVERLAY_TEMPLATE);
        setServerResult(null);
        setStatusBanner(null);
        return;
      }
    }
    if (!editingId && userIndicators.length > 0 && !sourceCode.trim()) {
      setSourceCode(INDIE_V5_OVERLAY_TEMPLATE);
    }
  }, [open, initialEditIndicatorId, userIndicators]);

  const liveCompile = useMemo(() => validateAndCompileIndieV5(sourceCode), [sourceCode]);

  if (!open) return null;

  const activeCompile = serverResult?.compile || liveCompile;
  const effectiveNamePlaceholder = activeCompile.metadata.name || 'Custom Indie v5 Indicator';

  const startNewScript = (templateCode: string) => {
    setEditingId(null);
    setScriptName('');
    setSourceCode(templateCode);
    setServerResult(null);
    setStatusBanner(null);
  };

  const loadScriptForEdit = (ind: PublishedCustomIndicatorRuntime) => {
    setEditingId(ind.id);
    setScriptName(ind.name);
    setSourceCode(ind.source || INDIE_V5_OVERLAY_TEMPLATE);
    setServerResult(null);
    setStatusBanner(null);
  };

  const handlePasteClipboard = async () => {
    try {
      if (!navigator.clipboard?.readText) {
        setStatusBanner('Clipboard access unavailable in this browser — paste directly with Ctrl/Cmd+V.');
        return;
      }
      const txt = await navigator.clipboard.readText();
      if (txt) {
        setSourceCode(txt);
        setServerResult(null);
        setStatusBanner('Script pasted from clipboard.');
      }
    } catch {
      setStatusBanner('Clipboard read blocked by browser — paste directly inside the editor.');
    }
  };

  const handleImportFile = async (evt: React.ChangeEvent<HTMLInputElement>) => {
    const file = evt.target.files?.[0];
    evt.target.value = '';
    if (!file) return;
    const text = await file.text();
    setSourceCode(text);
    if (!scriptName.trim()) {
      setScriptName(file.name.replace(/\.(indie|py|txt)$/i, ''));
    }
    setServerResult(null);
    setStatusBanner(`Loaded "${file.name}".`);
  };

  const handleServerValidate = async (mode: 'validate' | 'compile') => {
    setBusyAction(mode);
    setStatusBanner(null);
    try {
      const endpoint =
        mode === 'compile' ? '/api/custom-indicators/compile' : '/api/custom-indicators/validate';
      const res = await apiFetch<{
        ok: boolean;
        compile: IndieCompileResult;
        runtimeOk: boolean;
        sampleBars: number;
        seriesCount: number;
        pointsCount: number;
        durationMs?: number;
        error?: string;
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          source: sourceCode,
          symbol,
          timeframe,
        }),
      });
      setServerResult({
        ok: Boolean(res.ok),
        message: res.ok
          ? `Compiled & executed (${res.seriesCount} series, ${res.pointsCount} points across ${res.sampleBars} bars in ${res.durationMs ?? 0}ms).`
          : res.error || 'Validation failed.',
        compile: res.compile,
        seriesCount: res.seriesCount,
        pointsCount: res.pointsCount,
        sampleBars: res.sampleBars,
        durationMs: res.durationMs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Validation request failed.';
      setServerResult({
        ok: false,
        message: msg,
        compile: liveCompile,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAndAdd = async () => {
    setBusyAction('save');
    setStatusBanner(null);
    try {
      if (editingId) {
        const res = await apiFetch<{ ok: boolean; indicator: PublishedCustomIndicatorRuntime }>(
          `/api/custom-indicators/${editingId}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              name: scriptName.trim() || effectiveNamePlaceholder,
              source: sourceCode,
              enabled: true,
              symbol,
              timeframe,
            }),
          }
        );
        const savedInd = res.indicator;
        const currentPref = getEffectiveCustomIndicatorPref(savedInd);
        saveUserCustomIndicatorPref(savedInd.key, {
          ...currentPref,
          enabled: true,
          params: { ...savedInd.defaultParams },
          style: { ...savedInd.defaultStyle, visible: true },
        });
        window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
        onScriptsChanged();
        setStatusBanner(`Updated "${savedInd.name}" (v${savedInd.version}) & applied to chart.`);
      } else {
        const res = await apiFetch<{
          ok: boolean;
          indicator: PublishedCustomIndicatorRuntime;
          compile: IndieCompileResult;
          runtimeSummary?: { sampleBars: number; seriesCount: number; pointsCount: number };
        }>('/api/custom-indicators', {
          method: 'POST',
          body: JSON.stringify({
            name: scriptName.trim() || effectiveNamePlaceholder,
            source: sourceCode,
            enabled: true,
            symbol,
            timeframe,
          }),
        });
        const savedInd = res.indicator;
        saveUserCustomIndicatorPref(savedInd.key, {
          enabled: true,
          params: { ...savedInd.defaultParams },
          style: { ...savedInd.defaultStyle, visible: true },
        });
        window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
        onScriptsChanged();
        setEditingId(savedInd.id);
        setScriptName(savedInd.name);
        setServerResult({
          ok: true,
          message: `Saved & attached "${savedInd.name}" (${res.runtimeSummary?.seriesCount ?? 1} series, ${res.runtimeSummary?.pointsCount ?? 0} points).`,
          compile: res.compile,
          seriesCount: res.runtimeSummary?.seriesCount,
          pointsCount: res.runtimeSummary?.pointsCount,
          sampleBars: res.runtimeSummary?.sampleBars,
        });
        setStatusBanner(`"${savedInd.name}" saved and added to live chart.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save script.';
      setStatusBanner(msg);
      setServerResult({
        ok: false,
        message: msg,
        compile: liveCompile,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleEnabled = async (ind: PublishedCustomIndicatorRuntime) => {
    const pref = getEffectiveCustomIndicatorPref(ind);
    const nextEnabled = !pref.enabled;
    saveUserCustomIndicatorPref(ind.key, {
      ...pref,
      enabled: nextEnabled,
    });
    window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
    try {
      await apiFetch(`/api/custom-indicators/${ind.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      onScriptsChanged();
    } catch {
      // local preference already toggled cleanly
    }
  };

  const handleDuplicate = async (ind: PublishedCustomIndicatorRuntime) => {
    setBusyAction('save');
    try {
      const res = await apiFetch<{ ok: boolean; indicator: PublishedCustomIndicatorRuntime }>(
        '/api/custom-indicators',
        {
          method: 'POST',
          body: JSON.stringify({
            name: `${ind.name} Copy`,
            source: ind.source || INDIE_V5_OVERLAY_TEMPLATE,
            enabled: true,
            symbol,
            timeframe,
          }),
        }
      );
      saveUserCustomIndicatorPref(res.indicator.key, {
        enabled: true,
        params: { ...res.indicator.defaultParams },
        style: { ...res.indicator.defaultStyle, visible: true },
      });
      window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
      onScriptsChanged();
      setEditingId(res.indicator.id);
      setScriptName(res.indicator.name);
      setSourceCode(res.indicator.source || sourceCode);
      setStatusBanner(`Duplicated "${ind.name}".`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Duplicate failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async (ind: PublishedCustomIndicatorRuntime) => {
    try {
      await apiFetch(`/api/custom-indicators/${ind.id}`, { method: 'DELETE' });
      const pref = getEffectiveCustomIndicatorPref(ind);
      saveUserCustomIndicatorPref(ind.key, { ...pref, enabled: false });
      window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
      if (editingId === ind.id) {
        setEditingId(null);
        setScriptName('');
      }
      onScriptsChanged();
      setStatusBanner(`Deleted "${ind.name}".`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[78] flex items-center justify-center bg-black/80 p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-6xl max-h-[92vh] flex flex-col rounded-lg border border-[#D4AF37] bg-[#090909] text-[#F5F5F5] shadow-2xl overflow-hidden"
      >
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#302719] bg-[#120F07]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/50 flex items-center justify-center text-[#F5D76E]">
              <Code2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm sm:text-base font-bold text-[#F5D76E]">
                Custom Indicator Studio · Indie v5
              </h2>
              <p className="text-[11px] text-[#A6A6A6]">
                Paste or write single-file Indie v5 scripts (<span className="font-mono text-[#D4AF37]"># indie:lang_version = 5</span>) for {symbol} ({timeframe})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded border border-[#302719] hover:border-[#D4AF37] flex items-center justify-center text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main 2-column Layout */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Left: Saved User Scripts */}
          <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#302719] bg-[#0D0D0D] flex flex-col max-h-56 lg:max-h-none overflow-hidden">
            <div className="px-3 py-2.5 border-b border-[#302719] flex items-center justify-between gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-[#F5D76E]">
                My Scripts ({userIndicators.length})
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => startNewScript(INDIE_V5_OVERLAY_TEMPLATE)}
                  className="h-6 px-2 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/50 hover:bg-[#D4AF37] hover:text-[#050505] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Overlay MA
                </button>
                <button
                  type="button"
                  onClick={() => startNewScript(INDIE_V5_PANE_RSI_TEMPLATE)}
                  className="h-6 px-2 rounded bg-[#151515] border border-[#302719] hover:border-[#D4AF37] text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Pane RSI
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {userIndicators.length === 0 ? (
                <div className="p-4 rounded border border-dashed border-[#302719] text-center space-y-1.5 text-xs text-[#A6A6A6]">
                  <Sparkles className="w-5 h-5 text-[#D4AF37] mx-auto" />
                  <p>No custom Indie v5 scripts saved yet.</p>
                  <p className="text-[11px] text-[#7D7D7D]">
                    Use the editor on the right and click <span className="text-[#F5D76E]">Save &amp; Add to Chart</span>.
                  </p>
                </div>
              ) : (
                userIndicators.map((ind) => {
                  const pref = getEffectiveCustomIndicatorPref(ind);
                  const attach = attachmentStatus[ind.key];
                  const err = indicatorErrors[ind.key] || attach?.error;
                  const isEditing = editingId === ind.id;

                  return (
                    <div
                      key={ind.id}
                      className={`p-2.5 rounded border text-xs space-y-1.5 transition ${
                        isEditing
                          ? 'border-[#D4AF37] bg-[#161209]'
                          : 'border-[#302719] bg-[#060606] hover:border-[#504026]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={pref.enabled}
                            onChange={() => handleToggleEnabled(ind)}
                            className="accent-[#D4AF37] shrink-0"
                          />
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: pref.style.color || '#D4AF37' }}
                          />
                          <span className="font-semibold text-[#F5F5F5] truncate">{ind.name}</span>
                        </label>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#302719] text-[9px] font-mono text-[#F5D76E]">
                            {ind.placement}
                          </span>
                          <span className="px-1 py-0.5 rounded bg-[#121212] text-[9px] font-mono text-[#A6A6A6]">
                            v{ind.version}
                          </span>
                        </div>
                      </div>

                      {/* Attachment / Error Telemetry */}
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono">
                        {err ? (
                          <span className="text-[#FF6B77] truncate" title={err}>
                            Error: {err}
                          </span>
                        ) : pref.enabled ? (
                          attach?.attached ? (
                            <span className="text-[#00D68F]">
                              Attached · {attach.seriesCount} series · {attach.pointsCount} pts
                            </span>
                          ) : (
                            <span className="text-[#F5D76E]">Queued for chart render...</span>
                          )
                        ) : (
                          <span className="text-[#7D7D7D]">Disabled on chart</span>
                        )}

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => loadScriptForEdit(ind)}
                            className="px-1.5 py-0.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] cursor-pointer"
                            title="Edit Script"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicate(ind)}
                            className="p-1 rounded border border-[#302719] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
                            title="Duplicate"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(ind)}
                            className="p-1 rounded border border-[#302719] hover:border-[#FF4D5A] text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                            title="Delete Script"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Indie v5 Script Editor & Compiler Diagnostics */}
          <div className="lg:col-span-8 flex flex-col min-h-0 overflow-hidden bg-[#050505]">
            {/* Editor Toolbar */}
            <div className="px-3.5 py-2.5 border-b border-[#302719] flex flex-wrap items-center justify-between gap-2 bg-[#0B0B0B]">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <FileCode2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
                <input
                  type="text"
                  value={scriptName}
                  onChange={(e) => setScriptName(e.target.value)}
                  placeholder={effectiveNamePlaceholder}
                  className="h-8 flex-1 max-w-xs px-2.5 rounded border border-[#302719] focus:border-[#D4AF37] bg-[#050505] text-xs font-medium text-[#F5F5F5] outline-none"
                />
                <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#121212] text-[10px] font-mono text-[#F5D76E]">
                  {activeCompile.metadata.placement === 'PANE' ? 'SEPARATE PANE' : 'MAIN OVERLAY'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handlePasteClipboard}
                  className="h-7 px-2.5 rounded border border-[#302719] hover:border-[#D4AF37] bg-[#111111] text-[11px] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span>Paste</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-2.5 rounded border border-[#302719] hover:border-[#D4AF37] bg-[#111111] text-[11px] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span>Import</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".indie,.py,.txt"
                  onChange={handleImportFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => startNewScript(INDIE_V5_OVERLAY_TEMPLATE)}
                  className="h-7 px-2 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
                >
                  MA Template
                </button>
                <button
                  type="button"
                  onClick={() => startNewScript(INDIE_V5_PANE_RSI_TEMPLATE)}
                  className="h-7 px-2 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
                >
                  RSI Template
                </button>
              </div>
            </div>

            {/* Single-file Indie v5 Syntax-Highlighted Editor */}
            <div className="flex-1 min-h-[240px] max-h-[380px] p-2 bg-[#040404] border-b border-[#302719] flex">
              <IndieCodeEditor
                value={sourceCode}
                onChange={(next) => {
                  setSourceCode(next);
                  setServerResult(null);
                }}
                diagnostics={activeCompile.diagnostics}
                textareaRef={textareaRef}
                minHeightClass="min-h-[220px]"
                maxHeightClass="max-h-none"
                className="flex-1 w-full"
              />
            </div>

            {/* Compiler Metadata & Diagnostics Panel */}
            <div className="max-h-44 overflow-y-auto px-3.5 py-2.5 bg-[#0A0A0A] border-b border-[#302719] space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {activeCompile.ok ? (
                    <span className="inline-flex items-center gap-1.5 text-[#00D68F] font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        Valid Indie v5 · {activeCompile.metadata.plots.length} plot(s) ·{' '}
                        {activeCompile.metadata.paramsSchema.length} param(s)
                      </span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[#FF6B77] font-medium">
                      <TriangleAlert className="w-3.5 h-3.5" />
                      <span>
                        {activeCompile.diagnostics.filter((d) => d.severity === 'error').length} error(s) detected
                      </span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-[#A6A6A6]">
                  <span className="inline-flex items-center gap-1">
                    <Layers className="w-3 h-3 text-[#D4AF37]" />
                    {activeCompile.metadata.placement}
                  </span>
                  {activeCompile.metadata.hlines.length > 0 && (
                    <span>· {activeCompile.metadata.hlines.length} HLine(s)</span>
                  )}
                </div>
              </div>

              {serverResult && (
                <div
                  className={`px-2.5 py-1.5 rounded border text-[11px] font-mono ${
                    serverResult.ok
                      ? 'border-[#00D68F]/40 bg-[#071B13] text-[#7FF0C5]'
                      : 'border-[#FF4D5A]/45 bg-[#1B0B0E] text-[#FF8A93]'
                  }`}
                >
                  {serverResult.message}
                </div>
              )}

              {statusBanner && (
                <div className="px-2.5 py-1.5 rounded border border-[#D4AF37]/40 bg-[#171208] text-[11px] text-[#F5D76E]">
                  {statusBanner}
                </div>
              )}

              {activeCompile.diagnostics.length > 0 && (
                <div className="space-y-1.5">
                  {activeCompile.diagnostics.slice(0, 8).map((diag, i) => (
                    <div
                      key={`${diag.line || 0}_${i}`}
                      className={`p-2 rounded border text-[11px] ${
                        diag.severity === 'error'
                          ? 'border-[#FF4D5A]/45 bg-[#190B0E] text-[#FFB3B9]'
                          : 'border-[#D4AF37]/40 bg-[#171208] text-[#F5D76E]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase">
                        <span>{diag.severity}</span>
                        {diag.category && (
                          <span className="px-1 py-0.5 rounded bg-black/40">{diag.category}</span>
                        )}
                        {diag.line && (
                          <span>
                            Line {diag.line}
                            {diag.column ? `:${diag.column}` : ''}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5">{diag.message}</div>
                      {diag.suggestion && (
                        <div className="mt-0.5 text-[10px] text-[#A6A6A6]">
                          Fix: {diag.suggestion}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Footer Action Buttons */}
            <div className="px-3.5 py-2.5 bg-[#0D0D0D] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleServerValidate('validate')}
                  className="h-8 px-3 rounded border border-[#302719] hover:border-[#D4AF37] bg-[#141414] text-xs font-medium text-[#F5F5F5] cursor-pointer disabled:opacity-50"
                >
                  {busyAction === 'validate' ? 'Validating...' : 'Validate'}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleServerValidate('compile')}
                  className="h-8 px-3 rounded border border-[#D4AF37]/50 hover:border-[#D4AF37] bg-[#161209] text-xs font-medium text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{busyAction === 'compile' ? 'Compiling...' : 'Compile & Test'}</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || !liveCompile.ok}
                  onClick={handleSaveAndAdd}
                  className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-xs font-semibold text-[#050505] cursor-pointer disabled:opacity-45"
                >
                  {busyAction === 'save'
                    ? 'Saving...'
                    : editingId
                    ? 'Update & Apply to Chart'
                    : 'Save & Add to Chart'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
