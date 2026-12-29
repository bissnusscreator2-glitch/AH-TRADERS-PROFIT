import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AiAnalysisJob,
  AiAnalysisJobStage,
  AiPipelineTimings,
  Timeframe,
  TradeSignal,
} from '../src/types/trading.ts';
import {
  addAuditLog,
  createSavedSignal,
} from './store.ts';
import { generateStructuredTradeSetup, getGeminiSecretStatus } from './aiService.ts';
import { recordSnapshotToolExecution } from './userPreferencesStore.ts';

const JOBS_DIR = path.resolve(process.cwd(), '.data');
const JOBS_FILE = path.join(JOBS_DIR, 'ai_jobs.json');
const MAX_PERSISTED_JOBS = 40;

const jobs = new Map<string, AiAnalysisJob>();
const activeControllers = new Map<string, AbortController>();
let loaded = false;

function persistJobs(): void {
  try {
    if (!fs.existsSync(JOBS_DIR)) {
      fs.mkdirSync(JOBS_DIR, { recursive: true });
    }
    const list = Array.from(jobs.values())
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_PERSISTED_JOBS)
      .map((j) => ({
        ...j,
        // Keep persisted job payloads compact (full snapshot stays in memory for live poll)
        snapshot: undefined,
      }));
    const tmp = `${JOBS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ jobs: list }, null, 2), 'utf8');
    fs.renameSync(tmp, JOBS_FILE);
  } catch {
    // Non-fatal persistence failure; in-memory state remains intact
  }
}

export function loadAiJobs(): void {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(JOBS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8')) as { jobs?: AiAnalysisJob[] };
    const now = new Date().toISOString();
    let recovered = false;
    for (const j of raw.jobs || []) {
      if (!j?.jobId) continue;
      if (j.status === 'QUEUED' || j.status === 'RUNNING') {
        j.status = 'FAILED';
        j.stage = 'FAILED';
        j.stageLabel = 'SERVER RESTARTED';
        j.error = 'Server restarted while analysis was pending. Run a fresh analysis.';
        j.completedAt = now;
        j.updatedAt = now;
        recovered = true;
      }
      jobs.set(j.jobId, j);
    }
    if (recovered) persistJobs();
  } catch {
    // Ignore corrupt cache file cleanly
  }
}

export function getAiJob(jobId: string): AiAnalysisJob | null {
  loadAiJobs();
  return jobs.get(jobId) || null;
}

export function listRecentAiJobs(traderId?: string, limit = 15): AiAnalysisJob[] {
  loadAiJobs();
  return Array.from(jobs.values())
    .filter((j) => !traderId || j.traderId === traderId)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, limit);
}

export function cancelAiJob(
  jobId: string,
  requesterId: string,
  isAdmin: boolean,
  broadcast?: (msg: { type: string; payload: unknown }) => void
): { ok: boolean; job?: AiAnalysisJob; error?: string } {
  loadAiJobs();
  const job = jobs.get(jobId);
  if (!job) return { ok: false, error: 'Analysis job not found.' };
  if (!isAdmin && job.traderId !== requesterId) {
    return { ok: false, error: 'Not authorized to cancel this analysis job.' };
  }
  if (job.status !== 'QUEUED' && job.status !== 'RUNNING') {
    return { ok: true, job };
  }
  const ctrl = activeControllers.get(jobId);
  if (ctrl && !ctrl.signal.aborted) {
    ctrl.abort();
  }
  activeControllers.delete(jobId);
  const now = new Date().toISOString();
  job.status = 'CANCELLED';
  job.stage = 'CANCELLED';
  job.stageLabel = 'ANALYSIS CANCELLED';
  job.error = 'Analysis cancelled by user.';
  job.completedAt = now;
  job.updatedAt = now;
  persistJobs();
  broadcast?.({ type: 'ai:job-updated', payload: compactJobForWs(job) });
  return { ok: true, job };
}

function compactJobForWs(job: AiAnalysisJob): AiAnalysisJob {
  return {
    ...job,
    partialText: job.partialText ? job.partialText.slice(-600) : undefined,
    snapshot: undefined,
  };
}

export function startAiAnalysisJob(params: {
  traderId: string;
  symbol: string;
  timeframe: Timeframe;
  customPrompt?: string;
  broadcast: (msg: { type: string; payload: unknown }) => void;
  onFinalizedPrior?: (prior: TradeSignal, price: number) => void;
  onSignalSaved?: (saved: TradeSignal, price: number) => Promise<AiAnalysisJob['autoTradeResult'] | void> | AiAnalysisJob['autoTradeResult'] | void;
}): { job: AiAnalysisJob; reusedExisting: boolean } {
  loadAiJobs();
  const normSymbol = params.symbol.toUpperCase();

  // Prevent duplicate concurrent analysis jobs for the same trader + symbol + timeframe
  for (const existing of jobs.values()) {
    if (
      existing.traderId === params.traderId &&
      existing.symbol === normSymbol &&
      existing.timeframe === params.timeframe &&
      (existing.status === 'QUEUED' || existing.status === 'RUNNING') &&
      Date.now() - Date.parse(existing.startedAt) < 90_000
    ) {
      return { job: existing, reusedExisting: true };
    }
  }

  const secretStatus = getGeminiSecretStatus();
  const now = new Date().toISOString();
  const jobId = `job-${crypto.randomUUID().slice(0, 12)}`;
  const job: AiAnalysisJob = {
    jobId,
    traderId: params.traderId,
    symbol: normSymbol,
    timeframe: params.timeframe,
    customPrompt: params.customPrompt,
    status: 'QUEUED',
    stage: 'QUEUED',
    stageLabel: 'AI ENGINE CONNECTED',
    startedAt: now,
    updatedAt: now,
    timings: {},
    engineName: secretStatus.activeEngineName,
    provider: secretStatus.activeProvider,
    model: secretStatus.activeModelId,
  };
  jobs.set(jobId, job);
  // Keep in-memory map bounded
  if (jobs.size > MAX_PERSISTED_JOBS) {
    const oldest = Array.from(jobs.values())
      .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
      .slice(0, jobs.size - MAX_PERSISTED_JOBS);
    for (const o of oldest) {
      if (o.status !== 'RUNNING' && o.status !== 'QUEUED') {
        jobs.delete(o.jobId);
      }
    }
  }
  persistJobs();
  params.broadcast({ type: 'ai:job-updated', payload: compactJobForWs(job) });

  const controller = new AbortController();
  activeControllers.set(jobId, controller);
  let lastStreamEmit = 0;

  // Execute staged pipeline asynchronously so POST returns 202 immediately
  setImmediate(async () => {
    try {
      job.status = 'RUNNING';
      job.stage = 'STAGE_A_MARKET_DATA';
      job.stageLabel = 'ANALYSIS STARTED';
      job.updatedAt = new Date().toISOString();
      params.broadcast({ type: 'ai:job-updated', payload: compactJobForWs(job) });

      const result = await generateStructuredTradeSetup(
        normSymbol,
        params.timeframe,
        params.customPrompt,
        undefined,
        {
          signal: controller.signal,
          onStage: (stage: AiAnalysisJobStage, label: string, timings: Partial<AiPipelineTimings>) => {
            if (controller.signal.aborted) return;
            job.stage = stage;
            job.stageLabel = label;
            job.timings = { ...job.timings, ...timings };
            job.updatedAt = new Date().toISOString();
            params.broadcast({ type: 'ai:job-updated', payload: compactJobForWs(job) });
          },
          onChunk: (_delta: string, accumulated: string) => {
            if (controller.signal.aborted) return;
            job.partialText = accumulated;
            job.updatedAt = new Date().toISOString();
            const ts = Date.now();
            // Throttle WS chunk broadcasts to ~4/sec to stay lightweight & smooth
            if (ts - lastStreamEmit >= 240) {
              lastStreamEmit = ts;
              params.broadcast({ type: 'ai:job-updated', payload: compactJobForWs(job) });
            }
          },
        }
      );

      if (controller.signal.aborted) {
        return;
      }

      if (result.finalizedPriorSignal) {
        params.onFinalizedPrior?.(result.finalizedPriorSignal, result.snapshot.price);
      }

      const completedAt = new Date().toISOString();
      if (result.existingLockedSignal) {
        job.status = 'COMPLETED';
        job.stage = 'COMPLETED';
        job.stageLabel = 'EXISTING SETUP LOCKED';
        job.lockedExisting = true;
        job.lockReason = result.lockReason;
        job.signal = result.existingLockedSignal;
        job.snapshot = result.snapshot;
        job.timings = result.pipelineTimings || job.timings;
        job.completedAt = completedAt;
        job.updatedAt = completedAt;
        try {
          recordSnapshotToolExecution(params.traderId, result.snapshot, result.existingLockedSignal);
        } catch {
          // non-fatal telemetry failure
        }
      } else {
        const saved = createSavedSignal(result.signal);
        addAuditLog(
          params.traderId,
          'AI_ANALYSIS_CREATED',
          saved.tradeCode,
          `${saved.symbol} ${saved.timeframe} -> ${saved.direction} @ ${saved.entry} (${result.pipelineTimings?.totalMs ?? 0}ms via ${result.providerMeta?.model || job.model})`
        );
        try {
          recordSnapshotToolExecution(params.traderId, result.snapshot, saved);
        } catch {
          // non-fatal telemetry failure
        }
        const autoTradeResult = await params.onSignalSaved?.(saved, result.snapshot.price);
        if (autoTradeResult) {
          job.autoTradeResult = autoTradeResult;
        }

        const isAiErr = Boolean(saved.aiErrorCategory);
        job.status = isAiErr ? 'FAILED' : 'COMPLETED';
        job.stage = isAiErr ? 'FAILED' : 'COMPLETED';
        job.stageLabel = isAiErr ? `AI UNAVAILABLE (${saved.aiErrorCategory})` : 'REPORT READY';
        job.signal = saved;
        job.snapshot = result.snapshot;
        job.timings = result.pipelineTimings || job.timings;
        job.engineName = result.providerMeta?.engineName || job.engineName;
        job.model = result.providerMeta?.model || job.model;
        job.provider = result.providerMeta?.provider || job.provider;
        job.httpStatus = result.providerMeta?.httpStatus;
        if (isAiErr) {
          job.error = saved.aiErrorDetail || saved.reasonForEntry;
          job.errorCategory = saved.aiErrorCategory;
        }
        job.completedAt = completedAt;
        job.updatedAt = completedAt;
      }
      persistJobs();
      params.broadcast({ type: 'ai:job-updated', payload: compactJobForWs(job) });
    } catch (err) {
      if (controller.signal.aborted || job.status === 'CANCELLED') {
        return;
      }
      const nowErr = new Date().toISOString();
      job.status = 'FAILED';
      job.stage = 'FAILED';
      job.stageLabel = 'ANALYSIS FAILED';
      job.error = err instanceof Error ? err.message : 'AI analysis job failed';
      job.completedAt = nowErr;
      job.updatedAt = nowErr;
      persistJobs();
      params.broadcast({ type: 'ai:job-updated', payload: compactJobForWs(job) });
    } finally {
      activeControllers.delete(jobId);
    }
  });

  return { job, reusedExisting: false };
}
