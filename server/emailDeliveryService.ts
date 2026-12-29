import nodemailer from 'nodemailer';

export type EmailDeliveryStatus =
  | 'REQUESTED'
  | 'SENDING'
  | 'SENT'
  | 'DELIVERED_IN_APP'
  | 'DELIVERY_CONFIRMED'
  | 'FAILED'
  | 'EXPIRED'
  | 'VERIFIED';

export interface EmailProviderStatus {
  configured: boolean;
  provider: 'RESEND' | 'SMTP' | 'NONE';
  fromConfigured: boolean;
  summary: string;
}

export interface EmailSendResult {
  ok: boolean;
  status: 'SENT' | 'FAILED';
  provider: 'RESEND' | 'SMTP' | 'NONE';
  providerMessageId?: string;
  failureReason?: string;
  attempts?: number;
}

const MAX_EMAIL_SEND_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [350, 900];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeDeliveryError(raw: string): string {
  return String(raw || '')
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]')
    .replace(/re_[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/(pass|password|secret|token|key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .slice(0, 180);
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isRetryableNetworkOrSmtpError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return true;
  const e = err as { code?: string; responseCode?: number; name?: string; message?: string };
  const code = String(e.code || '').toUpperCase();
  const responseCode = Number(e.responseCode || 0);
  const name = String(e.name || '');
  const msg = String(e.message || '').toLowerCase();

  // Permanent auth / recipient failures must NOT be retried.
  if (responseCode === 535 || responseCode === 550 || responseCode === 551 || responseCode === 552 || responseCode === 553 || responseCode === 554) {
    return false;
  }
  if (code === 'EAUTH' || code === 'EENVELOPE') {
    return false;
  }

  // Transient SMTP 4xx and network/timeout errors are safe to retry.
  if (responseCode >= 400 && responseCode < 500) return true;
  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ESOCKET' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'EPIPE' ||
    name === 'AbortError' ||
    name === 'TimeoutError'
  ) {
    return true;
  }
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('temporar') || msg.includes('try again') || msg.includes('connection closed')) {
    return true;
  }
  return false;
}

export function maskEmail(email: string): string {
  const clean = String(email || '').trim().toLowerCase();
  const at = clean.indexOf('@');
  if (at <= 0) return '***';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  if (!domain) return '***';
  const visibleLocal =
    local.length <= 2 ? `${local[0] || '*'}*` : `${local.slice(0, 2)}${'*'.repeat(Math.min(5, Math.max(2, local.length - 2)))}${local.slice(-1)}`;
  const dot = domain.lastIndexOf('.');
  const domainName = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  const visibleDomain =
    domainName.length <= 2 ? `${domainName[0] || '*'}*` : `${domainName[0]}${'*'.repeat(Math.min(4, domainName.length - 1))}`;
  return `${visibleLocal}@${visibleDomain}${tld}`;
}

function getResendConfig(): { apiKey: string; from: string } | null {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.EMAIL_FROM || '').trim();
  if (!apiKey || !from) return null;
  return { apiKey, from };
}

function getSmtpConfig(): {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
} | null {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const portRaw = Number(process.env.SMTP_PORT || 587);
  const port = Number.isFinite(portRaw) && portRaw > 0 && portRaw <= 65535 ? Math.floor(portRaw) : 587;
  const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureEnv === 'true' || secureEnv === '1' || port === 465;
  const from = (process.env.EMAIL_FROM || user).trim();
  if (!host || !user || !pass || !from) return null;
  return { host, port, secure, user, pass, from };
}

