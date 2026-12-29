export type GlobalErrorCategory =
  | 'FRONTEND_REACT'
  | 'BACKEND_NODE'
  | 'TYPESCRIPT_COMPILE'
  | 'API_CONNECTION'
  | 'API_AUTH'
  | 'GEMINI_AI'
  | 'MARKET_DATA_WS'
  | 'BINANCE_FEED'
  | 'EXNESS_FEED'
  | 'TRADING_ENGINE'
  | 'ICT_ANALYSIS'
  | 'ORDER_EXECUTION'
  | 'DATABASE'
  | 'CONFIG_ENV'
  | 'NETWORK_TIMEOUT'
  | 'UNKNOWN';

export type AutoRepairStatus =
  | 'DETECTED'
  | 'DIAGNOSING'
  | 'PATCH_PENDING_APPROVAL'
  | 'AUTO_FIXED'
  | 'REPAIR_FAILED'
  | 'ADMIN_ACTION_REQUIRED'
  | 'VERIFIED'
  | 'ROLLED_BACK'
  | 'IGNORED';

export type VerificationResult = 'PASSED' | 'FAILED' | 'PENDING' | 'NOT_RUN';

export interface SafeProposedPatch {
  filePath: string;
  targetSnippet: string;
  replacementSnippet: string;
  rationale: string;
  requiresAdminApproval: boolean;
  riskReason: string | null;
}

export interface RepairHistoryEvent {
  at: string;
  action:
    | 'DETECTED'
    | 'OCCURRENCE_UPDATED'
    | 'CAUSE_CHANGED'
    | 'DIAGNOSIS_STARTED'
    | 'DIAGNOSIS_COMPLETED'
    | 'AUTO_PATCH_APPLIED'
    | 'ADMIN_PATCH_APPLIED'
    | 'PATCH_BLOCKED_SAFETY'
    | 'VERIFICATION_PASSED'
    | 'VERIFICATION_FAILED'
    | 'ROLLED_BACK'
    | 'IGNORED'
    | 'REOPENED'
    | 'API_RECOVERY_CHECK'
    | 'TRADING_SAFETY_PAUSED'
    | 'TRADING_SAFETY_RESUMED';
  actor: string;
  summary: string;
  details?: string;
}

export interface SelfHealingErrorRecord {
  id: string;
  fingerprint: string;
  causeHash: string;
  errorCode: string;
  category: GlobalErrorCategory;
  severity: 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';
  source: string;
  affectedModule: string;
  endpoint?: string;
  originalMessage: string;
  technicalDetails: string;
  stackTrace?: string;
  codeContextSnippet?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  repairStatus: AutoRepairStatus;
  geminiModelUsed?: string | null;
  geminiRootCause?: string | null;
  geminiSolution?: string | null;
  geminiManualInstructions?: string | null;
  geminiConfidence?: number | null;
  repairAttemptSummary?: string | null;
  repairFailureReason?: string | null;
  repairAttempts: number;
  autoAttemptedForCauseHash?: string | null;
  verificationResult: VerificationResult;
  verificationDetails?: string | null;
  proposedPatch?: SafeProposedPatch | null;
  appliedBackupId?: string | null;
  isFinancialSafetySensitive: boolean;
  history: RepairHistoryEvent[];
}

export interface RepairBackupSnapshot {
  id: string;
  errorId: string;
  filePath: string;
  createdAt: string;
  createdBy: string;
  reason: string;
  status: 'ACTIVE' | 'RESTORED';
  restoredAt?: string | null;
  restoredBy?: string | null;
}

export interface AdminRepairNotification {
  id: string;
  type: 'AUTO_REPAIR_SUCCESS' | 'ADMIN_ACTION_REQUIRED';
  title: 'AI AUTO REPAIR SUCCESSFUL' | 'ADMIN ACTION REQUIRED';
  errorId: string;
  originalError: string;
  rootCause: string;
  solutionOrAttempt: string;
  failureReason?: string;
  manualFix?: string;
  verification: string;
  createdAt: string;
  dismissed: boolean;
}

export interface AutoRepairSettings {
  autoDiagnoseEnabled: boolean;
  autoApplySafePatches: boolean;
  tradingExecutionPaused: boolean;
  tradingPauseReason: string | null;
  tradingPausedAt: string | null;
  maxAutoAttemptsPerCause: number;
}

export interface AutoRepairCounts {
  total: number;
  open: number;
  autoFixed: number;
  pendingApproval: number;
  actionRequired: number;
  rolledBack: number;
  ignored: number;
  financialSensitive: number;
}

export interface ApiHealthProbeRow {
  service: string;
  status: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE' | 'NOT_CONFIGURED';
  detail: string;
  checkedAt: string;
  recoverable: boolean;
}

export interface AutoRepairSummaryResponse {
  records: SelfHealingErrorRecord[];
  counts: AutoRepairCounts;
  settings: AutoRepairSettings;
  backups: RepairBackupSnapshot[];
  notifications: AdminRepairNotification[];
  protectedRules: string[];
  lastTypeCheck: {
    ranAt: string | null;
    ok: boolean | null;
    errorCount: number;
    output: string;
  };
}
