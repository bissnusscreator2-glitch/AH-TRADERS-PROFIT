export type DemoJournalDirection = 'BUY' | 'SELL';
export type DemoJournalCloseReason = 'TP' | 'SL' | 'MANUAL' | 'PARTIAL';
export type DemoJournalOutcome = 'WIN' | 'LOSS' | 'BREAKEVEN';
export type DemoJournalReviewStatus =
  | 'PENDING'
  | 'COMPLETED'
  | 'AI_UNAVAILABLE'
  | 'DATA_UNAVAILABLE';

export interface DemoAiTradeReview {
  status: DemoJournalReviewStatus;
  whyWonOrLost: string;
  entryQuality: string;
  slPlacementReview: string;
  tpRealismReview: string;
  marketStructureAndLiquidityReview: string;
  mistakesAndImprovements: string;
  lessonsForFutureTrades: string;
  providerUsed?: string;
  modelUsed?: string;
  generatedAt: string | null;
  errorNote?: string | null;
}

export interface DemoAiJournalEntry {
  id: string;
  /** Unique idempotency key for this exact closed trade / partial-close event */
  tradeId: string;
  /** Underlying demo position ID */
  positionId: string;
  accountType: 'DEMO';
  simulated: true;
  symbol: string;
  direction: DemoJournalDirection;
  source: 'MANUAL' | 'AI_AUTO' | 'AI_MANUAL_IMPORT';
  timeframe: string;
  entryPrice: number;
  exitPrice: number;
  entryTimestamp: string;
  exitTimestamp: string;
  lotSize: number;
  closedVolume: number;
  remainingVolumeAfterClose: number;
  sizeLabel: string;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  takeProfit3: number | null;
  riskAmountUsd: number;
  commissionUsd: number;
  grossPnlUsd: number;
  realizedPnlUsd: number;
  actualRR: number;
  durationSec: number;
  durationLabel: string;
  entryReason: string;
  setupType: string;
  marketStructureAtEntry: string;
  liquidityObservations: string;
  smcIctObservations: string;
  aiAnalysisAtEntry: string;
  signalId?: string;
  signalTradeCode?: string;
  closeReason: DemoJournalCloseReason;
  closeReasonDetail: string;
  isPartialClose: boolean;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  outcome: DemoJournalOutcome;
  hasOriginalMarketContext: boolean;
  hasOriginalAiAnalysis: boolean;
  aiReview: DemoAiTradeReview;
  createdAt: string;
  updatedAt: string;
}

export interface DemoJournalSummary {
  totalClosedTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakevenTrades: number;
  totalRealizedPnlUsd: number;
  pendingReviews: number;
  completedReviews: number;
}

export interface DemoJournalListResponse {
  entries: DemoAiJournalEntry[];
  summary: DemoJournalSummary;
}
