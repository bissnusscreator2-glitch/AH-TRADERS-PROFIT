export interface IdeTreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  mtime?: string;
  ext?: string;
  protected?: boolean;
  children?: IdeTreeNode[];
}

export interface IdeTab {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  sha256: string;
  language: string;
  secretWarnings: Array<{ label: string; count: number }>;
  dirty: boolean;
}

export interface IdeBackupRecord {
  id: string;
  filePath: string;
  backupFile: string;
  sha256: string;
  size: number;
  actor: string;
  reason: string;
  createdAt: string;
}

export interface IdeProblemRecord {
  id: string;
  fingerprint: string;
  severity: 'ERROR' | 'WARNING' | 'INFO';
  source: string;
  code: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  stack?: string;
  module?: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  ackReason?: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface IdeImportPreviewItem {
  targetPath: string;
  originalName: string;
  size: number;
  status: 'NEW' | 'DUPLICATE' | 'BLOCKED' | 'UNSUPPORTED';
  reason?: string;
  secretFindings: string[];
  selectedAction: 'import' | 'replace' | 'rename' | 'skip';
}

export interface IdeImportPreview {
  destination: string;
  mode: 'files' | 'folder' | 'zip';
  totalFiles: number;
  totalBytes: number;
  duplicates: number;
  blocked: number;
  unsupported: number;
  secretWarnings: Array<{ file: string; label: string; count: number }>;
  items: IdeImportPreviewItem[];
}

export interface IdeImportHistoryRecord {
  id: string;
  name: string;
  admin: string;
  destination: string;
  mode: 'files' | 'folder' | 'zip';
  totalFiles: number;
  importedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  errors: string[];
  warnings: string[];
  createdAt: string;
}

export interface GitHubStatusInfo {
  connected: boolean;
  repo: string | null;
  defaultBranch: string;
  activeBranch: string;
  hasLocalGit: boolean;
  reason?: string;
  requiredEnvVars: string[];
}

export interface VercelStatusInfo {
  connected: boolean;
  projectId: string | null;
  reason?: string;
  requiredEnvVars: string[];
}

export interface IdeDeploymentRecord {
  id: string;
  environment: 'preview' | 'production';
  branch: string;
  commitSha?: string;
  url?: string;
  status: string;
  triggeredBy: string;
  message: string;
  createdAt: string;
}

export interface AnalysisEngineRef {
  id: string;
  label: string;
  path: string;
}

export interface IdeAiProposal {
  providerName: string;
  modelId: string;
  explanation: string;
  proposedCode?: string;
  affectedFile: string;
  risks: string[];
}

export type IdeTerminalProfile = 'powershell' | 'server-checks';

export interface IdeTerminalEntry {
  id: string;
  command: string;
  profile: IdeTerminalProfile;
  cwd: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'STOPPED' | 'TIMEOUT';
  stdout: string;
  stderr: string;
  exitCode: number | null;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  backend: 'windows-companion' | 'windows-local' | 'server-checks';
}

export interface IdeTerminalSession {
  id: string;
  name: string;
  profile: IdeTerminalProfile;
  owner: string;
  cwd: string;
  createdAt: string;
  runningEntryId: string | null;
  entries: IdeTerminalEntry[];
}

export interface PowerShellBackendStatus {
  connected: boolean;
  mode: 'windows-companion' | 'windows-local' | 'disconnected';
  statusLabel: string;
  hostPlatform: string;
  projectRootName: string;
  localGitPresent: boolean;
  agentUrlConfigured: boolean;
  agentTokenConfigured: boolean;
  agentHealthy: boolean;
  agentError?: string;
  agentVersion?: string;
  agentShell?: string;
  agentCwd?: string;
  timeoutMs: number;
  allowedCommands: Array<{ id: string; command: string; description: string; profiles: IdeTerminalProfile[]; mutating?: boolean }>;
  requiredEnvVars: string[];
  setupHint: string;
}

export interface LocalGitSummary {
  hasLocalGit: boolean;
  branch?: string;
  statusLines: string[];
  recentCommits: string[];
  note?: string;
}

