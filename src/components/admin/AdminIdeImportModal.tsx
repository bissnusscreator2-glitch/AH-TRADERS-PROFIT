import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileArchive,
  FolderUp,
  History,
  RefreshCw,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { IdeImportHistoryRecord, IdeImportPreview } from './AdminIdeTypes';

interface Props {
  defaultDestination: string;
  onImported: () => void;
  onLog: (line: string) => void;
}

export default function AdminIdeImportPanel({ defaultDestination, onImported, onLog }: Props) {
  const [destination, setDestination] = useState(defaultDestination || '');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [relativePaths, setRelativePaths] = useState<string[]>([]);
  const [preview, setPreview] = useState<IdeImportPreview | null>(null);
  const [decisions, setDecisions] = useState<Record<string, 'import' | 'replace' | 'rename' | 'skip'>>({});
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [importName, setImportName] = useState('');
  const [history, setHistory] = useState<IdeImportHistoryRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDestination(defaultDestination || '');
  }, [defaultDestination]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; history: IdeImportHistoryRecord[] }>('/api/admin/ide/import/history');
      setHistory(res.history || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const runPreview = async (files: File[], rels: string[], dest: string) => {
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    setConfirmOverwrite(false);
    try {
      const fd = new FormData();
      fd.append('destination', dest);
      fd.append('relativePaths', JSON.stringify(rels));
      for (const f of files) fd.append('files', f, f.name);
      const res = await apiFetch<{ ok: boolean; preview: IdeImportPreview }>('/api/admin/ide/import/preview', {
        method: 'POST',
        body: fd,
        signal: AbortSignal.timeout(45_000),
      });
      setPreview(res.preview);
      const initDec: Record<string, 'import' | 'replace' | 'rename' | 'skip'> = {};
      for (const it of res.preview.items) {
        initDec[it.targetPath] = it.selectedAction;
      }
      setDecisions(initDec);
      setImportName(res.preview.mode === 'zip' ? files[0]?.name || 'ZIP Import' : `${files.length} file(s)`);
      onLog(`[IMPORT] Previewed ${res.preview.totalFiles} item(s) -> /${dest || ''} (${res.preview.duplicates} dup, ${res.preview.blocked} blocked).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePickedFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const rels = files.map((f) => {
      const withRel = f as File & { webkitRelativePath?: string };
      return withRel.webkitRelativePath && withRel.webkitRelativePath.trim()
        ? withRel.webkitRelativePath
        : f.name;
    });
    setSelectedFiles(files);
    setRelativePaths(rels);
    void runPreview(files, rels, destination);
  };

  const handleApply = async () => {
    if (!preview || selectedFiles.length === 0) return;
    const hasReplace = Object.entries(decisions).some(([target, act]) => {
      const item = preview.items.find((i) => i.targetPath === target);
      return item?.status === 'DUPLICATE' && act === 'replace';
    });
    if (hasReplace && !confirmOverwrite) {
      setError('Check the overwrite confirmation box before replacing existing files.');
      return;
    }

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const fd = new FormData();
      fd.append('destination', destination);
      fd.append('relativePaths', JSON.stringify(relativePaths));
      fd.append('decisions', JSON.stringify(decisions));
      fd.append('confirmOverwrite', String(confirmOverwrite));
      fd.append('importName', importName);
      for (const f of selectedFiles) fd.append('files', f, f.name);
      const res = await apiFetch<{ ok: boolean; record: IdeImportHistoryRecord }>('/api/admin/ide/import/apply', {
        method: 'POST',
        body: fd,
        signal: AbortSignal.timeout(60_000),
      });
      const r = res.record;
      setSuccess(`Import ${r.status}: ${r.importedFiles} imported, ${r.skippedFiles} skipped, ${r.failedFiles} failed.`);
      onLog(`[IMPORT] Applied "${r.name}": ${r.importedFiles} ok / ${r.skippedFiles} skipped / ${r.failedFiles} failed.`);
      setPreview(null);
      setSelectedFiles([]);
      setRelativePaths([]);
      await loadHistory();
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import apply failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-2.5 space-y-3 text-xs font-mono text-[#E5E5E5] overflow-y-auto h-full">
      <div className="text-[10px] uppercase tracking-wider text-[#F5D76E] font-bold flex items-center gap-1.5">
        <Upload className="w-3.5 h-3.5" />
        <span>File Upload &amp; Import</span>
      </div>

      <div>
        <label className="block text-[10px] text-[#A6A6A6] mb-1">Destination Folder (relative to project root)</label>
        <input
          type="text"
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder="e.g. src/components or server"
          className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] text-[11px] focus:outline-none focus:border-[#D4AF37]"
        />
      </div>

      {/* Drag & drop zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handlePickedFiles(e.dataTransfer.files);
        }}
        className={`rounded border border-dashed p-3 text-center space-y-2 transition-colors ${
          dragging ? 'border-[#D4AF37] bg-[#1A1710]' : 'border-[#302719] bg-[#080808]'
        }`}
      >
        <FileArchive className="w-5 h-5 mx-auto text-[#D4AF37]" />
        <div className="text-[11px] text-[#A6A6A6]">
          Drag &amp; drop source files or a <code className="text-[#F5D76E]">.zip</code> archive
        </div>
        <div className="flex flex-wrap justify-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#14120D] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer inline-flex items-center gap-1"
          >
            <Upload className="w-3 h-3" />
            <span>Files / ZIP</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => folderInputRef.current?.click()}
            className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] text-[10px] cursor-pointer inline-flex items-center gap-1"
          >
            <FolderUp className="w-3 h-3" />
            <span>Folder</span>
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            handlePickedFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          className="hidden"
          {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
          onChange={(e) => {
            handlePickedFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {error && (
        <div className="p-2 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A] text-[10px] flex items-start gap-1.5">
          <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-2 rounded border border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F] text-[10px] flex items-start gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{success}</span>
        </div>
      )}

      {preview && (
        <div className="rounded border border-[#D4AF37]/40 bg-[#0A0A0A] p-2.5 space-y-2">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-bold text-[#F5D76E]">IMPORT PREVIEW ({preview.mode.toUpperCase()})</span>
            <button
              type="button"
              onClick={() => {
                setPreview(null);
                setSelectedFiles([]);
              }}
              className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              Clear
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1 text-[10px] text-[#A6A6A6]">
            <div>Files: <span className="text-[#F5F5F5]">{preview.totalFiles}</span></div>
            <div>Size: <span className="text-[#F5F5F5]">{(preview.totalBytes / 1024).toFixed(1)} KB</span></div>
            <div>Duplicates: <span className={preview.duplicates ? 'text-[#FBBF24]' : 'text-[#00D68F]'}>{preview.duplicates}</span></div>
            <div>Blocked: <span className={preview.blocked ? 'text-[#FF4D5A]' : 'text-[#00D68F]'}>{preview.blocked}</span></div>
          </div>

          {preview.secretWarnings.length > 0 && (
            <div className="p-1.5 rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[#FBBF24] text-[10px] flex items-start gap-1">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{preview.secretWarnings.length} possible credential pattern(s) detected. Review before committing.</span>
            </div>
          )}

          <div className="max-h-44 overflow-y-auto space-y-1 border-t border-[#302719] pt-1.5">
            {preview.items.map((it) => (
              <div key={it.targetPath} className="p-1.5 rounded bg-[#050505] border border-[#221D15] space-y-1 text-[10px]">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[#F5F5F5]" title={it.targetPath}>{it.targetPath}</span>
                  <span
                    className={`px-1 rounded text-[9px] shrink-0 ${
                      it.status === 'NEW'
                        ? 'bg-[#0B1C16] text-[#00D68F]'
                        : it.status === 'DUPLICATE'
                          ? 'bg-[#291F09] text-[#FBBF24]'
                          : 'bg-[#1F0B0D] text-[#FF4D5A]'
                    }`}
                  >
                    {it.status}
                  </span>
                </div>
                {it.reason && <div className="text-[9px] text-[#A6A6A6]">{it.reason}</div>}
                {it.secretFindings.length > 0 && (
                  <div className="text-[9px] text-[#FBBF24]">Secrets: {it.secretFindings.join(', ')}</div>
                )}
                {(it.status === 'NEW' || it.status === 'DUPLICATE') && (
                  <select
                    value={decisions[it.targetPath] || it.selectedAction}
                    onChange={(e) =>
                      setDecisions((prev) => ({
                        ...prev,
                        [it.targetPath]: e.target.value as 'import' | 'replace' | 'rename' | 'skip',
                      }))
                    }
                    className="h-6 px-1 rounded bg-[#111] border border-[#302719] text-[10px] text-[#E5E5E5]"
                  >
                    {it.status === 'NEW' && <option value="import">Import</option>}
                    {it.status === 'DUPLICATE' && <option value="replace">Replace (backup first)</option>}
                    {it.status === 'DUPLICATE' && <option value="rename">Rename (.import_N)</option>}
                    <option value="skip">Skip</option>
                  </select>
                )}
              </div>
            ))}
          </div>

          {preview.duplicates > 0 && (
            <label className="flex items-center gap-1.5 text-[10px] text-[#FBBF24] cursor-pointer">
              <input
                type="checkbox"
                checked={confirmOverwrite}
                onChange={(e) => setConfirmOverwrite(e.target.checked)}
              />
              <span>Confirm replacing duplicate files (automatic backup saved)</span>
            </label>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleApply()}
            className="w-full h-7 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold text-[11px] cursor-pointer disabled:opacity-40"
          >
            {busy ? 'Importing...' : 'Apply Import to Dev Workspace'}
          </button>
          <div className="text-[9px] text-[#A6A6A6] flex items-start gap-1">
            <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 text-[#D4AF37]" />
            <span>Writes to dev workspace only. Commit to GitHub &amp; deploy via Vercel Preview to publish.</span>
          </div>
        </div>
      )}

      {/* Import History */}
      <div className="space-y-1.5 pt-2 border-t border-[#302719]">
        <div className="flex items-center justify-between text-[10px] text-[#A6A6A6]">
          <span className="inline-flex items-center gap-1 font-bold text-[#E5E5E5]">
            <History className="w-3 h-3 text-[#D4AF37]" />
            Import History ({history.length})
          </span>
          <button type="button" onClick={() => void loadHistory()} className="hover:text-[#F5D76E] cursor-pointer">
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>
        {history.length === 0 ? (
          <div className="text-[10px] text-[#7A7A7A]">No imports recorded yet.</div>
        ) : (
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {history.map((h) => (
              <div key={h.id} className="p-1.5 rounded bg-[#080808] border border-[#221D15] text-[10px] space-y-0.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-[#F5F5F5] truncate">{h.name}</span>
                  <span className={h.status === 'COMPLETED' ? 'text-[#00D68F]' : h.status === 'FAILED' ? 'text-[#FF4D5A]' : 'text-[#FBBF24]'}>
                    {h.status}
                  </span>
                </div>
                <div className="text-[9px] text-[#A6A6A6]">
                  {h.admin} · {h.destination} · {h.importedFiles} ok / {h.skippedFiles} skip / {h.failedFiles} fail
                </div>
                <div className="text-[9px] text-[#7A7A7A]">{new Date(h.createdAt).toLocaleString()}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
