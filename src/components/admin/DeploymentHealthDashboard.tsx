import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Terminal,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

type DeployDestination = 'AUTO' | 'Railway' | 'Nixpacks' | 'Render' | 'Vercel' | 'Docker';

interface EnvAuditItem {
  name: string;
  category: string;
  required: boolean;
  isSecret: boolean;
  configured: boolean;
  source: string;
  nonSecretValue?: string;
  purpose: string;
}

interface DeploymentCheckItem {
  id: string;
  label: string;
  category: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  httpStatus?: number | null;
  latencyMs?: number | null;
  detail: string;
  remediation?: string;
  checkedAt: string;
}

interface SnapshotMeta {
  id: string;
  createdAt: string;
  createdBy: string;
  label: string;
  environment: string;
  configuredCount: number;
  missingRequiredCount: number;
  passCount: number;
  failCount: number;
  firebaseProjectId: string | null;
}

interface HostingConfigAuditItem {
  platform: 'Railway' | 'Nixpacks' | 'Render' | 'Vercel' | 'Docker';
  configFile: string;
  present: boolean;
  buildCommand: string;
  startCommand: string;
  supportScope: 'Full-Stack (Express + WS + SPA)' | 'Frontend Static SPA + Centralized API';
  status: 'READY' | 'MISSING' | 'PARTIAL';
  notes: string;
}

interface BuildDiagnosticsState {
  checkedAt: string;
  hostingPlatform: string;
  packageManager: 'bun' | 'npm' | 'pnpm' | 'yarn' | 'unknown';
  lockfile: string | null;
  conflictingLockfiles: string[];
  nodeVersion: string;
  bunVersion: string | null;
  requiredNodeRange: string;
  buildCommand: string;
  startCommand: string;
  buildStatus: 'PASS' | 'WARN' | 'FAIL';
  failedBuildStage: string | null;
  actualErrorMessage: string | null;
  suggestedFix: string | null;
  productionHealthStatus: 'HEALTHY' | 'DEGRADED' | 'UNKNOWN';
  missingBuildOrRuntimeDeps: string[];
  artifactsPresent: {
    distIndexHtml: boolean;
    distAdminHtml: boolean;
    distManifest: boolean;
    distServiceWorker: boolean;
  };
  hostingConfigs: HostingConfigAuditItem[];
  lastPipelineRunAt: string | null;
  pipelineStages: Array<{
    stage: string;
    status: 'PASS' | 'FAIL' | 'SKIP';
    durationMs: number;
    detail: string;
  }>;
}

interface OneClickStageItem {
  id: string;
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'ACTION_REQUIRED' | 'SKIP';
  durationMs: number;
  detail: string;
  remediation?: string;
}

interface GitHubSyncInspection {
  status: 'MATCH' | 'DIFF_SAFE_MERGE' | 'CONFLICT' | 'AUTH_REQUIRED' | 'ERROR';
  repo: string | null;
  branch: string;
  protectedBranch: boolean;
  localConflictFiles: Array<{ file: string; line: number }>;
  githubOnlyDeps: string[];
  localOnlyDeps: string[];
  versionDiffs: Array<{ pkg: string; local: string; github: string }>;
  message: string;
}

interface OneClickDeployReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  targetPlatform: string;
  overallStatus:
    | 'DEPLOYED_VERIFIED'
    | 'LOCAL_BUILD_VERIFIED_AUTH_REQUIRED'
    | 'FAILED_BUILD'
    | 'FAILED_CONFLICT'
    | 'FAILED_HEALTH';
  snapshotId: string;
  repairsApplied: string[];
  stages: OneClickStageItem[];
  githubInspection: GitHubSyncInspection;
  deploymentUrl: string | null;
  missingExternalAuth: string[];
  regionalNotices: string[];
  summaryMessage: string;
}

