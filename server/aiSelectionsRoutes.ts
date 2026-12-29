import type { Express, Request } from 'express';
import { requireAdminPermission } from './auth.ts';
import {
  AI_TEST_PROBE_PROMPT,
  AiProviderError,
  generateProviderText,
  sanitizeAiSecretText,
} from './aiProviders.ts';
import {
  getAiSelectionsOverview,
  isValidAiModuleId,
  recordModuleCallOutcome,
  resetModuleToPrevious,
  resolveRegistryTargetForTest,
  saveModuleAssignment,
  saveModuleFallbackPolicy,
  setModuleAssignmentActive,
} from './aiSelectionsStore.ts';
import {
  clearAiAnalysisCache,
  recordAiProviderError,
  recordAiProviderSuccess,
} from './aiReliabilityStore.ts';
import { recordOpenRouterCallOutcome } from './openRouterService.ts';
import { recordAiUsageMetric } from './aiProviderDirectory.ts';
import type { AiModuleTestResult, FallbackModelTarget } from '../src/types/aiSelections.ts';

function getAdminActor(req: Request): string {
  const r = req as Request & { adminUser?: { email?: string; displayName?: string; id?: string } };
  return r.adminUser?.displayName || r.adminUser?.email || r.adminUser?.id || 'ADMIN';
}

