import { invokeActiveAiText } from './aiService.ts';
import type { AiProviderExecutionMeta } from '../src/types/trading.ts';
import { getAiSelectionsOverview, resolveModuleAiTarget } from './aiSelectionsStore.ts';
import { sanitizeAiSecretText } from './aiProviders.ts';
import { pushDiagnosticLog } from './adminCenterStore.ts';

export type LoginSignInAiTask =
  | 'welcome_assistant'
  | 'registration_guidance'
  | 'login_troubleshooting'
  | 'account_support'
  | 'account_recovery_assistance'
  | 'recovery_request_analysis'
  | 'suspicious_activity_analysis';

export interface LoginSignInAiResult {
  ok: boolean;
  task: LoginSignInAiTask;
  active: boolean;
  status: 'COMPLETED' | 'INACTIVE' | 'NOT_CONFIGURED' | 'ERROR';
  reply?: string;
  error?: string;
  configuredProviderName?: string | null;
  configuredModelId?: string | null;
  actualProviderName?: string | null;
  actualModelId?: string | null;
  latencyMs?: number;
  usedFallback?: boolean;
}

const TASK_INSTRUCTIONS: Record<LoginSignInAiTask, string> = {
  welcome_assistant:
    'Welcome the visitor professionally to AH TRADING. Briefly explain how to click GET ANALYSIS to create an account or log in. Keep replies concise (2-4 sentences).',
  registration_guidance:
    'Guide the user through the 7-step AH TRADING registration flow: Gmail, OTP BY AH (119s expiry, max 5/hr), strong password (min 10 chars, >=6 letters, >=3 digits, >=1 special char), mandatory profile picture, mandatory display name, optional app access password, and UID creation (AH100-XXXX).',
  login_troubleshooting:
    'Help the user troubleshoot sign-in issues (generic credential errors, OTP expiry after 119s, spam folder, resend cooldown, or Forgot Account recovery options). Never guess or ask for their password or OTP code.',
  account_support:
    'Answer account management questions clearly: Change Gmail (requires dual OTP), Change Password (requires current password + OTP), App Access Password (optional separate lock), session restoration, and contacting support via WhatsApp (+923354127737) or email (ahsanhayatbhadroo@gmail.com).',
  account_recovery_assistance:
    'Explain the 3 official AH TRADING recovery routes: WhatsApp Support (+923354127737), Gmail Support (ahsanhayatbhadroo@gmail.com), and the Manual Recovery Request Form (reviewed by admin; never submit old passwords). Note that AI cannot approve recovery requests.',
  recovery_request_analysis:
    'Analyze the masked manual account recovery request facts provided. Summarize: (1) Claimed ownership consistency, (2) Potential risk/impersonation flags, (3) Suggested admin verification questions, (4) Advisory recommendation ONLY (remind that a human admin must make the final Approve/Reject decision). Never invent private data.',
  suspicious_activity_analysis:
    'Analyze the masked security event log summary provided. Identify repeated login failures, OTP rate-limit triggers, delivery failures, or unusual recovery clusters, and suggest safe deterministic hardening steps. Provide concise structured bullet points.',
};

// Defense-in-depth scrubbing so passwords, OTP codes, hashes, or tokens never reach any AI model.
export function scrubSensitiveIdentityText(raw: string): string {
  let text = String(raw || '').slice(0, 2200);
  // Redact explicit key=value or labeled secrets
  text = text.replace(
    /(password|passcode|otp|verification\s*code|recovery\s*token|reset\s*token|api[_\s-]?key|bearer\s+token|secret|hash)\s*[:=]\s*[^\s,;]+/gi,
    '$1: [REDACTED]'
  );
  // Redact standalone token patterns
  text = text.replace(/\b(ahr|grant|ah)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_TOKEN]');
  // Redact long hex strings (e.g., scrypt/sha256 hashes)
  text = text.replace(/\b[a-f0-9]{40,}\b/gi, '[REDACTED_HASH]');
  // Redact numeric or 4-letter alphabetic OTP codes explicitly prefixed near otp/code
  text = text.replace(/(otp|code)\s+(?:is\s+)?\b(?:[A-Za-z]{4}|\d{4,8})\b/gi, '$1 [REDACTED_CODE]');
  // Redact email addresses in user messages to keep PII out of external models
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]');
  return sanitizeAiSecretText(text);
}

