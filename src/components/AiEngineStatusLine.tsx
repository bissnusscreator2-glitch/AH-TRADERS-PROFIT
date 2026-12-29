import React, { useCallback, useEffect, useState } from 'react';
import { Cpu } from 'lucide-react';
import { apiFetch } from '../lib/api';

export interface PublicAiEngineHealth {
  configVersion?: number;
  activeEngine?: 'BUILTIN_GEMINI' | 'CUSTOM_PROVIDER';
  activeEngineName?: string;
  activeProvider?: string;
  activeModelId?: string;
  status?: 'CONNECTED' | 'UNVERIFIED' | 'ERROR' | 'UNAVAILABLE';
  verifiedConnected?: boolean;
  quotaStatus?: string;
  isDailyQuotaExhausted?: boolean;
  isTemporarilyRateLimited?: boolean;
  quietStatusMessage?: string | null;
  lastVerification?: {
    httpStatus?: number | null;
    latencyMs?: number;
    message?: string;
  };
}

export default function AiEngineStatusLine() {
  const [health, setHealth] = useState<PublicAiEngineHealth | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const res = await apiFetch<PublicAiEngineHealth>('/api/ai/health');
      if (res) setHealth(res);
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void loadHealth();
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<PublicAiEngineHealth>).detail;
      if (detail && typeof detail === 'object' && detail.activeModelId) {
        setHealth(detail);
      } else {
        void loadHealth();
      }
    };
    window.addEventListener('ah-ai-engine-updated', handler);
    return () => window.removeEventListener('ah-ai-engine-updated', handler);
  }, [loadHealth]);

  if (!health) return null;

  const isQuotaPaused = Boolean(
    health.isDailyQuotaExhausted ||
      health.isTemporarilyRateLimited ||
      health.quotaStatus === 'DAILY_QUOTA_EXHAUSTED' ||
      health.quotaStatus === 'RATE_LIMITED_TEMP' ||
      health.quotaStatus === 'RATE_LIMITED'
  );
  const status = health.status || (health.verifiedConnected ? 'CONNECTED' : 'UNVERIFIED');
  const dotClass = isQuotaPaused
    ? 'bg-[#F59E0B]'
    : status === 'CONNECTED'
    ? 'bg-[#00D68F]'
    : status === 'ERROR' || status === 'UNAVAILABLE'
    ? 'bg-[#FF4D5A]'
    : 'bg-[#F5D76E]';
  const textClass = isQuotaPaused
    ? 'text-[#FBBF24]'
    : status === 'CONNECTED'
    ? 'text-[#00D68F]'
    : status === 'ERROR' || status === 'UNAVAILABLE'
    ? 'text-[#FF4D5A]'
    : 'text-[#F5D76E]';

  if (isQuotaPaused) {
    return (
      <div className="mt-2 inline-flex flex-wrap items-center gap-2 text-[10px] font-mono text-[#A6A6A6]">
        <Cpu className="w-3 h-3 text-[#F59E0B]" />
        <span className="inline-flex items-center gap-1 font-semibold text-[#FBBF24]">
          <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
          AI PROVIDER TEMPORARILY UNAVAILABLE
        </span>
        <span className="text-[#A6A6A6]">
          {health.quietStatusMessage || 'Gemini quota reached. Waiting for provider recovery.'}
        </span>
      </div>
    );
  }

  return (
    <div className="mt-2 inline-flex flex-wrap items-center gap-2 text-[10px] font-mono text-[#A6A6A6]">
      <Cpu className="w-3 h-3 text-[#D4AF37]" />
      <span className="text-[#F5F5F5]">{health.activeEngineName || 'AI Engine'}</span>
      <span className="text-[#D4AF37]">{health.activeModelId || '—'}</span>
      <span className={`inline-flex items-center gap-1 font-semibold ${textClass}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
        {status}
      </span>
      {typeof health.lastVerification?.latencyMs === 'number' && health.lastVerification.latencyMs > 0 && (
        <span>{health.lastVerification.latencyMs}ms</span>
      )}
    </div>
  );
}
