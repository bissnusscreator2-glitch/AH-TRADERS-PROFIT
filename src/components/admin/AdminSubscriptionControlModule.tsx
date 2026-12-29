import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface ManagedFeature {
  id: string;
  name: string;
  category: string;
  description: string;
  mode: 'FREE' | 'PAID' | 'LOCKED';
  securityRestricted: boolean;
}

interface SubPlan {
  id: string;
  name: string;
  priceUsd: number;
  duration: string;
  benefits: string[];
  featureIds: string[];
  active: boolean;
}

interface SubPayment {
  id: string;
  traderId: string;
  userEmail?: string;
  planName: string;
  amountUsd: number;
  method: string;
  txId: string;
  status: string;
  submittedAt: string;
}

interface UnlockCfg {
  whatsappEnabled: boolean;
  whatsappNumber: string;
  emailEnabled: boolean;
  supportEmail: string;
  supportChatEnabled: boolean;
  plansEnabled: boolean;
  paymentInstructions: string;
}

interface SubOverview {
  stats: {
    activeSubscribers: number;
    expiredSubscribers: number;
    pendingPayments: number;
    approvedPayments: number;
    rejectedPayments: number;
    totalRevenueUsd: number;
    paidFeaturesCount: number;
    lockedFeaturesCount: number;
    freeFeaturesCount: number;
  };
  features: ManagedFeature[];
  plans: SubPlan[];
  payments: SubPayment[];
  unlockMethods: UnlockCfg;
}

