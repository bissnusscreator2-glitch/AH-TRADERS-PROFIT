import type { Express } from 'express';
import { requireAdminPermission, requireSession, type AuthedRequest } from './auth.ts';
import {
  deleteAiTradeSetup,
  deleteCandleLockRecord,
  deleteCustomChartIndicator,
  deleteCustomSentimentIndicator,
  deleteLockedChartValue,
  deleteManagedEconomicEvent,
  deleteSentimentProvider,
  getLockAiConfigBundle,
  listCandleLockRecords,
  resetChartAiSettings,
  resetEconomicCalendarSettings,
  resetSentimentSettings,
  saveCandleLockRecord,
  updateChartAiSettings,
  updateEconomicCalendarSettings,
  updateSentimentSettings,
  upsertAiTradeSetup,
  upsertCustomChartIndicator,
  upsertCustomSentimentIndicator,
  upsertLockedChartValue,
  upsertManagedEconomicEvent,
  upsertSentimentProvider,
} from './lockAiConfigStore.ts';
import { getEconomicCalendar } from './marketData.ts';
import { getSentimentAnalysis } from './sentimentService.ts';
import type { CandleLockRecord } from '../src/types/lockAiConfig.ts';

function isSafeExternalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function registerLockAiRoutes(app: Express): void {
  // Read-only runtime config for trader terminal chart/news/candle-lock integration
  app.get('/api/runtime/lock-ai-config', requireSession, (_req, res) => {
    const bundle = getLockAiConfigBundle();
    res.json({
      chartAi: bundle.chartAi,
      tradeSetups: bundle.tradeSetups.filter((s) => s.enabled),
      economicCalendar: {
        newsGuard: bundle.economicCalendar.newsGuard,
        displaySettings: bundle.economicCalendar.displaySettings,
        customEvents: bundle.economicCalendar.customEvents.filter((e) => e.enabled),
      },
      sentiment: {
        bullishThreshold: bundle.sentiment.bullishThreshold,
        bearishThreshold: bundle.sentiment.bearishThreshold,
        neutralBandLow: bundle.sentiment.neutralBandLow,
        neutralBandHigh: bundle.sentiment.neutralBandHigh,
        conflictingHandling: bundle.sentiment.conflictingHandling,
      },
    });
  });

  // -------------------------------------------------------------------------
  // CANDLE LOCK STORAGE (Trader & Admin -> .data/candle-locks/)
  // -------------------------------------------------------------------------
  app.get('/api/chart/candle-locks', requireSession, (_req, res) => {
    res.json({ locks: listCandleLockRecords() });
  });

  app.post('/api/chart/candle-locks', requireSession, (req: AuthedRequest, res) => {
    try {
      const symbol = String(req.body?.symbol || '').trim().toUpperCase().slice(0, 24);
      const timeframe = String(req.body?.timeframe || '').trim().slice(0, 12);
      const rawType = String(req.body?.candleType || 'STANDARD').toUpperCase();
      const candleType: CandleLockRecord['candleType'] =
        rawType === 'FOOTPRINT' || rawType === 'HEIKIN_ASHI' || rawType === 'CUSTOM' ? rawType : 'STANDARD';
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 240) : undefined;
      const rawCandles = Array.isArray(req.body?.candles) ? req.body.candles : [];

      if (!symbol || !timeframe) {
        res.status(400).json({ error: 'Symbol and timeframe are required.' });
        return;
      }
      if (rawCandles.length === 0) {
        res.status(400).json({ error: 'At least one candle is required to create a lock snapshot.' });
        return;
      }
      if (rawCandles.length > 2000) {
        res.status(400).json({ error: 'Maximum 2000 candles per lock snapshot.' });
        return;
      }

      const candles: CandleLockRecord['candles'] = [];
      for (const c of rawCandles) {
        const time = Number(c?.time);
        const open = Number(c?.open);
        const high = Number(c?.high);
        const low = Number(c?.low);
        const close = Number(c?.close);
        const volume = Number(c?.volume ?? 0);
        if (![time, open, high, low, close].every(Number.isFinite)) continue;
        candles.push({
          time,
          open,
          high,
          low,
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          ...(c?.footprintMeta && typeof c.footprintMeta === 'object' ? { footprintMeta: c.footprintMeta } : {}),
        });
      }
      if (candles.length === 0) {
        res.status(400).json({ error: 'No valid OHLC candles supplied.' });
        return;
      }

      const rec = saveCandleLockRecord({
        symbol,
        timeframe,
        candleType,
        lockedBy: req.session!.displayName || req.session!.sub,
        note,
        candles,
      });
      const { candles: _omit, ...meta } = rec;
      res.status(201).json({ ok: true, lock: meta });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save candle lock.' });
    }
  });

  app.delete('/api/chart/candle-locks/:id', requireSession, (req: AuthedRequest, res) => {
    const id = String(req.params.id || '').trim();
    if (!id.startsWith('CLOCK-')) {
      res.status(400).json({ error: 'Invalid candle lock ID.' });
      return;
    }
    const deleted = deleteCandleLockRecord(id);
    if (!deleted) {
      res.status(404).json({ error: 'Candle lock snapshot not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // ADMIN LOCK AI SETTINGS (requires lock.manage)
  // -------------------------------------------------------------------------
  app.get('/api/admin/lock-ai/all', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({
      ...getLockAiConfigBundle(),
      candleLocks: listCandleLockRecords(),
    });
  });

  // --- Chart AI Settings ---
  app.patch('/api/admin/lock-ai/chart-ai', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const chartAi = updateChartAiSettings(req.body || {}, actor);
    res.json({ ok: true, chartAi });
  });

  app.post('/api/admin/lock-ai/chart-ai/reset', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    res.json({ ok: true, chartAi: resetChartAiSettings(actor) });
  });

  app.post('/api/admin/lock-ai/chart-ai/indicators', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!name) {
      res.status(400).json({ error: 'Indicator name is required.' });
      return;
    }
    const indicator = upsertCustomChartIndicator({
      id: typeof req.body?.id === 'string' ? req.body.id : undefined,
      name,
      description: String(req.body?.description || '').trim().slice(0, 400),
      logicSummary: String(req.body?.logicSummary || '').trim().slice(0, 600),
      paramsJson: String(req.body?.paramsJson || '{}').slice(0, 800),
      outputs: Array.isArray(req.body?.outputs)
        ? req.body.outputs.map((x: unknown) => String(x).trim()).filter(Boolean)
        : [],
      applicableTimeframes: Array.isArray(req.body?.applicableTimeframes)
        ? req.body.applicableTimeframes.map((x: unknown) => String(x).trim()).filter(Boolean)
        : ['15m', '1H', '4H'],
      enabled: req.body?.enabled !== false,
      aiInstructions: String(req.body?.aiInstructions || '').trim().slice(0, 800),
      priority: Math.max(1, Math.min(100, Number(req.body?.priority ?? 70))),
    });
    res.json({ ok: true, indicator, chartAi: getLockAiConfigBundle().chartAi });
  });

  app.delete('/api/admin/lock-ai/chart-ai/indicators/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const ok = deleteCustomChartIndicator(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Custom indicator not found.' });
      return;
    }
    res.json({ ok: true, chartAi: getLockAiConfigBundle().chartAi });
  });

  app.post('/api/admin/lock-ai/chart-ai/locks', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const label = String(req.body?.label || '').trim().slice(0, 80);
    const key = String(req.body?.key || '').trim().slice(0, 80);
    const value = String(req.body?.value || '').trim().slice(0, 120);
    if (!label || !key) {
      res.status(400).json({ error: 'Lock label and key are required.' });
      return;
    }
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const validCategories = [
      'INDICATOR',
      'EMA_PERIOD',
      'PRICE_LEVEL',
      'SR_LEVEL',
      'LIQUIDITY_ZONE',
      'PARAMETER',
      'STRATEGY',
      'TOOL',
    ] as const;
    const rawCat = String(req.body?.category || 'PARAMETER').toUpperCase();
    const category = (validCategories as readonly string[]).includes(rawCat)
      ? (rawCat as (typeof validCategories)[number])
      : 'PARAMETER';

    const lock = upsertLockedChartValue(
      {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        category,
        label,
        key,
        value,
        symbol: typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() || undefined : undefined,
        locked: req.body?.locked !== false,
      },
      actor
    );
    res.json({ ok: true, lock, chartAi: getLockAiConfigBundle().chartAi });
  });

  app.delete('/api/admin/lock-ai/chart-ai/locks/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const ok = deleteLockedChartValue(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Locked value not found.' });
      return;
    }
    res.json({ ok: true, chartAi: getLockAiConfigBundle().chartAi });
  });

  // --- AI Trades Setups ---
  app.post('/api/admin/lock-ai/trade-setups', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 100);
    if (!name) {
      res.status(400).json({ error: 'Setup name is required.' });
      return;
    }
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const setup = upsertAiTradeSetup(
      {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        name,
        indicatorOrPattern: String(req.body?.indicatorOrPattern || '').trim().slice(0, 100),
        description: String(req.body?.description || '').trim().slice(0, 500),
        enabled: req.body?.enabled !== false,
        priority: Math.max(1, Math.min(100, Number(req.body?.priority ?? 75))),
        applicableTimeframes: Array.isArray(req.body?.applicableTimeframes)
          ? req.body.applicableTimeframes.map((x: unknown) => String(x).trim()).filter(Boolean)
          : ['15m', '1H', '4H'],
        aiInstructions: String(req.body?.aiInstructions || '').trim().slice(0, 1200),
        longConditions: String(req.body?.longConditions || '').trim().slice(0, 600),
        shortConditions: String(req.body?.shortConditions || '').trim().slice(0, 600),
        confirmationRequirements: String(req.body?.confirmationRequirements || '').trim().slice(0, 600),
        invalidationConditions: String(req.body?.invalidationConditions || '').trim().slice(0, 600),
      },
      actor
    );
    res.json({ ok: true, setup, tradeSetups: getLockAiConfigBundle().tradeSetups });
  });

  app.delete('/api/admin/lock-ai/trade-setups/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const ok = deleteAiTradeSetup(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Trade setup not found.' });
      return;
    }
    res.json({ ok: true, tradeSetups: getLockAiConfigBundle().tradeSetups });
  });

  // --- Sentiment Analysis Settings ---
  app.patch('/api/admin/lock-ai/sentiment', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const sentiment = updateSentimentSettings(req.body || {}, actor);
    res.json({ ok: true, sentiment });
  });

  app.post('/api/admin/lock-ai/sentiment/reset', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    res.json({ ok: true, sentiment: resetSentimentSettings(actor) });
  });

  app.post('/api/admin/lock-ai/sentiment/providers', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const endpointUrl = String(req.body?.endpointUrl || '').trim().slice(0, 300);
    if (!name || !endpointUrl) {
      res.status(400).json({ error: 'Provider name and endpoint URL are required.' });
      return;
    }
    if (!isSafeExternalHttpUrl(endpointUrl)) {
      res.status(400).json({ error: 'Endpoint URL must be a valid public HTTP/HTTPS URL.' });
      return;
    }
    const secretEnvName = typeof req.body?.secretEnvName === 'string'
      ? req.body.secretEnvName.replace(/[^A-Z0-9_]/gi, '').slice(0, 64)
      : undefined;
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const authMethod = ['NONE', 'BEARER_ENV', 'HEADER_ENV', 'QUERY_ENV'].includes(String(req.body?.authMethod))
      ? (req.body.authMethod as 'NONE' | 'BEARER_ENV' | 'HEADER_ENV' | 'QUERY_ENV')
      : 'NONE';

    const provider = upsertSentimentProvider(
      {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        name,
        sourceType: String(req.body?.sourceType || 'CUSTOM').trim().slice(0, 60),
        endpointUrl,
        authMethod,
        secretEnvName: secretEnvName || undefined,
        refreshIntervalSec: Math.max(30, Math.min(86400, Number(req.body?.refreshIntervalSec ?? 300))),
        priority: Math.max(1, Math.min(100, Number(req.body?.priority ?? 70))),
        reliabilityWeight: Math.max(1, Math.min(100, Number(req.body?.reliabilityWeight ?? 80))),
        enabled: req.body?.enabled !== false,
        isFallback: Boolean(req.body?.isFallback),
        lastStatus: 'UNCHECKED',
        lastCheckedAt: null,
        lastError: null,
      },
      actor
    );
    res.json({ ok: true, provider, sentiment: getLockAiConfigBundle().sentiment });
  });

  app.delete('/api/admin/lock-ai/sentiment/providers/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const ok = deleteSentimentProvider(String(req.params.id || ''), actor);
    if (!ok) {
      res.status(404).json({ error: 'Sentiment provider not found.' });
      return;
    }
    res.json({ ok: true, sentiment: getLockAiConfigBundle().sentiment });
  });

  app.post('/api/admin/lock-ai/sentiment/providers/:id/test', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const bundle = getLockAiConfigBundle();
    const prov = bundle.sentiment.providers.find((p) => p.id === id);
    if (!prov) {
      res.status(404).json({ error: 'Sentiment provider not found.' });
      return;
    }
    if (!isSafeExternalHttpUrl(prov.endpointUrl)) {
      res.status(400).json({ error: 'Blocked unsafe endpoint URL.' });
      return;
    }
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const envVal = prov.secretEnvName ? process.env[prov.secretEnvName] : undefined;
    if (prov.authMethod !== 'NONE' && prov.secretEnvName && !envVal) {
      const updated = upsertSentimentProvider(
        {
          ...prov,
          lastStatus: 'ERROR',
          lastCheckedAt: new Date().toISOString(),
          lastError: `Server env var ${prov.secretEnvName} is not configured.`,
        },
        actor
      );
      res.status(400).json({ ok: false, error: updated.lastError, provider: updated });
      return;
    }

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      let targetUrl = prov.endpointUrl;
      if (envVal) {
        if (prov.authMethod === 'BEARER_ENV') headers.Authorization = `Bearer ${envVal}`;
        else if (prov.authMethod === 'HEADER_ENV') headers['x-api-key'] = envVal;
        else if (prov.authMethod === 'QUERY_ENV') {
          const u = new URL(targetUrl);
          u.searchParams.set('apikey', envVal);
          targetUrl = u.toString();
        }
      }
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(targetUrl, { headers, signal: ctrl.signal });
      clearTimeout(timeout);
      const ok = r.ok;
      const updated = upsertSentimentProvider(
        {
          ...prov,
          lastStatus: ok ? 'CONNECTED' : 'ERROR',
          lastCheckedAt: new Date().toISOString(),
          lastError: ok ? null : `HTTP ${r.status} ${r.statusText}`,
        },
        actor
      );
      res.json({ ok, httpStatus: r.status, provider: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection test failed.';
      const updated = upsertSentimentProvider(
        {
          ...prov,
          lastStatus: 'ERROR',
          lastCheckedAt: new Date().toISOString(),
          lastError: msg,
        },
        actor
      );
      res.status(502).json({ ok: false, error: msg, provider: updated });
    }
  });

  app.post('/api/admin/lock-ai/sentiment/indicators', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!name) {
      res.status(400).json({ error: 'Indicator name is required.' });
      return;
    }
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const indicator = upsertCustomSentimentIndicator(
      {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        name,
        description: String(req.body?.description || '').trim().slice(0, 400),
        dataSource: String(req.body?.dataSource || 'Custom').trim().slice(0, 100),
        calculationLogic: String(req.body?.calculationLogic || '').trim().slice(0, 600),
        bullishCondition: String(req.body?.bullishCondition || '').trim().slice(0, 400),
        bearishCondition: String(req.body?.bearishCondition || '').trim().slice(0, 400),
        neutralCondition: String(req.body?.neutralCondition || '').trim().slice(0, 400),
        applicableSymbols: Array.isArray(req.body?.applicableSymbols)
          ? req.body.applicableSymbols.map((x: unknown) => String(x).trim().toUpperCase()).filter(Boolean)
          : [],
        applicableTimeframes: Array.isArray(req.body?.applicableTimeframes)
          ? req.body.applicableTimeframes.map((x: unknown) => String(x).trim()).filter(Boolean)
          : ['15m', '1H', '4H'],
        weight: Math.max(1, Math.min(100, Number(req.body?.weight ?? 20))),
        priority: Math.max(1, Math.min(100, Number(req.body?.priority ?? 70))),
        enabled: req.body?.enabled !== false,
        aiInstructions: String(req.body?.aiInstructions || '').trim().slice(0, 800),
      },
      actor
    );
    res.json({ ok: true, indicator, sentiment: getLockAiConfigBundle().sentiment });
  });

  app.delete('/api/admin/lock-ai/sentiment/indicators/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const ok = deleteCustomSentimentIndicator(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Custom sentiment indicator not found.' });
      return;
    }
    res.json({ ok: true, sentiment: getLockAiConfigBundle().sentiment });
  });

  app.get('/api/admin/lock-ai/sentiment/dashboard', requireAdminPermission('lock.manage'), async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : 'BTCUSDT';
    const settings = getLockAiConfigBundle().sentiment;
    try {
      const live = await getSentimentAnalysis({ symbol, analysisTimeframe: '1H' });
      res.json({
        ok: true,
        symbol,
        settings,
        liveBundle: live.bundle,
      });
    } catch (err) {
      res.json({
        ok: false,
        symbol,
        settings,
        liveBundle: null,
        error: err instanceof Error ? err.message : 'Live sentiment feed temporarily unavailable.',
      });
    }
  });

  // --- Economic Calendar Settings ---
  app.patch('/api/admin/lock-ai/economic-calendar', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const economicCalendar = updateEconomicCalendarSettings(req.body || {}, actor);
    res.json({ ok: true, economicCalendar });
  });

  app.post('/api/admin/lock-ai/economic-calendar/reset', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    res.json({ ok: true, economicCalendar: resetEconomicCalendarSettings(actor) });
  });

  app.post('/api/admin/lock-ai/economic-calendar/events', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const title = String(req.body?.title || '').trim().slice(0, 140);
    if (!title) {
      res.status(400).json({ error: 'Event title is required.' });
      return;
    }
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const impact = ['HIGH', 'MEDIUM', 'LOW', 'CUSTOM'].includes(String(req.body?.impact))
      ? (req.body.impact as 'HIGH' | 'MEDIUM' | 'LOW' | 'CUSTOM')
      : 'HIGH';
    const event = upsertManagedEconomicEvent(
      {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        title,
        category: String(req.body?.category || 'Custom Economic Events').trim().slice(0, 60),
        country: String(req.body?.country || 'United States').trim().slice(0, 60),
        currency: String(req.body?.currency || 'USD').trim().toUpperCase().slice(0, 8),
        impact,
        eventTimeIso: typeof req.body?.eventTimeIso === 'string' && req.body.eventTimeIso ? req.body.eventTimeIso : new Date().toISOString(),
        timezone: String(req.body?.timezone || 'Asia/Karachi').trim().slice(0, 40),
        previousValue: typeof req.body?.previousValue === 'string' ? req.body.previousValue.slice(0, 40) : undefined,
        forecastValue: typeof req.body?.forecastValue === 'string' ? req.body.forecastValue.slice(0, 40) : undefined,
        actualValue: typeof req.body?.actualValue === 'string' ? req.body.actualValue.slice(0, 40) : undefined,
        description: typeof req.body?.description === 'string' ? req.body.description.slice(0, 500) : undefined,
        enabled: req.body?.enabled !== false,
        isHistorical: Boolean(req.body?.isHistorical),
      },
      actor
    );
    res.json({ ok: true, event, economicCalendar: getLockAiConfigBundle().economicCalendar });
  });

  app.delete('/api/admin/lock-ai/economic-calendar/events/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const ok = deleteManagedEconomicEvent(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Economic event not found.' });
      return;
    }
    res.json({ ok: true, economicCalendar: getLockAiConfigBundle().economicCalendar });
  });

  app.get('/api/admin/lock-ai/economic-calendar/live', requireAdminPermission('lock.manage'), async (_req, res) => {
    const settings = getLockAiConfigBundle().economicCalendar;
    try {
      const feed = await getEconomicCalendar();
      res.json({
        ok: true,
        feed,
        customEvents: settings.customEvents,
        newsGuard: settings.newsGuard,
      });
    } catch (err) {
      res.json({
        ok: false,
        feed: null,
        customEvents: settings.customEvents,
        newsGuard: settings.newsGuard,
        error: err instanceof Error ? err.message : 'Economic calendar feed unavailable.',
      });
    }
  });
}
