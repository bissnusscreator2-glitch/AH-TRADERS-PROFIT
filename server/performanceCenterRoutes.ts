import type { Express } from 'express';
import { requireAdminPermission, type AuthedRequest } from './auth.ts';
import { sanitizeAiSecretText } from './aiProviders.ts';
import {
  addCustomIndicatorSafe,
  buildPerformanceReportExport,
  computePerformanceHeatmaps,
  createConfigChangeProposal,
  createOrUpdateCustomStrategy,
  decideChangeProposal,
  deleteCustomStrategySafe,
  getEntryPerformanceAnalysis,
  getFullEngineInventory,
  getIndicatorPerformanceAnalysis,
  getModelPerformanceProfiles,
  getStrategyPerformanceAnalysis,
  listChangeProposals,
  listConfigVersions,
  rollbackConfigVersion,
  runAiOptimizationAnalysis,
  runStrategyBacktestSafe,
  toggleIndicatorSafe,
  updateIndicatorParamsSafe,
} from './performanceCenterService.ts';
import type { BacktestConfig } from '../src/types/trading.ts';

function getActor(req: AuthedRequest): string {
  return req.session?.displayName || req.session?.adminUserId || req.session?.sub || 'admin';
}

function sendErr(res: { status: (code: number) => { json: (body: unknown) => void } }, err: unknown, fallback = 400): void {
  const msg = sanitizeAiSecretText(err instanceof Error ? err.message : String(err));
  const code = /not found/i.test(msg) ? 404 : /confirmation/i.test(msg) ? 400 : fallback;
  res.status(code).json({ ok: false, error: msg });
}