export default function AdminSubscriptionControlModule({ onPolicyUpdated }: { onPolicyUpdated?: () => void }) {
  const [data, setData] = useState<SubOverview | null>(null);
  const [tab, setTab] = useState<'FEATURES' | 'PLANS' | 'PAYMENTS' | 'UNLOCK'>('FEATURES');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [planName, setPlanName] = useState('');
  const [planPrice, setPlanPrice] = useState('29');
  const [planDuration, setPlanDuration] = useState('MONTHLY');
  const [planFeatures, setPlanFeatures] = useState<string[]>([]);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'REFUNDED'>('ALL');
  const [unlockDraft, setUnlockDraft] = useState<UnlockCfg | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<SubOverview>('/api/admin/subscriptions/overview');
      setData(res);
      setUnlockDraft((prev) => prev || res.unlockMethods);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to load subscriptions.' });
    }
  }, []);

  useEffect(() => {
    void load();
    const onSync = () => void load();
    window.addEventListener('ah:admin-state-updated', onSync);
    return () => window.removeEventListener('ah:admin-state-updated', onSync);
  }, [load]);

  const setFeatureMode = async (id: string, mode: 'FREE' | 'PAID' | 'LOCKED') => {
    try {
      await apiFetch(`/api/admin/subscriptions/features/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ mode }),
      });
      setNotice({ ok: true, text: `Updated "${id}" to ${mode}.` });
      await load();
      onPolicyUpdated?.();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to update feature.' });
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!planName.trim()) return;
    try {
      await apiFetch('/api/admin/subscriptions/plans', {
        method: 'POST',
        body: JSON.stringify({
          ...(editingPlanId ? { id: editingPlanId } : {}),
          name: planName.trim(),
          priceUsd: Number(planPrice) || 0,
          duration: planDuration,
          featureIds: planFeatures,
          benefits: planFeatures.map((f) => f.replace(/_/g, ' ')),
          active: true,
        }),
      });
      setEditingPlanId(null);
      setPlanName('');
      setPlanPrice('29');
      setPlanFeatures([]);
      setNotice({ ok: true, text: editingPlanId ? 'Subscription plan updated.' : 'Subscription plan saved.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to create plan.' });
    }
  };

  const startEditPlan = (p: SubPlan) => {
    setEditingPlanId(p.id);
    setPlanName(p.name);
    setPlanPrice(String(p.priceUsd));
    setPlanDuration(p.duration);
    setPlanFeatures([...p.featureIds]);
  };

  const handleTogglePlanActive = async (p: SubPlan) => {
    try {
      await apiFetch('/api/admin/subscriptions/plans', {
        method: 'POST',
        body: JSON.stringify({ ...p, active: !p.active }),
      });
      setNotice({ ok: true, text: `Plan "${p.name}" ${!p.active ? 'activated' : 'disabled'}.` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to toggle plan.' });
    }
  };

  const handleReviewPayment = async (id: string, action: 'APPROVE' | 'REJECT' | 'REFUND') => {
    try {
      await apiFetch(`/api/admin/subscriptions/payments/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setNotice({ ok: true, text: `Payment ${action.toLowerCase()}d.` });
      await load();
      onPolicyUpdated?.();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Review failed.' });
    }
  };

  const handleSaveUnlock = async () => {
    if (!unlockDraft) return;
    try {
      await apiFetch('/api/admin/subscriptions/unlock-methods', {
        method: 'PATCH',
        body: JSON.stringify(unlockDraft),
      });
      setNotice({ ok: true, text: 'Unlock contact & payment instructions saved.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Save failed.' });
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E] flex items-center gap-2">
            <Crown className="w-5 h-5 text-[#D4AF37]" />
            <span>Subscriptions, Plans &amp; Dynamic Feature Access</span>
          </h2>
          <p className="text-xs text-[#A6A6A6]">
            5-tier server-side priority: Security → Admin Lock → Explicit Grant → Active Plan → Global FREE/PAID/LOCKED.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="h-8 px-3 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">ACTIVE SUBSCRIBERS</div>
            <div className="text-lg font-bold text-[#00D68F]">{data.stats.activeSubscribers}</div>
          </div>
          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">PENDING PAYMENTS</div>
            <div className="text-lg font-bold text-[#F5D76E]">{data.stats.pendingPayments}</div>
          </div>
          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">VERIFIED REVENUE</div>
            <div className="text-lg font-bold text-[#F5F5F5]">${data.stats.totalRevenueUsd.toFixed(2)}</div>
          </div>
          <div className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">FEATURES (F / P / L)</div>
            <div className="text-lg font-bold text-[#D4AF37]">
              {data.stats.freeFeaturesCount} / {data.stats.paidFeaturesCount} / {data.stats.lockedFeaturesCount}
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div className={`p-3 rounded border text-xs font-mono ${notice.ok ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]' : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'}`}>
          {notice.text}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(['FEATURES', 'PLANS', 'PAYMENTS', 'UNLOCK'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`h-8 px-3 rounded text-xs font-mono border cursor-pointer ${
              tab === t ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold' : 'bg-[#0D0D0D] border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {data && tab === 'FEATURES' && (
        <div className="space-y-3">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter features by name or category..."
            className="w-full sm:w-80 h-9 px-3 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5]"
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {data.features
              .filter((f) => {
                const q = searchQuery.trim().toLowerCase();
                return !q || f.name.toLowerCase().includes(q) || f.category.toLowerCase().includes(q) || f.id.toLowerCase().includes(q);
              })
              .map((f) => (
            <div key={f.id} className="p-3 rounded-lg bg-[#0D0D0D] border border-[#302719] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-bold text-[#F5F5F5] flex items-center gap-1.5">
                  <span>{f.name}</span>
                  <span className="text-[10px] font-mono text-[#A6A6A6]">({f.category})</span>
                </div>
                <div className="text-[11px] text-[#A6A6A6] truncate">{f.description}</div>
              </div>
              <div className="flex items-center gap-1">
                {(['FREE', 'PAID', 'LOCKED'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void setFeatureMode(f.id, m)}
                    className={`h-7 px-2 rounded text-[10px] font-mono font-bold border cursor-pointer ${
                      f.mode === m
                        ? m === 'FREE'
                          ? 'bg-[#00D68F]/20 border-[#00D68F] text-[#00D68F]'
                          : m === 'PAID'
                          ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F5D76E]'
                          : 'bg-[#FF4D5A]/20 border-[#FF4D5A] text-[#FF4D5A]'
                        : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
              ))}
          </div>
        </div>
      )}

      {data && tab === 'PLANS' && (
        <div className="space-y-4">
          <form onSubmit={handleCreatePlan} className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-mono font-bold text-[#F5D76E] flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5" />
                <span>{editingPlanId ? 'Edit Subscription Plan' : 'Create Custom Subscription Plan'}</span>
              </div>
              {editingPlanId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingPlanId(null);
                    setPlanName('');
                    setPlanPrice('29');
                    setPlanFeatures([]);
                  }}
                  className="text-[11px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <input value={planName} onChange={(e) => setPlanName(e.target.value)} placeholder="Plan Name (e.g. VIP Pro)" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" required />
              <input type="number" min="0" value={planPrice} onChange={(e) => setPlanPrice(e.target.value)} placeholder="Price USD" className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]" />
              <select value={planDuration} onChange={(e) => setPlanDuration(e.target.value)} className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]">
                {['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'LIFETIME'].map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {data.features.map((f) => {
                const picked = planFeatures.includes(f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setPlanFeatures((prev) => (picked ? prev.filter((x) => x !== f.id) : [...prev, f.id]))}
                    className={`px-2 py-1 rounded text-[10px] font-mono border cursor-pointer ${
                      picked ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold' : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                    }`}
                  >
                    {f.name}
                  </button>
                );
              })}
            </div>
            <button type="submit" className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer">
              {editingPlanId ? 'Update Plan' : 'Save Plan'}
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {data.plans.map((p) => (
              <div key={p.id} className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719] flex items-start justify-between gap-2 text-xs">
                <div>
                  <div className="font-bold text-[#F5D76E]">
                    {p.name} — ${p.priceUsd} / {p.duration}{' '}
                    <span className={`text-[10px] font-mono ${p.active ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                      ({p.active ? 'ACTIVE' : 'DISABLED'})
                    </span>
                  </div>
                  <div className="text-[11px] text-[#A6A6A6] mt-1">Features: {p.featureIds.join(', ') || 'None'}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEditPlan(p)}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTogglePlanActive(p)}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[10px] font-mono text-[#A6A6A6] cursor-pointer"
                  >
                    {p.active ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/admin/subscriptions/plans/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
                      await load();
                    }}
                    className="p-1.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data && tab === 'PAYMENTS' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search user ID, TxID, plan..."
              className="w-full sm:w-64 h-9 px-3 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5]"
            />
            <select
              value={paymentStatusFilter}
              onChange={(e) => setPaymentStatusFilter(e.target.value as typeof paymentStatusFilter)}
              className="h-9 px-3 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5D76E]"
            >
              {(['ALL', 'PENDING', 'APPROVED', 'REJECTED', 'REFUNDED'] as const).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          {data.payments.filter((p) => {
            if (paymentStatusFilter !== 'ALL' && p.status !== paymentStatusFilter) return false;
            const q = searchQuery.trim().toLowerCase();
            return !q || p.traderId.toLowerCase().includes(q) || p.txId.toLowerCase().includes(q) || p.planName.toLowerCase().includes(q);
          }).length === 0 ? (
            <div className="p-6 text-center text-xs text-[#A6A6A6] bg-[#0D0D0D] border border-[#302719] rounded-lg">
              No matching payment submissions found.
            </div>
          ) : (
            data.payments
              .filter((p) => {
                if (paymentStatusFilter !== 'ALL' && p.status !== paymentStatusFilter) return false;
                const q = searchQuery.trim().toLowerCase();
                return !q || p.traderId.toLowerCase().includes(q) || p.txId.toLowerCase().includes(q) || p.planName.toLowerCase().includes(q);
              })
              .map((p) => (
              <div key={p.id} className="p-3.5 rounded-lg bg-[#0D0D0D] border border-[#302719] flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
                <div>
                  <div className="text-[#F5F5F5] font-bold">{p.planName} · ${p.amountUsd} · {p.status}</div>
                  <div className="text-[11px] text-[#A6A6A6]">User: {p.traderId} · TxID: {p.txId} · {p.method}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  {p.status === 'PENDING' && (
                    <>
                      <button type="button" onClick={() => void handleReviewPayment(p.id, 'APPROVE')} className="h-8 px-3 rounded bg-[#00D68F]/20 border border-[#00D68F] text-[#00D68F] font-bold inline-flex items-center gap-1 cursor-pointer">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                      </button>
                      <button type="button" onClick={() => void handleReviewPayment(p.id, 'REJECT')} className="h-8 px-3 rounded bg-[#FF4D5A]/15 border border-[#FF4D5A] text-[#FF4D5A] font-bold inline-flex items-center gap-1 cursor-pointer">
                        <XCircle className="w-3.5 h-3.5" /> Reject
                      </button>
                    </>
                  )}
                  {p.status === 'APPROVED' && (
                    <button type="button" onClick={() => void handleReviewPayment(p.id, 'REFUND')} className="h-8 px-3 rounded bg-[#F59E0B]/15 border border-[#F59E0B] text-[#F59E0B] font-bold cursor-pointer">
                      Mark Refunded
                    </button>
                  )}
                </div>
              </div>
              ))
          )}
        </div>
      )}

      {unlockDraft && tab === 'UNLOCK' && (
        <div className="p-4 rounded-lg bg-[#0D0D0D] border border-[#302719] space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span>Enable WhatsApp Unlock Button</span>
              <input type="checkbox" checked={unlockDraft.whatsappEnabled} onChange={(e) => setUnlockDraft({ ...unlockDraft, whatsappEnabled: e.target.checked })} className="accent-[#D4AF37]" />
            </label>
            <input value={unlockDraft.whatsappNumber} onChange={(e) => setUnlockDraft({ ...unlockDraft, whatsappNumber: e.target.value })} placeholder="WhatsApp Number (e.g. +923001234567)" className="h-10 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span>Enable Email Unlock Button</span>
              <input type="checkbox" checked={unlockDraft.emailEnabled} onChange={(e) => setUnlockDraft({ ...unlockDraft, emailEnabled: e.target.checked })} className="accent-[#D4AF37]" />
            </label>
            <input value={unlockDraft.supportEmail} onChange={(e) => setUnlockDraft({ ...unlockDraft, supportEmail: e.target.value })} placeholder="Support Email" className="h-10 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span>Enable Support Chat Unlock Option</span>
              <input type="checkbox" checked={unlockDraft.supportChatEnabled} onChange={(e) => setUnlockDraft({ ...unlockDraft, supportChatEnabled: e.target.checked })} className="accent-[#D4AF37]" />
            </label>
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span>Enable Subscription Plans &amp; Payment Form</span>
              <input type="checkbox" checked={unlockDraft.plansEnabled} onChange={(e) => setUnlockDraft({ ...unlockDraft, plansEnabled: e.target.checked })} className="accent-[#D4AF37]" />
            </label>
          </div>
          <textarea rows={2} value={unlockDraft.paymentInstructions} onChange={(e) => setUnlockDraft({ ...unlockDraft, paymentInstructions: e.target.value })} placeholder="Payment transfer instructions..." className="w-full p-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]" />
          <button type="button" onClick={() => void handleSaveUnlock()} className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-1.5 cursor-pointer">
            <Save className="w-3.5 h-3.5" /> Save Unlock Methods
          </button>
        </div>
      )}
    </div>
  );
}
