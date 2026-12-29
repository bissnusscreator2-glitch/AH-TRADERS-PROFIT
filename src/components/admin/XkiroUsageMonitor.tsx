import React, { useCallback, useEffect, useState } from 'react';
import { Activity, ExternalLink, RefreshCw, Wallet, AlertTriangle } from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface XkiroUsageResponse {
  ok: boolean;
  fetchedAt?: string;
  usage?: {
    plan?: {
      name?: string;
      tier?: string;
      windows?: Array<{
        label?: string;
        name?: string;
        period?: string;
        used?: number;
        limit?: number;
        remaining?: number;
        used_usd?: number;
        limit_usd?: number;
        remaining_usd?: number;
        reset_at?: string;
      }>;
      subscription?: {
        current_period_end?: string;
        access_ends_at?: string;
        status?: string;
      };
      [key: string]: unknown;
    } | null;
    wallet?: {
      available_usd?: number;
      held_usd?: number;
      currency?: string;
      [key: string]: unknown;
    } | null;
    free_tokens?: {
      used_today?: number;
      limit_per_day?: number | null;
      remaining?: number | null;
      [key: string]: unknown;
    } | null;
    key_spend_limit?: Record<string, unknown> | number | null;
    [key: string]: unknown;
  };
  error?: string;
}

interface XkiroHistoryPoint {
  timestamp?: string;
  bucket?: string;
  date?: string;
  start?: string;
  requests?: number;
  tokens?: number;
  spend_usd?: number;
}

interface XkiroByModelEntry {
  model?: string;
  id?: string;
  requests?: number;
  tokens?: number;
  spend_usd?: number;
}

interface XkiroHistoryResponse {
  ok: boolean;
  period?: string;
  bucket?: string;
  fetchedAt?: string;
  total?: {
    requests?: number;
    tokens?: number;
    spend_usd?: number;
  };
  points?: XkiroHistoryPoint[];
  byModel?: XkiroByModelEntry[];
  error?: string;
}

function fmtUsd(val: unknown): string {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return '—';
  return `$${n.toFixed(n < 1 && n > 0 ? 4 : 2)}`;
}