export function getLoginSignInAiStatus(): {
  active: boolean;
  configured: boolean;
  status: string;
  providerId: string | null;
  providerName: string | null;
  modelId: string | null;
  lastActualProviderName: string | null;
  lastActualModelId: string | null;
  lastLatencyMs: number | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
} {
  const overview = getAiSelectionsOverview();
  const mod = overview.modules.find((m) => m.moduleId === 'login_signin_ai');
  return {
    active: Boolean(mod?.active),
    configured: Boolean(mod?.providerId && mod?.modelId),
    status: mod?.status || 'NOT_CONFIGURED',
    providerId: mod?.providerId ?? null,
    providerName: mod?.providerName ?? null,
    modelId: mod?.modelId ?? null,
    lastActualProviderName: mod?.lastActualProviderName ?? null,
    lastActualModelId: mod?.lastActualModelId ?? null,
    lastLatencyMs: mod?.lastLatencyMs ?? null,
    lastSuccessAt: mod?.lastSuccessAt ?? null,
    lastFailureAt: mod?.lastFailureAt ?? null,
    lastErrorMessage: mod?.lastErrorMessage ?? null,
  };
}

export async function runLoginSignInAiTask(params: {
  task: LoginSignInAiTask;
  userMessage: string;
  safeContext?: string;
}): Promise<LoginSignInAiResult> {
  const target = resolveModuleAiTarget('login_signin_ai');

  // Strict deactivation & unconfigured enforcement: NO hardcoded provider/model or silent fallback!
  if (!target || !target.modelId) {
    const statusInfo = getLoginSignInAiStatus();
    return {
      ok: false,
      task: params.task,
      active: false,
      status: statusInfo.configured ? 'INACTIVE' : 'NOT_CONFIGURED',
      configuredProviderName: statusInfo.providerName,
      configuredModelId: statusInfo.modelId,
      error: statusInfo.configured
        ? 'LOGIN + SIGN-IN AI is currently deactivated in Admin Panel → AI Selections.'
        : 'LOGIN + SIGN-IN AI is not yet configured in Admin Panel → AI Selections.',
    };
  }

  const cleanMessage = scrubSensitiveIdentityText(params.userMessage);
  const cleanContext = params.safeContext ? scrubSensitiveIdentityText(params.safeContext) : '';

  const systemInstruction = [
    'You are LOGIN + SIGN-IN AI for AH TRADING.',
    'STRICT SECURITY RULES:',
    '- You are an informational & advisory assistant only.',
    '- NEVER ask for, repeat, verify, or generate OTP codes, passwords, password hashes, or recovery tokens.',
    '- NEVER claim you can bypass email verification, unlock an account, reset a password, or approve/reject account recovery.',
    '- All authentication, OTP, password, session, and recovery approval decisions are performed strictly by deterministic backend security services and human admins.',
    '- Reply concisely, clearly, and professionally in the user’s language (English, Urdu, or Roman Urdu).',
    '',
    `TASK: ${TASK_INSTRUCTIONS[params.task]}`,
  ].join('\n');

  const prompt = [
    cleanContext ? `SAFE MASKED CONTEXT:\n${cleanContext}\n` : '',
    `REQUEST:\n${cleanMessage}`,
  ]
    .filter(Boolean)
    .join('\n');

  const startedAt = Date.now();
  let meta: AiProviderExecutionMeta | undefined;

  try {
    const reply = await invokeActiveAiText({
      systemInstruction,
      prompt,
      primaryModel: target.modelId,
      thinkingLevel: 'LOW',
      maxOutputTokens: 700,
      disableThinking: true,
      timeoutMs: 25_000,
      affectedModule: `LOGIN + SIGN-IN AI (${params.task})`,
      moduleId: 'login_signin_ai',
      onMeta: (m) => {
        meta = m;
      },
    });
    const latencyMs = Date.now() - startedAt;
    return {
      ok: true,
      task: params.task,
      active: true,
      status: 'COMPLETED',
      reply: scrubSensitiveIdentityText(reply),
      configuredProviderName: target.name,
      configuredModelId: target.modelId,
      actualProviderName: meta?.provider || target.name,
      actualModelId: meta?.model || target.modelId,
      latencyMs,
      usedFallback: Boolean(meta?.usedFallback),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = sanitizeAiSecretText(err instanceof Error ? err.message : 'LOGIN + SIGN-IN AI request failed.').slice(0, 360);
    try {
      pushDiagnosticLog(
        'AI',
        'ERROR',
        `LOGIN + SIGN-IN AI (${params.task}) failed on ${target.name} (${target.modelId}): ${msg}`
      );
    } catch {
      // Never let admin diagnostic logging failure break the response
    }
    return {
      ok: false,
      task: params.task,
      active: true,
      status: 'ERROR',
      configuredProviderName: target.name,
      configuredModelId: target.modelId,
      actualProviderName: target.name,
      actualModelId: target.modelId,
      latencyMs,
      error: msg,
    };
  }
}
