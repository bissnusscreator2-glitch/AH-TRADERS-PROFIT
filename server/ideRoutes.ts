import type { Express } from 'express';
import multer from 'multer';
import { requireAdminPermission, type AuthedRequest } from './auth.ts';
import {
  ANALYSIS_ENGINE_FILES,
  type AllowedIdeCommand,
  applyUploadedImport,
  buildProjectFileTree,
  commitFileToGitHub,
  createGitHubBranch,
  createProjectFolder,
  deleteProjectEntry,
  duplicateProjectFile,
  getGitHubIntegrationStatus,
  getIdeAiProvidersList,
  getIdeConfig,
  getVercelIntegrationStatus,
  listAggregatedProblems,
  listGitHubBranches,
  listGitHubCommits,
  listIdeBackups,
  listImportHistory,
  listVercelDeployments,
  previewUploadedFiles,
  readIdeBackupContent,
  readProjectFile,
  recordIdeProblem,
  renameOrMoveProjectEntry,
  restoreIdeBackup,
  runAllowlistedIdeCommand,
  runIdeAiAssist,
  saveProjectFile,
  searchProjectFiles,
  updateIdeConfig,
  updateProblemStatus,
} from './ideService.ts';
import { sanitizeAiSecretText } from './aiProviders.ts';
import {
  clearTerminalSession,
  createTerminalSession,
  deleteTerminalSession,
  getLocalGitSummary,
  getPowerShellBackendStatus,
  getTerminalSession,
  listTerminalSessions,
  runTerminalCommand,
  stopTerminalSessionRun,
  type TerminalProfile,
} from './powershellBridge.ts';
import {
  IdeAiChatError,
  addManualIdeModel,
  applyTaskActionsWithVerification,
  classifyIdeAiError,
  discoverModelsForIdeProvider,
  getIdeAiHistory,
  getIdeRequestSettings,
  getUniversalIdeProvidersState,
  markIdeHistoryApproved,
  resumeBackgroundIdeCodingTask,
  retryBackgroundIdeCodingTask,
  runUniversalIdeAiTask,
  runUniversalIdeChatTurn,
  startBackgroundIdeCodingTask,
  testIdeProviderAndModel,
  updateIdeAiConfig,
  updateIdeRequestSettings,
  upsertIdeProviderConfig,
} from './ideAiService.ts';
import {
  cancelIdeCodingTask,
  getIdeCodingTask,
  listIdeCodingTasks,
  serializeTaskSummary,
  subscribeIdeTask,
} from './ideReliability.ts';
import { applyIdeProposedActions, type IdeProposedAction } from './ideAiTools.ts';

const ideUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024,
    files: 200,
  },
});

function getActor(req: AuthedRequest): string {
  return req.session?.displayName || req.session?.adminUserId || req.session?.sub || 'admin';
}

function sendErr(res: { status: (code: number) => { json: (body: unknown) => void } }, err: unknown, fallbackCode = 400): void {
  const msg = sanitizeAiSecretText(err instanceof Error ? err.message : String(err));
  const code = /not found/i.test(msg) ? 404 : /conflict/i.test(msg) ? 409 : /blocked|restricted|security/i.test(msg) ? 403 : fallbackCode;
  res.status(code).json({ ok: false, error: msg });
}