export function getEmailProviderStatus(): EmailProviderStatus {
  const resend = getResendConfig();
  if (resend) {
    return {
      configured: true,
      provider: 'RESEND',
      fromConfigured: true,
      summary: 'Resend HTTPS email delivery configured on server.',
    };
  }
  const smtp = getSmtpConfig();
  if (smtp) {
    return {
      configured: true,
      provider: 'SMTP',
      fromConfigured: true,
      summary: `SMTP email delivery configured (${smtp.host}:${smtp.port}).`,
    };
  }
  const hasPartialResend = Boolean((process.env.RESEND_API_KEY || '').trim());
  const hasPartialSmtp = Boolean((process.env.SMTP_HOST || '').trim() || (process.env.SMTP_USER || '').trim());
  if (hasPartialResend && !(process.env.EMAIL_FROM || '').trim()) {
    return {
      configured: false,
      provider: 'NONE',
      fromConfigured: false,
      summary: 'RESEND_API_KEY is set, but EMAIL_FROM is missing.',
    };
  }
  if (hasPartialSmtp) {
    return {
      configured: false,
      provider: 'NONE',
      fromConfigured: Boolean((process.env.EMAIL_FROM || '').trim()),
      summary: 'Incomplete SMTP configuration. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and EMAIL_FROM.',
    };
  }
  return {
    configured: false,
    provider: 'NONE',
    fromConfigured: false,
    summary: 'No server email provider configured. Set RESEND_API_KEY + EMAIL_FROM, or SMTP_HOST/PORT/USER/PASS + EMAIL_FROM.',
  };
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendViaResendWithRetry(
  resend: { apiKey: string; from: string },
  to: string,
  input: { subject: string; text: string; html: string }
): Promise<EmailSendResult> {
  let lastReason = 'Resend delivery failed.';
  for (let attempt = 1; attempt <= MAX_EMAIL_SEND_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resend.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: resend.from,
          to: [to],
          subject: input.subject,
          text: input.text,
          html: input.html,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { id?: string };
        return {
          ok: true,
          status: 'SENT',
          provider: 'RESEND',
          providerMessageId: payload?.id ? String(payload.id).slice(0, 120) : undefined,
          attempts: attempt,
        };
      }
      lastReason = `Email provider rejected request (HTTP ${response.status}).`;
      try {
        const errBody = (await response.json()) as { message?: string };
        if (errBody?.message) {
          lastReason = `Provider error (HTTP ${response.status}): ${sanitizeDeliveryError(errBody.message)}`;
        }
      } catch {
        // keep generic HTTP reason
      }
      if (!isRetryableHttpStatus(response.status) || attempt === MAX_EMAIL_SEND_ATTEMPTS) {
        return { ok: false, status: 'FAILED', provider: 'RESEND', failureReason: lastReason, attempts: attempt };
      }
    } catch (err) {
      lastReason =
        err instanceof Error
          ? `Network/timeout error: ${sanitizeDeliveryError(err.message)}`
          : 'Resend delivery failed.';
      if (!isRetryableNetworkOrSmtpError(err) || attempt === MAX_EMAIL_SEND_ATTEMPTS) {
        return { ok: false, status: 'FAILED', provider: 'RESEND', failureReason: lastReason, attempts: attempt };
      }
    }
    await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 900);
  }
  return { ok: false, status: 'FAILED', provider: 'RESEND', failureReason: lastReason, attempts: MAX_EMAIL_SEND_ATTEMPTS };
}