interface DeploymentStatusResponse {
  runtime: {
    mode: string;
    hostingProvider: string;
    nodeVersion: string;
  };
  firebase: {
    projectId: string | null;
    databaseId: string | null;
    present: boolean;
  };
  envAudit: {
    items: EnvAuditItem[];
    configuredCount: number;
    missingRequired: string[];
    missingOptional: string[];
  };
  binanceGeo: {
    spot: { blocked451: boolean; lastStatus: number | null; lastError: string | null; activeFallbackProvider: string | null };
    futures: { blocked451: boolean; lastStatus: number | null; lastError: string | null; activeFallbackProvider: string | null };
    anyBlocked451: boolean;
  };
  webrtc: {
    mode: string;
    sfuConfigured: boolean;
    turnConfigured: boolean;
    note: string;
  };
  lastVerification: {
    checkedAt: string;
    checks: DeploymentCheckItem[];
    outboundRegion: string | null;
    outboundCountry: string | null;
  } | null;
  buildDiagnostics?: BuildDiagnosticsState;
  lastOneClickDeploy?: OneClickDeployReport | null;
  snapshots: SnapshotMeta[];
  hostingSync: {
    vercelApiAuthorized: boolean;
    vercelDeployHookAuthorized?: boolean;
    renderAuthorized?: boolean;
    railwayAuthorized?: boolean;
    githubApiAuthorized: boolean;
    canPushExternalSecrets: boolean;
    limitation: string;
  };
  timestamp: string;
}

interface SyncResult {
  ok: boolean;
  provider: string;
  dryRun: boolean;
  syncedKeys: string[];
  skippedExistingSecrets: string[];
  manualActionRequired: string[];
  message: string;
}