async function runDirectModuleProbe(params: {
  moduleId: string;
  providerId: string;
  modelId: string;
}): Promise<AiModuleTestResult> {
  const testedAt = new Date().toISOString();
  const resolved = resolveRegistryTargetForTest(params.providerId, params.modelId);
  if (!resolved.ok) {
    return {
      ok: false,
      moduleId: params.moduleId as AiModuleTestResult['moduleId'],
      providerId: params.providerId,
      providerName: params.providerId,
      modelId: params.modelId,
      httpStatus: 400,
      latencyMs: 0,
      message: resolved.error,
      errorMessage: resolved.error,
      testedAt,
    };
  }

  const target = resolved.target;
  const started = Date.now();
  try {
    const res = await generateProviderText(
      {
        id: target.providerId,
        name: target.name,
        protocol: target.protocol,
        providerType: target.providerType,
        baseUrl: target.baseUrl,
        modelId: target.modelId,
        apiKey: target.apiKey,
      },
      {
        systemInstruction: 'You are an AH TRADING AI connectivity verifier. Reply concisely.',
        prompt: AI_TEST_PROBE_PROMPT,
        thinkingLevel: 'LOW',
        expectJson: false,
        maxOutputTokens: 512,
        disableThinking: true,
        timeoutMs: 20_000,
      }
    );
    const latencyMs = Date.now() - started;
    recordAiProviderSuccess({
      providerId: target.providerId,
      providerName: target.name,
      providerType: target.providerType,
      modelId: target.modelId,
      httpStatus: res.httpStatus,
    });
    recordAiUsageMetric({
      providerId: target.providerId,
      providerName: target.name,
      providerType: target.providerType,
      modelId: res.resolvedModel || target.modelId,
      ok: true,
      httpStatus: res.httpStatus,
      latencyMs,
    });
    if (target.providerType === 'openrouter' || /openrouter\.ai/i.test(target.baseUrl)) {
      recordOpenRouterCallOutcome({
        ok: true,
        modelId: target.modelId,
        httpStatus: res.httpStatus,
        latencyMs,
      });
    }
    return {
      ok: true,
      moduleId: params.moduleId as AiModuleTestResult['moduleId'],
      providerId: target.providerId,
      providerName: target.name,
      modelId: res.resolvedModel ? `${target.modelId} → ${res.resolvedModel}` : target.modelId,
      httpStatus: res.httpStatus,
      latencyMs,
      message: `Connected successfully to ${target.name} (${res.resolvedModel ? `${target.modelId} → ${res.resolvedModel}` : target.modelId}) in ${latencyMs}ms.`,
      testedAt,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isProv = err instanceof AiProviderError;
    const httpStatus = isProv ? err.statusCode : 502;
    const aiCat = isProv ? err.aiCategory : 'PROVIDER_UNAVAILABLE';
    const msg = sanitizeAiSecretText(
      isProv ? err.message : err instanceof Error ? err.message : 'Model connectivity test failed.'
    ).slice(0, 420);
    recordAiProviderError({
      providerId: target.providerId,
      providerName: target.name,
      providerType: target.providerType,
      modelId: target.modelId,
      endpointUrl: target.baseUrl || target.providerId,
      httpStatus,
      legacyCategory: aiCat,
      retryAfterMs: isProv ? err.retryAfterMs : null,
      rawMessage: msg,
      affectedModule: `AI Selections Test (${params.moduleId})`,
    });
    recordAiUsageMetric({
      providerId: target.providerId,
      providerName: target.name,
      providerType: target.providerType,
      modelId: target.modelId,
      ok: false,
      httpStatus,
      latencyMs,
      isRateLimit: httpStatus === 429 || aiCat === 'RATE_LIMITED' || aiCat === 'QUOTA_EXCEEDED',
      isEmptyResponse: aiCat === 'EMPTY_RESPONSE',
      errorMessage: msg,
    });
    if (target.providerType === 'openrouter' || /openrouter\.ai/i.test(target.baseUrl)) {
      recordOpenRouterCallOutcome({
        ok: false,
        modelId: target.modelId,
        httpStatus,
        latencyMs,
        errorMessage: msg,
      });
    }
    return {
      ok: false,
      moduleId: params.moduleId as AiModuleTestResult['moduleId'],
      providerId: target.providerId,
      providerName: target.name,
      modelId: target.modelId,
      httpStatus,
      latencyMs,
      message: msg,
      errorMessage: msg,
      testedAt,
    };
  }
}

export function registerAiSelectionsRoutes(
  app: Express,
  opts?: { broadcastAdminWs?: (ev: unknown) => void }
): void {
  const emitUpdated = () => {
    clearAiAnalysisCache();
    opts?.broadcastAdminWs?.({
      type: 'ai:selections-updated',
      payload: getAiSelectionsOverview(),
    });
  };

  app.get('/api/admin/ai-selections/overview', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json(getAiSelectionsOverview());
  });

  app.post(
    '/api/admin/ai-selections/modules/:moduleId/save',
    requireAdminPermission('lock.manage'),
    async (req, res) => {
      const moduleId = String(req.params.moduleId || '').trim();
      if (!isValidAiModuleId(moduleId)) {
        res.status(400).json({ ok: false, error: `Unknown AI module "${moduleId}".` });
        return;
      }

      const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : '';
      const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
      const activate = req.body?.activate !== false;
      const testFirst = Boolean(req.body?.testFirst);

      if (!providerId || !modelId) {
        res.status(400).json({ ok: false, error: 'Both providerId and modelId are required.' });
        return;
      }

      const precheck = resolveRegistryTargetForTest(providerId, modelId);
      if (!precheck.ok) {
        res.status(400).json({ ok: false, error: precheck.error });
        return;
      }

      let testResult: AiModuleTestResult | undefined;
      if (testFirst) {
        testResult = await runDirectModuleProbe({ moduleId, providerId, modelId });
        if (!testResult.ok) {
          // Validation failed — KEEP previous working assignment untouched!
          const rejectStatus = testResult.httpStatus >= 400 ? testResult.httpStatus : 422;
          res.status(rejectStatus).json({
            ok: false,
            upstreamHttpStatus: testResult.httpStatus,
            error: `Connection test failed — previous assignment preserved. ${testResult.errorMessage || testResult.message}`,
            testResult,
            overview: getAiSelectionsOverview(),
          });
          return;
        }
      }

      const saved = saveModuleAssignment({
        moduleId,
        providerId,
        modelId,
        active: activate,
        updatedBy: getAdminActor(req),
        testMeta: testResult
          ? {
              ok: testResult.ok,
              httpStatus: testResult.httpStatus,
              latencyMs: testResult.latencyMs,
              errorMessage: testResult.errorMessage,
            }
          : undefined,
      });

      if (!saved.ok) {
        res.status(400).json({ ok: false, error: saved.error });
        return;
      }

      emitUpdated();
      res.json({
        ok: true,
        assignment: saved.assignment,
        testResult,
        overview: getAiSelectionsOverview(),
        message: activate
          ? `${saved.assignment.moduleName} saved & activated on ${saved.assignment.providerName} (${saved.assignment.modelId}).`
          : `${saved.assignment.moduleName} selection saved as INACTIVE.`,
      });
    }
  );

  app.post(
    '/api/admin/ai-selections/modules/:moduleId/activate',
    requireAdminPermission('lock.manage'),
    (req, res) => {
      const moduleId = String(req.params.moduleId || '').trim();
      if (!isValidAiModuleId(moduleId)) {
        res.status(400).json({ ok: false, error: `Unknown AI module "${moduleId}".` });
        return;
      }
      const active = req.body?.active !== false;
      const updated = setModuleAssignmentActive(moduleId, active, getAdminActor(req));
      if (!updated.ok) {
        res.status(400).json({ ok: false, error: updated.error });
        return;
      }
      emitUpdated();
      res.json({
        ok: true,
        assignment: updated.assignment,
        overview: getAiSelectionsOverview(),
        message: active
          ? `${updated.assignment.moduleName} activated.`
          : `${updated.assignment.moduleName} set to INACTIVE (uses global default).`,
      });
    }
  );

  app.post(
    '/api/admin/ai-selections/modules/:moduleId/test',
    requireAdminPermission('lock.manage'),
    async (req, res) => {
      const moduleId = String(req.params.moduleId || '').trim();
      if (!isValidAiModuleId(moduleId)) {
        res.status(400).json({ ok: false, error: `Unknown AI module "${moduleId}".` });
        return;
      }

      const overview = getAiSelectionsOverview();
      const mod = overview.modules.find((m) => m.moduleId === moduleId);
      const providerId =
        typeof req.body?.providerId === 'string' && req.body.providerId.trim()
          ? req.body.providerId.trim()
          : mod?.providerId || '';
      const modelId =
        typeof req.body?.modelId === 'string' && req.body.modelId.trim()
          ? req.body.modelId.trim()
          : mod?.modelId || '';

      if (!providerId || !modelId) {
        res.status(400).json({
          ok: false,
          error: 'Select a saved AI provider & model before testing this module.',
        });
        return;
      }

      const testResult = await runDirectModuleProbe({ moduleId, providerId, modelId });

      // Update module telemetry only if testing the currently saved assignment for this module
      if (mod && mod.providerId === providerId && mod.modelId === modelId) {
        recordModuleCallOutcome(moduleId, {
          ok: testResult.ok,
          httpStatus: testResult.httpStatus,
          latencyMs: testResult.latencyMs,
          errorMessage: testResult.errorMessage,
        });
        emitUpdated();
      }

      res
        .status(testResult.ok ? 200 : testResult.httpStatus >= 400 ? testResult.httpStatus : 200)
        .json({
          ...testResult,
          overview: getAiSelectionsOverview(),
        });
    }
  );

  app.post(
    '/api/admin/ai-selections/modules/:moduleId/fallback',
    requireAdminPermission('lock.manage'),
    (req, res) => {
      const moduleId = String(req.params.moduleId || '').trim();
      if (!isValidAiModuleId(moduleId)) {
        res.status(400).json({ ok: false, error: `Unknown AI module "${moduleId}".` });
        return;
      }
      const fallbackEnabled = Boolean(req.body?.fallbackEnabled);
      const rawModels = Array.isArray(req.body?.fallbackModels) ? req.body.fallbackModels : [];
      const fallbackModels: FallbackModelTarget[] = rawModels
        .filter((x: unknown) => x && typeof x === 'object')
        .map((x: { providerId?: unknown; modelId?: unknown }) => ({
          providerId: String(x.providerId || '').trim(),
          modelId: String(x.modelId || '').trim(),
        }));

      const saved = saveModuleFallbackPolicy({
        moduleId,
        fallbackEnabled,
        fallbackModels,
        updatedBy: getAdminActor(req),
      });
      if (!saved.ok) {
        res.status(400).json({ ok: false, error: saved.error });
        return;
      }
      emitUpdated();
      res.json({
        ok: true,
        assignment: saved.assignment,
        overview: getAiSelectionsOverview(),
        message: fallbackEnabled
          ? `Authorized fallback enabled for ${saved.assignment.moduleName} (${saved.assignment.fallbackModels.length} backup model${saved.assignment.fallbackModels.length === 1 ? '' : 's'}).`
          : `Authorized fallback disabled for ${saved.assignment.moduleName}.`,
      });
    }
  );

  app.post(
    '/api/admin/ai-selections/modules/:moduleId/reset',
    requireAdminPermission('lock.manage'),
    (req, res) => {
      const moduleId = String(req.params.moduleId || '').trim();
      if (!isValidAiModuleId(moduleId)) {
        res.status(400).json({ ok: false, error: `Unknown AI module "${moduleId}".` });
        return;
      }
      const updated = resetModuleToPrevious(moduleId, getAdminActor(req));
      if (!updated.ok) {
        res.status(400).json({ ok: false, error: updated.error });
        return;
      }
      emitUpdated();
      res.json({
        ok: true,
        assignment: updated.assignment,
        overview: getAiSelectionsOverview(),
        message: updated.assignment.providerId
          ? `${updated.assignment.moduleName} reset to ${updated.assignment.providerName} (${updated.assignment.modelId}).`
          : `${updated.assignment.moduleName} reset to global default routing.`,
      });
    }
  );
}