async function sendViaSmtpWithRetry(
  smtp: { host: string; port: number; secure: boolean; user: string; pass: string; from: string },
  to: string,
  input: { subject: string; text: string; html: string }
): Promise<EmailSendResult> {
  let lastReason = 'SMTP delivery failed.';
  for (let attempt = 1; attempt <= MAX_EMAIL_SEND_ATTEMPTS; attempt += 1) {
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 10_000,
    });
    try {
      const info = await transport.sendMail({
        from: smtp.from,
        to,
        subject: input.subject,
        text: input.text,
        html: input.html,
      });
      const acceptedList = Array.isArray(info?.accepted) ? info.accepted.map((a) => String(a).toLowerCase()) : [];
      const rejectedList = Array.isArray(info?.rejected) ? info.rejected.map((r) => String(r).toLowerCase()) : [];
      const recipientRejected = rejectedList.some((r) => r.includes(to));
      const recipientAccepted = acceptedList.some((a) => a.includes(to));
      if (recipientRejected || (!recipientAccepted && rejectedList.length > 0)) {
        lastReason = 'SMTP server rejected the recipient address.';
        return { ok: false, status: 'FAILED', provider: 'SMTP', failureReason: lastReason, attempts: attempt };
      }
      if (!recipientAccepted && !info?.messageId) {
        lastReason = 'SMTP server did not confirm recipient acceptance.';
        if (attempt === MAX_EMAIL_SEND_ATTEMPTS) {
          return { ok: false, status: 'FAILED', provider: 'SMTP', failureReason: lastReason, attempts: attempt };
        }
        await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 900);
        continue;
      }
      return {
        ok: true,
        status: 'SENT',
        provider: 'SMTP',
        providerMessageId: info?.messageId ? String(info.messageId).slice(0, 160) : undefined,
        attempts: attempt,
      };
    } catch (err) {
      lastReason =
        err instanceof Error
          ? `SMTP delivery error: ${sanitizeDeliveryError(err.message)}`
          : 'SMTP delivery failed.';
      if (!isRetryableNetworkOrSmtpError(err) || attempt === MAX_EMAIL_SEND_ATTEMPTS) {
        return { ok: false, status: 'FAILED', provider: 'SMTP', failureReason: lastReason, attempts: attempt };
      }
    } finally {
      try {
        transport.close();
      } catch {
        // ignore close failure
      }
    }
    await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 900);
  }
  return { ok: false, status: 'FAILED', provider: 'SMTP', failureReason: lastReason, attempts: MAX_EMAIL_SEND_ATTEMPTS };
}

async function sendRawEmail(input: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<EmailSendResult> {
  const to = String(input.to || '').trim().toLowerCase();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return {
      ok: false,
      status: 'FAILED',
      provider: 'NONE',
      failureReason: 'Invalid recipient email address.',
      attempts: 0,
    };
  }

  const resend = getResendConfig();
  if (resend) {
    return sendViaResendWithRetry(resend, to, input);
  }

  const smtp = getSmtpConfig();
  if (smtp) {
    return sendViaSmtpWithRetry(smtp, to, input);
  }

  return {
    ok: false,
    status: 'FAILED',
    provider: 'NONE',
    failureReason: 'Email delivery provider is not configured on the server.',
    attempts: 0,
  };
}