export default function DeploymentHealthDashboard() {
  const [data, setData] = useState<DeploymentStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [deploying, setDeploying] = useState(false);
  const [deployTarget, setDeployTarget] = useState<DeployDestination>('AUTO');
  const [autoRepair, setAutoRepair] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [buildingCheck, setBuildingCheck] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [snapLabel, setSnapLabel] = useState('');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null);
  const [envFilter, setEnvFilter] = useState<'ALL' | 'MISSING' | 'REQUIRED' | 'SECRETS'>('ALL');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<DeploymentStatusResponse>('/api/admin-center/deployment/status');
      setData(res);
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Unable to load deployment status.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runOneClick = async (dryRun: boolean) => {
    setDeploying(true);
    setNotice(null);
    try {
      const res = await apiFetch<DeploymentStatusResponse & { oneClickDeploy?: OneClickDeployReport }>(
        '/api/admin-center/deployment/one-click',
        {
          method: 'POST',
          body: JSON.stringify({
            targetPlatform: deployTarget,
            autoRepair,
            dryRun,
          }),
        }
      );
      setData(res);
      const rep = res.oneClickDeploy || res.lastOneClickDeploy;
      if (rep) {
        setNotice({
          kind:
            rep.overallStatus === 'DEPLOYED_VERIFIED'
              ? 'ok'
              : rep.overallStatus === 'LOCAL_BUILD_VERIFIED_AUTH_REQUIRED'
              ? 'warn'
              : 'err',
          text: rep.summaryMessage,
        });
      }
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'One-Click deployment failed.' });
    } finally {
      setDeploying(false);
    }
  };

  const runVerify = async () => {
    setVerifying(true);
    setNotice(null);
    try {
      const res = await apiFetch<DeploymentStatusResponse & { verification?: { summary: { pass: number; warn: number; fail: number } } }>(
        '/api/admin-center/deployment/verify',
        { method: 'POST' }
      );
      setData(res);
      if (res.verification) {
        const s = res.verification.summary;
        setNotice({
          kind: s.fail > 0 ? 'warn' : 'ok',
          text: `Live verification finished: ${s.pass} PASS · ${s.warn} WARN · ${s.fail} FAIL`,
        });
      }
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Verification failed.' });
    } finally {
      setVerifying(false);
    }
  };

  const runBuildCheck = async () => {
    setBuildingCheck(true);
    setNotice(null);
    try {
      const res = await apiFetch<DeploymentStatusResponse>('/api/admin-center/deployment/build-check', {
        method: 'POST',
      });
      setData(res);
      const bd = res.buildDiagnostics;
      if (bd) {
        setNotice({
          kind: bd.buildStatus === 'FAIL' ? 'err' : bd.buildStatus === 'WARN' ? 'warn' : 'ok',
          text:
            bd.buildStatus === 'PASS'
              ? `Build pipeline passed (${bd.packageManager} · ${bd.nodeVersion})`
              : `Build check ${bd.buildStatus}: ${bd.failedBuildStage || 'Issue detected'}`,
        });
      }
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Build check failed.' });
    } finally {
      setBuildingCheck(false);
    }
  };

  const createSnapshot = async () => {
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; snapshot: SnapshotMeta; snapshots: SnapshotMeta[] }>(
        '/api/admin-center/deployment/snapshot',
        {
          method: 'POST',
          body: JSON.stringify({ label: snapLabel.trim() || 'Pre-deployment backup' }),
        }
      );
      setSnapLabel('');
      setData((prev) => (prev ? { ...prev, snapshots: res.snapshots } : prev));
      setNotice({ kind: 'ok', text: `Saved non-secret snapshot ${res.snapshot.id}.` });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Snapshot creation failed.' });
    }
  };

  const rollbackSnapshot = async (snapshotId: string) => {
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; restoredKeys: string[]; skippedSecrets: number; status: DeploymentStatusResponse }>(
        '/api/admin-center/deployment/rollback',
        {
          method: 'POST',
          body: JSON.stringify({ snapshotId }),
        }
      );
      setData(res.status);
      setNotice({
        kind: 'ok',
        text: `Rolled back ${res.restoredKeys.length} non-secret variable(s). Secrets were preserved untouched.`,
      });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Rollback failed.' });
    }
  };

  const exportManifest = async () => {
    try {
      const manifest = await apiFetch<Record<string, unknown>>('/api/admin-center/deployment/manifest');
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ah-trading-nonsecret-manifest-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice({ kind: 'ok', text: 'Exported non-secret deployment manifest (no secret values included).' });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Export failed.' });
    }
  };

  const runSyncCheck = async (dryRun: boolean) => {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await apiFetch<SyncResult>('/api/admin-center/deployment/sync-check', {
        method: 'POST',
        body: JSON.stringify({ dryRun }),
      });
      setSyncResult(res);
      setNotice({ kind: res.ok ? 'ok' : 'err', text: res.message });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Sync check failed.' });
    } finally {
      setSyncing(false);
    }
  };

  const filteredEnv = (data?.envAudit.items || []).filter((item) => {
    if (envFilter === 'MISSING') return !item.configured;
    if (envFilter === 'REQUIRED') return item.required;
    if (envFilter === 'SECRETS') return item.isSecret;
    return true;
  });

  if (loading && !data) {
    return <div className="p-6 text-xs font-mono text-[#A6A6A6]">Loading deployment diagnostics...</div>;
  }

  const checks = data?.lastVerification?.checks || [];
  const bd = data?.buildDiagnostics;
  const ocd = data?.lastOneClickDeploy;

  return (
    <div className="space-y-4 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-bold text-[#F5D76E]">Universal One-Click Deployment &amp; Health</h3>
          <p className="text-[11px] font-sans text-[#A6A6A6]">
            Automatic pre-deploy snapshot, conflict guard, safe config repair, production build, GitHub parity, and live host dispatch.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runBuildCheck()}
            disabled={buildingCheck || deploying}
            className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:border-[#F5D76E] disabled:opacity-50 text-[#F5D76E] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>{buildingCheck ? 'Checking Build...' : 'Run Build & Lint Check'}</span>
          </button>
          <button
            type="button"
            onClick={() => void runVerify()}
            disabled={verifying || deploying}
            className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] disabled:opacity-50 text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
            <span>{verifying ? 'Verifying...' : 'Run Live Checks'}</span>
          </button>
          <button
            type="button"
            onClick={() => void exportManifest()}
            className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Manifest</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            aria-label="Refresh status"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* One-Click Deployment Launch Console */}
      <div className="rounded-lg bg-[#0D0D0D] border border-[#D4AF37]/40 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-[#F5D76E] font-bold text-xs">
              <Rocket className="w-4 h-4 text-[#D4AF37]" />
              <span>One-Click Deployment Pipeline</span>
            </div>
            <div className="text-[11px] font-sans text-[#A6A6A6]">
              Backs up non-secret state, resolves safe config gaps, verifies TypeScript + Lint + Vite + server endpoints, checks GitHub parity, and triggers host deploy when authorized.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Hosting destination"
              value={deployTarget}
              onChange={(e) => setDeployTarget(e.target.value as DeployDestination)}
              disabled={deploying}
              className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] text-[11px] focus:border-[#D4AF37] outline-none"
            >
              <option value="AUTO">Destination: Auto-Detect</option>
              <option value="Railway">Railway (Nixpacks Full-Stack)</option>
              <option value="Nixpacks">Nixpacks Container</option>
              <option value="Render">Render (Node 22 Blueprint)</option>
              <option value="Vercel">Vercel (Static SPA + Remote API)</option>
              <option value="Docker">Docker Image Runtime</option>
            </select>

            <label className="inline-flex items-center gap-1.5 text-[11px] font-sans text-[#A6A6A6] px-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoRepair}
                onChange={(e) => setAutoRepair(e.target.checked)}
                disabled={deploying}
                className="accent-[#D4AF37]"
              />
              <span>Auto-repair configs</span>
            </label>

            <button
              type="button"
              onClick={() => void runOneClick(true)}
              disabled={deploying}
              className="h-9 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] disabled:opacity-50 text-[#F5D76E] font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              Dry Run
            </button>

            <button
              type="button"
              onClick={() => void runOneClick(false)}
              disabled={deploying}
              className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] disabled:opacity-50 text-[#050505] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Rocket className="w-3.5 h-3.5" />
              <span>{deploying ? 'Deploying Pipeline...' : 'Deploy Now'}</span>
            </button>
          </div>
        </div>

        {ocd && (
          <div className="pt-2 border-t border-[#302719] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2 text-[#A6A6A6]">
                <span
                  className={`font-bold ${
                    ocd.overallStatus === 'DEPLOYED_VERIFIED'
                      ? 'text-[#00D68F]'
                      : ocd.overallStatus === 'LOCAL_BUILD_VERIFIED_AUTH_REQUIRED'
                      ? 'text-[#F5D76E]'
                      : 'text-[#FF4D5A]'
                  }`}
                >
                  {ocd.overallStatus.replace(/_/g, ' ')}
                </span>
                <span aria-hidden="true">·</span>
                <span>Target: {ocd.targetPlatform}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">Snapshot: {ocd.snapshotId}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{new Date(ocd.finishedAt).toLocaleString()}</span>
              </div>
              {ocd.deploymentUrl && (
                <a
                  href={ocd.deploymentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[#F5D76E] underline hover:text-[#D4AF37]"
                >
                  Open {ocd.deploymentUrl}
                </a>
              )}
            </div>

            {ocd.repairsApplied.length > 0 && (
              <div className="text-[11px] font-sans text-[#00D68F]">
                Auto-repairs applied: {ocd.repairsApplied.join(' · ')}
              </div>
            )}

            {ocd.regionalNotices.length > 0 && (
              <div className="text-[11px] font-sans text-[#F5D76E]">
                Regional restriction notice: {ocd.regionalNotices.join(' · ')}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="border-b border-[#302719] text-[#A6A6A6] text-left">
                    <th className="py-1.5 pr-3">Stage</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5 pr-3 text-right">Time</th>
                    <th className="py-1.5">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {ocd.stages.map((st) => (
                    <tr key={st.id} className="border-b border-[#302719]/40 align-top">
                      <td className="py-1.5 pr-3 font-bold text-[#F5F5F5] whitespace-nowrap">{st.label}</td>
                      <td
                        className={`py-1.5 pr-3 font-bold whitespace-nowrap ${
                          st.status === 'PASS'
                            ? 'text-[#00D68F]'
                            : st.status === 'WARN' || st.status === 'ACTION_REQUIRED'
                            ? 'text-[#F5D76E]'
                            : st.status === 'FAIL'
                            ? 'text-[#FF4D5A]'
                            : 'text-[#A6A6A6]'
                        }`}
                      >
                        {st.status.replace('_', ' ')}
                      </td>
                      <td className="py-1.5 pr-3 text-right text-[#A6A6A6] tabular-nums whitespace-nowrap">
                        {st.durationMs}ms
                      </td>
                      <td className="py-1.5 font-sans text-[#A6A6A6]">
                        <div>{st.detail}</div>
                        {st.remediation && (
                          <div className="text-[#F5D76E]/90 mt-0.5">Action: {st.remediation}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {notice && (
        <div
          className={`p-2.5 rounded border text-[11px] ${
            notice.kind === 'ok'
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : notice.kind === 'warn'
              ? 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]'
              : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">Runtime Environment</div>
              <div className="text-sm font-bold text-[#F5D76E]">{data.runtime.mode}</div>
              <div className="text-[10px] text-[#A6A6A6] truncate">{data.runtime.hostingProvider}</div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">Firebase Project</div>
              <div className="text-sm font-bold text-[#F5F5F5] truncate">{data.firebase.projectId || 'Missing'}</div>
              <div className="text-[10px] text-[#A6A6A6] truncate">{data.firebase.databaseId || '(default)'}</div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">Env Keys Configured</div>
              <div className="text-sm font-bold text-[#00D68F] tabular-nums">
                {data.envAudit.configuredCount} / {data.envAudit.items.length}
              </div>
              <div className="text-[10px] text-[#A6A6A6] tabular-nums">
                {data.envAudit.missingRequired.length} required missing
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">WebRTC Calling Relay</div>
              <div className={`text-sm font-bold ${data.webrtc.turnConfigured || data.webrtc.sfuConfigured ? 'text-[#00D68F]' : 'text-[#F5D76E]'}`}>
                {data.webrtc.sfuConfigured ? 'SFU Ready' : data.webrtc.turnConfigured ? 'TURN Ready' : 'STUN Only'}
              </div>
              <div className="text-[10px] text-[#A6A6A6] truncate">{data.webrtc.mode}</div>
            </div>
          </div>

          {/* Build & Deployment Error Diagnostics Panel */}
          {bd && (
            <div className="rounded-lg bg-[#0D0D0D] border border-[#302719] p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#F5D76E] font-bold text-[11px]">
                  <Cpu className="w-4 h-4 text-[#D4AF37]" />
                  <span>Build &amp; Deployment Error Diagnostics</span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                      bd.buildStatus === 'PASS'
                        ? 'text-[#00D68F] border-[#00D68F]/40 bg-[#00D68F]/10'
                        : bd.buildStatus === 'WARN'
                        ? 'text-[#F5D76E] border-[#D4AF37]/40 bg-[#D4AF37]/10'
                        : 'text-[#FF4D5A] border-[#FF4D5A]/40 bg-[#FF4D5A]/10'
                    }`}
                  >
                    BUILD: {bd.buildStatus}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                      bd.productionHealthStatus === 'HEALTHY'
                        ? 'text-[#00D68F] border-[#00D68F]/40 bg-[#00D68F]/10'
                        : 'text-[#FF4D5A] border-[#FF4D5A]/40 bg-[#FF4D5A]/10'
                    }`}
                  >
                    PROD: {bd.productionHealthStatus}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
                <div className="p-2 rounded bg-[#050505] border border-[#302719]/80">
                  <div className="text-[10px] text-[#A6A6A6]">Hosting Platform</div>
                  <div className="text-[#F5F5F5] font-bold truncate">{bd.hostingPlatform}</div>
                </div>
                <div className="p-2 rounded bg-[#050505] border border-[#302719]/80">
                  <div className="text-[10px] text-[#A6A6A6]">Package Manager</div>
                  <div className="text-[#F5D76E] font-bold truncate">
                    {bd.packageManager} {bd.lockfile ? `(${bd.lockfile})` : ''}
                  </div>
                </div>
                <div className="p-2 rounded bg-[#050505] border border-[#302719]/80">
                  <div className="text-[10px] text-[#A6A6A6]">Runtime Version</div>
                  <div className="text-[#F5F5F5] font-bold truncate">
                    Node {bd.nodeVersion} {bd.bunVersion ? `· Bun ${bd.bunVersion}` : ''}
                  </div>
                  <div className="text-[10px] text-[#A6A6A6]">Req: {bd.requiredNodeRange}</div>
                </div>
                <div className="p-2 rounded bg-[#050505] border border-[#302719]/80">
                  <div className="text-[10px] text-[#A6A6A6]">Failed Build Stage</div>
                  <div className={`font-bold truncate ${bd.failedBuildStage ? 'text-[#FF4D5A]' : 'text-[#00D68F]'}`}>
                    {bd.failedBuildStage || 'None'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                <div className="p-2 rounded bg-[#050505] border border-[#302719]/80">
                  <div className="text-[10px] text-[#A6A6A6] mb-0.5">Build Command</div>
                  <code className="text-[#F5D76E] break-all">{bd.buildCommand}</code>
                </div>
                <div className="p-2 rounded bg-[#050505] border border-[#302719]/80">
                  <div className="text-[10px] text-[#A6A6A6] mb-0.5">Start Command &amp; Bundle Artifacts</div>
                  <div className="text-[#F5F5F5] break-all">{bd.startCommand}</div>
                  <div className="text-[10px] text-[#A6A6A6] mt-0.5">
                    dist/index.html: {bd.artifactsPresent.distIndexHtml ? 'OK' : 'Missing'} · dist/admin.html:{' '}
                    {bd.artifactsPresent.distAdminHtml ? 'OK' : 'Missing'} · sw.js:{' '}
                    {bd.artifactsPresent.distServiceWorker ? 'OK' : 'Missing'}
                  </div>
                </div>
              </div>

              {(bd.actualErrorMessage || bd.suggestedFix) && (
                <div className="p-2.5 rounded bg-[#160B0D] border border-[#FF4D5A]/40 space-y-1.5 text-[11px]">
                  {bd.actualErrorMessage && (
                    <div>
                      <div className="text-[10px] font-bold text-[#FF4D5A]">Actual Error Output (Secrets Redacted)</div>
                      <pre className="whitespace-pre-wrap break-words text-[#F5F5F5] font-mono text-[10px] mt-0.5">
                        {bd.actualErrorMessage}
                      </pre>
                    </div>
                  )}
                  {bd.suggestedFix && (
                    <div className="text-[#F5D76E] font-sans">
                      <span className="font-bold">Suggested Fix:</span> {bd.suggestedFix}
                    </div>
                  )}
                </div>
              )}

              {bd.pipelineStages.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] text-[#A6A6A6]">
                    Last Pipeline Check ({bd.lastPipelineRunAt ? new Date(bd.lastPipelineRunAt).toLocaleString() : '—'})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5">
                    {bd.pipelineStages.map((st) => (
                      <div
                        key={st.stage}
                        className="p-2 rounded bg-[#050505] border border-[#302719] flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[#F5F5F5] font-bold truncate">{st.stage}</div>
                          <div className="text-[10px] text-[#A6A6A6] font-sans truncate">{st.detail}</div>
                        </div>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                            st.status === 'PASS'
                              ? 'bg-[#00D68F]/15 text-[#00D68F]'
                              : st.status === 'SKIP'
                              ? 'bg-[#1F1F1F] text-[#A6A6A6]'
                              : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                          }`}
                        >
                          {st.status} · {st.durationMs}ms
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Multi-Hosting Config Matrix */}
              <div className="pt-1 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#F5D76E]">
                  <Server className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span>Multi-Hosting Configuration Readiness</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="border-b border-[#302719] text-[#A6A6A6] text-left">
                        <th className="py-1.5 pr-3">Platform</th>
                        <th className="py-1.5 pr-3">Config</th>
                        <th className="py-1.5 pr-3">Scope</th>
                        <th className="py-1.5 pr-3">Status</th>
                        <th className="py-1.5">Build / Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bd.hostingConfigs.map((hc) => (
                        <tr key={hc.platform} className="border-b border-[#302719]/40">
                          <td className="py-1.5 pr-3 font-bold text-[#F5F5F5] whitespace-nowrap">{hc.platform}</td>
                          <td className="py-1.5 pr-3 text-[#F5D76E] whitespace-nowrap">{hc.configFile}</td>
                          <td className="py-1.5 pr-3 text-[#A6A6A6] whitespace-nowrap">{hc.supportScope}</td>
                          <td
                            className={`py-1.5 pr-3 font-bold whitespace-nowrap ${
                              hc.status === 'READY'
                                ? 'text-[#00D68F]'
                                : hc.status === 'PARTIAL'
                                ? 'text-[#F5D76E]'
                                : 'text-[#FF4D5A]'
                            }`}
                          >
                            {hc.status}
                          </td>
                          <td className="py-1.5 font-sans text-[#A6A6A6] min-w-[220px]">{hc.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Admin-only WebRTC & Binance 451 diagnostic notices */}
          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-2">
            <div className="flex items-center gap-2 text-[#F5D76E] font-bold text-[11px]">
              <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
              <span>Hosting Sync &amp; Secret Boundary</span>
            </div>
            <p className="text-[11px] font-sans text-[#A6A6A6]">{data.hostingSync.limitation}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void runSyncCheck(true)}
                disabled={syncing}
                className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                <span>{syncing ? 'Checking...' : 'Check Hosting Sync (Dry Run)'}</span>
              </button>
              {data.hostingSync.vercelApiAuthorized && (
                <button
                  type="button"
                  onClick={() => void runSyncCheck(false)}
                  disabled={syncing}
                  className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  <span>Sync Non-Secret Config to Vercel</span>
                </button>
              )}
              <span className="text-[10px] text-[#A6A6A6]">
                Vercel API: {data.hostingSync.vercelApiAuthorized ? 'Authorized' : 'Not configured'} · GitHub API:{' '}
                {data.hostingSync.githubApiAuthorized ? 'Authorized' : 'Not configured'}
              </span>
            </div>
            {syncResult && (
              <div className="p-2.5 rounded bg-[#050505] border border-[#302719] text-[11px] text-[#A6A6A6] space-y-1">
                <div className="text-[#F5F5F5]">{syncResult.provider}: {syncResult.message}</div>
                {syncResult.manualActionRequired.length > 0 && (
                  <div className="text-[#F5D76E]">Manual host configuration needed: {syncResult.manualActionRequired.join(', ')}</div>
                )}
              </div>
            )}
          </div>

          {/* Live Verification Probes */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-bold text-[#F5D76E]">
                Live Verification Results
                {data.lastVerification && (
                  <span className="font-normal text-[#A6A6A6] ml-2">
                    ({new Date(data.lastVerification.checkedAt).toLocaleString()}
                    {data.lastVerification.outboundRegion ? ` · Egress: ${data.lastVerification.outboundRegion}` : ''})
                  </span>
                )}
              </div>
            </div>
            {checks.length === 0 ? (
              <div className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[11px] text-[#A6A6A6]">
                Click &quot;Run Live Checks&quot; to probe backend storage, Firebase config, AI readiness, Binance Spot/Futures (HTTP 451), fallback feeds, and WebRTC TURN/SFU status.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {checks.map((c) => {
                  const Icon = c.status === 'PASS' ? CheckCircle2 : c.status === 'WARN' ? AlertTriangle : XCircle;
                  const cls =
                    c.status === 'PASS'
                      ? 'text-[#00D68F] border-[#00D68F]/40 bg-[#00D68F]/10'
                      : c.status === 'WARN'
                      ? 'text-[#F5D76E] border-[#D4AF37]/40 bg-[#D4AF37]/10'
                      : 'text-[#FF4D5A] border-[#FF4D5A]/40 bg-[#FF4D5A]/10';
                  return (
                    <div key={c.id} className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Icon className={`w-3.5 h-3.5 shrink-0 ${c.status === 'PASS' ? 'text-[#00D68F]' : c.status === 'WARN' ? 'text-[#F5D76E]' : 'text-[#FF4D5A]'}`} />
                          <span className="font-bold text-[#F5F5F5] truncate">{c.label}</span>
                        </div>
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0 ${cls}`}>{c.status}</span>
                      </div>
                      <div className="text-[11px] font-sans text-[#A6A6A6]">{c.detail}</div>
                      {c.remediation && (
                        <div className="text-[10px] font-sans text-[#F5D76E]/90">Action: {c.remediation}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Environment Variables Presence Audit (NEVER shows secret values) */}
          <div className="rounded-lg bg-[#0D0D0D] border border-[#302719] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-bold text-[#F5D76E]">Environment Variable Audit (Values Hidden for Secrets)</div>
              <div className="flex items-center gap-1 p-0.5 rounded bg-[#050505] border border-[#302719]">
                {(['ALL', 'MISSING', 'REQUIRED', 'SECRETS'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setEnvFilter(f)}
                    className={`px-2 py-1 rounded text-[10px] cursor-pointer ${
                      envFilter === f ? 'bg-[#D4AF37] text-[#050505] font-bold' : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="border-b border-[#302719] text-[#A6A6A6] text-left">
                    <th className="py-1.5 pr-3">Variable</th>
                    <th className="py-1.5 pr-3">Category</th>
                    <th className="py-1.5 pr-3">Type</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEnv.map((item) => (
                    <tr key={item.name} className="border-b border-[#302719]/40">
                      <td className="py-1.5 pr-3 text-[#F5F5F5] whitespace-nowrap">{item.name}</td>
                      <td className="py-1.5 pr-3 text-[#A6A6A6] whitespace-nowrap">{item.category}</td>
                      <td className="py-1.5 pr-3 text-[#A6A6A6] whitespace-nowrap">
                        {item.isSecret ? 'Secret' : 'Config'}
                        {item.required ? ' · Required' : ''}
                      </td>
                      <td className={`py-1.5 pr-3 font-bold whitespace-nowrap ${item.configured ? 'text-[#00D68F]' : item.required ? 'text-[#FF4D5A]' : 'text-[#A6A6A6]'}`}>
                        {item.configured ? 'SET' : 'MISSING'}
                      </td>
                      <td className="py-1.5 font-sans text-[#A6A6A6] min-w-[200px]">
                        {item.isSecret ? item.purpose : item.nonSecretValue ? `Value: ${item.nonSecretValue}` : item.purpose}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Configuration Snapshots & Rollback */}
          <div className="rounded-lg bg-[#0D0D0D] border border-[#302719] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-bold text-[#F5D76E]">Non-Secret Config Snapshots &amp; Rollback</div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={snapLabel}
                  onChange={(e) => setSnapLabel(e.target.value)}
                  placeholder="Snapshot label..."
                  className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] outline-none text-[11px] text-[#F5F5F5] w-44"
                />
                <button
                  type="button"
                  onClick={() => void createSnapshot()}
                  className="h-8 px-3 rounded border border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Backup</span>
                </button>
              </div>
            </div>
            {data.snapshots.length === 0 ? (
              <div className="text-[11px] text-[#A6A6A6]">No snapshots created yet. Create one before updating production configuration.</div>
            ) : (
              <div className="space-y-1.5">
                {data.snapshots.map((snap) => (
                  <div key={snap.id} className="p-2.5 rounded bg-[#050505] border border-[#302719] flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[#F5F5F5] font-bold truncate">{snap.label}</div>
                      <div className="text-[10px] text-[#A6A6A6]">
                        {new Date(snap.createdAt).toLocaleString()} · {snap.environment} · {snap.configuredCount} keys set · {snap.passCount} PASS / {snap.failCount} FAIL
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void rollbackSnapshot(snap.id)}
                      className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[10px] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Rollback Non-Secrets</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
