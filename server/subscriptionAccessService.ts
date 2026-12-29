import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Express, NextFunction, Response } from 'express';
import { type AuthedRequest, requireAdminSession, requireSession } from './auth.ts';

export type FeatureAccessMode = 'FREE' | 'PAID' | 'LOCKED';
export type PlanDurationUnit = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'LIFETIME';
export type PaymentStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REFUNDED';

export interface ManagedFeatureRecord {
  id: string;
  name: string;
  category: string;
  description: string;
  mode: FeatureAccessMode;
  securityRestricted: boolean;
  updatedAt: string;
}

export interface SubscriptionPlanRecord {
  id: string;
  name: string;
  priceUsd: number;
  duration: PlanDurationUnit;
  benefits: string[];
  featureIds: string[];
  active: boolean;
  isPromo?: boolean;
  trialDays?: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserEntitlementOverride {
  traderId: string;
  featureId: string;
  effect: 'GRANT_FREE' | 'GRANT_PAID' | 'LOCK' | 'SUSPEND';
  expiresAt: string | null;
  reason?: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ActiveUserSubscription {
  id: string;
  traderId: string;
  planId: string;
  planName: string;
  startedAt: string;
  expiresAt: string | null;
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
  paymentId?: string;
}

export interface SubscriptionPaymentRecord {
  id: string;
  traderId: string;
  userEmail?: string;
  planId: string;
  planName: string;
  amountUsd: number;
  method: string;
  txId: string;
  txIdNormalized: string;
  note?: string;
  status: PaymentStatus;
  submittedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  reviewNote?: string;
}

export interface UnlockMethodsConfig {
  whatsappEnabled: boolean;
  whatsappNumber: string;
  emailEnabled: boolean;
  supportEmail: string;
  supportChatEnabled: boolean;
  plansEnabled: boolean;
  paymentInstructions: string;
}

interface SubscriptionStoreState {
  features: ManagedFeatureRecord[];
  plans: SubscriptionPlanRecord[];
  userOverrides: UserEntitlementOverride[];
  userSubscriptions: ActiveUserSubscription[];
  payments: SubscriptionPaymentRecord[];
  unlockMethods: UnlockMethodsConfig;
  auditLogs: Array<{ id: string; actor: string; action: string; target: string; detail: string; at: string }>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'subscriptions_access.json');

const DURATION_MS: Record<PlanDurationUnit, number | null> = {
  DAILY: 86_400_000,
  WEEKLY: 7 * 86_400_000,
  MONTHLY: 30 * 86_400_000,
  QUARTERLY: 90 * 86_400_000,
  HALF_YEARLY: 180 * 86_400_000,
  YEARLY: 365 * 86_400_000,
  LIFETIME: null,
};

const DEFAULT_FEATURES: Array<Omit<ManagedFeatureRecord, 'updatedAt'>> = [
  { id: 'trading_terminal', name: 'Trading Terminal', category: 'Core', description: 'Live chart & workspace access.', mode: 'FREE', securityRestricted: false },
  { id: 'demo_trading', name: 'Demo Trading', category: 'Trading', description: 'Paper trading account & orders.', mode: 'FREE', securityRestricted: false },
  { id: 'rrr_calculator', name: 'RRR Calculator', category: 'Tools', description: 'Position size & risk/reward calculator.', mode: 'FREE', securityRestricted: false },
  { id: 'ai_analysis', name: 'AI Analysis', category: 'AI', description: 'Automated technical & market analysis.', mode: 'FREE', securityRestricted: false },
  { id: 'ai_assistant', name: 'AI Assistant', category: 'AI', description: 'Interactive strategy & chart assistant.', mode: 'FREE', securityRestricted: false },
  { id: 'ai_chart_analysis', name: 'AI Chart Analysis', category: 'AI', description: 'Visual annotation overlays synced to user styles.', mode: 'FREE', securityRestricted: false },
  { id: 'indicator_studio', name: 'Indicator Studio', category: 'Indicators', description: 'Create, compile & manage custom indicators.', mode: 'PAID', securityRestricted: false },
  { id: 'custom_indicators', name: 'Custom Indicators', category: 'Indicators', description: 'Run published custom TS/JS indicators.', mode: 'FREE', securityRestricted: false },
  { id: 'smc_ict_indicators', name: 'SMC & ICT Indicators', category: 'Indicators', description: 'BOS, CHoCH, OB, FVG, Liquidity & OTE suite.', mode: 'FREE', securityRestricted: false },
  { id: 'advanced_chart_tools', name: 'Advanced Chart Tools', category: 'Tools', description: 'Drawing templates, Fib suites & channels.', mode: 'FREE', securityRestricted: false },
  { id: 'real_accounts_mt5', name: 'MT5 Real Account', category: 'Real Accounts', description: 'Authenticated Exness MT5 bridge trading.', mode: 'PAID', securityRestricted: false },
  { id: 'real_accounts_binance', name: 'Binance Real Account', category: 'Real Accounts', description: 'Official Binance Spot HMAC-SHA256 API.', mode: 'PAID', securityRestricted: false },
  { id: 'advanced_market_data', name: 'Advanced Market Data', category: 'Data', description: 'Multi-timeframe institutional feed access.', mode: 'FREE', securityRestricted: false },
  { id: 'order_flow', name: 'Order Flow / CVD', category: 'Data', description: 'Tick aggressor delta (when feed supports it).', mode: 'PAID', securityRestricted: false },
  { id: 'volume_profile', name: 'Volume Profile', category: 'Data', description: 'OHLCV price-bin POC/VAH/VAL profile.', mode: 'FREE', securityRestricted: false },
  { id: 'signals', name: 'Trading Signals', category: 'Signals', description: 'Institutional setups & alerts.', mode: 'FREE', securityRestricted: false },
  { id: 'history', name: 'Trade History', category: 'Trading', description: 'Executed trades & journal records.', mode: 'FREE', securityRestricted: false },
  { id: 'traders_social', name: 'Traders Social Feed', category: 'Community', description: 'Posts, likes, comments & profiles.', mode: 'FREE', securityRestricted: false },
  { id: 'vip_chat', name: 'VIP Chat Room', category: 'Community', description: 'Private VIP group discussion.', mode: 'PAID', securityRestricted: false },
  { id: 'support_chat', name: 'Support Chat', category: 'Support', description: 'Direct AH TRADING support channel.', mode: 'FREE', securityRestricted: false },
  { id: 'reports', name: 'Performance Reports', category: 'Analytics', description: 'Detailed trading & equity analytics.', mode: 'FREE', securityRestricted: false },
];

const DEFAULT_PLANS: SubscriptionPlanRecord[] = [
  {
    id: 'plan_pro_monthly',
    name: 'AH PRO Monthly',
    priceUsd: 29,
    duration: 'MONTHLY',
    benefits: ['All SMC & ICT Indicators', 'Indicator Studio Access', 'VIP Chat Room', 'MT5 & Binance Real Account Access'],
    featureIds: ['indicator_studio', 'smc_ict_indicators', 'real_accounts_mt5', 'real_accounts_binance', 'vip_chat', 'order_flow'],
    active: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'plan_elite_yearly',
    name: 'AH ELITE Yearly',
    priceUsd: 249,
    duration: 'YEARLY',
    benefits: ['Everything in PRO', 'Priority Support Chat', 'Full Annual Discount'],
    featureIds: ['indicator_studio', 'smc_ict_indicators', 'real_accounts_mt5', 'real_accounts_binance', 'vip_chat', 'order_flow', 'reports'],
    active: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

let cache: SubscriptionStoreState | null = null;

function loadState(): SubscriptionStoreState {
  if (cache) return cache;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<SubscriptionStoreState>;
      const now = new Date().toISOString();
      const loadedFeatures = Array.isArray(parsed.features) ? parsed.features : [];
      const existingIds = new Set(loadedFeatures.map((f) => f.id));
      for (const df of DEFAULT_FEATURES) {
        if (!existingIds.has(df.id)) loadedFeatures.push({ ...df, updatedAt: now });
      }
      cache = {
        features: loadedFeatures,
        plans: Array.isArray(parsed.plans) && parsed.plans.length > 0 ? parsed.plans : DEFAULT_PLANS,
        userOverrides: Array.isArray(parsed.userOverrides) ? parsed.userOverrides : [],
        userSubscriptions: Array.isArray(parsed.userSubscriptions) ? parsed.userSubscriptions : [],
        payments: Array.isArray(parsed.payments) ? parsed.payments : [],
        unlockMethods: {
          whatsappEnabled: parsed.unlockMethods?.whatsappEnabled ?? true,
          whatsappNumber: String(parsed.unlockMethods?.whatsappNumber || ''),
          emailEnabled: parsed.unlockMethods?.emailEnabled ?? true,
          supportEmail: String(parsed.unlockMethods?.supportEmail || 'support@ahtrading.com'),
          supportChatEnabled: parsed.unlockMethods?.supportChatEnabled ?? true,
          plansEnabled: parsed.unlockMethods?.plansEnabled ?? true,
          paymentInstructions: String(parsed.unlockMethods?.paymentInstructions || 'Submit your payment reference / TxID after transferring. Access unlocks strictly after Administrator verification.'),
        },
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      };
      return cache;
    }
  } catch {
    // ignore corrupt file
  }
  const now = new Date().toISOString();
  cache = {
    features: DEFAULT_FEATURES.map((f) => ({ ...f, updatedAt: now })),
    plans: DEFAULT_PLANS,
    userOverrides: [],
    userSubscriptions: [],
    payments: [],
    unlockMethods: {
      whatsappEnabled: true,
      whatsappNumber: '',
      emailEnabled: true,
      supportEmail: 'support@ahtrading.com',
      supportChatEnabled: true,
      plansEnabled: true,
      paymentInstructions: 'Submit your payment reference / TxID after transferring. Access unlocks strictly after Administrator verification.',
    },
    auditLogs: [],
  };
  return cache;
}

function saveState(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(loadState(), null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function logAudit(actor: string, action: string, target: string, detail: string): void {
  const st = loadState();
  st.auditLogs.unshift({
    id: `sub_log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    actor,
    action,
    target,
    detail,
    at: new Date().toISOString(),
  });
  st.auditLogs = st.auditLogs.slice(0, 250);
  saveState();
}

/** Auto-expires stale subscriptions and returns live active list for user. */
export function sweepExpiredSubscriptions(): number {
  const st = loadState();
  const now = Date.now();
  let expiredCount = 0;
  for (const sub of st.userSubscriptions) {
    if (sub.status === 'ACTIVE' && sub.expiresAt && Date.parse(sub.expiresAt) <= now) {
      sub.status = 'EXPIRED';
      expiredCount++;
      logAudit('SYSTEM', 'SUBSCRIPTION_EXPIRED', sub.traderId, `${sub.planName} expired at ${sub.expiresAt}`);
    }
  }
  if (expiredCount > 0) saveState();
  return expiredCount;
}

export interface FeatureEvaluationResult {
  featureId: string;
  allowed: boolean;
  mode: FeatureAccessMode;
  reason: string;
  priorityTier: 1 | 2 | 3 | 4 | 5;
  expiresAt?: string | null;
}

/**
 * Strict 5-Tier Access Priority:
 * 1. Global security restrictions
 * 2. Individual admin restrictions / suspension
 * 3. Explicit user entitlements (grant free / paid / temporary)
 * 4. Active subscription plan entitlements
 * 5. Global FREE / PAID / LOCKED configuration
 */
export function evaluateFeatureEntitlement(params: {
  traderId: string;
  featureId: string;
  isAdmin?: boolean;
}): FeatureEvaluationResult {
  sweepExpiredSubscriptions();
  const st = loadState();
  const feat = st.features.find((f) => f.id === params.featureId);
  const mode: FeatureAccessMode = feat?.mode || 'FREE';

  // Admin portal always allowed unless security restricted
  if (params.isAdmin && !feat?.securityRestricted) {
    return { featureId: params.featureId, allowed: true, mode, reason: 'ADMIN_BYPASS', priorityTier: 1 };
  }

  // Tier 1: Global security restrictions
  if (feat?.securityRestricted) {
    return { featureId: params.featureId, allowed: false, mode: 'LOCKED', reason: 'SECURITY_RESTRICTED', priorityTier: 1 };
  }

  const now = Date.now();
  const userOvs = st.userOverrides.filter(
    (o) => o.traderId === params.traderId && (!o.expiresAt || Date.parse(o.expiresAt) > now)
  );

  // Tier 2: Individual admin lock / suspension
  const suspendAll = userOvs.find((o) => o.featureId === '*' && o.effect === 'SUSPEND');
  if (suspendAll) {
    return { featureId: params.featureId, allowed: false, mode: 'LOCKED', reason: 'USER_SUSPENDED', priorityTier: 2, expiresAt: suspendAll.expiresAt };
  }
  const directOv = userOvs.find((o) => o.featureId === params.featureId);
  if (directOv && (directOv.effect === 'LOCK' || directOv.effect === 'SUSPEND')) {
    return { featureId: params.featureId, allowed: false, mode: 'LOCKED', reason: directOv.reason || 'ADMIN_LOCK', priorityTier: 2, expiresAt: directOv.expiresAt };
  }

  // Tier 3: Explicit user entitlements
  if (directOv && (directOv.effect === 'GRANT_FREE' || directOv.effect === 'GRANT_PAID')) {
    return { featureId: params.featureId, allowed: true, mode, reason: directOv.effect, priorityTier: 3, expiresAt: directOv.expiresAt };
  }

  // Tier 4: Active subscription plan entitlements
  const activeSubs = st.userSubscriptions.filter(
    (s) => s.traderId === params.traderId && s.status === 'ACTIVE' && (!s.expiresAt || Date.parse(s.expiresAt) > now)
  );
  for (const sub of activeSubs) {
    const plan = st.plans.find((p) => p.id === sub.planId);
    if (plan && plan.featureIds.includes(params.featureId)) {
      return { featureId: params.featureId, allowed: true, mode, reason: `PLAN:${plan.name}`, priorityTier: 4, expiresAt: sub.expiresAt };
    }
  }

  // Tier 5: Global FREE / PAID / LOCKED configuration
  if (mode === 'FREE') {
    return { featureId: params.featureId, allowed: true, mode: 'FREE', reason: 'GLOBAL_FREE', priorityTier: 5 };
  }
  if (mode === 'PAID') {
    return { featureId: params.featureId, allowed: false, mode: 'PAID', reason: 'SUBSCRIPTION_REQUIRED', priorityTier: 5 };
  }
  return { featureId: params.featureId, allowed: false, mode: 'LOCKED', reason: 'GLOBAL_LOCKED', priorityTier: 5 };
}

export function requireSubscriptionFeature(featureId: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const result = evaluateFeatureEntitlement({
      traderId: req.session.sub,
      featureId,
      isAdmin: req.session.role === 'ADMIN',
    });
    if (!result.allowed) {
      res.status(403).json({
        error: result.mode === 'PAID'
          ? `This feature (${featureId}) requires an active subscription plan.`
          : `This feature (${featureId}) is currently locked by Administrator.`,
        entitlement: result,
      });
      return;
    }
    next();
  };
}

export function sanitizeSafeLinkUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (/^(https:\/\/wa\.me\/|mailto:)/i.test(s)) return s;
  return '';
}

export function registerSubscriptionAccessRoutes(app: Express): void {
  // ---------------- USER: ENTITLEMENT SUMMARY, PLANS, MY SUBSCRIPTION, SUBMIT TXID ----------------
  app.get('/api/subscriptions/me', requireSession, (req: AuthedRequest, res) => {
    sweepExpiredSubscriptions();
    const st = loadState();
    const traderId = req.session!.sub;
    const isAdmin = req.session!.role === 'ADMIN';

    const entitlements = st.features.map((f) => ({
      ...evaluateFeatureEntitlement({ traderId, featureId: f.id, isAdmin }),
      name: f.name,
      category: f.category,
      description: f.description,
    }));
    const activeSubscriptions = st.userSubscriptions.filter((s) => s.traderId === traderId && s.status === 'ACTIVE');
    const history = st.userSubscriptions.filter((s) => s.traderId === traderId);
    const payments = st.payments.filter((p) => p.traderId === traderId).sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));

    res.json({
      ok: true,
      entitlements,
      plans: st.plans.filter((p) => p.active),
      activeSubscriptions,
      history,
      payments,
      unlockMethods: st.unlockMethods,
    });
  });

  app.post('/api/subscriptions/payments', requireSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const traderId = req.session!.sub;
    const planId = String(req.body?.planId || '').trim();
    const method = String(req.body?.method || 'Manual Transfer').trim().slice(0, 60);
    const txId = String(req.body?.txId || '').trim().slice(0, 100);
    const note = String(req.body?.note || '').trim().slice(0, 240);

    const plan = st.plans.find((p) => p.id === planId && p.active);
    if (!plan) {
      res.status(404).json({ error: 'Selected subscription plan not found or inactive.' });
      return;
    }
    if (txId.length < 4) {
      res.status(400).json({ error: 'Please provide a valid Transaction ID / payment reference (minimum 4 characters).' });
      return;
    }
    const txIdNormalized = txId.toUpperCase().replace(/\s+/g, '');
    const duplicate = st.payments.find(
      (p) => p.txIdNormalized === txIdNormalized && p.status !== 'REJECTED'
    );
    if (duplicate) {
      res.status(409).json({ error: 'Duplicate Transaction ID detected. This payment reference has already been submitted.' });
      return;
    }

    const record: SubscriptionPaymentRecord = {
      id: `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      traderId,
      userEmail:
        typeof req.body?.contactEmail === 'string' &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(req.body.contactEmail.trim())
          ? req.body.contactEmail.trim().slice(0, 120)
          : undefined,
      planId: plan.id,
      planName: plan.name,
      amountUsd: plan.priceUsd,
      method,
      txId,
      txIdNormalized,
      note: note || undefined,
      status: 'PENDING',
      submittedAt: new Date().toISOString(),
    };
    st.payments.unshift(record);
    logAudit(traderId, 'PAYMENT_SUBMITTED', record.id, `plan=${plan.name} txId=${txId} amount=$${plan.priceUsd}`);
    res.status(201).json({
      ok: true,
      message: 'Payment submitted for Administrator verification. Your subscription activates strictly after approval.',
      payment: record,
    });
  });

  // ---------------- ADMIN: DASHBOARD, FEATURE REGISTRY, PLANS, OVERRIDES, PAYMENT QUEUE ----------------
  app.get('/api/admin/subscriptions/overview', requireAdminSession, (_req: AuthedRequest, res) => {
    sweepExpiredSubscriptions();
    const st = loadState();
    const activeSubs = st.userSubscriptions.filter((s) => s.status === 'ACTIVE');
    const expiredSubs = st.userSubscriptions.filter((s) => s.status === 'EXPIRED');
    const approvedPayments = st.payments.filter((p) => p.status === 'APPROVED');
    const pendingPayments = st.payments.filter((p) => p.status === 'PENDING');
    const rejectedPayments = st.payments.filter((p) => p.status === 'REJECTED');
    const totalRevenueUsd = approvedPayments.reduce((sum, p) => sum + (Number(p.amountUsd) || 0), 0);

    res.json({
      ok: true,
      stats: {
        activeSubscribers: new Set(activeSubs.map((s) => s.traderId)).size,
        expiredSubscribers: expiredSubs.length,
        pendingPayments: pendingPayments.length,
        approvedPayments: approvedPayments.length,
        rejectedPayments: rejectedPayments.length,
        totalRevenueUsd,
        paidFeaturesCount: st.features.filter((f) => f.mode === 'PAID').length,
        lockedFeaturesCount: st.features.filter((f) => f.mode === 'LOCKED').length,
        freeFeaturesCount: st.features.filter((f) => f.mode === 'FREE').length,
      },
      features: st.features,
      plans: st.plans,
      userOverrides: st.userOverrides,
      userSubscriptions: st.userSubscriptions,
      payments: st.payments,
      unlockMethods: st.unlockMethods,
      auditLogs: st.auditLogs.slice(0, 80),
    });
  });

  app.patch('/api/admin/subscriptions/features/:id', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const feat = st.features.find((f) => f.id === req.params.id);
    if (!feat) {
      res.status(404).json({ error: 'Feature not found in registry.' });
      return;
    }
    if (req.body?.mode === 'FREE' || req.body?.mode === 'PAID' || req.body?.mode === 'LOCKED') {
      feat.mode = req.body.mode;
    }
    if (typeof req.body?.securityRestricted === 'boolean') {
      feat.securityRestricted = req.body.securityRestricted;
    }
    feat.updatedAt = new Date().toISOString();
    logAudit(req.session!.adminUserId || req.session!.sub, 'FEATURE_MODE_UPDATED', feat.id, `mode=${feat.mode} sec=${feat.securityRestricted}`);
    res.json({ ok: true, feature: feat });
  });

  app.post('/api/admin/subscriptions/features', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const id = String(req.body?.id || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!id || !name) {
      res.status(400).json({ error: 'Feature id and name are required.' });
      return;
    }
    if (st.features.some((f) => f.id === id)) {
      res.status(409).json({ error: 'Feature with this id already exists.' });
      return;
    }
    const mode: FeatureAccessMode = req.body?.mode === 'PAID' || req.body?.mode === 'LOCKED' ? req.body.mode : 'FREE';
    const created: ManagedFeatureRecord = {
      id,
      name,
      category: String(req.body?.category || 'Custom').trim().slice(0, 40),
      description: String(req.body?.description || '').trim().slice(0, 200),
      mode,
      securityRestricted: false,
      updatedAt: new Date().toISOString(),
    };
    st.features.push(created);
    logAudit(req.session!.adminUserId || req.session!.sub, 'FEATURE_REGISTERED', created.id, `mode=${created.mode}`);
    res.status(201).json({ ok: true, feature: created });
  });

  app.post('/api/admin/subscriptions/plans', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 80);
    const priceUsd = Math.max(0, Number(b.priceUsd) || 0);
    const validDurations: PlanDurationUnit[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'LIFETIME'];
    const duration: PlanDurationUnit = validDurations.includes(b.duration) ? b.duration : 'MONTHLY';
    if (!name) {
      res.status(400).json({ error: 'Plan name is required.' });
      return;
    }
    const existing = b.id ? st.plans.find((p) => p.id === String(b.id)) : null;
    if (existing) {
      existing.name = name;
      existing.priceUsd = priceUsd;
      existing.duration = duration;
      existing.benefits = Array.isArray(b.benefits) ? b.benefits.map((x: unknown) => String(x).trim()).filter(Boolean) : existing.benefits;
      existing.featureIds = Array.isArray(b.featureIds) ? b.featureIds.map(String) : existing.featureIds;
      existing.active = b.active !== false;
      existing.updatedAt = new Date().toISOString();
      logAudit(req.session!.adminUserId || req.session!.sub, 'PLAN_UPDATED', existing.id, `${existing.name} $${existing.priceUsd}`);
      res.json({ ok: true, plan: existing });
      return;
    }
    const plan: SubscriptionPlanRecord = {
      id: `plan_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      name,
      priceUsd,
      duration,
      benefits: Array.isArray(b.benefits) ? b.benefits.map((x: unknown) => String(x).trim()).filter(Boolean) : [],
      featureIds: Array.isArray(b.featureIds) ? b.featureIds.map(String) : [],
      active: b.active !== false,
      isPromo: Boolean(b.isPromo),
      trialDays: b.trialDays ? Math.max(0, Math.floor(Number(b.trialDays))) : undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    st.plans.push(plan);
    logAudit(req.session!.adminUserId || req.session!.sub, 'PLAN_CREATED', plan.id, `${plan.name} $${plan.priceUsd}/${plan.duration}`);
    res.status(201).json({ ok: true, plan });
  });

  app.delete('/api/admin/subscriptions/plans/:id', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const hasActive = st.userSubscriptions.some((s) => s.planId === req.params.id && s.status === 'ACTIVE');
    if (hasActive) {
      // Safe disable instead of breaking active subscribers
      const plan = st.plans.find((p) => p.id === req.params.id);
      if (plan) {
        plan.active = false;
        saveState();
      }
      res.json({ ok: true, disabledInstead: true, message: 'Plan has active subscribers — disabled safely instead of deleting.' });
      return;
    }
    st.plans = st.plans.filter((p) => p.id !== req.params.id);
    logAudit(req.session!.adminUserId || req.session!.sub, 'PLAN_DELETED', req.params.id, 'Removed unused plan');
    res.json({ ok: true });
  });

  app.patch('/api/admin/subscriptions/unlock-methods', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const b = req.body || {};
    if (typeof b.whatsappEnabled === 'boolean') st.unlockMethods.whatsappEnabled = b.whatsappEnabled;
    if (typeof b.whatsappNumber === 'string') st.unlockMethods.whatsappNumber = b.whatsappNumber.replace(/[^\d+]/g, '').slice(0, 24);
    if (typeof b.emailEnabled === 'boolean') st.unlockMethods.emailEnabled = b.emailEnabled;
    if (typeof b.supportEmail === 'string') st.unlockMethods.supportEmail = b.supportEmail.trim().slice(0, 100);
    if (typeof b.supportChatEnabled === 'boolean') st.unlockMethods.supportChatEnabled = b.supportChatEnabled;
    if (typeof b.plansEnabled === 'boolean') st.unlockMethods.plansEnabled = b.plansEnabled;
    if (typeof b.paymentInstructions === 'string') st.unlockMethods.paymentInstructions = b.paymentInstructions.trim().slice(0, 500);
    logAudit(req.session!.adminUserId || req.session!.sub, 'UNLOCK_METHODS_UPDATED', 'global', 'Updated contact/purchase methods');
    res.json({ ok: true, unlockMethods: st.unlockMethods });
  });

  app.post('/api/admin/subscriptions/payments/:id/review', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const pay = st.payments.find((p) => p.id === req.params.id);
    if (!pay) {
      res.status(404).json({ error: 'Payment record not found.' });
      return;
    }
    const action = String(req.body?.action || '').toUpperCase();
    const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 240);
    const adminId = req.session!.adminUserId || req.session!.sub;

    if (action === 'APPROVE') {
      if (pay.status === 'APPROVED') {
        res.status(400).json({ error: 'Payment already approved.' });
        return;
      }
      const plan = st.plans.find((p) => p.id === pay.planId);
      const durMs = plan ? DURATION_MS[plan.duration] : DURATION_MS.MONTHLY;
      const now = Date.now();
      pay.status = 'APPROVED';
      pay.reviewedAt = new Date().toISOString();
      pay.reviewedBy = adminId;
      pay.reviewNote = reviewNote || undefined;

      const sub: ActiveUserSubscription = {
        id: `sub_${now}_${crypto.randomBytes(2).toString('hex')}`,
        traderId: pay.traderId,
        planId: pay.planId,
        planName: pay.planName,
        startedAt: new Date(now).toISOString(),
        expiresAt: durMs === null ? null : new Date(now + durMs).toISOString(),
        status: 'ACTIVE',
        paymentId: pay.id,
      };
      st.userSubscriptions.unshift(sub);
      logAudit(adminId, 'PAYMENT_APPROVED', pay.traderId, `payment=${pay.id} plan=${pay.planName} expires=${sub.expiresAt || 'LIFETIME'}`);
      res.json({ ok: true, payment: pay, subscription: sub });
      return;
    }

    if (action === 'REJECT' || action === 'REFUND') {
      pay.status = action === 'REFUND' ? 'REFUNDED' : 'REJECTED';
      pay.reviewedAt = new Date().toISOString();
      pay.reviewedBy = adminId;
      pay.reviewNote = reviewNote || undefined;
      if (action === 'REFUND') {
        for (const s of st.userSubscriptions) {
          if (s.paymentId === pay.id && s.status === 'ACTIVE') s.status = 'REVOKED';
        }
      }
      logAudit(adminId, `PAYMENT_${pay.status}`, pay.traderId, `payment=${pay.id} note=${reviewNote}`);
      res.json({ ok: true, payment: pay });
      return;
    }

    res.status(400).json({ error: 'Invalid review action. Use APPROVE, REJECT, or REFUND.' });
  });

  app.post('/api/admin/subscriptions/user-override', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const traderId = String(req.body?.traderId || '').trim();
    const featureId = String(req.body?.featureId || '').trim();
    const effect = String(req.body?.effect || '').toUpperCase() as UserEntitlementOverride['effect'];
    const days = req.body?.durationDays !== undefined ? Number(req.body.durationDays) : null;
    const reason = String(req.body?.reason || '').trim().slice(0, 180);

    if (!traderId || !featureId) {
      res.status(400).json({ error: 'traderId and featureId are required.' });
      return;
    }
    if (effect === ('CLEAR' as string)) {
      st.userOverrides = st.userOverrides.filter((o) => !(o.traderId === traderId && o.featureId === featureId));
      logAudit(req.session!.adminUserId || req.session!.sub, 'OVERRIDE_CLEARED', traderId, `feature=${featureId}`);
      res.json({ ok: true });
      return;
    }
    if (!['GRANT_FREE', 'GRANT_PAID', 'LOCK', 'SUSPEND'].includes(effect)) {
      res.status(400).json({ error: 'Invalid effect. Use GRANT_FREE, GRANT_PAID, LOCK, SUSPEND, or CLEAR.' });
      return;
    }

    const expiresAt = days && Number.isFinite(days) && days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
    st.userOverrides = st.userOverrides.filter((o) => !(o.traderId === traderId && o.featureId === featureId));
    const ov: UserEntitlementOverride = {
      traderId,
      featureId,
      effect,
      expiresAt,
      reason: reason || undefined,
      updatedBy: req.session!.adminUserId || req.session!.sub,
      updatedAt: new Date().toISOString(),
    };
    st.userOverrides.unshift(ov);
    logAudit(ov.updatedBy, `OVERRIDE_${effect}`, traderId, `feature=${featureId} expires=${expiresAt || 'PERMANENT'}`);
    res.json({ ok: true, override: ov });
  });

  app.get('/api/admin/subscriptions/user/:traderId', requireAdminSession, (req: AuthedRequest, res) => {
    sweepExpiredSubscriptions();
    const st = loadState();
    const traderId = String(req.params.traderId || '').trim();
    const overrides = st.userOverrides.filter((o) => o.traderId === traderId);
    const subscriptions = st.userSubscriptions.filter((s) => s.traderId === traderId);
    const features = st.features.map((f) => ({
      ...f,
      entitlement: evaluateFeatureEntitlement({ traderId, featureId: f.id, isAdmin: false }),
      override: overrides.find((o) => o.featureId === f.id) || null,
    }));
    res.json({ ok: true, traderId, features, subscriptions, plans: st.plans, overrides });
  });

  app.post('/api/admin/subscriptions/user-plan', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const traderId = String(req.body?.traderId || '').trim();
    const action = String(req.body?.action || 'ASSIGN').toUpperCase();
    const adminId = req.session!.adminUserId || req.session!.sub;
    if (!traderId) {
      res.status(400).json({ error: 'traderId is required.' });
      return;
    }

    if (action === 'REVOKE') {
      let revoked = 0;
      for (const s of st.userSubscriptions) {
        if (s.traderId === traderId && s.status === 'ACTIVE') {
          s.status = 'REVOKED';
          revoked += 1;
        }
      }
      logAudit(adminId, 'USER_PLAN_REVOKED', traderId, `revoked=${revoked}`);
      res.json({ ok: true, revoked });
      return;
    }

    if (action === 'EXTEND') {
      const days = Math.max(1, Math.min(3650, Math.floor(Number(req.body?.durationDays) || 30)));
      const activeSub = st.userSubscriptions.find((s) => s.traderId === traderId && s.status === 'ACTIVE');
      if (!activeSub) {
        res.status(404).json({ error: 'No active subscription found to extend.' });
        return;
      }
      const base = activeSub.expiresAt ? Math.max(Date.now(), Date.parse(activeSub.expiresAt)) : Date.now();
      activeSub.expiresAt = new Date(base + days * 86_400_000).toISOString();
      logAudit(adminId, 'USER_PLAN_EXTENDED', traderId, `plan=${activeSub.planName} +${days}d expires=${activeSub.expiresAt}`);
      res.json({ ok: true, subscription: activeSub });
      return;
    }

    const planId = String(req.body?.planId || '').trim();
    const plan = st.plans.find((p) => p.id === planId);
    if (!plan) {
      res.status(404).json({ error: 'Selected plan not found.' });
      return;
    }
    const customDays = req.body?.durationDays ? Math.max(1, Math.min(3650, Math.floor(Number(req.body.durationDays)))) : null;
    const durMs = customDays ? customDays * 86_400_000 : DURATION_MS[plan.duration];
    const now = Date.now();
    const sub: ActiveUserSubscription = {
      id: `sub_${now}_${crypto.randomBytes(2).toString('hex')}`,
      traderId,
      planId: plan.id,
      planName: plan.name,
      startedAt: new Date(now).toISOString(),
      expiresAt: durMs === null ? null : new Date(now + durMs).toISOString(),
      status: 'ACTIVE',
    };
    st.userSubscriptions.unshift(sub);
    logAudit(adminId, 'USER_PLAN_ASSIGNED', traderId, `plan=${plan.name} expires=${sub.expiresAt || 'LIFETIME'}`);
    res.status(201).json({ ok: true, subscription: sub });
  });
}
