import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Lock,
  Mail,
  MessageCircle,
  MessageSquare,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface EntitlementItem {
  featureId: string;
  name: string;
  category: string;
  allowed: boolean;
  mode: 'FREE' | 'PAID' | 'LOCKED';
  reason: string;
  expiresAt?: string | null;
}

interface PlanItem {
  id: string;
  name: string;
  priceUsd: number;
  duration: string;
  benefits: string[];
  featureIds: string[];
}

interface SubPayment {
  id: string;
  planName: string;
  amountUsd: number;
  method: string;
  txId: string;
  status: string;
  submittedAt: string;
}

interface UnlockMethods {
  whatsappEnabled: boolean;
  whatsappNumber: string;
  emailEnabled: boolean;
  supportEmail: string;
  supportChatEnabled: boolean;
  plansEnabled: boolean;
  paymentInstructions: string;
}

export default function UserSubscriptionPanel({ ahUid }: { ahUid?: string }) {
  const [entitlements, setEntitlements] = useState<EntitlementItem[]>([]);
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [payments, setPayments] = useState<SubPayment[]>([]);
  const [activeSubs, setActiveSubs] = useState<Array<{ id: string; planName: string; expiresAt: string | null }>>([]);
  const [unlock, setUnlock] = useState<UnlockMethods | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [txId, setTxId] = useState('');
  const [method, setMethod] = useState('USDT / Bank Transfer');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        entitlements: EntitlementItem[];
        plans: PlanItem[];
        payments: SubPayment[];
        activeSubscriptions: Array<{ id: string; planName: string; expiresAt: string | null }>;
        unlockMethods: UnlockMethods;
      }>('/api/subscriptions/me');
      setEntitlements(res.entitlements || []);
      setPlans(res.plans || []);
      setPayments(res.payments || []);
      setActiveSubs(res.activeSubscriptions || []);
      setUnlock(res.unlockMethods || null);
      if (!selectedPlanId && res.plans?.length > 0) setSelectedPlanId(res.plans[0].id);
    } catch {
      // ignore if offline
    }
  }, [selectedPlanId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmitTx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlanId || !txId.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/subscriptions/payments', {
        method: 'POST',
        body: JSON.stringify({ planId: selectedPlanId, method, txId: txId.trim(), note: note.trim() }),
      });
      setTxId('');
      setNote('');
      setMsg({ ok: true, text: res.message || 'Submitted for verification.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to submit payment.' });
    } finally {
      setBusy(false);
    }
  };

  const uidText = ahUid || 'N/A';
  const waDigits = (unlock?.whatsappNumber || '').replace(/[^\d]/g, '');
  const waHref = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`Hello AH TRADING, I want to unlock a subscription plan. My AH UID: ${uidText}`)}`
    : '';
  const mailHref = unlock?.supportEmail
    ? `mailto:${encodeURIComponent(unlock.supportEmail)}?subject=${encodeURIComponent(`AH TRADING Unlock Request (${uidText})`)}&body=${encodeURIComponent(`Hello AH TRADING Support,\n\nMy AH UID is ${uidText}. I would like help unlocking a plan.`)}`
    : '';

  return (
    <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719] pb-3">
        <div>
          <h2 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-2">
            <Crown className="w-4 h-4 text-[#D4AF37]" />
            <span>My Subscription &amp; Feature Access</span>
          </h2>
          <p className="text-xs text-[#A6A6A6]">
            Active entitlements, available plans, payment verification status &amp; unlock methods.
          </p>
        </div>
        <span className="px-2.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] font-mono text-[10px] font-bold text-[#F5D76E]">
          {activeSubs.length > 0 ? activeSubs[0].planName : 'FREE TIER'}
        </span>
      </div>

      {/* Active vs Locked Feature Badges */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 text-[11px]">
        {entitlements.slice(0, 12).map((ent) => (
          <div
            key={ent.featureId}
            className={`px-2.5 py-1.5 rounded border flex items-center justify-between gap-1 ${
              ent.allowed
                ? 'border-[#00D68F]/30 bg-[#00D68F]/10 text-[#00D68F]'
                : ent.mode === 'PAID'
                ? 'border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E]'
                : 'border-[#FF4D5A]/30 bg-[#FF4D5A]/10 text-[#FF8A93]'
            }`}
          >
            <span className="truncate font-medium">{ent.name}</span>
            {ent.allowed ? <CheckCircle2 className="w-3 h-3 shrink-0" /> : <Lock className="w-3 h-3 shrink-0" />}
          </div>
        ))}
      </div>

      {/* Unlock Contact Actions (Admin-toggleable) */}
      {unlock && (unlock.whatsappEnabled || unlock.emailEnabled || unlock.supportChatEnabled) && (
        <div className="flex flex-wrap gap-2">
          {unlock.whatsappEnabled && waHref && (
            <a
              href={waHref}
              target="_blank"
              rel="noopener noreferrer"
              className="h-8 px-3 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>Unlock via WhatsApp</span>
            </a>
          )}
          {unlock.emailEnabled && mailHref && (
            <a
              href={mailHref}
              className="h-8 px-3 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#38BDF8] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Unlock via Email</span>
            </a>
          )}
          {unlock.supportChatEnabled && (
            <span className="h-8 px-3 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E] text-xs font-medium inline-flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5" />
              <span>AH Support Chat Ready</span>
            </span>
          )}
        </div>
      )}

      {/* Plans + Manual Verified Payment Submission */}
      {unlock?.plansEnabled !== false && plans.length > 0 && (
        <div className="space-y-3 pt-2 border-t border-[#302719]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {plans.map((p) => {
              const selected = selectedPlanId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPlanId(p.id)}
                  className={`p-3 rounded-lg border text-left transition cursor-pointer ${
                    selected ? 'border-[#D4AF37] bg-[#1A1710]' : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37]/50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F5D76E]">{p.name}</span>
                    <span className="font-mono text-sm font-bold text-[#F5F5F5]">${p.priceUsd} / {p.duration}</span>
                  </div>
                  <div className="text-[11px] text-[#A6A6A6] mt-1">{p.benefits.join(' · ')}</div>
                </button>
              );
            })}
          </div>

          {msg && (
            <div className={`p-2.5 rounded border text-xs ${msg.ok ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]' : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'}`}>
              {msg.text}
            </div>
          )}

          <form onSubmit={handleSubmitTx} className="p-3 rounded-lg border border-[#302719] bg-[#050505] space-y-2.5">
            <div className="text-[11px] text-[#A6A6A6] flex items-start gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#D4AF37] shrink-0 mt-0.5" />
              <span>{unlock?.paymentInstructions}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                placeholder="Payment method"
                className="h-9 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5]"
              />
              <input
                type="text"
                required
                value={txId}
                onChange={(e) => setTxId(e.target.value)}
                placeholder="Transaction ID / Reference"
                className="h-9 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{busy ? 'Submitting...' : 'Submit for Verification'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {payments.length > 0 && (
        <div className="pt-2 border-t border-[#302719] space-y-1.5">
          <div className="text-[11px] font-mono text-[#A6A6A6]">Recent Payment History</div>
          {payments.slice(0, 5).map((p) => (
            <div key={p.id} className="px-3 py-2 rounded bg-[#050505] border border-[#302719] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <span className="text-[#F5F5F5]">{p.planName} · ${p.amountUsd} · Tx: {p.txId}</span>
              <span className={p.status === 'APPROVED' ? 'text-[#00D68F] font-bold' : p.status === 'PENDING' ? 'text-[#F5D76E]' : 'text-[#FF4D5A]'}>
                {p.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
