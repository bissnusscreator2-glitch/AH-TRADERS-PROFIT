import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { DiffEditor, type OnMount } from '@monaco-editor/react';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Cloud,
  Copy,
  Edit3,
  FileCode2,
  FilePlus,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommit,
  History,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  RefreshCw,
  Replace,
  Rocket,
  Save,
  SaveAll,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
  Upload,
  WrapText,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { APP_THEME_CHANGE_EVENT, loadAppThemeMode, type AppThemeMode } from '../../lib/appTheme';
import AdminIdeImportPanel from './AdminIdeImportModal';
import AdminIdeAssistantPanel from './AdminIdeAssistantPanel';
import AdminIdeTerminalPanel from './AdminIdeTerminalPanel';
import type {
  AnalysisEngineRef,
  GitHubStatusInfo,
  IdeBackupRecord,
  IdeDeploymentRecord,
  IdeProblemRecord,
  IdeTab,
  IdeTerminalProfile,
  IdeTreeNode,
  LocalGitSummary,
  PowerShellBackendStatus,
  VercelStatusInfo,
} from './AdminIdeTypes';

type LeftView = 'EXPLORER' | 'SEARCH' | 'SOURCE_CONTROL' | 'IMPORT' | 'BACKUPS' | 'DEPLOY';
type BottomView = 'TERMINAL' | 'PROBLEMS' | 'OUTPUT' | 'GIT' | 'DEPLOYMENTS';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export default function AdminIdeWorkspace() {
  const [appThemeMode, setAppThemeMode] = useState<AppThemeMode>(() => loadAppThemeMode());
  const [tree, setTree] = useState<IdeTreeNode[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ src: true, server: true });
  const [selectedFolder, setSelectedFolder] = useState('');
  const [tabs, setTabs] = useState<IdeTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [leftView, setLeftView] = useState<LeftView>('EXPLORER');
  const [bottomView, setBottomView] = useState<BottomView>('TERMINAL');

  // Panel visibility, sizing, fullscreen & maximization
  const [showLeftPanel, setShowLeftPanel] = useState(true);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [showBottomPanel, setShowBottomPanel] = useState(true);
  const [bottomMaximized, setBottomMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [normalHeightPx, setNormalHeightPx] = useState<number>(720);
  const [wordWrap, setWordWrap] = useState<'off' | 'on'>('off');

  const [leftWidth, setLeftWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('ah_ide_left_w'));
      return Number.isFinite(n) && n >= 180 ? clamp(n, 180, 560) : 256;
    } catch {
      return 256;
    }
  });
  const [rightWidth, setRightWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('ah_ide_right_w'));
      return Number.isFinite(n) && n >= 240 ? clamp(n, 240, 580) : 320;
    } catch {
      return 320;
    }
  });
  const [bottomHeight, setBottomHeight] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('ah_ide_bottom_h'));
      return Number.isFinite(n) && n >= 130 ? clamp(n, 130, 560) : 250;
    } catch {
      return 250;
    }
  });

  // Statuses
  const [github, setGithub] = useState<GitHubStatusInfo | null>(null);
  const [vercel, setVercel] = useState<VercelStatusInfo | null>(null);
  const [localGit, setLocalGit] = useState<LocalGitSummary | null>(null);
  const [psStatus, setPsStatus] = useState<PowerShellBackendStatus | null>(null);
  const [activeBranch, setActiveBranch] = useState('development');
  const [analysisEngines, setAnalysisEngines] = useState<AnalysisEngineRef[]>([]);
  const [branches, setBranches] = useState<Array<{ name: string; sha: string; protected: boolean }>>([]);
  const [commits, setCommits] = useState<Array<{ sha: string; message: string; author: string; date: string; url: string }>>([]);
  const [deployments, setDeployments] = useState<IdeDeploymentRecord[]>([]);
  const [newBranchName, setNewBranchName] = useState('');
  const [commitMessage, setCommitMessage] = useState('');

  // Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMode, setSearchMode] = useState<'content' | 'name'>('content');
  const [searchResults, setSearchResults] = useState<Array<{ path: string; line?: number; column?: number; preview?: string }>>([]);

  // Backups & Diff
  const [backups, setBackups] = useState<IdeBackupRecord[]>([]);
  const [diffState, setDiffState] = useState<{
    title: string;
    original: string;
    modified: string;
    language: string;
    filePath: string;
  } | null>(null);

  // Problems & Terminal & Output
  const [problems, setProblems] = useState<IdeProblemRecord[]>([]);
  const [probSeverity, setProbSeverity] = useState('ALL');
  const [probSource, setProbSource] = useState('ALL');
  const [probQuery, setProbQuery] = useState('');
  const [pendingAiError, setPendingAiError] = useState<string | null>(null);
  const [outputLines, setOutputLines] = useState<string[]>([`[${new Date().toLocaleTimeString()}] AH Admin IDE initialized.`]);
  const [externalRunReq, setExternalRunReq] = useState<{ seq: number; command: string; profile?: IdeTerminalProfile } | null>(null);
  const runSeqRef = useRef(0);

  // Global feedback
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedFilePath, setCopiedFilePath] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const workspaceRowRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const pendingRevealRef = useRef<{ line: number; column: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const log = useCallback((line: string) => {
    setOutputLines((prev) => [`[${new Date().toLocaleTimeString()}] ${line}`, ...prev].slice(0, 300));
  }, []);

  const flash = useCallback((kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    log(`[${kind.toUpperCase()}] ${text}`);
  }, [log]);

  // Dynamically size normal mode to fill exact remaining viewport height without overflow
  const recalcHeight = useCallback(() => {
    if (isFullscreen || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const available = Math.floor(window.innerHeight - rect.top - 10);
    setNormalHeightPx(Math.max(540, available));
  }, [isFullscreen]);

  useEffect(() => {
    recalcHeight();
    window.addEventListener('resize', recalcHeight);
    const t = setTimeout(recalcHeight, 120);
    return () => {
      window.removeEventListener('resize', recalcHeight);
      clearTimeout(t);
    };
  }, [recalcHeight]);

  useEffect(() => {
    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<AppThemeMode>).detail;
      setAppThemeMode(detail === 'light' || detail === 'dark' ? detail : loadAppThemeMode());
    };
    window.addEventListener(APP_THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(APP_THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  // Real Fullscreen API + ESC exit support (preserves all open tabs & sessions)
  const enterFullscreen = useCallback(async () => {
    setIsFullscreen(true);
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Browser/iframe may restrict native Fullscreen API; full-viewport mode remains active.
    }
    setTimeout(() => editorRef.current?.layout(), 80);
  }, []);

  const exitFullscreen = useCallback(async () => {
    setIsFullscreen(false);
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      recalcHeight();
      editorRef.current?.layout();
    }, 80);
  }, [recalcHeight]);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  }, [isFullscreen, enterFullscreen, exitFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen((prev) => {
          if (prev) setTimeout(() => { recalcHeight(); editorRef.current?.layout(); }, 60);
          return false;
        });
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen && !document.fullscreenElement) {
        void exitFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen, exitFullscreen, recalcHeight]);

  // Persist panel sizes
  useEffect(() => {
    try { localStorage.setItem('ah_ide_left_w', String(Math.round(leftWidth))); } catch { /* ignore */ }
  }, [leftWidth]);
  useEffect(() => {
    try { localStorage.setItem('ah_ide_right_w', String(Math.round(rightWidth))); } catch { /* ignore */ }
  }, [rightWidth]);
  useEffect(() => {
    try { localStorage.setItem('ah_ide_bottom_h', String(Math.round(bottomHeight))); } catch { /* ignore */ }
  }, [bottomHeight]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const startDrag = (axis: 'left' | 'right' | 'bottom', e: React.MouseEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = leftWidth;
    const origRight = rightWidth;
    const origBottom = bottomHeight;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = axis === 'bottom' ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (mv: MouseEvent) => {
      const containerW = workspaceRowRef.current?.clientWidth || window.innerWidth;
      const containerH = rootRef.current?.clientHeight || window.innerHeight;
      if (axis === 'left') {
        const maxW = Math.max(200, Math.min(560, containerW - 360));
        setLeftWidth(clamp(origLeft + (mv.clientX - startX), 180, maxW));
      } else if (axis === 'right') {
        const maxW = Math.max(240, Math.min(600, containerW - 360));
        setRightWidth(clamp(origRight - (mv.clientX - startX), 240, maxW));
      } else {
        const maxH = Math.max(180, Math.floor(containerH * 0.78));
        setBottomHeight(clamp(origBottom - (mv.clientY - startY), 130, maxH));
      }
      editorRef.current?.layout();
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      editorRef.current?.layout();
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
  };

  // Layout sync whenever panels open/close
  useEffect(() => {
    const t = setTimeout(() => editorRef.current?.layout(), 40);
    return () => clearTimeout(t);
  }, [showLeftPanel, showRightPanel, showBottomPanel, bottomMaximized, isFullscreen]);

  // Data loaders
  const loadTree = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; tree: IdeTreeNode[] }>('/api/admin/ide/tree?depth=6');
      setTree(res.tree || []);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to read project tree.');
    }
  }, [flash]);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: boolean;
        config: { activeBranch: string };
        github: GitHubStatusInfo;
        vercel: VercelStatusInfo;
        analysisEngines: AnalysisEngineRef[];
      }>('/api/admin/ide/status');
      setActiveBranch(res.config?.activeBranch || 'development');
      setGithub(res.github);
      setVercel(res.vercel);
      setAnalysisEngines(res.analysisEngines || []);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to load IDE status.');
    }
  }, [flash]);

  const loadLocalGit = useCallback(async () => {
    try {
      const res = await apiFetch<LocalGitSummary & { ok: boolean }>('/api/admin/ide/git/local-status');
      setLocalGit(res);
    } catch {
      // non-fatal
    }
  }, []);

  const loadProblems = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (probSeverity !== 'ALL') qs.set('severity', probSeverity);
      if (probSource !== 'ALL') qs.set('source', probSource);
      if (probQuery.trim()) qs.set('q', probQuery.trim());
      const res = await apiFetch<{ ok: boolean; problems: IdeProblemRecord[] }>(`/api/admin/ide/problems?${qs}`);
      setProblems(res.problems || []);
    } catch {
      // non-fatal
    }
  }, [probSeverity, probSource, probQuery]);

  const loadBackups = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; backups: IdeBackupRecord[] }>('/api/admin/ide/backups');
      setBackups(res.backups || []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadDeployments = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; connected: boolean; deployments: IdeDeploymentRecord[] }>('/api/admin/ide/deployments');
      setDeployments(res.deployments || []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadGitHubDetails = useCallback(async () => {
    if (!github?.connected) return;
    try {
      const [bRes, cRes] = await Promise.all([
        apiFetch<{ ok: boolean; branches: Array<{ name: string; sha: string; protected: boolean }> }>('/api/admin/ide/github/branches'),
        apiFetch<{ ok: boolean; commits: Array<{ sha: string; message: string; author: string; date: string; url: string }> }>(
          `/api/admin/ide/github/commits?branch=${encodeURIComponent(activeBranch)}`
        ),
      ]);
      setBranches(bRes.branches || []);
      setCommits(cRes.commits || []);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'GitHub fetch failed.');
    }
  }, [github?.connected, activeBranch, flash]);

  useEffect(() => {
    void loadTree();
    void loadStatus();
    void loadLocalGit();
    void loadProblems();
    void loadBackups();
    void loadDeployments();
  }, [loadTree, loadStatus, loadLocalGit, loadProblems, loadBackups, loadDeployments]);

  useEffect(() => {
    if ((leftView === 'SOURCE_CONTROL' || bottomView === 'GIT') && github?.connected) {
      void loadGitHubDetails();
    }
  }, [leftView, bottomView, github?.connected, loadGitHubDetails]);

  const activeTab = useMemo(() => tabs.find((t) => t.path === activeTabPath) || null, [tabs, activeTabPath]);
  const dirtyCount = useMemo(() => tabs.filter((t) => t.dirty).length, [tabs]);

  const openFile = useCallback(
    async (filePath: string, line?: number, column?: number) => {
      setDiffState(null);
      if (bottomMaximized) setBottomMaximized(false);
      const existing = tabs.find((t) => t.path === filePath);
      if (existing) {
        setActiveTabPath(filePath);
        if (line && editorRef.current) {
          editorRef.current.revealLineInCenter(line);
          editorRef.current.setPosition({ lineNumber: line, column: column || 1 });
          editorRef.current.focus();
        } else if (line) {
          pendingRevealRef.current = { line, column: column || 1 };
        }
        return;
      }

      try {
        const res = await apiFetch<{
          ok: boolean;
          path: string;
          content: string;
          sha256: string;
          language: string;
          secretWarnings: Array<{ label: string; count: number }>;
        }>(`/api/admin/ide/file?path=${encodeURIComponent(filePath)}`);
        const tab: IdeTab = {
          path: res.path,
          name: res.path.split('/').pop() || res.path,
          content: res.content,
          savedContent: res.content,
          sha256: res.sha256,
          language: res.language,
          secretWarnings: res.secretWarnings || [],
          dirty: false,
        };
        setTabs((prev) => [...prev, tab]);
        setActiveTabPath(res.path);
        if (line) pendingRevealRef.current = { line, column: column || 1 };
        log(`[OPEN] ${res.path}`);
      } catch (err) {
        flash('err', err instanceof Error ? err.message : `Cannot open ${filePath}`);
      }
    },
    [tabs, bottomMaximized, flash, log]
  );

  const handleSaveActive = useCallback(async () => {
    if (!activeTab) return;
    setBusy(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        path: string;
        sha256: string;
        backupId: string | null;
        secretWarnings: Array<{ label: string; count: number }>;
      }>('/api/admin/ide/file', {
        method: 'PUT',
        body: JSON.stringify({
          path: activeTab.path,
          content: activeTab.content,
          expectedSha256: activeTab.sha256,
          reason: 'Manual edit in AH Admin IDE',
        }),
      });
      setTabs((prev) =>
        prev.map((t) =>
          t.path === activeTab.path
            ? { ...t, savedContent: t.content, sha256: res.sha256, secretWarnings: res.secretWarnings || [], dirty: false }
            : t
        )
      );
      flash('ok', `Saved ${res.path}${res.backupId ? ` (backup ${res.backupId})` : ''}`);
      void loadBackups();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  }, [activeTab, flash, loadBackups]);

  const handleSaveAll = useCallback(async () => {
    const dirtyTabs = tabs.filter((t) => t.dirty);
    if (dirtyTabs.length === 0) return;
    setBusy(true);
    let okCount = 0;
    const updatedMap = new Map<string, { sha256: string; secretWarnings: Array<{ label: string; count: number }> }>();
    try {
      for (const tab of dirtyTabs) {
        try {
          const res = await apiFetch<{
            ok: boolean;
            path: string;
            sha256: string;
            secretWarnings: Array<{ label: string; count: number }>;
          }>('/api/admin/ide/file', {
            method: 'PUT',
            body: JSON.stringify({
              path: tab.path,
              content: tab.content,
              expectedSha256: tab.sha256,
              reason: 'Save All in AH Admin IDE',
            }),
          });
          updatedMap.set(tab.path, { sha256: res.sha256, secretWarnings: res.secretWarnings || [] });
          okCount += 1;
        } catch (err) {
          flash('err', `Failed saving ${tab.path}: ${err instanceof Error ? err.message : 'Error'}`);
        }
      }
      if (updatedMap.size > 0) {
        setTabs((prev) =>
          prev.map((t) => {
            const u = updatedMap.get(t.path);
            return u ? { ...t, savedContent: t.content, sha256: u.sha256, secretWarnings: u.secretWarnings, dirty: false } : t;
          })
        );
        flash('ok', `Saved ${okCount}/${dirtyTabs.length} modified file(s).`);
        void loadBackups();
      }
    } finally {
      setBusy(false);
    }
  }, [tabs, flash, loadBackups]);

  const closeTab = (pathToClose: string) => {
    const tab = tabs.find((t) => t.path === pathToClose);
    if (tab?.dirty && !window.confirm(`Discard unsaved changes in "${tab.path}"?`)) return;
    const next = tabs.filter((t) => t.path !== pathToClose);
    setTabs(next);
    if (activeTabPath === pathToClose) {
      setActiveTabPath(next.length > 0 ? next[next.length - 1].path : null);
    }
  };

  const handleEditorMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      void handleSaveActive();
    });
    if (pendingRevealRef.current) {
      const { line, column } = pendingRevealRef.current;
      pendingRevealRef.current = null;
      setTimeout(() => {
        editor.revealLineInCenter(line);
        editor.setPosition({ lineNumber: line, column });
        editor.focus();
      }, 60);
    }
  };

  // Sync IDE problem diagnostics as inline Monaco error/warning squiggly markers on open file
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco || !activeTab) return;
    const model = editor.getModel();
    if (!model) return;

    const fileProblems = problems.filter(
      (p) => p.status === 'OPEN' && p.file && p.file.replace(/\\/g, '/') === activeTab.path.replace(/\\/g, '/')
    );
    const markers = fileProblems.map((p) => {
      const line = Math.max(1, p.line || 1);
      const col = Math.max(1, p.column || 1);
      return {
        startLineNumber: line,
        startColumn: col,
        endLineNumber: line,
        endColumn: col + 12,
        message: `${p.code}: ${p.message}`,
        severity:
          p.severity === 'ERROR'
            ? monaco.MarkerSeverity.Error
            : p.severity === 'WARNING'
            ? monaco.MarkerSeverity.Warning
            : monaco.MarkerSeverity.Info,
      };
    });
    monaco.editor.setModelMarkers(model, 'ah-ide-problems', markers);
  }, [problems, activeTab]);

  useEffect(() => {
    if (activeTabPath && pendingRevealRef.current && editorRef.current) {
      const { line, column } = pendingRevealRef.current;
      pendingRevealRef.current = null;
      setTimeout(() => {
        editorRef.current?.revealLineInCenter(line);
        editorRef.current?.setPosition({ lineNumber: line, column });
        editorRef.current?.focus();
      }, 40);
    }
  }, [activeTabPath]);

  const triggerEditorAction = (actionId: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    if (actionId === 'undo' || actionId === 'redo') {
      editor.trigger('toolbar', actionId, null);
    } else {
      const action = editor.getAction(actionId);
      if (action) void action.run();
    }
  };

  const runToolbarCommand = (command: string, profile: IdeTerminalProfile = 'server-checks') => {
    setShowBottomPanel(true);
    setBottomView('TERMINAL');
    runSeqRef.current += 1;
    setExternalRunReq({ seq: runSeqRef.current, command, profile });
  };

  const handleCreateFile = async () => {
    const defaultPrefix = selectedFolder ? `${selectedFolder}/` : '';
    const rel = window.prompt('New file path (relative to project root):', `${defaultPrefix}newFile.ts`);
    if (!rel || !rel.trim()) return;
    try {
      await apiFetch('/api/admin/ide/file', {
        method: 'PUT',
        body: JSON.stringify({ path: rel.trim(), content: '', createOnly: true, reason: 'Create file' }),
      });
      flash('ok', `Created ${rel.trim()}`);
      await loadTree();
      void openFile(rel.trim());
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create file.');
    }
  };

  const handleCreateFolder = async () => {
    const defaultPrefix = selectedFolder ? `${selectedFolder}/` : '';
    const rel = window.prompt('New folder path (relative to project root):', `${defaultPrefix}new-folder`);
    if (!rel || !rel.trim()) return;
    try {
      await apiFetch('/api/admin/ide/folder', { method: 'POST', body: JSON.stringify({ path: rel.trim() }) });
      flash('ok', `Created folder ${rel.trim()}`);
      await loadTree();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create folder.');
    }
  };

  const handleRenameMove = async (targetPath: string) => {
    const nextPath = window.prompt('Rename or move to (relative path):', targetPath);
    if (!nextPath || !nextPath.trim() || nextPath.trim() === targetPath) return;
    try {
      await apiFetch('/api/admin/ide/move', {
        method: 'POST',
        body: JSON.stringify({ from: targetPath, to: nextPath.trim() }),
      });
      setTabs((prev) =>
        prev.map((t) => (t.path === targetPath ? { ...t, path: nextPath.trim(), name: nextPath.trim().split('/').pop() || nextPath.trim() } : t))
      );
      if (activeTabPath === targetPath) setActiveTabPath(nextPath.trim());
      flash('ok', `Moved ${targetPath} -> ${nextPath.trim()}`);
      await loadTree();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Move failed.');
    }
  };

  const handlePasteFile = async (destFolder?: string) => {
    if (!copiedFilePath) return;
    const folder = (destFolder ?? selectedFolder).replace(/^\/+|\/+$/g, '');
    const fileName = copiedFilePath.split('/').pop() || copiedFilePath;
    const defaultDest = folder ? `${folder}/${fileName}` : fileName;
    const dest = window.prompt(`Paste copy of "${copiedFilePath}" to:`, defaultDest === copiedFilePath ? defaultDest.replace(/(\.[^./]+)$/, '.copy$1') : defaultDest);
    if (!dest || !dest.trim()) return;
    try {
      await apiFetch('/api/admin/ide/duplicate', {
        method: 'POST',
        body: JSON.stringify({ from: copiedFilePath, to: dest.trim() }),
      });
      flash('ok', `Pasted ${copiedFilePath} -> ${dest.trim()}`);
      await loadTree();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Paste failed.');
    }
  };

  const handleDelete = async (targetPath: string) => {
    if (!window.confirm(`Delete "${targetPath}"? A backup is saved for files, and deletion is logged.`)) return;
    try {
      await apiFetch('/api/admin/ide/entry', {
        method: 'DELETE',
        body: JSON.stringify({ path: targetPath, confirmed: true }),
      });
      setTabs((prev) => prev.filter((t) => t.path !== targetPath));
      if (activeTabPath === targetPath) setActiveTabPath(null);
      flash('ok', `Deleted ${targetPath}`);
      await loadTree();
      void loadBackups();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!searchQuery.trim()) return;
    try {
      const res = await apiFetch<{ ok: boolean; results: typeof searchResults }>(
        `/api/admin/ide/search?q=${encodeURIComponent(searchQuery.trim())}&mode=${searchMode}`
      );
      setSearchResults(res.results || []);
      log(`[SEARCH] "${searchQuery}" (${searchMode}): ${res.results.length} hit(s).`);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Search failed.');
    }
  };

  const handleRestoreBackup = async (bak: IdeBackupRecord) => {
    if (!window.confirm(`Restore "${bak.filePath}" from backup ${bak.id} (${new Date(bak.createdAt).toLocaleString()})? Current content will be backed up first.`)) return;
    try {
      await apiFetch(`/api/admin/ide/backups/${encodeURIComponent(bak.id)}/restore`, { method: 'POST' });
      flash('ok', `Restored ${bak.filePath} from ${bak.id}.`);
      setTabs((prev) => prev.filter((t) => t.path !== bak.filePath));
      void openFile(bak.filePath);
      void loadBackups();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Restore failed.');
    }
  };

  const handleDiffBackup = async (bak: IdeBackupRecord) => {
    try {
      if (bottomMaximized) setBottomMaximized(false);
      const [bakRes, curRes] = await Promise.all([
        apiFetch<{ ok: boolean; content: string }>(`/api/admin/ide/backups/${encodeURIComponent(bak.id)}`),
        apiFetch<{ ok: boolean; content: string; language: string }>(`/api/admin/ide/file?path=${encodeURIComponent(bak.filePath)}`),
      ]);
      setDiffState({
        title: `Backup ${bak.id} ↔ Current (${bak.filePath})`,
        original: bakRes.content,
        modified: curRes.content,
        language: curRes.language,
        filePath: bak.filePath,
      });
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Could not compare backup.');
    }
  };

  const handleCreateBranch = async () => {
    if (!newBranchName.trim()) return;
    try {
      const res = await apiFetch<{ ok: boolean; branch: string }>('/api/admin/ide/github/branch', {
        method: 'POST',
        body: JSON.stringify({ name: newBranchName.trim(), fromBranch: github?.defaultBranch }),
      });
      setActiveBranch(res.branch);
      setNewBranchName('');
      flash('ok', `Created & switched to GitHub branch "${res.branch}".`);
      void loadGitHubDetails();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Branch creation failed.');
    }
  };

  const handleCommitActiveFile = async () => {
    if (!activeTab) {
      flash('err', 'Open a file to commit.');
      return;
    }
    if (activeTab.dirty) {
      flash('err', 'Save the file first before committing to GitHub.');
      return;
    }
    try {
      const res = await apiFetch<{ ok: boolean; branch: string; commitSha: string; url: string }>('/api/admin/ide/github/commit', {
        method: 'POST',
        body: JSON.stringify({
          filePath: activeTab.path,
          branch: activeBranch,
          message: commitMessage.trim() || `Update ${activeTab.path} via AH Admin IDE`,
        }),
      });
      setCommitMessage('');
      flash('ok', `Committed ${res.commitSha} to ${res.branch}.`);
      void loadGitHubDetails();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'GitHub commit failed.');
    }
  };

  const handleUpdateProblem = async (id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') => {
    const reason = status === 'RESOLVED' ? window.prompt('Verification or resolution note (required):') : window.prompt('Acknowledgement reason (optional):') || '';
    if (status === 'RESOLVED' && !reason?.trim()) return;
    try {
      await apiFetch(`/api/admin/ide/problems/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, ackReason: reason?.trim() }),
      });
      void loadProblems();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Cannot update imported/external problem directly here.');
    }
  };

  const renderTree = (nodes: IdeTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isDir = node.type === 'directory';
      const isOpen = Boolean(expanded[node.path]);
      const isActive = activeTabPath === node.path;
      const isDirty = tabs.some((t) => t.path === node.path && t.dirty);
      return (
        <div key={node.path}>
          <div
            className={`group flex items-center gap-1 pr-1.5 py-0.5 text-[11px] font-mono cursor-pointer rounded ${
              isActive
                ? 'bg-[#D4AF37]/20 text-[#F5D76E]'
                : isDir && selectedFolder === node.path
                  ? 'bg-[#1A1710] text-[#F5D76E]'
                  : 'text-[#CCCCCC] hover:bg-[#161616]'
            }`}
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            onClick={() => {
              if (isDir) {
                setSelectedFolder(node.path);
                setExpanded((p) => ({ ...p, [node.path]: !p[node.path] }));
              } else {
                void openFile(node.path);
              }
            }}
          >
            {isDir ? (
              isOpen ? <ChevronDown className="w-3 h-3 shrink-0 text-[#A6A6A6]" /> : <ChevronRight className="w-3 h-3 shrink-0 text-[#A6A6A6]" />
            ) : (
              <span className="w-3 shrink-0" />
            )}
            {isDir ? (
              isOpen ? <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[#D4AF37]" /> : <Folder className="w-3.5 h-3.5 shrink-0 text-[#D4AF37]" />
            ) : (
              <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#8ECAE6]" />
            )}
            <span className="truncate flex-1">{node.name}</span>
            {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-[#F5D76E] shrink-0" title="Unsaved changes" />}
            <div className="hidden group-hover:flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
              <button type="button" title="Rename / Move" onClick={() => void handleRenameMove(node.path)} className="p-0.5 hover:text-[#F5D76E] cursor-pointer">
                <Edit3 className="w-2.5 h-2.5" />
              </button>
              {!isDir && (
                <button
                  type="button"
                  title="Copy File (for Paste)"
                  onClick={() => {
                    setCopiedFilePath(node.path);
                    flash('ok', `Copied "${node.path}" to IDE clipboard. Select a folder and click Paste.`);
                  }}
                  className="p-0.5 hover:text-[#F5D76E] cursor-pointer"
                >
                  <Copy className="w-2.5 h-2.5" />
                </button>
              )}
              {isDir && copiedFilePath && (
                <button
                  type="button"
                  title={`Paste "${copiedFilePath.split('/').pop()}" here`}
                  onClick={() => void handlePasteFile(node.path)}
                  className="p-0.5 text-[#00D68F] hover:text-white cursor-pointer"
                >
                  <ClipboardPaste className="w-2.5 h-2.5" />
                </button>
              )}
              <button type="button" title="Delete" onClick={() => void handleDelete(node.path)} className="p-0.5 hover:text-[#FF4D5A] cursor-pointer">
                <Trash2 className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>
          {isDir && isOpen && node.children && renderTree(node.children, depth + 1)}
        </div>
      );
    });

  const openErrorsCount = problems.filter((p) => p.status === 'OPEN' && p.severity === 'ERROR').length;
  const openProblemsCount = problems.filter((p) => p.status === 'OPEN').length;

  return (
    <div
      ref={rootRef}
      style={isFullscreen ? undefined : { height: `${normalHeightPx}px` }}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[9999] w-screen h-screen bg-[#060606] flex flex-col overflow-hidden'
          : 'w-full rounded-lg border border-[#302719] bg-[#060606] flex flex-col overflow-hidden min-h-[540px]'
      }
    >
      {/* Top IDE Toolbar */}
      <div className="h-11 px-2.5 bg-[#0D0D0D] border-b border-[#302719] flex items-center justify-between gap-2 text-xs font-mono shrink-0 overflow-x-auto">
        <div className="flex items-center gap-2 shrink-0">
          <span className="font-display font-bold text-[#F5D76E] flex items-center gap-1.5 whitespace-nowrap">
            <FileCode2 className="w-4 h-4 text-[#D4AF37]" />
            <span>AH ADMIN IDE</span>
          </span>
          <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] text-[10px] text-[#00D68F] inline-flex items-center gap-1 whitespace-nowrap">
            <GitBranch className="w-3 h-3" />
            <span>{activeBranch}</span>
          </span>
          <span
            className={`hidden sm:inline-flex px-2 py-0.5 rounded border text-[10px] whitespace-nowrap ${
              github?.connected
                ? 'border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F]'
                : 'border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24]'
            }`}
          >
            GitHub: {github?.connected ? github.repo : 'NOT CONNECTED'}
          </span>
          <span
            className={`hidden lg:inline-flex px-2 py-0.5 rounded border text-[10px] whitespace-nowrap ${
              psStatus?.connected
                ? 'border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F]'
                : 'border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24]'
            }`}
          >
            PS: {psStatus?.connected ? 'CONNECTED' : 'NOT CONNECTED'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={!activeTab || !activeTab.dirty || busy}
            onClick={() => void handleSaveActive()}
            className="h-7 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>
          {dirtyCount > 1 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveAll()}
              className="h-7 px-2.5 rounded border border-[#D4AF37]/70 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 whitespace-nowrap"
            >
              <SaveAll className="w-3.5 h-3.5" />
              <span>Save All ({dirtyCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => runToolbarCommand('npx tsc --noEmit', 'server-checks')}
            className="h-7 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] text-[10px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3 h-3 text-[#00D68F]" />
            <span>Typecheck</span>
          </button>
          <button
            type="button"
            onClick={() => runToolbarCommand('npm run build', 'server-checks')}
            className="h-7 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] text-[10px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Rocket className="w-3 h-3 text-[#F5D76E]" />
            <span>Build</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setLeftView('IMPORT');
              setShowLeftPanel(true);
            }}
            className="h-7 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] text-[10px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3 h-3 text-[#D4AF37]" />
            <span>Import</span>
          </button>

          <div className="h-4 w-px bg-[#302719] mx-0.5" />

          <button
            type="button"
            onClick={() => setShowLeftPanel((v) => !v)}
            title={showLeftPanel ? 'Hide Left Panel' : 'Show Left Panel'}
            className={`h-7 w-7 rounded border inline-flex items-center justify-center cursor-pointer ${showLeftPanel ? 'border-[#D4AF37]/60 text-[#F5D76E] bg-[#1A1710]' : 'border-[#302719] text-[#A6A6A6] hover:text-white'}`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowBottomPanel((v) => !v)}
            title={showBottomPanel ? 'Hide Bottom Panel' : 'Show Bottom Panel'}
            className={`h-7 w-7 rounded border inline-flex items-center justify-center cursor-pointer ${showBottomPanel ? 'border-[#D4AF37]/60 text-[#F5D76E] bg-[#1A1710]' : 'border-[#302719] text-[#A6A6A6] hover:text-white'}`}
          >
            <PanelBottom className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowRightPanel((v) => !v)}
            title={showRightPanel ? 'Hide AI Assistant' : 'Show AI Assistant'}
            className={`h-7 w-7 rounded border inline-flex items-center justify-center cursor-pointer ${showRightPanel ? 'border-[#D4AF37]/60 text-[#F5D76E] bg-[#1A1710]' : 'border-[#302719] text-[#A6A6A6] hover:text-white'}`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Full Screen (ESC)' : 'Enter Full Screen IDE'}
            className={`h-7 px-2.5 rounded border text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              isFullscreen
                ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF8A92] hover:bg-[#FF4D5A]/25'
                : 'border-[#D4AF37]/70 bg-[#1A1710] text-[#F5D76E] hover:bg-[#D4AF37] hover:text-[#050505]'
            }`}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{isFullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Bar */}
      {banner && (
        <div
          className={`px-3 py-1 text-[11px] font-mono flex items-center justify-between border-b shrink-0 ${
            banner.kind === 'ok'
              ? 'bg-[#0B1C16] border-[#00D68F]/40 text-[#00D68F]'
              : 'bg-[#1F0B0D] border-[#FF4D5A]/40 text-[#FF4D5A]'
          }`}
        >
          <span className="truncate">{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="cursor-pointer ml-2 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Three-Panel Split Workspace */}
      <div ref={workspaceRowRef} className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* Activity Bar */}
        <div className="w-10 bg-[#0A0A0A] border-r border-[#302719] flex flex-col items-center py-2 gap-1 shrink-0">
          {(
            [
              { id: 'EXPLORER', icon: Folder, title: 'Project Explorer' },
              { id: 'SEARCH', icon: Search, title: 'Search Code & Files' },
              { id: 'SOURCE_CONTROL', icon: GitBranch, title: 'Source Control (GitHub)' },
              { id: 'IMPORT', icon: Upload, title: 'Upload & Import Manager' },
              { id: 'BACKUPS', icon: History, title: 'Backups & Version History' },
              { id: 'DEPLOY', icon: Cloud, title: 'Preview & Deployments (Vercel)' },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = showLeftPanel && leftView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.title}
                onClick={() => {
                  if (showLeftPanel && leftView === item.id) {
                    setShowLeftPanel(false);
                  } else {
                    setLeftView(item.id);
                    setShowLeftPanel(true);
                  }
                }}
                className={`w-8 h-8 rounded flex items-center justify-center cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#D4AF37]/20 text-[#F5D76E] border border-[#D4AF37]/50'
                    : 'text-[#8E8E8E] hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
        </div>

        {/* Left Panel (Resizable & Collapsible) */}
        {showLeftPanel && (
          <>
            <div
              style={{ width: `${leftWidth}px` }}
              className="bg-[#0B0B0B] border-r border-[#302719] flex flex-col min-h-0 shrink-0 overflow-hidden"
            >
              {leftView === 'EXPLORER' && (
                <>
                  <div className="h-8 px-2.5 border-b border-[#302719] flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-[#F5D76E] shrink-0">
                    <span className="truncate">Explorer</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" title="New File" onClick={() => void handleCreateFile()} className="hover:text-white cursor-pointer">
                        <FilePlus className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" title="New Folder" onClick={() => void handleCreateFolder()} className="hover:text-white cursor-pointer">
                        <FolderPlus className="w-3.5 h-3.5" />
                      </button>
                      {copiedFilePath && (
                        <button type="button" title={`Paste "${copiedFilePath.split('/').pop()}"`} onClick={() => void handlePasteFile()} className="text-[#00D68F] hover:text-white cursor-pointer">
                          <ClipboardPaste className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button type="button" title="Import Files/ZIP" onClick={() => setLeftView('IMPORT')} className="hover:text-white cursor-pointer">
                        <Upload className="w-3 h-3" />
                      </button>
                      <button type="button" title="Collapse All Folders" onClick={() => setExpanded({})} className="hover:text-white cursor-pointer">
                        <FolderMinus className="w-3 h-3" />
                      </button>
                      <button type="button" title="Refresh Tree" onClick={() => void loadTree()} className="hover:text-white cursor-pointer">
                        <RefreshCw className="w-3 h-3" />
                      </button>
                      <button type="button" title="Hide Explorer" onClick={() => setShowLeftPanel(false)} className="hover:text-white cursor-pointer">
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  {(selectedFolder || copiedFilePath) && (
                    <div className="px-2 py-1 border-b border-[#221D15] bg-[#080808] flex items-center justify-between gap-1 text-[9px] font-mono text-[#A6A6A6]">
                      <span className="truncate">
                        {selectedFolder ? `Dir: /${selectedFolder}` : `Clip: ${copiedFilePath?.split('/').pop()}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedFolder) setSelectedFolder('');
                          else setCopiedFilePath(null);
                        }}
                        className="text-[#F5D76E] hover:underline shrink-0 cursor-pointer"
                      >
                        {selectedFolder ? 'Root' : 'Clear'}
                      </button>
                    </div>
                  )}
                  <div className="flex-1 overflow-y-auto overflow-x-hidden py-1.5 px-1">{renderTree(tree)}</div>
                </>
              )}

              {leftView === 'SEARCH' && (
                <div className="p-2.5 flex flex-col gap-2 min-h-0 h-full font-mono text-xs">
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#F5D76E] font-bold">
                    <span>Project Search</span>
                    <button type="button" onClick={() => setShowLeftPanel(false)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                  </div>
                  <form onSubmit={handleSearch} className="space-y-1.5">
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search text or filename..."
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[11px] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                    <div className="flex gap-1.5">
                      <select
                        value={searchMode}
                        onChange={(e) => setSearchMode(e.target.value as 'content' | 'name')}
                        className="flex-1 h-7 px-1.5 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#E5E5E5]"
                      >
                        <option value="content">Inside Code</option>
                        <option value="name">File Names</option>
                      </select>
                      <button type="submit" className="h-7 px-3 rounded bg-[#D4AF37] text-[#050505] font-bold text-[10px] cursor-pointer">
                        Find
                      </button>
                    </div>
                  </form>
                  <div className="flex-1 overflow-y-auto space-y-1">
                    {searchResults.map((r, i) => (
                      <button
                        key={`${r.path}-${r.line || 0}-${i}`}
                        type="button"
                        onClick={() => void openFile(r.path, r.line, r.column)}
                        className="w-full text-left p-1.5 rounded bg-[#050505] hover:bg-[#1A1710] border border-[#221D15] text-[10px] cursor-pointer"
                      >
                        <div className="text-[#F5D76E] truncate">
                          {r.path}
                          {r.line ? `:${r.line}` : ''}
                        </div>
                        {r.preview && <div className="text-[#A6A6A6] truncate">{r.preview}</div>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {leftView === 'IMPORT' && (
                <AdminIdeImportPanel
                  defaultDestination={selectedFolder}
                  onImported={() => void loadTree()}
                  onLog={log}
                />
              )}

              {leftView === 'BACKUPS' && (
                <div className="p-2.5 flex flex-col gap-2 min-h-0 h-full font-mono text-xs">
                  <div className="flex items-center justify-between text-[10px] uppercase text-[#F5D76E] font-bold">
                    <span>File Backups ({backups.length})</span>
                    <button type="button" onClick={() => void loadBackups()} className="cursor-pointer">
                      <RefreshCw className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto space-y-1.5">
                    {backups.length === 0 ? (
                      <div className="text-[10px] text-[#7A7A7A]">Backups are created automatically whenever you save, move, replace, or delete a file.</div>
                    ) : (
                      backups.map((b) => (
                        <div key={b.id} className="p-2 rounded bg-[#050505] border border-[#221D15] text-[10px] space-y-1">
                          <div className="text-[#F5D76E] truncate font-bold" title={b.filePath}>{b.filePath}</div>
                          <div className="text-[9px] text-[#A6A6A6]">{b.reason} · {b.actor}</div>
                          <div className="text-[9px] text-[#7A7A7A]">{new Date(b.createdAt).toLocaleString()}</div>
                          <div className="flex gap-1 pt-0.5">
                            <button type="button" onClick={() => void handleDiffBackup(b)} className="px-1.5 py-0.5 rounded border border-[#302719] text-[#E5E5E5] text-[9px] cursor-pointer hover:border-[#D4AF37]">
                              Diff
                            </button>
                            <button type="button" onClick={() => void handleRestoreBackup(b)} className="px-1.5 py-0.5 rounded border border-[#00D68F]/40 text-[#00D68F] text-[9px] cursor-pointer">
                              Restore
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {leftView === 'SOURCE_CONTROL' && (
                <div className="p-2.5 space-y-2.5 overflow-y-auto h-full font-mono text-[10px]">
                  <div className="uppercase tracking-wider text-[#F5D76E] font-bold flex items-center gap-1">
                    <GitBranch className="w-3.5 h-3.5" />
                    <span>GitHub Source Control</span>
                  </div>
                  {!github?.connected ? (
                    <div className="p-2.5 rounded border border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24] space-y-1.5">
                      <div className="font-bold">NOT CONNECTED</div>
                      <div className="text-[#E5E5E5] leading-relaxed">{github?.reason}</div>
                      <div className="text-[#A6A6A6]">
                        Configure server-side env vars: <code className="text-[#F5D76E]">GITHUB_TOKEN</code>, <code className="text-[#F5D76E]">GITHUB_REPO</code>, <code className="text-[#F5D76E]">GITHUB_DEFAULT_BRANCH</code>.
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="p-2 rounded bg-[#050505] border border-[#302719] space-y-1">
                        <div>Repo: <span className="text-[#00D68F]">{github.repo}</span></div>
                        <div>Active Branch: <span className="text-[#F5D76E]">{activeBranch}</span></div>
                      </div>
                      <div className="space-y-1">
                        <div className="text-[#A6A6A6]">Create Dev Branch</div>
                        <div className="flex gap-1">
                          <input
                            value={newBranchName}
                            onChange={(e) => setNewBranchName(e.target.value)}
                            placeholder="feat/my-update"
                            className="flex-1 h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                          />
                          <button type="button" onClick={() => void handleCreateBranch()} className="px-2 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer">
                            New
                          </button>
                        </div>
                      </div>
                      {branches.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[#A6A6A6]">Branches</div>
                          <select
                            value={activeBranch}
                            onChange={(e) => setActiveBranch(e.target.value)}
                            className="w-full h-7 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                          >
                            {branches.map((b) => (
                              <option key={b.name} value={b.name}>{b.name}{b.protected ? ' (protected)' : ''}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div className="space-y-1 border-t border-[#302719] pt-2">
                        <div className="text-[#A6A6A6]">Commit Active File</div>
                        <div className="text-[#F5D76E] truncate">{activeTab?.path || 'No file open'}</div>
                        <input
                          value={commitMessage}
                          onChange={(e) => setCommitMessage(e.target.value)}
                          placeholder="Commit message..."
                          className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleCommitActiveFile()}
                          className="w-full h-7 rounded bg-[#00D68F] text-[#050505] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <GitCommit className="w-3.5 h-3.5" />
                          <span>Commit to {activeBranch}</span>
                        </button>
                      </div>
                      <div className="space-y-1 border-t border-[#302719] pt-2">
                        <div className="text-[#A6A6A6] font-bold">Recent Commits</div>
                        {commits.map((c) => (
                          <div key={c.sha} className="p-1.5 rounded bg-[#050505] border border-[#221D15] space-y-0.5">
                            <div className="text-[#F5D76E]">{c.sha} · {c.author}</div>
                            <div className="text-[#E5E5E5] truncate">{c.message}</div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {leftView === 'DEPLOY' && (
                <div className="p-2.5 space-y-2.5 overflow-y-auto h-full font-mono text-[10px]">
                  <div className="uppercase tracking-wider text-[#F5D76E] font-bold flex items-center gap-1">
                    <Cloud className="w-3.5 h-3.5" />
                    <span>Preview &amp; Production</span>
                  </div>
                  {!vercel?.connected ? (
                    <div className="p-2.5 rounded border border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24] space-y-1.5">
                      <div className="font-bold">VERCEL NOT CONNECTED</div>
                      <div className="text-[#E5E5E5]">{vercel?.reason}</div>
                      <div className="text-[#A6A6A6]">
                        Set <code className="text-[#F5D76E]">VERCEL_TOKEN</code> &amp; <code className="text-[#F5D76E]">VERCEL_PROJECT_ID</code> on the server.
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="text-[#00D68F] font-bold">CONNECTED ({vercel.projectId})</div>
                      <button type="button" onClick={() => void loadDeployments()} className="px-2 py-1 rounded border border-[#302719] text-[#E5E5E5] cursor-pointer">
                        Refresh Deployments
                      </button>
                    </div>
                  )}
                  <div className="p-2 rounded bg-[#050505] border border-[#302719] text-[#A6A6A6] space-y-1 leading-relaxed">
                    <div className="text-[#F5D76E] font-bold">Release Workflow</div>
                    <div>1. Save edits in dev workspace</div>
                    <div>2. Run Typecheck &amp; Build</div>
                    <div>3. Commit to GitHub dev branch</div>
                    <div>4. Verify Vercel Preview URL</div>
                    <div>5. Approve merge to Production</div>
                  </div>
                </div>
              )}
            </div>

            {/* Left Resize Handle */}
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startDrag('left', e)}
              className="w-1 bg-transparent hover:bg-[#D4AF37]/70 cursor-col-resize shrink-0 transition-colors"
              title="Drag to resize File Explorer"
            />
          </>
        )}

        {/* Center Editor + Bottom Panel */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {/* Open Tabs + Editor Actions Bar */}
          <div className="h-8 bg-[#0A0A0A] border-b border-[#302719] flex items-center justify-between gap-2 shrink-0 min-w-0">
            <div className="flex items-center h-full overflow-x-auto min-w-0 flex-1">
              {diffState && (
                <div className="h-full px-3 flex items-center gap-1.5 bg-[#1A1710] border-r border-[#302719] text-[11px] font-mono text-[#F5D76E] shrink-0">
                  <span>DIFF: {diffState.title}</span>
                  <button type="button" onClick={() => setDiffState(null)} className="hover:text-white cursor-pointer">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
              {tabs.map((t) => {
                const isAct = !diffState && t.path === activeTabPath;
                return (
                  <div
                    key={t.path}
                    onClick={() => {
                      setDiffState(null);
                      if (bottomMaximized) setBottomMaximized(false);
                      setActiveTabPath(t.path);
                    }}
                    className={`h-full px-2.5 flex items-center gap-1.5 border-r border-[#302719] text-[11px] font-mono cursor-pointer shrink-0 ${
                      isAct ? 'bg-[#070707] text-[#F5D76E] border-t-2 border-t-[#D4AF37]' : 'text-[#8E8E8E] hover:text-[#E5E5E5]'
                    }`}
                  >
                    <span>{t.name}</span>
                    {t.dirty && <span className="w-1.5 h-1.5 rounded-full bg-[#F5D76E]" title="Unsaved changes" />}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(t.path);
                      }}
                      className="hover:text-[#FF4D5A] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Editor Quick Controls: Undo / Redo / Find / Replace / Wrap */}
            {activeTab && !diffState && (
              <div className="hidden sm:flex items-center gap-1 px-2 border-l border-[#221D15] shrink-0">
                <button type="button" title="Undo (Ctrl+Z)" onClick={() => triggerEditorAction('undo')} className="p-1 text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer">
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" title="Redo (Ctrl+Y)" onClick={() => triggerEditorAction('redo')} className="p-1 text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer">
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" title="Find (Ctrl+F)" onClick={() => triggerEditorAction('actions.find')} className="p-1 text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer">
                  <Search className="w-3.5 h-3.5" />
                </button>
                <button type="button" title="Find & Replace (Ctrl+H)" onClick={() => triggerEditorAction('editor.action.startFindReplaceAction')} className="p-1 text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer">
                  <Replace className="w-3.5 h-3.5" />
                </button>
                <button type="button" title="Format Document (Shift+Alt+F)" onClick={() => triggerEditorAction('editor.action.formatDocument')} className="p-1 text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer">
                  <Sparkles className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Toggle Word Wrap"
                  onClick={() => setWordWrap((w) => (w === 'off' ? 'on' : 'off'))}
                  className={`p-1 cursor-pointer ${wordWrap === 'on' ? 'text-[#F5D76E]' : 'text-[#A6A6A6] hover:text-[#F5D76E]'}`}
                >
                  <WrapText className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {activeTab?.secretWarnings && activeTab.secretWarnings.length > 0 && !diffState && !bottomMaximized && (
            <div className="px-3 py-1 bg-[#1A1308] border-b border-[#F59E0B]/40 text-[#FBBF24] text-[10px] font-mono flex items-center gap-1.5 shrink-0">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                Potential secret detected ({activeTab.secretWarnings.map((w) => `${w.label} x${w.count}`).join(', ')}). Move credentials to server env vars before committing.
              </span>
            </div>
          )}

          {/* Monaco Code / Diff Editor (hidden when bottom panel is maximized) */}
          <div
            className={
              bottomMaximized && showBottomPanel
                ? 'hidden'
                : `flex-1 min-h-0 min-w-0 ${appThemeMode === 'light' ? 'bg-white' : 'bg-[#1E1E1E]'}`
            }
          >
            {diffState ? (
              <DiffEditor
                height="100%"
                theme={appThemeMode === 'light' ? 'light' : 'vs-dark'}
                language={diffState.language}
                original={diffState.original}
                modified={diffState.modified}
                options={{ readOnly: true, renderSideBySide: true, fontSize: 12, minimap: { enabled: false }, automaticLayout: true }}
              />
            ) : activeTab ? (
              <Editor
                height="100%"
                theme={appThemeMode === 'light' ? 'light' : 'vs-dark'}
                path={activeTab.path}
                language={activeTab.language}
                value={activeTab.content}
                onMount={handleEditorMount}
                onChange={(val) => {
                  const next = val ?? '';
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.path === activeTab.path ? { ...t, content: next, dirty: next !== t.savedContent } : t
                    )
                  );
                }}
                options={{
                  fontSize: 12,
                  lineNumbers: 'on',
                  minimap: { enabled: false },
                  folding: true,
                  wordWrap,
                  automaticLayout: true,
                  bracketPairColorization: { enabled: true },
                  scrollBeyondLastLine: false,
                  tabSize: 2,
                }}
              />
            ) : (
              <div className="h-full bg-[#070707] flex flex-col items-center justify-center text-center p-6 space-y-2 font-mono text-xs text-[#A6A6A6]">
                <FileCode2 className="w-10 h-10 text-[#D4AF37]/60" />
                <div className="text-[#F5D76E] font-bold">AH TRADING · Built-in Admin IDE</div>
                <div className="max-w-lg text-[11px] leading-relaxed">
                  Select a file in the Explorer, click an error in Problems, inspect analysis engines with AI, drag any border to resize panels, or click Full Screen for distraction-free editing.
                </div>
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  <button type="button" onClick={() => void openFile('server/institutionalEngine.ts')} className="px-2.5 py-1 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer">
                    server/institutionalEngine.ts
                  </button>
                  <button type="button" onClick={() => void openFile('server/strategyConfigStore.ts')} className="px-2.5 py-1 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer">
                    server/strategyConfigStore.ts
                  </button>
                  <button type="button" onClick={() => void openFile('package.json')} className="px-2.5 py-1 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer">
                    package.json
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Panel (Resizable, Maximizable, Persistent Sessions) */}
          {showBottomPanel && (
            <>
              {!bottomMaximized && (
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  onMouseDown={(e) => startDrag('bottom', e)}
                  className="h-1 bg-[#1A1710] hover:bg-[#D4AF37]/70 cursor-row-resize shrink-0 transition-colors"
                  title="Drag to resize Bottom Panel"
                />
              )}
              <div
                style={bottomMaximized ? undefined : { height: `${bottomHeight}px` }}
                className={`${bottomMaximized ? 'flex-1' : 'shrink-0'} border-t border-[#302719] bg-[#0A0A0A] flex flex-col min-h-[120px] min-w-0 overflow-hidden`}
              >
                <div className="h-8 px-2 border-b border-[#302719] flex items-center justify-between text-[10px] font-mono shrink-0 overflow-x-auto gap-2">
                  <div className="flex items-center gap-1 shrink-0">
                    {(
                      [
                        { id: 'TERMINAL', label: 'TERMINAL', icon: Terminal },
                        { id: 'PROBLEMS', label: `PROBLEMS (${openProblemsCount})`, icon: AlertTriangle },
                        { id: 'OUTPUT', label: 'OUTPUT', icon: FileCode2 },
                        { id: 'GIT', label: 'GIT', icon: GitBranch },
                        { id: 'DEPLOYMENTS', label: `DEPLOYMENTS (${deployments.length})`, icon: Rocket },
                      ] as const
                    ).map((bt) => {
                      const Icon = bt.icon;
                      return (
                        <button
                          key={bt.id}
                          type="button"
                          onClick={() => {
                            setBottomView(bt.id);
                            if (bt.id === 'GIT') void loadLocalGit();
                            if (bt.id === 'DEPLOYMENTS') void loadDeployments();
                          }}
                          className={`px-2 py-1 rounded inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                            bottomView === bt.id ? 'bg-[#1A1710] text-[#F5D76E] font-bold border border-[#D4AF37]/40' : 'text-[#A6A6A6] hover:text-[#F5F5F5] border border-transparent'
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          <span>{bt.label}</span>
                          {bt.id === 'PROBLEMS' && openErrorsCount > 0 && (
                            <span className="px-1 rounded bg-[#FF4D5A]/20 text-[#FF4D5A]">{openErrorsCount}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title={bottomMaximized ? 'Restore Panel Size' : 'Maximize Bottom Panel'}
                      onClick={() => setBottomMaximized((v) => !v)}
                      className="p-1 text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
                    >
                      {bottomMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      title="Hide Bottom Panel"
                      onClick={() => {
                        setBottomMaximized(false);
                        setShowBottomPanel(false);
                      }}
                      className="p-1 text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Persistent Terminal Pane (never unmounted on tab switch!) */}
                <div className={bottomView === 'TERMINAL' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
                  <AdminIdeTerminalPanel
                    onStatusChange={setPsStatus}
                    onProblemsRefresh={() => void loadProblems()}
                    onLog={log}
                    externalRunRequest={externalRunReq}
                  />
                </div>

                {/* Problems Tab */}
                {bottomView === 'PROBLEMS' && (
                  <div className="flex-1 overflow-y-auto p-2 font-mono text-[10px] space-y-1.5">
                    <div className="flex flex-wrap gap-1.5 pb-1">
                      <select value={probSeverity} onChange={(e) => setProbSeverity(e.target.value)} className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
                        <option value="ALL">All Severity</option>
                        <option value="ERROR">ERROR</option>
                        <option value="WARNING">WARNING</option>
                        <option value="INFO">INFO</option>
                      </select>
                      <select value={probSource} onChange={(e) => setProbSource(e.target.value)} className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#E5E5E5]">
                        <option value="ALL">All Sources</option>
                        <option value="TYPESCRIPT">TypeScript</option>
                        <option value="BUILD">Build</option>
                        <option value="AI_PROVIDER">AI Provider</option>
                        <option value="IMPORT">Import</option>
                        <option value="DIAGNOSTIC">Diagnostic</option>
                        <option value="API">API</option>
                        <option value="RUNTIME">Runtime</option>
                      </select>
                      <input
                        value={probQuery}
                        onChange={(e) => setProbQuery(e.target.value)}
                        placeholder="Filter problems..."
                        className="h-6 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] flex-1 min-w-[140px]"
                      />
                      <button type="button" onClick={() => void loadProblems()} className="h-6 px-2 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] cursor-pointer inline-flex items-center gap-1">
                        <RefreshCw className="w-3 h-3" />
                        <span>Refresh</span>
                      </button>
                    </div>
                    {problems.length === 0 ? (
                      <div className="text-[#00D68F] py-2">No problems recorded. Click Typecheck to run a fresh compiler scan.</div>
                    ) : (
                      problems.map((p) => (
                        <div key={p.id} className="flex items-start justify-between gap-2 p-1.5 rounded bg-[#050505] border border-[#221D15] hover:border-[#302719]">
                          <div
                            className={`flex-1 min-w-0 ${p.file ? 'cursor-pointer' : ''}`}
                            onClick={() => {
                              if (p.file) void openFile(p.file, p.line, p.column);
                            }}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={p.severity === 'ERROR' ? 'text-[#FF4D5A] font-bold' : p.severity === 'WARNING' ? 'text-[#FBBF24] font-bold' : 'text-[#8ECAE6]'}>
                                [{p.severity}]
                              </span>
                              <span className="text-[#D4AF37]">{p.source} · {p.code}</span>
                              {p.count > 1 && <span className="text-[#A6A6A6]">(x{p.count})</span>}
                              {p.file && (
                                <span className="text-[#8ECAE6] underline">
                                  {p.file}{p.line ? `:${p.line}` : ''}{p.column ? `:${p.column}` : ''}
                                </span>
                              )}
                              <span className={p.status === 'RESOLVED' ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>{p.status}</span>
                            </div>
                            <div className="text-[#E5E5E5] break-words">{p.message}</div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {p.file && (
                              <button
                                type="button"
                                onClick={() => {
                                  void openFile(p.file!, p.line, p.column);
                                  setPendingAiError(`${p.code}: ${p.message} (${p.file}${p.line ? `:${p.line}` : ''})`);
                                  setShowRightPanel(true);
                                }}
                                className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 text-[#F5D76E] text-[9px] cursor-pointer inline-flex items-center gap-0.5"
                              >
                                <Bot className="w-2.5 h-2.5" /> AI
                              </button>
                            )}
                            {!p.id.startsWith('ai-') && !p.id.startsWith('diag-') && p.status !== 'RESOLVED' && (
                              <button type="button" onClick={() => void handleUpdateProblem(p.id, 'RESOLVED')} className="px-1.5 py-0.5 rounded border border-[#00D68F]/40 text-[#00D68F] text-[9px] cursor-pointer">
                                Resolve
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Output Tab */}
                {bottomView === 'OUTPUT' && (
                  <div className="flex-1 overflow-y-auto p-2 font-mono text-[10px] space-y-0.5">
                    {outputLines.map((line, i) => (
                      <div key={i} className="text-[#CCCCCC]">{line}</div>
                    ))}
                  </div>
                )}

                {/* Git Tab */}
                {bottomView === 'GIT' && (
                  <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[10px] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={github?.connected ? 'text-[#00D68F] font-bold' : 'text-[#FBBF24] font-bold'}>
                        GitHub REST: {github?.connected ? `CONNECTED (${github.repo} · ${activeBranch})` : 'NOT CONNECTED'}
                      </span>
                      <span className={localGit?.hasLocalGit ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                        Local .git: {localGit?.hasLocalGit ? `PRESENT (${localGit.branch || 'detached'})` : 'NOT PRESENT'}
                      </span>
                    </div>
                    {localGit?.note && (
                      <div className="p-2 rounded bg-[#050505] border border-[#221D15] text-[#C8C8C8]">{localGit.note}</div>
                    )}
                    {localGit?.hasLocalGit && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        <div className="p-2 rounded bg-[#050505] border border-[#221D15]">
                          <div className="text-[#F5D76E] font-bold mb-1">Working Tree</div>
                          {localGit.statusLines.length === 0 ? (
                            <div className="text-[#00D68F]">Clean working tree</div>
                          ) : (
                            localGit.statusLines.map((l, i) => <div key={i} className="text-[#D4D4D4]">{l}</div>)
                          )}
                        </div>
                        <div className="p-2 rounded bg-[#050505] border border-[#221D15]">
                          <div className="text-[#F5D76E] font-bold mb-1">Recent Commits</div>
                          {localGit.recentCommits.map((l, i) => <div key={i} className="text-[#D4D4D4] truncate">{l}</div>)}
                        </div>
                      </div>
                    )}
                    {github?.connected && commits.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[#F5D76E] font-bold">GitHub Remote Commits ({activeBranch})</div>
                        {commits.map((c) => (
                          <div key={c.sha} className="p-1.5 rounded bg-[#050505] border border-[#221D15]">
                            <span className="text-[#F5D76E]">{c.sha}</span> · {c.author} — {c.message}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Deployments Tab */}
                {bottomView === 'DEPLOYMENTS' && (
                  <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[10px] space-y-1.5">
                    {!vercel?.connected ? (
                      <div className="p-2 rounded bg-[#1A1308] border border-[#F59E0B]/40 text-[#FBBF24]">
                        VERCEL NOT CONNECTED. Set server-side <code>VERCEL_TOKEN</code> &amp; <code>VERCEL_PROJECT_ID</code> to display real Preview &amp; Production deployment logs.
                      </div>
                    ) : deployments.length === 0 ? (
                      <div className="text-[#A6A6A6]">Connected to Vercel ({vercel.projectId}). No deployments returned yet.</div>
                    ) : (
                      deployments.map((d) => (
                        <div key={d.id} className="p-1.5 rounded bg-[#050505] border border-[#221D15] flex justify-between gap-2">
                          <span>{d.environment.toUpperCase()} · {d.branch} · {d.message}</span>
                          <span className={d.status === 'READY' ? 'text-[#00D68F]' : 'text-[#FBBF24]'}>{d.status}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Right AI Coding Assistant Sidebar (Resizable & Collapsible, available at ALL desktop widths) */}
        {showRightPanel && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startDrag('right', e)}
              className="w-1 bg-transparent hover:bg-[#D4AF37]/70 cursor-col-resize shrink-0 transition-colors"
              title="Drag to resize AI Assistant"
            />
            <div
              style={{ width: `${rightWidth}px` }}
              className="bg-[#0B0B0B] border-l border-[#302719] flex flex-col min-h-0 shrink-0 overflow-hidden"
            >
              <div className="h-7 px-2.5 border-b border-[#221D15] flex items-center justify-between text-[10px] font-mono text-[#F5D76E] shrink-0">
                <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wider">
                  <Bot className="w-3.5 h-3.5" />
                  <span>AI Assistant</span>
                </span>
                <button
                  type="button"
                  title="Hide AI Assistant"
                  onClick={() => setShowRightPanel(false)}
                  className="text-[#A6A6A6] hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <AdminIdeAssistantPanel
                  activeFilePath={activeTab?.path || null}
                  analysisEngines={analysisEngines}
                  pendingProblemContext={pendingAiError}
                  onClearProblemContext={() => setPendingAiError(null)}
                  onOpenFile={(p) => void openFile(p)}
                  onPreviewDiff={(title, proposedCode, filePath) => {
                    if (bottomMaximized) setBottomMaximized(false);
                    const orig = tabs.find((t) => t.path === filePath)?.content || '';
                    const lang = tabs.find((t) => t.path === filePath)?.language || 'typescript';
                    setDiffState({ title, original: orig, modified: proposedCode, language: lang, filePath });
                  }}
                  onApplyProposed={(filePath, proposedCode) => {
                    setDiffState(null);
                    setTabs((prev) =>
                      prev.map((t) => (t.path === filePath ? { ...t, content: proposedCode, dirty: true } : t))
                    );
                    flash('ok', `Applied AI proposal to editor buffer for ${filePath}. Review and press Save.`);
                  }}
                  onTreeChanged={(pathsToRefresh) => {
                    void loadTree();
                    void loadBackups();
                    if (pathsToRefresh && pathsToRefresh.length > 0) {
                      const first = pathsToRefresh[0];
                      setTabs((prev) => prev.filter((t) => !pathsToRefresh.includes(t.path)));
                      void openFile(first);
                    }
                  }}
                  onLog={log}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Bottom IDE Status Bar */}
      <div className="h-6 px-3 bg-[#0D0D0D] border-t border-[#302719] flex items-center justify-between text-[10px] font-mono text-[#A6A6A6] shrink-0">
        <div className="flex items-center gap-3 min-w-0 truncate">
          <span className="text-[#D4AF37] inline-flex items-center gap-1">
            <GitBranch className="w-3 h-3" />
            {activeBranch}
          </span>
          <span className="cursor-pointer hover:text-[#F5D76E]" onClick={() => { setShowBottomPanel(true); setBottomView('PROBLEMS'); }}>
            {openErrorsCount > 0 ? `${openErrorsCount} error(s)` : '0 errors'} · {openProblemsCount} open
          </span>
          {activeTab && (
            <span className="truncate text-[#CCCCCC]">
              {activeTab.path} ({activeTab.language}){activeTab.dirty ? ' • Unsaved' : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className={psStatus?.connected ? 'text-[#00D68F]' : 'text-[#FBBF24]'}>
            {psStatus?.connected ? 'PowerShell: Connected' : 'PowerShell: Disconnected'}
          </span>
          <span>{isFullscreen ? 'FULL SCREEN (ESC to exit)' : 'NORMAL'}</span>
        </div>
      </div>
    </div>
  );
}