export function registerIdeRoutes(app: Express): void {
  // Status & Config
  app.get('/api/admin/ide/status', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({
      ok: true,
      config: getIdeConfig(),
      github: getGitHubIntegrationStatus(),
      vercel: getVercelIntegrationStatus(),
      analysisEngines: ANALYSIS_ENGINE_FILES,
    });
  });

  app.patch('/api/admin/ide/config', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const config = updateIdeConfig(req.body || {}, getActor(req));
      res.json({ ok: true, config });
    } catch (err) {
      sendErr(res, err);
    }
  });

  // File Explorer & CRUD
  app.get('/api/admin/ide/tree', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const subPath = typeof req.query.path === 'string' ? req.query.path : '';
      const depth = req.query.depth ? Math.min(8, Math.max(1, Number(req.query.depth) || 6)) : 6;
      res.json({ ok: true, tree: buildProjectFileTree(subPath, depth) });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.get('/api/admin/ide/file', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const filePath = typeof req.query.path === 'string' ? req.query.path : '';
      res.json({ ok: true, ...readProjectFile(filePath) });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.put('/api/admin/ide/file', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const { path: filePath, content, expectedSha256, reason, createOnly } = req.body || {};
      const result = saveProjectFile({
        path: String(filePath || ''),
        content: typeof content === 'string' ? content : '',
        expectedSha256: typeof expectedSha256 === 'string' ? expectedSha256 : undefined,
        reason: typeof reason === 'string' ? reason : undefined,
        createOnly: Boolean(createOnly),
        actor: getActor(req),
      });
      res.json(result);
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/folder', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(createProjectFolder(String(req.body?.path || ''), getActor(req)));
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/move', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(renameOrMoveProjectEntry(String(req.body?.from || ''), String(req.body?.to || ''), getActor(req)));
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/duplicate', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(duplicateProjectFile(String(req.body?.from || ''), String(req.body?.to || ''), getActor(req)));
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.delete('/api/admin/ide/entry', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const targetPath = typeof req.body?.path === 'string' ? req.body.path : String(req.query.path || '');
      const confirmed = req.body?.confirmed === true || req.query.confirmed === 'true';
      res.json(deleteProjectEntry(targetPath, getActor(req), confirmed));
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.get('/api/admin/ide/search', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const mode = req.query.mode === 'name' ? 'name' : 'content';
      res.json({ ok: true, results: searchProjectFiles(q, mode, 120) });
    } catch (err) {
      sendErr(res, err);
    }
  });

  // Backups & Restore
  app.get('/api/admin/ide/backups', requireAdminPermission('lock.manage'), (req, res) => {
    const filePath = typeof req.query.path === 'string' ? req.query.path : undefined;
    res.json({ ok: true, backups: listIdeBackups(filePath) });
  });

  app.get('/api/admin/ide/backups/:id', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      res.json({ ok: true, ...readIdeBackupContent(req.params.id) });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/backups/:id/restore', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(restoreIdeBackup(req.params.id, getActor(req)));
    } catch (err) {
      sendErr(res, err);
    }
  });

  // File Upload & Import Manager
  app.post('/api/admin/ide/import/preview', requireAdminPermission('lock.manage'), ideUpload.array('files', 200), (req: AuthedRequest, res) => {
    try {
      const uploaded = (req.files as Express.Multer.File[]) || [];
      if (uploaded.length === 0) {
        res.status(400).json({ ok: false, error: 'No files were uploaded.' });
        return;
      }
      let relPaths: string[] = [];
      try {
        relPaths = req.body?.relativePaths ? JSON.parse(String(req.body.relativePaths)) : [];
      } catch {
        relPaths = [];
      }
      const files = uploaded.map((f, idx) => ({
        originalName: f.originalname,
        relativePath: relPaths[idx] || f.originalname,
        buffer: f.buffer,
      }));
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      res.json({ ok: true, preview: previewUploadedFiles({ files, destination }) });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/import/apply', requireAdminPermission('lock.manage'), ideUpload.array('files', 200), (req: AuthedRequest, res) => {
    try {
      const uploaded = (req.files as Express.Multer.File[]) || [];
      if (uploaded.length === 0) {
        res.status(400).json({ ok: false, error: 'No files were uploaded.' });
        return;
      }
      let relPaths: string[] = [];
      let decisions: Record<string, 'import' | 'replace' | 'rename' | 'skip'> = {};
      try { relPaths = req.body?.relativePaths ? JSON.parse(String(req.body.relativePaths)) : []; } catch { relPaths = []; }
      try { decisions = req.body?.decisions ? JSON.parse(String(req.body.decisions)) : {}; } catch { decisions = {}; }

      const files = uploaded.map((f, idx) => ({
        originalName: f.originalname,
        relativePath: relPaths[idx] || f.originalname,
        buffer: f.buffer,
      }));
      const record = applyUploadedImport({
        files,
        destination: typeof req.body?.destination === 'string' ? req.body.destination : '',
        decisions,
        confirmOverwrite: req.body?.confirmOverwrite === 'true' || req.body?.confirmOverwrite === true,
        importName: typeof req.body?.importName === 'string' ? req.body.importName : undefined,
        actor: getActor(req),
      });
      res.json({ ok: record.status !== 'FAILED', record });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.get('/api/admin/ide/import/history', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, history: listImportHistory() });
  });

  // Allowlisted Isolated Command Runner (Terminal)
  app.post('/api/admin/ide/terminal/run', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const command = String(req.body?.command || '') as AllowedIdeCommand;
      if (!['typecheck', 'build', 'deps', 'status'].includes(command)) {
        res.status(400).json({
          ok: false,
          error: 'Only allowlisted commands are permitted: typecheck, build, deps, status. Arbitrary shell execution is disabled.',
        });
        return;
      }
      const result = await runAllowlistedIdeCommand(command, getActor(req));
      res.json(result);
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  // Centralized Problems Panel
  app.get('/api/admin/ide/problems', requireAdminPermission('lock.manage'), (req, res) => {
    res.json({
      ok: true,
      problems: listAggregatedProblems({
        severity: typeof req.query.severity === 'string' ? req.query.severity : undefined,
        source: typeof req.query.source === 'string' ? req.query.source : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
      }),
    });
  });

  app.post('/api/admin/ide/problems/report', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const { severity, source, code, message, file, line, column, stack, module } = req.body || {};
      const record = recordIdeProblem({
        severity: severity === 'WARNING' || severity === 'INFO' ? severity : 'ERROR',
        source: ['TYPESCRIPT', 'BUILD', 'RUNTIME', 'API', 'AI_PROVIDER', 'IMPORT', 'DATABASE', 'WEBSOCKET', 'DIAGNOSTIC'].includes(source)
          ? source
          : 'RUNTIME',
        code: String(code || 'ERROR').slice(0, 40),
        message: String(message || 'Unknown error'),
        file: typeof file === 'string' ? file : undefined,
        line: typeof line === 'number' ? line : undefined,
        column: typeof column === 'number' ? column : undefined,
        stack: typeof stack === 'string' ? stack : undefined,
        module: typeof module === 'string' ? module : undefined,
      });
      res.json({ ok: true, problem: record });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.patch('/api/admin/ide/problems/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const status = req.body?.status;
    if (!['OPEN', 'ACKNOWLEDGED', 'RESOLVED'].includes(status)) {
      res.status(400).json({ ok: false, error: 'status must be OPEN, ACKNOWLEDGED, or RESOLVED.' });
      return;
    }
    const ackReason = typeof req.body?.ackReason === 'string' ? req.body.ackReason.trim() : undefined;
    const updated = updateProblemStatus(req.params.id, status, ackReason, getActor(req));
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Problem record not found in IDE store.' });
      return;
    }
    res.json({ ok: true, problem: updated });
  });

  // Real GitHub REST API Integration
  app.get('/api/admin/ide/github/status', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, ...getGitHubIntegrationStatus() });
  });

  app.get('/api/admin/ide/github/branches', requireAdminPermission('lock.manage'), async (_req, res) => {
    try {
      res.json({ ok: true, branches: await listGitHubBranches() });
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  app.get('/api/admin/ide/github/commits', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const branch = typeof req.query.branch === 'string' ? req.query.branch : undefined;
      res.json({ ok: true, commits: await listGitHubCommits(branch) });
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  app.post('/api/admin/ide/github/branch', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      res.json(await createGitHubBranch(String(req.body?.name || ''), req.body?.fromBranch, getActor(req)));
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  app.post('/api/admin/ide/github/commit', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const result = await commitFileToGitHub({
        filePath: String(req.body?.filePath || ''),
        branch: String(req.body?.branch || getIdeConfig().activeBranch),
        message: String(req.body?.message || ''),
        actor: getActor(req),
      });
      res.json(result);
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  // Real Vercel Deployment Status
  app.get('/api/admin/ide/deployments', requireAdminPermission('lock.manage'), async (_req, res) => {
    try {
      const status = getVercelIntegrationStatus();
      const deployments = await listVercelDeployments();
      res.json({ ok: true, connected: status.connected, reason: status.reason, requiredEnvVars: status.requiredEnvVars, deployments });
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  // Universal Multi-Provider AI Coding Assistant (independent from live trading AI selections)
  app.get('/api/admin/ide/ai/providers', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, ...getUniversalIdeProvidersState() });
  });

  app.patch('/api/admin/ide/ai/config', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const config = updateIdeAiConfig(req.body || {}, getActor(req));
      res.json({ ok: true, config });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/ai/manual-model', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const config = addManualIdeModel(String(req.body?.providerId || ''), String(req.body?.modelId || ''), getActor(req));
      res.json({ ok: true, config });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/ai/providers/discover', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const result = await discoverModelsForIdeProvider(String(req.body?.providerId || ''));
      res.json(result);
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  app.post('/api/admin/ide/ai/providers/upsert', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const provider = upsertIdeProviderConfig(req.body || {}, getActor(req));
      res.json({ ok: true, provider });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/ide/ai/test', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const result = await testIdeProviderAndModel({
        providerId: String(req.body?.providerId || ''),
        modelId: String(req.body?.modelId || ''),
        mode: req.body?.mode === 'coding' ? 'coding' : 'connection',
        actor: getActor(req),
      });
      res.json(result);
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  app.get('/api/admin/ide/ai/history', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, history: getIdeAiHistory(80) });
  });

  app.post('/api/admin/ide/ai/history/:id/approve', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const updated = markIdeHistoryApproved(req.params.id, getActor(req));
    if (!updated) {
      res.status(404).json({ ok: false, error: 'AI coding history entry not found.' });
      return;
    }
    res.json({ ok: true, entry: updated });
  });

  app.post('/api/admin/ide/ai/assist', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const result = await runUniversalIdeAiTask({
        filePath: String(req.body?.filePath || ''),
        task: req.body?.task || 'explain',
        prompt: String(req.body?.prompt || ''),
        selection: typeof req.body?.selection === 'string' ? req.body.selection : undefined,
        providerId: typeof req.body?.providerId === 'string' && req.body.providerId ? req.body.providerId : undefined,
        modelId: typeof req.body?.modelId === 'string' && req.body.modelId ? req.body.modelId : undefined,
        problemContext: typeof req.body?.problemContext === 'string' ? req.body.problemContext : undefined,
        actor: getActor(req),
      });
      res.json(result);
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  app.post('/api/admin/ide/ai/chat', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const wantsStream =
      req.body?.stream !== false &&
      String(req.headers.accept || '').includes('text/event-stream');

    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const filePath = typeof req.body?.filePath === 'string' && req.body.filePath.trim() ? req.body.filePath.trim() : null;
    const task = typeof req.body?.task === 'string' && req.body.task.trim() ? req.body.task.trim() : 'chat';
    const providerId = typeof req.body?.providerId === 'string' && req.body.providerId.trim() ? req.body.providerId.trim() : undefined;
    const modelId = typeof req.body?.modelId === 'string' && req.body.modelId.trim() ? req.body.modelId.trim() : undefined;
    const selection = typeof req.body?.selection === 'string' ? req.body.selection : undefined;
    const problemContext = typeof req.body?.problemContext === 'string' ? req.body.problemContext : undefined;

    const ac = new AbortController();
    let clientDisconnected = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        ac.abort();
      }
    });

    if (!wantsStream) {
      try {
        const result = await runUniversalIdeChatTurn({
          messages,
          task: task as never,
          filePath,
          selection,
          providerId,
          modelId,
          problemContext,
          actor: getActor(req),
          signal: ac.signal,
        });
        res.json(result);
      } catch (err) {
        const info = err instanceof IdeAiChatError ? err : classifyIdeAiError(err, clientDisconnected);
        const status =
          info.httpStatus && info.httpStatus >= 400 && info.httpStatus <= 599
            ? info.httpStatus
            : 502;
        if (!res.headersSent) {
          res.status(status).json({
            ok: false,
            error: sanitizeAiSecretText(info.message),
            httpStatus: info.httpStatus,
            category: info.category,
          });
        }
      }
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const sendEvent = (event: string, data: Record<string, unknown>) => {
      if (clientDisconnected || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const keepaliveTimer = setInterval(() => {
      if (clientDisconnected || res.writableEnded) return;
      res.write(': keepalive\n\n');
    }, 10_000);

    try {
      const result = await runUniversalIdeChatTurn({
        messages,
        task: task as never,
        filePath,
        selection,
        providerId,
        modelId,
        problemContext,
        actor: getActor(req),
        signal: ac.signal,
        onMeta: (meta) => sendEvent('meta', meta as unknown as Record<string, unknown>),
        onStage: (stage) => sendEvent('stage', { stage }),
        onProgress: (info) => sendEvent('progress', info as unknown as Record<string, unknown>),
        onRetry: (info) => sendEvent('retry', info as unknown as Record<string, unknown>),
        onTool: (trace) => sendEvent('tool', trace as unknown as Record<string, unknown>),
        onChunk: (delta) => sendEvent('chunk', { delta }),
        onFallback: (fb) => sendEvent('fallback', fb),
      });
      sendEvent('done', result as unknown as Record<string, unknown>);
    } catch (err) {
      const info = err instanceof IdeAiChatError ? err : classifyIdeAiError(err, clientDisconnected);
      if (!clientDisconnected && !res.writableEnded) {
        sendEvent('error', {
          httpStatus: info.httpStatus,
          category: info.category,
          aborted: info.aborted,
          error: sanitizeAiSecretText(info.message),
          structured: err instanceof IdeAiChatError ? err.structured : undefined,
        });
      }
    } finally {
      clearInterval(keepaliveTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Configurable Universal AI Request / Timeout / Retry Settings
  app.get('/api/admin/ide/ai/request-settings', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, settings: getIdeRequestSettings() });
  });

  app.patch('/api/admin/ide/ai/request-settings', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const settings = updateIdeRequestSettings(req.body || {}, getActor(req));
      res.json({ ok: true, settings });
    } catch (err) {
      sendErr(res, err, 400);
    }
  });

  // Background Long-Running Coding Tasks (survive client disconnect, checkpoint recovery)
  app.get('/api/admin/ide/ai/tasks', requireAdminPermission('lock.manage'), (req, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    res.json({ ok: true, tasks: listIdeCodingTasks(limit).map(serializeTaskSummary) });
  });

  app.post('/api/admin/ide/ai/tasks', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const taskRecord = startBackgroundIdeCodingTask({
        messages: Array.isArray(req.body?.messages) ? req.body.messages : [],
        task: typeof req.body?.task === 'string' && req.body.task.trim() ? (req.body.task.trim() as never) : 'chat',
        filePath: typeof req.body?.filePath === 'string' && req.body.filePath.trim() ? req.body.filePath.trim() : null,
        selection: typeof req.body?.selection === 'string' ? req.body.selection : undefined,
        providerId: typeof req.body?.providerId === 'string' && req.body.providerId.trim() ? req.body.providerId.trim() : undefined,
        modelId: typeof req.body?.modelId === 'string' && req.body.modelId.trim() ? req.body.modelId.trim() : undefined,
        problemContext: typeof req.body?.problemContext === 'string' ? req.body.problemContext : undefined,
        actor: getActor(req),
      });
      res.status(202).json({ ok: true, task: serializeTaskSummary(taskRecord) });
    } catch (err) {
      const info = err instanceof IdeAiChatError ? err : classifyIdeAiError(err, false);
      res.status(info.httpStatus && info.httpStatus >= 400 && info.httpStatus <= 599 ? info.httpStatus : 400).json({
        ok: false,
        error: sanitizeAiSecretText(info.message),
        category: info.category,
        httpStatus: info.httpStatus,
      });
    }
  });

  app.get('/api/admin/ide/ai/tasks/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const taskRecord = getIdeCodingTask(req.params.id);
    if (!taskRecord) {
      res.status(404).json({ ok: false, error: 'Coding task not found.' });
      return;
    }
    res.json({ ok: true, task: serializeTaskSummary(taskRecord) });
  });

  app.get('/api/admin/ide/ai/tasks/:id/stream', requireAdminPermission('lock.manage'), (req, res) => {
    const taskRecord = getIdeCodingTask(req.params.id);
    if (!taskRecord) {
      res.status(404).json({ ok: false, error: 'Coding task not found.' });
      return;
    }

    const fromSeq = Math.max(0, Number(req.query.fromSeq) || 0);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    let closed = false;
    const writeEvent = (event: string, data: Record<string, unknown>, id?: number) => {
      if (closed || res.writableEnded) return;
      if (id !== undefined) res.write(`id: ${id}\n`);
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Send current snapshot immediately so reconnecting UI syncs cleanly
    writeEvent('snapshot', serializeTaskSummary(taskRecord) as unknown as Record<string, unknown>);

    // If task already finished, end cleanly after snapshot
    if (taskRecord.status === 'COMPLETED' || taskRecord.status === 'FAILED' || taskRecord.status === 'CANCELLED') {
      if (!res.writableEnded) res.end();
      return;
    }

    const unsubscribe = subscribeIdeTask(
      taskRecord.taskId,
      (ev) => {
        writeEvent(ev.event, ev.data, ev.seq);
        if (ev.event === 'done' || ev.event === 'error' || ev.event === 'cancelled') {
          cleanup();
          if (!res.writableEnded) res.end();
        }
      },
      fromSeq
    );

    const keepaliveTimer = setInterval(() => {
      if (closed || res.writableEnded) return;
      res.write(': keepalive\n\n');
    }, 10_000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepaliveTimer);
      unsubscribe();
    };

    // NOTE: Client disconnecting does NOT abort the background coding task!
    res.on('close', cleanup);
  });

  app.post('/api/admin/ide/ai/tasks/:id/cancel', requireAdminPermission('lock.manage'), (req, res) => {
    const cancelled = cancelIdeCodingTask(req.params.id);
    if (!cancelled) {
      res.status(404).json({ ok: false, error: 'Coding task not found.' });
      return;
    }
    res.json({ ok: true, task: serializeTaskSummary(cancelled) });
  });

  app.post('/api/admin/ide/ai/tasks/:id/retry', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const retried = retryBackgroundIdeCodingTask(req.params.id, getActor(req));
      res.status(202).json({ ok: true, task: serializeTaskSummary(retried) });
    } catch (err) {
      sendErr(res, err, 404);
    }
  });

  app.post('/api/admin/ide/ai/tasks/:id/resume', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const resumed = resumeBackgroundIdeCodingTask(req.params.id, getActor(req));
      res.status(202).json({ ok: true, task: serializeTaskSummary(resumed) });
    } catch (err) {
      sendErr(res, err, 404);
    }
  });

  app.post('/api/admin/ide/ai/tasks/:id/apply-actions', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const actions = Array.isArray(req.body?.actions) ? (req.body.actions as IdeProposedAction[]) : [];
      if (actions.length === 0) {
        res.status(400).json({ ok: false, error: 'No actions provided to apply.' });
        return;
      }
      const confirmedDeletePaths = Array.isArray(req.body?.confirmedDeletePaths)
        ? req.body.confirmedDeletePaths.map(String)
        : [];
      const results = applyTaskActionsWithVerification(req.params.id, actions, getActor(req), confirmedDeletePaths);
      const allOk = results.every((r) => r.ok);
      const taskRecord = getIdeCodingTask(req.params.id);
      res.status(allOk ? 200 : 207).json({
        ok: allOk,
        results,
        task: taskRecord ? serializeTaskSummary(taskRecord) : undefined,
      });
    } catch (err) {
      sendErr(res, err, 400);
    }
  });

  app.post('/api/admin/ide/ai/actions/apply', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const actions = Array.isArray(req.body?.actions) ? (req.body.actions as IdeProposedAction[]) : [];
      if (actions.length === 0) {
        res.status(400).json({ ok: false, error: 'No actions provided to apply.' });
        return;
      }
      const confirmedDeletePaths = Array.isArray(req.body?.confirmedDeletePaths)
        ? req.body.confirmedDeletePaths.map(String)
        : [];
      const results = applyIdeProposedActions(actions, getActor(req), confirmedDeletePaths);
      const allOk = results.every((r) => r.ok);
      res.status(allOk ? 200 : 207).json({ ok: allOk, results });
    } catch (err) {
      sendErr(res, err, 400);
    }
  });

  // Real Windows PowerShell Companion Bridge & Multi-Session Terminal
  app.get('/api/admin/ide/powershell/status', requireAdminPermission('lock.manage'), async (_req, res) => {
    try {
      const status = await getPowerShellBackendStatus();
      res.json({ ok: true, ...status });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  app.get('/api/admin/ide/powershell/sessions', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    res.json({ ok: true, sessions: listTerminalSessions(getActor(req)) });
  });

  app.post('/api/admin/ide/powershell/sessions', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const profile: TerminalProfile = req.body?.profile === 'server-checks' ? 'server-checks' : 'powershell';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
      const session = createTerminalSession(getActor(req), profile, name);
      res.json({ ok: true, session });
    } catch (err) {
      sendErr(res, err, 400);
    }
  });

  app.get('/api/admin/ide/powershell/sessions/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json({ ok: true, session: getTerminalSession(req.params.id, getActor(req)) });
    } catch (err) {
      sendErr(res, err, 404);
    }
  });

  app.post('/api/admin/ide/powershell/sessions/:id/run', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const rawCommand = typeof req.body?.command === 'string' ? req.body.command : '';
      const result = await runTerminalCommand({
        sessionId: req.params.id,
        owner: getActor(req),
        rawCommand,
      });
      res.status(result.statusCode).json({
        ok: result.ok,
        error: result.error,
        entry: result.entry,
        session: result.session,
      });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  app.post('/api/admin/ide/powershell/sessions/:id/stop', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(stopTerminalSessionRun(req.params.id, getActor(req)));
    } catch (err) {
      sendErr(res, err, 404);
    }
  });

  app.post('/api/admin/ide/powershell/sessions/:id/clear', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json({ ok: true, session: clearTerminalSession(req.params.id, getActor(req)) });
    } catch (err) {
      sendErr(res, err, 404);
    }
  });

  app.delete('/api/admin/ide/powershell/sessions/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(deleteTerminalSession(req.params.id, getActor(req)));
    } catch (err) {
      sendErr(res, err, 404);
    }
  });

  app.get('/api/admin/ide/git/local-status', requireAdminPermission('lock.manage'), async (_req, res) => {
    try {
      const summary = await getLocalGitSummary();
      res.json({ ok: true, ...summary });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });
}