function renderBrandFrame(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#050505;color:#F5F5F5;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#050505;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#0D0D0D;border:1px solid #302719;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px;border-bottom:1px solid #302719;background-color:#090806;">
              <div style="font-size:18px;font-weight:700;letter-spacing:0.14em;color:#F5D76E;">AH TRADING</div>
              <div style="font-size:12px;color:#A6A6A6;margin-top:4px;">${escapeHtml(title)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;border-top:1px solid #302719;font-size:11px;color:#8C8C8C;line-height:1.5;">
              This is an automated security message from AH TRADING. Never share verification codes or reset links with anyone, including support staff.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendOtpEmail(input: {
  to: string;
  otpCode: string;
  purposeLabel: string;
  expiresInSec: number;
}): Promise<EmailSendResult> {
  const safeCode = escapeHtml(input.otpCode);
  const safePurpose = escapeHtml(input.purposeLabel);
  const ttl = Math.max(1, Math.floor(input.expiresInSec));

  const subject = `AH TRADING Verification Code — ${input.purposeLabel}`;
  const text = [
    `AH TRADING — ${input.purposeLabel}`,
    '',
    `Your verification code is: ${input.otpCode}`,
    '',
    `This code expires in ${ttl} seconds and can only be used once.`,
    'Do not share this code with anyone.',
    '',
    'If you did not request this code, please ignore this email.',
  ].join('\n');

  const html = renderBrandFrame(
    `OTP Verification · ${input.purposeLabel}`,
    `
      <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#E5E5E5;">
        Use the one-time verification code below to complete your <strong>${safePurpose}</strong> request on AH TRADING.
      </p>
      <div style="margin:22px 0;padding:18px;text-align:center;background-color:#050505;border:1px solid #D4AF37;border-radius:8px;">
        <div style="font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#A6A6A6;margin-bottom:8px;">OTP BY AH</div>
        <div style="font-family:Consolas,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.28em;color:#F5D76E;">${safeCode}</div>
      </div>
      <p style="margin:0 0 10px;font-size:13px;color:#C8C8C8;">
        Expires in <strong>${ttl} seconds</strong> · Single-use only.
      </p>
      <p style="margin:0;font-size:12px;color:#A6A6A6;line-height:1.5;">
        Do not share this code with anyone. If you did not initiate this request, your account remains protected.
      </p>
    `
  );

  return sendRawEmail({ to: input.to, subject, text, html });
}

export async function sendRecoveryLinkEmail(input: {
  to: string;
  displayName: string;
  ahUid?: string;
  resetUrl: string;
  expiresInHours: number;
}): Promise<EmailSendResult> {
  const safeName = escapeHtml(input.displayName || 'AH Trader');
  const safeUid = input.ahUid ? escapeHtml(input.ahUid) : '';
  const safeUrl = escapeHtml(input.resetUrl);
  const hours = Math.max(1, Math.floor(input.expiresInHours));

  const subject = 'AH TRADING — Approved Account Recovery Link';
  const text = [
    `Hello ${input.displayName || 'AH Trader'},`,
    '',
    'Your AH TRADING account recovery request has been approved.',
    input.ahUid ? `Original AH UID preserved: ${input.ahUid}` : '',
    '',
    `Open this single-use link within ${hours} hours to set a new password:`,
    input.resetUrl,
    '',
    'Do not share this link with anyone. Once used, it expires immediately.',
  ]
    .filter(Boolean)
    .join('\n');

  const html = renderBrandFrame(
    'Account Recovery Approved',
    `
      <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#E5E5E5;">
        Hello <strong>${safeName}</strong>, your manual account recovery request has been approved.
        ${safeUid ? `Your original account UID <strong>${safeUid}</strong> and data are preserved.` : ''}
      </p>
      <p style="margin:0 0 18px;font-size:13px;color:#C8C8C8;line-height:1.6;">
        Use the secure button below within <strong>${hours} hours</strong> to set a new AH TRADING password. This link works once.
      </p>
      <div style="margin:24px 0;text-align:center;">
        <a href="${safeUrl}" style="display:inline-block;padding:12px 26px;background-color:#D4AF37;color:#050505;font-size:13px;font-weight:700;text-decoration:none;border-radius:6px;">
          Reset Account Password
        </a>
      </div>
      <p style="margin:0;font-size:11px;color:#A6A6A6;word-break:break-all;">
        If the button does not open, paste this link into your browser:<br>${safeUrl}
      </p>
    `
  );

  return sendRawEmail({ to: input.to, subject, text, html });
}

export async function sendRecoveryDecisionEmail(input: {
  to: string;
  displayName: string;
  message: string;
}): Promise<EmailSendResult> {
  const safeName = escapeHtml(input.displayName || 'AH Trader');
  const safeMsg = escapeHtml(input.message);
  const subject = 'AH TRADING — Account Recovery Update';
  const text = `Hello ${input.displayName || 'AH Trader'},\n\n${input.message}\n`;
  const html = renderBrandFrame(
    'Account Recovery Decision',
    `
      <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#E5E5E5;">
        Hello <strong>${safeName}</strong>,
      </p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#C8C8C8;">
        ${safeMsg}
      </p>
    `
  );
  return sendRawEmail({ to: input.to, subject, text, html });
}