export function registerPerformanceCenterRoutes(app: Express): void {
  // Module 1: Complete Trading Engine Inventory
  app.get('/api/admin/performance/inventory', requireAdminPermission('lock.manage'), (_req, res) => {
    try {
      res.json({ ok: true, ...getFullEngineInventory() });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  // Module 2: Entry Performance Analyzer
  app.get('/api/admin/performance/entries', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      res.json({
        ok: true,
        ...getEntryPerformanceAnalysis({
          symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
          timeframe: typeof req.query.timeframe === 'string' ? req.query.timeframe : undefined,
          direction: typeof req.query.direction === 'string' ? req.query.direction : undefined,
          strategy: typeof req.query.strategy === 'string' ? req.query.strategy : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  // Module 3: Model Performance Manager
  app.get('/api/admin/performance/models', requireAdminPermission('lock.manage'), (_req, res) => {
    try {
      res.json({ ok: true, ...getModelPerformanceProfiles() });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  // Module 4: Indicator Performance Analyzer & CRUD
  app.get('/api/admin/performance/indicators', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      res.json({
        ok: true,
        ...getIndicatorPerformanceAnalysis(
          typeof req.query.q === 'string' ? req.query.q : undefined,
          typeof req.query.category === 'string' ? req.query.category : undefined
        ),
      });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  app.post('/api/admin/performance/indicators', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const created = addCustomIndicatorSafe(req.body, getActor(req));
      res.json({ ok: true, indicator: created });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.patch('/api/admin/performance/indicators/:id/toggle', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const updated = toggleIndicatorSafe(req.params.id, Boolean(req.body?.enabled), getActor(req));
      res.json({ ok: true, indicator: updated });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.patch('/api/admin/performance/indicators/:id/params', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const params = req.body?.params && typeof req.body.params === 'object' ? req.body.params : {};
      const updated = updateIndicatorParamsSafe(req.params.id, params, getActor(req));
      res.json({ ok: true, indicator: updated });
    } catch (err) {
      sendErr(res, err);
    }
  });

  // Module 5: Strategy Performance Center & Backtesting
  app.get('/api/admin/performance/strategies', requireAdminPermission('lock.manage'), (_req, res) => {
    try {
      res.json({ ok: true, ...getStrategyPerformanceAnalysis() });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  app.post('/api/admin/performance/strategies', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const saved = createOrUpdateCustomStrategy(req.body, getActor(req));
      res.json({ ok: true, strategy: saved });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.delete('/api/admin/performance/strategies/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const confirmed = req.body?.confirmed === true || req.query.confirmed === 'true';
      res.json(deleteCustomStrategySafe(req.params.id, confirmed, getActor(req)));
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/performance/strategies/backtest', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const result = await runStrategyBacktestSafe(req.body as BacktestConfig, getActor(req));
      res.json({ ok: true, result });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  // Module 6: Real Interactive Heatmaps
  app.get('/api/admin/performance/heatmaps', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      res.json({
        ok: true,
        ...computePerformanceHeatmaps({
          dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
          dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
          timeframe: typeof req.query.timeframe === 'string' ? req.query.timeframe : undefined,
          strategy: typeof req.query.strategy === 'string' ? req.query.strategy : undefined,
          model: typeof req.query.model === 'string' ? req.query.model : undefined,
          session: typeof req.query.session === 'string' ? req.query.session : undefined,
        }),
      });
    } catch (err) {
      sendErr(res, err, 500);
    }
  });

  // Module 8B: Real AI Optimization Analysis
  app.post('/api/admin/performance/optimize', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    try {
      const result = await runAiOptimizationAnalysis({
        providerId: typeof req.body?.providerId === 'string' ? req.body.providerId : undefined,
        modelId: typeof req.body?.modelId === 'string' ? req.body.modelId : undefined,
        focus: typeof req.body?.focus === 'string' ? req.body.focus : undefined,
        actor: getActor(req),
      });
      res.json(result);
    } catch (err) {
      sendErr(res, err, 502);
    }
  });

  // Module 9 & 10: Change Approval Workflow & Version History / Rollback
  app.get('/api/admin/performance/proposals', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, proposals: listChangeProposals() });
  });

  app.post('/api/admin/performance/proposals', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const prop = createConfigChangeProposal({
        source: req.body?.source === 'AI_OPTIMIZER' ? 'AI_OPTIMIZER' : 'MANUAL',
        title: String(req.body?.title || 'Configuration Update'),
        targetType: req.body?.targetType || 'STRATEGY_CONFIG',
        targetId: String(req.body?.targetId || 'global'),
        problem: String(req.body?.problem || ''),
        evidence: String(req.body?.evidence || ''),
        expectedBenefit: String(req.body?.expectedBenefit || ''),
        risk: String(req.body?.risk || ''),
        proposedPatch: req.body?.proposedPatch && typeof req.body.proposedPatch === 'object' ? req.body.proposedPatch : {},
        actor: getActor(req),
      });
      res.json({ ok: true, proposal: prop });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.post('/api/admin/performance/proposals/:id/decide', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const decision = req.body?.decision === 'APPROVED' ? 'APPROVED' : 'REJECTED';
      const updated = decideChangeProposal({
        proposalId: req.params.id,
        decision,
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
        actor: getActor(req),
      });
      res.json({ ok: true, proposal: updated });
    } catch (err) {
      sendErr(res, err);
    }
  });

  app.get('/api/admin/performance/versions', requireAdminPermission('lock.manage'), (req, res) => {
    const targetType = typeof req.query.targetType === 'string' ? req.query.targetType : undefined;
    res.json({ ok: true, versions: listConfigVersions(targetType) });
  });

  app.post('/api/admin/performance/versions/:id/rollback', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      res.json(rollbackConfigVersion(req.params.id, getActor(req)));
    } catch (err) {
      sendErr(res, err);
    }
  });

  // Module 11: Real Performance Report Exports
  app.get('/api/admin/performance/export', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const format = req.query.format === 'csv' ? 'csv' : 'json';
      const report = buildPerformanceReportExport(format);
      res.setHeader('Content-Type', report.mime);
      res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
      res.send(report.content);
    } catch (err) {
      sendErr(res, err, 500);
    }
  });
}