function fmtNum(val: unknown): string {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

export default function XkiroUsageMonitor({ providerId }: { providerId: string }) {
  const [period, setPeriod] = useState<'24h' | '7d' | '30d'>('7d');
  const [loading, setLoading] = useState(false);
  const [usage, setUsage] = useState<XkiroUsageResponse | null>(null);
  const [history, setHistory] = useState<XkiroHistoryResponse | null>(null);
  const [usageErr, setUsageErr] = useState<string | null>(null);
  const [historyErr, setHistoryErr] = useState<string | null>(null);

  const loadUsage = useCallback(async (selectedPeriod: '24h' | '7d' | '30d') => {
    setLoading(true);
    setUsageErr(null);
    setHistoryErr(null);
    const [uRes, hRes] = await Promise.allSettled([
      apiFetch<XkiroUsageResponse>(
        `/api/admin/universal-providers/${encodeURIComponent(providerId)}/xkiro-usage`
      ),
      apiFetch<XkiroHistoryResponse>(
        `/api/admin/universal-providers/${encodeURIComponent(providerId)}/xkiro-usage-history?period=${selectedPeriod}`
      ),
    ]);

    if (uRes.status === 'fulfilled') {
      setUsage(uRes.value);
      if (!uRes.value.ok) setUsageErr(uRes.value.error || 'Unable to load usage.');
    } else {
      setUsage(null);
      setUsageErr(uRes.reason instanceof Error ? uRes.reason.message : 'Unable to fetch /v1/usage.');
    }

    if (hRes.status === 'fulfilled') {
      setHistory(hRes.value);
      if (!hRes.value.ok) setHistoryErr(hRes.value.error || 'Unable to load usage history.');
    } else {
      setHistory(null);
      setHistoryErr(hRes.reason instanceof Error ? hRes.reason.message : 'Unable to fetch /v1/usage/history.');
    }
    setLoading(false);
  }, [providerId]);

  useEffect(() => {
    void loadUsage(period);
  }, [loadUsage, period]);

  const u = usage?.usage;
  const wallet = u?.wallet;
  const freeTokens = u?.free_tokens;
  const plan = u?.plan;
  const keySpendLimit = u?.key_spend_limit;

  const points = Array.isArray(history?.points) ? history!.points! : [];
  const byModel = Array.isArray(history?.byModel) ? history!.byModel! : [];
  const maxReq = Math.max(1, ...points.map((pt) => Number(pt.requests) || 0));

  return (
    <div className="rounded border border-[#D4AF37]/30 bg-[#111111] p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#F5D76E]">
          <Activity className="h-3.5 w-3.5" />
          <span>xKiro ACCOUNT USAGE MONITOR</span>
          <span className="text-[10px] font-normal text-[#A6A6A6]">(server-side · unmetered)</span>
        </div>
        <div className="flex items-center gap-1.5">
          {(['24h', '7d', '30d'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPeriod(p)}
              className={`rounded border px-2 py-0.5 text-[10px] font-mono cursor-pointer ${
                period === p
                  ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E]'
                  : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6] hover:text-white'
              }`}
            >
              {p}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadUsage(period)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-0.5 text-[10px] text-[#E5E5E5] hover:border-[#D4AF37]/60 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <a
            href="https://xkiro.com/dashboard/api/usage"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-0.5 text-[10px] text-[#D4AF37] hover:underline"
          >
            Dashboard <ExternalLink className="h-2.5 w-2.5" />
          </a>
        </div>
      </div>

      {usageErr && (
        <div className="flex items-center gap-1.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 px-2.5 py-1.5 text-[11px] text-[#FF4D5A]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>Usage API (/v1/usage): {usageErr}</span>
        </div>
      )}

      {u && (
        <div className="grid gap-2 md:grid-cols-4 text-[11px]">
          <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2">
            <div className="flex items-center gap-1 text-[10px] text-[#A6A6A6]">
              <Wallet className="h-3 w-3 text-[#D4AF37]" /> Wallet Available
            </div>
            <div className="font-mono text-sm font-semibold text-[#00D68F]">
              {wallet ? fmtUsd(wallet.available_usd) : '—'}
            </div>
            {wallet && typeof wallet.held_usd === 'number' && wallet.held_usd > 0 && (
              <div className="text-[10px] font-mono text-[#A6A6A6]">Held: {fmtUsd(wallet.held_usd)}</div>
            )}
          </div>

          <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2">
            <div className="text-[10px] text-[#A6A6A6]">Free Tokens (Today)</div>
            <div className="font-mono text-sm font-semibold text-white">
              {freeTokens ? fmtNum(freeTokens.remaining ?? freeTokens.limit_per_day) : '—'}
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6]">
              Used: {freeTokens ? fmtNum(freeTokens.used_today) : '—'}
              {freeTokens?.limit_per_day != null ? ` / ${fmtNum(freeTokens.limit_per_day)}` : ''}
            </div>
          </div>

          <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2">
            <div className="text-[10px] text-[#A6A6A6]">Active Plan</div>
            <div className="font-mono text-sm font-semibold text-[#F5D76E] truncate">
              {plan?.name || plan?.tier || 'Standard'}
            </div>
            {plan?.subscription?.current_period_end && (
              <div className="text-[10px] font-mono text-[#A6A6A6] truncate">
                Ends: {new Date(plan.subscription.current_period_end).toLocaleDateString()}
              </div>
            )}
          </div>

          <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2">
            <div className="text-[10px] text-[#A6A6A6]">Key Spend Limit</div>
            <div className="font-mono text-sm font-semibold text-white">
              {typeof keySpendLimit === 'number'
                ? fmtUsd(keySpendLimit)
                : keySpendLimit && typeof keySpendLimit === 'object'
                ? fmtUsd(
                    (keySpendLimit as Record<string, unknown>).limit_usd ??
                      (keySpendLimit as Record<string, unknown>).monthly_limit_usd ??
                      (keySpendLimit as Record<string, unknown>).remaining_usd
                  )
                : 'No cap'}
            </div>
            {usage?.fetchedAt && (
              <div className="text-[10px] text-[#A6A6A6]">
                Updated {new Date(usage.fetchedAt).toLocaleTimeString()}
              </div>
            )}
          </div>
        </div>
      )}

      {historyErr && (
        <div className="flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2.5 py-1.5 text-[11px] text-[#F59E0B]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>History API (/v1/usage/history): {historyErr}</span>
        </div>
      )}

      {history?.ok && (
        <div className="rounded border border-[#302719] bg-[#0D0D0D] p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#A6A6A6]">
            <span>
              PERIOD: <strong className="text-[#F5D76E]">{history.period || period}</strong>
              {history.bucket ? ` · BUCKET: ${history.bucket}` : ''}
            </span>
            <span>
              Reqs: <strong className="text-white">{fmtNum(history.total?.requests)}</strong> · Tokens:{' '}
              <strong className="text-white">{fmtNum(history.total?.tokens)}</strong> · Spend:{' '}
              <strong className="text-[#00D68F]">{fmtUsd(history.total?.spend_usd)}</strong>
            </span>
          </div>

          {points.length > 0 && (
            <div className="flex items-end gap-0.5 h-10 pt-1">
              {points.slice(-36).map((pt, i) => {
                const reqs = Number(pt.requests) || 0;
                const pct = Math.max(reqs > 0 ? 12 : 4, Math.round((reqs / maxReq) * 100));
                const label = pt.timestamp || pt.date || pt.start || pt.bucket || `#${i + 1}`;
                return (
                  <div
                    key={`${label}-${i}`}
                    title={`${label}: ${reqs} req, ${fmtNum(pt.tokens)} tok, ${fmtUsd(pt.spend_usd)}`}
                    className="flex-1 rounded-t bg-[#D4AF37]/70 hover:bg-[#F5D76E] transition-colors"
                    style={{ height: `${pct}%` }}
                  />
                );
              })}
            </div>
          )}

          {byModel.length > 0 && (
            <div className="border-t border-[#302719]/70 pt-2 space-y-1">
              <div className="text-[10px] font-semibold text-[#A6A6A6]">TOP MODELS ({history.period || period})</div>
              <div className="max-h-28 overflow-y-auto space-y-0.5">
                {byModel.slice(0, 10).map((m, idx) => (
                  <div key={`${m.model || m.id || idx}`} className="flex items-center justify-between gap-2 text-[10px] font-mono">
                    <span className="text-white truncate">{m.model || m.id || 'unknown'}</span>
                    <span className="text-[#A6A6A6] shrink-0">
                      {fmtNum(m.requests)} req · {fmtNum(m.tokens)} tok · <span className="text-[#00D68F]">{fmtUsd(m.spend_usd)}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
