import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Bot, Calendar, Download, FileSpreadsheet, Image as ImageIcon, Plus, RefreshCw, ShieldAlert, Trash2, TrendingUp, Upload } from 'lucide-react';
import type {
  AuditLogEntry,
  JournalEntry,
  MarketInstrument,
  PriceAlert,
  Timeframe,
  TradeSignal,
} from '../types/trading';
import { apiFetch, getSessionToken } from '../lib/api';
import { loadAppThemeMode } from '../lib/appTheme';
import { syncAlertToFirestore, syncJournalToFirestore } from '../lib/firestoreSync';
import { ALL_TIMEFRAMES } from '../lib/timezones';
import AssetLogo from './AssetLogo';

type AnalyticsPeriod = 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | '3M' | 'CUSTOM';

interface TradingJournalViewProps {
  instruments: MarketInstrument[];
  availableTimeframes?: Timeframe[];
  entries: JournalEntry[];
  alerts: PriceAlert[];
  signals?: TradeSignal[];
  onEntriesChange: (entries: JournalEntry[]) => void;
  onAlertsChange: (alerts: PriceAlert[]) => void;
}

export default function TradingJournalView({
  instruments,
  availableTimeframes,
  entries,
  alerts,
  signals = [],
  onEntriesChange,
  onAlertsChange,
}: TradingJournalViewProps) {
  const tfList = availableTimeframes && availableTimeframes.length > 0 ? availableTimeframes : ALL_TIMEFRAMES;
  const [tab, setTab] = useState<'journal' | 'signals' | 'alerts' | 'audit'>('journal');

  // Journal form
  const [symbol, setSymbol] = useState('XAUUSD');
  const [direction, setDirection] = useState<'LONG' | 'SHORT'>('LONG');
  const [entryPrice, setEntryPrice] = useState('');
  const [exitPrice, setExitPrice] = useState('');
  const [lotSize, setLotSize] = useState('0.10');
  const [pnl, setPnl] = useState('');
  const [rMultiple, setRMultiple] = useState('');
  const [outcome, setOutcome] = useState<'WIN' | 'LOSS' | 'BREAKEVEN' | 'OPEN'>('WIN');
  const [timeframe, setTimeframe] = useState<Timeframe>('1H');
  const [setupTag, setSetupTag] = useState('');
  const [partialTp1Hit, setPartialTp1Hit] = useState(false);
  const [partialTp2Hit, setPartialTp2Hit] = useState(false);
  const [partialSlPct, setPartialSlPct] = useState('');
  const [notes, setNotes] = useState('');
  const [savingJournal, setSavingJournal] = useState(false);

  // Alert form
  const [alertSymbol, setAlertSymbol] = useState('XAUUSD');
  const [alertCondition, setAlertCondition] = useState<'ABOVE' | 'BELOW' | 'TOUCH'>('ABOVE');
  const [targetPrice, setTargetPrice] = useState('');
  const [alertNote, setAlertNote] = useState('');
  const [savingAlert, setSavingAlert] = useState(false);

  // Audit logs, filters & backup
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [syncingAi, setSyncingAi] = useState(false);
  const [journalFilter, setJournalFilter] = useState<'ALL' | 'AI_AUTO' | 'MANUAL' | 'OPEN' | 'TP_DONE' | 'SL_HIT'>('ALL');
  const [periodFilter, setPeriodFilter] = useState<AnalyticsPeriod>('ALL');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const loadAuditLogs = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const res = await apiFetch<{ logs: AuditLogEntry[] }>('/api/audit-logs');
      setAuditLogs(res.logs || []);
    } catch {
      // Ignore fetch errors silently
    } finally {
      setLoadingAudit(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'audit') {
      void loadAuditLogs();
    }
  }, [tab, loadAuditLogs]);

  const stats = useMemo(() => {
    const realizedEntries = entries.filter(
      (e) => e.outcome !== 'OPEN' || Boolean(e.partialTp1Hit || e.partialTp2Hit)
    );
    const closed = entries.filter((e) => e.outcome !== 'OPEN');
    const openEntries = entries.filter((e) => e.outcome === 'OPEN');
    const wins = closed.filter((e) => e.outcome === 'WIN');
    const tpDoneEntries = entries.filter(
      (e) => e.outcome === 'WIN' || Boolean(e.partialTp1Hit || e.partialTp2Hit)
    );
    const losses = closed.filter((e) => e.outcome === 'LOSS');
    const breakevens = closed.filter((e) => e.outcome === 'BREAKEVEN');
    const grossProfit = realizedEntries.filter((e) => e.pnl > 0).reduce((s, e) => s + e.pnl, 0);
    const grossLoss = Math.abs(realizedEntries.filter((e) => e.pnl < 0).reduce((s, e) => s + e.pnl, 0));
    const netPnl = realizedEntries.reduce((s, e) => s + e.pnl, 0);
    const winRate = closed.length > 0 ? (wins.length / closed.length) * 100 : tpDoneEntries.length > 0 ? 100 : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? grossProfit : 0;

    const now = new Date();
    const todayIso = now.toISOString().slice(0, 10);
    const weekAgoMs = now.getTime() - 7 * 86400_000;
    const monthPrefix = todayIso.slice(0, 7);
    const threeMonthsAgoMs = now.getTime() - 90 * 86400_000;

    let todayPnl = 0;
    let weeklyPnl = 0;
    let monthlyPnl = 0;
    let threeMonthPnl = 0;
    let todayTradesCount = 0;
    let todaySlCount = 0;
    let todayTpCount = 0;
    let bestTrade = realizedEntries.length > 0 ? realizedEntries[0].pnl : 0;
    let worstTrade = realizedEntries.length > 0 ? realizedEntries[0].pnl : 0;
    let rSum = 0;
    let rCount = 0;

    for (const j of entries) {
      const dateStr = j.tradeDate || j.createdAt.slice(0, 10);
      if (dateStr === todayIso) {
        todayTradesCount++;
        if (j.outcome === 'LOSS') todaySlCount++;
        if (j.outcome === 'WIN' || Boolean(j.partialTp1Hit || j.partialTp2Hit)) todayTpCount++;
      }
    }

    for (const j of realizedEntries) {
      const dateStr = j.tradeDate || j.createdAt.slice(0, 10);
      if (dateStr === todayIso) todayPnl += j.pnl;
      const tMs = Date.parse(j.createdAt || j.tradeDate);
      const fallbackMs = Number.isFinite(tMs) ? tMs : Date.parse(j.tradeDate);
      if (Number.isFinite(fallbackMs) && fallbackMs >= weekAgoMs) weeklyPnl += j.pnl;
      if (dateStr.startsWith(monthPrefix)) monthlyPnl += j.pnl;
      if (Number.isFinite(fallbackMs) && fallbackMs >= threeMonthsAgoMs) threeMonthPnl += j.pnl;
      if (j.pnl > bestTrade) bestTrade = j.pnl;
      if (j.pnl < worstTrade) worstTrade = j.pnl;
      if (Number.isFinite(j.rMultiple) && j.rMultiple !== 0) {
        rSum += j.rMultiple;
        rCount++;
      }
    }

    const chronological = [...realizedEntries].sort((a, b) =>
      (a.tradeDate || a.createdAt).localeCompare(b.tradeDate || b.createdAt)
    );
    let equity = 0;
    let peak = 0;
    let maxDrawdown = 0;
    let maxDrawdownPct = 0;
    let curW = 0;
    let maxW = 0;
    let curL = 0;
    let maxL = 0;

    for (const t of chronological) {
      equity += t.pnl;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDrawdown) {
        maxDrawdown = dd;
        maxDrawdownPct = peak > 0 ? (dd / peak) * 100 : 0;
      }
      if (t.outcome === 'WIN') {
        curW++;
        curL = 0;
        if (curW > maxW) maxW = curW;
      } else if (t.outcome === 'LOSS') {
        curL++;
        curW = 0;
        if (curL > maxL) maxL = curL;
      } else {
        curW = 0;
        curL = 0;
      }
    }

    const aiAutoCount = entries.filter((e) => Boolean(e.signalId || e.sourceTradeCode)).length;

    return {
      totalClosed: closed.length,
      openCount: openEntries.length,
      tpCount: tpDoneEntries.length,
      slCount: losses.length,
      beCount: breakevens.length,
      aiAutoCount,
      todayTradesCount,
      todaySlCount,
      todayTpCount,
      winRate,
      profitFactor,
      netPnl,
      todayPnl,
      weeklyPnl,
      monthlyPnl,
      threeMonthPnl,
      avgRR: rCount > 0 ? rSum / rCount : 0,
      bestTrade,
      worstTrade,
      maxWinStreak: maxW,
      maxLossStreak: maxL,
      maxDrawdown,
      maxDrawdownPct,
    };
  }, [entries]);

  const periodFilteredEntries = useMemo(() => {
    const now = new Date();
    const todayIso = now.toISOString().slice(0, 10);
    const weekAgoMs = now.getTime() - 7 * 86400_000;
    const monthPrefix = todayIso.slice(0, 7);
    const threeMonthsAgoMs = now.getTime() - 90 * 86400_000;

    return entries.filter((entry) => {
      const dateStr = (entry.tradeDate || entry.createdAt || '').slice(0, 10);
      const tMs = Date.parse(entry.createdAt || entry.tradeDate || '');
      const fallbackMs = Number.isFinite(tMs) ? tMs : Date.parse(dateStr);

      switch (periodFilter) {
        case 'TODAY':
          return dateStr === todayIso;
        case 'WEEK':
          return Number.isFinite(fallbackMs) && fallbackMs >= weekAgoMs;
        case 'MONTH':
          return dateStr.startsWith(monthPrefix);
        case '3M':
          return Number.isFinite(fallbackMs) && fallbackMs >= threeMonthsAgoMs;
        case 'CUSTOM':
          if (customStartDate && dateStr < customStartDate) return false;
          if (customEndDate && dateStr > customEndDate) return false;
          return true;
        default:
          return true;
      }
    });
  }, [entries, periodFilter, customStartDate, customEndDate]);

  const periodStats = useMemo(() => {
    const realized = periodFilteredEntries.filter(
      (e) => e.outcome !== 'OPEN' || Boolean(e.partialTp1Hit || e.partialTp2Hit)
    );
    const closed = periodFilteredEntries.filter((e) => e.outcome !== 'OPEN');
    const wins = closed.filter((e) => e.outcome === 'WIN');
    const losses = closed.filter((e) => e.outcome === 'LOSS');
    const tpDone = periodFilteredEntries.filter(
      (e) => e.outcome === 'WIN' || Boolean(e.partialTp1Hit || e.partialTp2Hit)
    );
    const grossProfit = realized.filter((e) => e.pnl > 0).reduce((s, e) => s + e.pnl, 0);
    const grossLoss = Math.abs(realized.filter((e) => e.pnl < 0).reduce((s, e) => s + e.pnl, 0));
    const netPnl = realized.reduce((s, e) => s + e.pnl, 0);
    const winRate = closed.length > 0 ? (wins.length / closed.length) * 100 : tpDone.length > 0 ? 100 : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? grossProfit : 0;

    const chronological = [...realized].sort((a, b) =>
      (a.tradeDate || a.createdAt).localeCompare(b.tradeDate || b.createdAt)
    );
    let running = 0;
    let peak = 0;
    let maxDrawdown = 0;
    let rSum = 0;
    let rCount = 0;
    const curvePoints: Array<{ label: string; value: number; tradePnl: number; symbol: string }> = [];

    for (const t of chronological) {
      running += t.pnl;
      if (running > peak) peak = running;
      const dd = peak - running;
      if (dd > maxDrawdown) maxDrawdown = dd;
      if (Number.isFinite(t.rMultiple) && t.rMultiple !== 0) {
        rSum += t.rMultiple;
        rCount++;
      }
      curvePoints.push({
        label: (t.tradeDate || t.createdAt || '').slice(0, 10),
        value: running,
        tradePnl: t.pnl,
        symbol: t.symbol,
      });
    }

    return {
      totalTrades: periodFilteredEntries.length,
      closedCount: closed.length,
      winsCount: wins.length,
      lossesCount: losses.length,
      tpCount: tpDone.length,
      netPnl,
      winRate,
      profitFactor,
      maxDrawdown,
      avgRR: rCount > 0 ? rSum / rCount : 0,
      curvePoints,
    };
  }, [periodFilteredEntries]);

  const periodLabel = useMemo(() => {
    switch (periodFilter) {
      case 'TODAY':
        return 'Today';
      case 'WEEK':
        return 'This Week (7D)';
      case 'MONTH':
        return 'This Month';
      case '3M':
        return 'Last 3 Months (90D)';
      case 'CUSTOM':
        return `${customStartDate || 'Start'} to ${customEndDate || 'Today'}`;
      default:
        return 'All Time';
    }
  }, [periodFilter, customStartDate, customEndDate]);

  const filteredEntries = useMemo(() => {
    switch (journalFilter) {
      case 'AI_AUTO':
        return periodFilteredEntries.filter((e) => Boolean(e.signalId || e.sourceTradeCode));
      case 'MANUAL':
        return periodFilteredEntries.filter((e) => !e.signalId && !e.sourceTradeCode);
      case 'OPEN':
        return periodFilteredEntries.filter((e) => e.outcome === 'OPEN');
      case 'TP_DONE':
        return periodFilteredEntries.filter((e) => e.outcome === 'WIN' || Boolean(e.partialTp1Hit || e.partialTp2Hit));
      case 'SL_HIT':
        return periodFilteredEntries.filter((e) => e.outcome === 'LOSS');
      default:
        return periodFilteredEntries;
    }
  }, [periodFilteredEntries, journalFilter]);

  const handleAddJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingJournal(true);
    try {
      const res = await apiFetch<{ entry: JournalEntry }>('/api/journal', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          direction,
          entryPrice: Number(entryPrice || 0),
          exitPrice: Number(exitPrice || 0),
          lotSize: Number(lotSize || 0.01),
          pnl: Number(pnl || 0),
          rMultiple: Number(rMultiple || 0),
          outcome,
          timeframe,
          setupTag,
          partialTp1Hit,
          partialTp2Hit,
          partialSlPct: partialSlPct !== '' ? Number(partialSlPct) : undefined,
          notes,
          tradeDate: new Date().toISOString().slice(0, 10),
        }),
      });
      await syncJournalToFirestore(res.entry).catch(() => undefined);
      onEntriesChange([res.entry, ...entries]);
      setEntryPrice('');
      setExitPrice('');
      setPnl('');
      setRMultiple('');
      setSetupTag('');
      setPartialTp1Hit(false);
      setPartialTp2Hit(false);
      setPartialSlPct('');
      setNotes('');
    } finally {
      setSavingJournal(false);
    }
  };

  const handleAddAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetPrice) return;
    setSavingAlert(true);
    try {
      const res = await apiFetch<{ alert: PriceAlert }>('/api/alerts', {
        method: 'POST',
        body: JSON.stringify({
          symbol: alertSymbol,
          condition: alertCondition,
          targetPrice: Number(targetPrice),
          note: alertNote,
        }),
      });
      await syncAlertToFirestore(res.alert).catch(() => undefined);
      onAlertsChange([res.alert, ...alerts]);
      setTargetPrice('');
      setAlertNote('');
    } finally {
      setSavingAlert(false);
    }
  };

  const handleDeleteAlert = async (id: string) => {
    await apiFetch(`/api/alerts/${id}`, { method: 'DELETE' });
    onAlertsChange(alerts.filter((a) => a.id !== id));
  };

  const handleExportCsv = async () => {
    setActionMsg('');
    try {
      const token = getSessionToken();
      const resp = await fetch('/api/journal/export.csv', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error(`Export failed (${resp.status})`);
      const csvText = await resp.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ah-trading-journal-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setActionMsg('Journal CSV exported successfully.');
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      setActionMsg(
        !rawMsg || /failed to fetch/i.test(rawMsg)
          ? 'Unable to export CSV right now. Please check your connection and retry.'
          : rawMsg
      );
    }
  };

  const handleExportBackup = async () => {
    setActionMsg('');
    try {
      const data = await apiFetch<Record<string, unknown>>('/api/backup');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ah-trading-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setActionMsg('Full JSON backup exported successfully.');
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to export JSON backup.');
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setActionMsg('');
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const res = await apiFetch<{ ok: boolean; importedCount: number }>('/api/backup/import', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      const fresh = await apiFetch<{ entries: JournalEntry[] }>('/api/journal');
      onEntriesChange(fresh.entries || []);
      setActionMsg(`Backup restored: ${res.importedCount} journal trade(s) imported.`);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Invalid backup JSON file.');
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const handleSyncAiJournal = async () => {
    setSyncingAi(true);
    setActionMsg('');
    try {
      const res = await apiFetch<{ entries: JournalEntry[] }>('/api/journal/sync-ai', {
        method: 'POST',
      });
      const synced = res.entries || [];
      onEntriesChange(synced);
      for (const entry of synced.slice(0, 20)) {
        if (entry.signalId) {
          void syncJournalToFirestore(entry).catch(() => undefined);
        }
      }
      setActionMsg(`AI Auto-Journal synchronized (${synced.length} total trade entries).`);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to sync AI journal.');
    } finally {
      setSyncingAi(false);
    }
  };

  const handleExportGoldenPnlCard = () => {
    setActionMsg('');
    try {
      const mode = loadAppThemeMode();
      const isLight = mode === 'light';
      const width = 1080;
      const height = 640;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable.');

      // Background matching active Dark / Light Gold theme
      const bgGrad = ctx.createLinearGradient(0, 0, width, height);
      if (isLight) {
        bgGrad.addColorStop(0, '#FFFDF8');
        bgGrad.addColorStop(0.5, '#F9F3E3');
        bgGrad.addColorStop(1, '#F1E5C5');
      } else {
        bgGrad.addColorStop(0, '#070604');
        bgGrad.addColorStop(0.5, '#120E07');
        bgGrad.addColorStop(1, '#080705');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Gold border frame
      ctx.strokeStyle = isLight ? '#C59B27' : '#D4AF37';
      ctx.lineWidth = 4;
      ctx.strokeRect(24, 24, width - 48, height - 48);
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.45;
      ctx.strokeRect(36, 36, width - 72, height - 72);
      ctx.globalAlpha = 1;

      const textMain = isLight ? '#1A160D' : '#F5F5F5';
      const textMuted = isLight ? '#5A4F3A' : '#A6A6A6';
      const goldAccent = isLight ? '#8F6B00' : '#F5D76E';
      const pnlColor = periodStats.netPnl >= 0 ? (isLight ? '#059669' : '#00D68F') : (isLight ? '#DC2626' : '#FF4D5A');

      // Header
      ctx.fillStyle = goldAccent;
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText('AH TRADING · LIVE ANALYTICS', 64, 96);

      ctx.fillStyle = textMuted;
      ctx.font = '18px monospace';
      ctx.fillText(`PERIOD: ${periodLabel.toUpperCase()}  |  GENERATED ${new Date().toISOString().slice(0, 10)}`, 64, 130);

      // Net P&L Hero
      ctx.fillStyle = textMuted;
      ctx.font = '18px sans-serif';
      ctx.fillText('REALIZED NET P&L', 64, 200);

      ctx.fillStyle = pnlColor;
      ctx.font = 'bold 74px monospace';
      const pnlSign = periodStats.netPnl >= 0 ? '+' : '';
      ctx.fillText(`${pnlSign}$${periodStats.netPnl.toFixed(2)}`, 64, 276);

      // Divider
      ctx.strokeStyle = isLight ? '#DFC994' : '#302719';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(64, 318);
      ctx.lineTo(width - 64, 318);
      ctx.stroke();

      // KPI row (strictly real computed metrics)
      const kpis: Array<[string, string]> = [
        ['WIN RATE', `${periodStats.winRate.toFixed(1)}%`],
        ['TRADES', `${periodStats.closedCount} Closed / ${periodStats.totalTrades} Total`],
        ['PROFIT FACTOR', `${periodStats.profitFactor.toFixed(2)}`],
        ['MAX DRAWDOWN', `-$${periodStats.maxDrawdown.toFixed(2)}`],
      ];
      kpis.forEach(([label, val], idx) => {
        const colX = 64 + idx * 240;
        ctx.fillStyle = textMuted;
        ctx.font = '14px sans-serif';
        ctx.fillText(label, colX, 368);
        ctx.fillStyle = textMain;
        ctx.font = 'bold 26px monospace';
        ctx.fillText(val, colX, 406);
      });

      // Real SVG-equivalent Equity Curve on Canvas
      const chartX = 64;
      const chartY = 445;
      const chartW = width - 128;
      const chartH = 120;
      ctx.fillStyle = isLight ? 'rgba(197,155,39,0.08)' : 'rgba(212,175,55,0.06)';
      ctx.fillRect(chartX, chartY, chartW, chartH);

      if (periodStats.curvePoints.length > 0) {
        const vals = [0, ...periodStats.curvePoints.map((p) => p.value)];
        const minV = Math.min(...vals);
        const maxV = Math.max(...vals);
        const span = maxV - minV || 1;
        ctx.strokeStyle = pnlColor;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        vals.forEach((v, idx) => {
          const px = chartX + (idx / Math.max(vals.length - 1, 1)) * chartW;
          const py = chartY + chartH - 12 - ((v - minV) / span) * (chartH - 24);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      } else {
        ctx.fillStyle = textMuted;
        ctx.font = '16px monospace';
        ctx.fillText('No realized trades in selected period.', chartX + 20, chartY + 66);
      }

      ctx.fillStyle = goldAccent;
      ctx.font = '14px monospace';
      ctx.fillText('VERIFIED FROM ACTUAL RECORDED TRADES · NO SIMULATED VALUES', 64, 594);

      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `ah-trading-live-analytics-${periodFilter.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setActionMsg(`Golden P&L Card PNG (${periodLabel}) exported in ${isLight ? 'Light' : 'Dark'} Gold theme.`);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Unable to generate Golden P&L Card PNG.');
    }
  };

  const equitySvg = useMemo(() => {
    const pts = periodStats.curvePoints;
    if (pts.length === 0) return null;
    const width = 820;
    const height = 210;
    const padX = 56;
    const padY = 22;
    const plotW = width - padX * 2;
    const plotH = height - padY * 2;
    const series = [{ label: 'Start', value: 0, tradePnl: 0, symbol: '' }, ...pts];
    const values = series.map((s) => s.value);
    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const span = maxV - minV || 1;
    const toX = (idx: number) => padX + (idx / Math.max(series.length - 1, 1)) * plotW;
    const toY = (v: number) => padY + plotH - ((v - minV) / span) * plotH;

    const linePath = series.map((s, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(s.value).toFixed(1)}`).join(' ');
    const zeroY = toY(0);
    const areaPath = `${linePath} L ${toX(series.length - 1).toFixed(1)} ${zeroY.toFixed(1)} L ${toX(0).toFixed(1)} ${zeroY.toFixed(1)} Z`;

    return { width, height, padX, padY, plotW, plotH, minV, maxV, zeroY, linePath, areaPath, series, toX, toY };
  }, [periodStats.curvePoints]);

  return (
    <div className="space-y-5">
      {/* Header + Export / Backup Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#F5D76E]">
            LIVE ANALYTICS
          </h1>
          <p className="mt-1 text-xs text-[#A6A6A6]">
            Real-time performance metrics, cumulative P&amp;L curve, trade journal &amp; audit ledger computed strictly from actual recorded trades.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportGoldenPnlCard}
            className="h-8 px-3 rounded border border-[#D4AF37] bg-[#D4AF37] hover:bg-[#F5D76E] text-xs font-mono font-semibold text-[#050505] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Share P&amp;L Card</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAiJournal}
            disabled={syncingAi}
            className="h-8 px-3 rounded border border-[#00D68F]/50 bg-[#0B1C16] hover:border-[#00D68F] text-xs font-mono text-[#00D68F] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Bot className={`w-3.5 h-3.5 ${syncingAi ? 'animate-pulse' : ''}`} />
            <span>{syncingAi ? 'Syncing AI...' : 'Sync AI Journal'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs font-mono text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#00D68F]" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExportBackup}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs font-mono text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Backup JSON</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportBackup}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs font-mono text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-[#F5D76E]" />
            <span>Restore JSON</span>
          </button>
        </div>
      </div>

      {/* Period Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border border-[#302719] bg-[#0D0D0D]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-[#D4AF37] mr-1" />
          {(
            [
              ['ALL', 'All Time'],
              ['TODAY', 'Today'],
              ['WEEK', 'This Week'],
              ['MONTH', 'This Month'],
              ['3M', '3 Months'],
              ['CUSTOM', 'Custom Range'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPeriodFilter(id)}
              className={`h-7 px-2.5 rounded text-xs font-mono cursor-pointer transition-colors ${
                periodFilter === id
                  ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                  : 'border border-[#302719] bg-[#111111] text-[#A6A6A6] hover:text-[#F5D76E]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {periodFilter === 'CUSTOM' && (
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#A6A6A6]">
            <label className="inline-flex items-center gap-1.5">
              <span>From</span>
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>To</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              />
            </label>
          </div>
        )}
      </div>

      {/* Real Computed SVG Cumulative P&L Line Curve */}
      <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#D4AF37]" />
            <h2 className="font-display text-sm font-semibold text-[#F5D76E]">
              Cumulative P&amp;L Curve · {periodLabel}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
            <span className={periodStats.netPnl >= 0 ? 'text-[#00D68F] font-semibold' : 'text-[#FF4D5A] font-semibold'}>
              Net: {periodStats.netPnl >= 0 ? '+' : ''}${periodStats.netPnl.toFixed(2)}
            </span>
            <span className="text-[#A6A6A6]">
              Win Rate: <strong className="text-[#F5D76E]">{periodStats.winRate.toFixed(1)}%</strong>
            </span>
            <span className="text-[#A6A6A6]">
              PF: <strong className="text-[#F5F5F5]">{periodStats.profitFactor.toFixed(2)}</strong>
            </span>
            <span className="text-[#A6A6A6]">
              Max DD: <strong className="text-[#FF4D5A]">-${periodStats.maxDrawdown.toFixed(2)}</strong>
            </span>
            <span className="text-[#A6A6A6]">
              Trades: <strong className="text-[#F5F5F5]">{periodStats.totalTrades}</strong>
            </span>
          </div>
        </div>

        {!equitySvg ? (
          <div className="h-[140px] flex items-center justify-center rounded border border-dashed border-[#302719] text-xs font-mono text-[#A6A6A6]">
            No realized trades recorded in {periodLabel}. Curve displays real executed trades only.
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${equitySvg.width} ${equitySvg.height}`}
              className="w-full h-[180px] sm:h-[210px] min-w-[320px]"
              role="img"
              aria-label={`Cumulative P&L curve for ${periodLabel}`}
            >
              <defs>
                <linearGradient id="ahEquityGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={periodStats.netPnl >= 0 ? '#00D68F' : '#FF4D5A'} stopOpacity="0.28" />
                  <stop offset="100%" stopColor={periodStats.netPnl >= 0 ? '#00D68F' : '#FF4D5A'} stopOpacity="0.02" />
                </linearGradient>
              </defs>
              {/* Zero Baseline */}
              <line
                x1={equitySvg.padX}
                y1={equitySvg.zeroY}
                x2={equitySvg.width - equitySvg.padX}
                y2={equitySvg.zeroY}
                stroke="#302719"
                strokeDasharray="4 4"
                strokeWidth="1"
              />
              {/* Min / Max Y Labels */}
              <text x={4} y={equitySvg.padY + 4} fill="#A6A6A6" fontSize="10" fontFamily="monospace">
                ${equitySvg.maxV.toFixed(0)}
              </text>
              <text x={4} y={equitySvg.height - equitySvg.padY + 4} fill="#A6A6A6" fontSize="10" fontFamily="monospace">
                ${equitySvg.minV.toFixed(0)}
              </text>
              <text x={4} y={equitySvg.zeroY + 3} fill="#D4AF37" fontSize="9" fontFamily="monospace">
                $0
              </text>
              {/* Area & Line */}
              <path d={equitySvg.areaPath} fill="url(#ahEquityGrad)" />
              <path
                d={equitySvg.linePath}
                fill="none"
                stroke={periodStats.netPnl >= 0 ? '#00D68F' : '#FF4D5A'}
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {/* Points */}
              {equitySvg.series.map((s, idx) => (
                <circle
                  key={`${s.label}-${idx}`}
                  cx={equitySvg.toX(idx)}
                  cy={equitySvg.toY(s.value)}
                  r={idx === equitySvg.series.length - 1 ? 4 : 2.5}
                  fill={idx === 0 ? '#D4AF37' : s.tradePnl >= 0 ? '#00D68F' : '#FF4D5A'}
                >
                  <title>
                    {idx === 0
                      ? 'Start: $0.00'
                      : `${s.label} · ${s.symbol} · Trade ${s.tradePnl >= 0 ? '+' : ''}$${s.tradePnl.toFixed(2)} · Cum: $${s.value.toFixed(2)}`}
                  </title>
                </circle>
              ))}
            </svg>
          </div>
        )}
      </div>

      {actionMsg && (
        <div className="px-3 py-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-xs font-mono text-[#F5D76E]">
          {actionMsg}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded bg-[#0D0D0D] border border-[#302719] w-fit">
        {(
          [
            ['journal', `Trade History (${entries.length})`],
            ['signals', `AI Signal History (${signals.length})`],
            ['alerts', `Price Alerts (${alerts.length})`],
            ['audit', 'Trade Audit Log'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`h-7 px-3 rounded text-xs font-medium cursor-pointer ${
              tab === id
                ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                : 'text-[#A6A6A6] hover:text-[#F5D76E]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Real Computed Metrics Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 font-mono">
        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5">
          <div className="text-[11px] font-sans text-[#A6A6A6]">Today Activity &amp; P&amp;L</div>
          <div className={`mt-1 text-lg font-bold tabular-nums ${stats.todayPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
            {stats.todayPnl >= 0 ? '+' : ''}${stats.todayPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-[#A6A6A6]">
            {stats.todayTradesCount} Trades · <span className="text-[#00D68F]">{stats.todayTpCount} TP</span> ·{' '}
            <span className="text-[#FF4D5A]">{stats.todaySlCount} SL</span>
          </div>
        </div>

        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5">
          <div className="text-[11px] font-sans text-[#A6A6A6]">This Week (7D) P&amp;L</div>
          <div className={`mt-1 text-lg font-bold tabular-nums ${stats.weeklyPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
            {stats.weeklyPnl >= 0 ? '+' : ''}${stats.weeklyPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-[#A6A6A6]">Rolling 7-day realized</div>
        </div>

        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5">
          <div className="text-[11px] font-sans text-[#A6A6A6]">This Month P&amp;L</div>
          <div className={`mt-1 text-lg font-bold tabular-nums ${stats.monthlyPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
            {stats.monthlyPnl >= 0 ? '+' : ''}${stats.monthlyPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-[#A6A6A6]">Current calendar month</div>
        </div>

        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5">
          <div className="text-[11px] font-sans text-[#A6A6A6]">Last 3 Months (90D)</div>
          <div className={`mt-1 text-lg font-bold tabular-nums ${stats.threeMonthPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
            {stats.threeMonthPnl >= 0 ? '+' : ''}${stats.threeMonthPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-[#A6A6A6]">
            Net All-Time: ${stats.netPnl.toFixed(2)}
          </div>
        </div>

        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5">
          <div className="text-[11px] font-sans text-[#A6A6A6]">Outcomes &amp; AI Auto</div>
          <div className="mt-1 text-lg font-bold text-[#F5F5F5] tabular-nums">
            {stats.totalClosed} <span className="text-xs font-normal text-[#A6A6A6]">/ {stats.openCount} Open</span>
          </div>
          <div className="text-[10px] text-[#A6A6A6]">
            <span className="text-[#00D68F]">{stats.tpCount} TP</span> ·{' '}
            <span className="text-[#FF4D5A]">{stats.slCount} SL</span> ·{' '}
            <span className="text-[#D4AF37]">{stats.aiAutoCount} AI</span>
          </div>
        </div>

        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3.5">
          <div className="text-[11px] font-sans text-[#A6A6A6]">Win Rate &amp; Risk</div>
          <div className="mt-1 text-lg font-bold text-[#F5D76E] tabular-nums">
            {stats.winRate.toFixed(1)}%
          </div>
          <div className="text-[10px] text-[#A6A6A6] tabular-nums">
            Avg {stats.avgRR.toFixed(2)}R · PF {stats.profitFactor.toFixed(2)} · DD -${stats.maxDrawdown.toFixed(0)}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      {tab === 'journal' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <form
            onSubmit={handleAddJournal}
            className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-4 space-y-3"
          >
            <h2 className="font-display text-sm font-semibold text-[#F5D76E]">Log Trade Entry</h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-2">
                <AssetLogo symbol={symbol} instrument={instruments.find((i) => i.symbol === symbol)} size="sm" />
                <select
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  className="flex-1 h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                >
                  {instruments.map((i) => (
                    <option key={i.symbol} value={i.symbol}>{i.symbol}</option>
                  ))}
                </select>
              </div>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as 'LONG' | 'SHORT')}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              >
                <option value="LONG">LONG</option>
                <option value="SHORT">SHORT</option>
              </select>
              <input
                type="number"
                step="any"
                required
                placeholder="Entry Price"
                value={entryPrice}
                onChange={(e) => setEntryPrice(e.target.value)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
              <input
                type="number"
                step="any"
                placeholder="Exit Price"
                value={exitPrice}
                onChange={(e) => setExitPrice(e.target.value)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
              <input
                type="number"
                step="any"
                placeholder="Lot Size"
                value={lotSize}
                onChange={(e) => setLotSize(e.target.value)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
              <input
                type="number"
                step="any"
                placeholder="P&L (USD)"
                value={pnl}
                onChange={(e) => setPnl(e.target.value)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
              <input
                type="number"
                step="any"
                placeholder="R-Multiple"
                value={rMultiple}
                onChange={(e) => setRMultiple(e.target.value)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
              <select
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as typeof outcome)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              >
                <option value="WIN">WIN (TP)</option>
                <option value="LOSS">LOSS (SL)</option>
                <option value="BREAKEVEN">BREAKEVEN</option>
                <option value="OPEN">OPEN</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value as Timeframe)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              >
                {tfList.map((tf) => (
                  <option key={tf} value={tf}>{tf}</option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Setup tag (e.g. BOS + FVG)"
                value={setupTag}
                onChange={(e) => setSetupTag(e.target.value)}
                className="h-9 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
              />
            </div>

            {/* Partial TP & Partial SL Tracking */}
            <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] font-mono text-[#A6A6A6]">
              <label className="flex items-center gap-1.5 px-2 py-1.5 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                <input
                  type="checkbox"
                  checked={partialTp1Hit}
                  onChange={(e) => setPartialTp1Hit(e.target.checked)}
                  className="accent-[#D4AF37]"
                />
                <span>Partial TP1</span>
              </label>
              <label className="flex items-center gap-1.5 px-2 py-1.5 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                <input
                  type="checkbox"
                  checked={partialTp2Hit}
                  onChange={(e) => setPartialTp2Hit(e.target.checked)}
                  className="accent-[#D4AF37]"
                />
                <span>Partial TP2</span>
              </label>
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                placeholder="Partial SL %"
                value={partialSlPct}
                onChange={(e) => setPartialSlPct(e.target.value)}
                className="h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[11px] text-[#F5F5F5]"
              />
            </div>

            <textarea
              rows={3}
              placeholder="Execution & psychology notes..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full p-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
            <button
              type="submit"
              disabled={savingJournal}
              className="w-full h-10 rounded-md bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{savingJournal ? 'Saving...' : 'Save Trade Entry'}</span>
            </button>
          </form>

          <div className="xl:col-span-2 border border-[#302719] bg-[#0D0D0D] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#302719] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-[#F5D76E]">
                  AI Auto-Journal &amp; Recorded Trades
                </h2>
                <span className="text-[11px] font-mono text-[#A6A6A6]">
                  AI automatically logs confirmed signals and updates TP1 / TP2 / TP3 / SL outcomes
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719]">
                {(
                  [
                    ['ALL', `All (${entries.length})`],
                    ['AI_AUTO', `AI Auto (${stats.aiAutoCount})`],
                    ['MANUAL', `Manual (${entries.length - stats.aiAutoCount})`],
                    ['OPEN', `Open (${stats.openCount})`],
                    ['TP_DONE', `TP Done (${stats.tpCount})`],
                    ['SL_HIT', `SL Hit (${stats.slCount})`],
                  ] as const
                ).map(([fid, flabel]) => (
                  <button
                    key={fid}
                    type="button"
                    onClick={() => setJournalFilter(fid)}
                    className={`h-6 px-2.5 rounded text-[11px] font-mono cursor-pointer ${
                      journalFilter === fid
                        ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                        : 'text-[#A6A6A6] hover:text-[#F5D76E]'
                    }`}
                  >
                    {flabel}
                  </button>
                ))}
              </div>
            </div>
            {filteredEntries.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#A6A6A6]">
                No matching journal entries yet. Confirmed AI setups and manual trades appear here automatically.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#302719] font-mono text-[#A6A6A6]">
                      <th className="py-3 px-4">Date / Source</th>
                      <th className="py-3 px-3">Symbol</th>
                      <th className="py-3 px-3">Side</th>
                      <th className="py-3 px-3 text-right">Entry / Exit</th>
                      <th className="py-3 px-3 text-right">R / Stage</th>
                      <th className="py-3 px-3 text-right">P&amp;L</th>
                      <th className="py-3 px-4">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#302719]/60">
                    {filteredEntries.map((e) => {
                      const isAi = Boolean(e.signalId || e.sourceTradeCode);
                      const tpStageLabel =
                        e.outcome === 'WIN' && e.partialTp2Hit
                          ? 'TP3 Closed'
                          : e.partialTp2Hit
                          ? 'TP2 (SL→TP1)'
                          : e.partialTp1Hit
                          ? 'TP1 (SL→BE)'
                          : '';
                      return (
                        <tr key={e.id} className="hover:bg-[#111111]">
                          <td className="py-3 px-4 font-mono text-[#A6A6A6]">
                            <div className="flex items-center gap-1.5">
                              <span>{e.tradeDate}</span>
                              {isAi && (
                                <span className="px-1.5 py-0.5 rounded bg-[#00D68F]/15 border border-[#00D68F]/40 text-[9px] font-semibold text-[#00D68F]">
                                  AI AUTO
                                </span>
                              )}
                            </div>
                            {e.sourceTradeCode && (
                              <div className="text-[10px] text-[#D4AF37] mt-0.5">{e.sourceTradeCode}</div>
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono font-semibold text-[#F5F5F5]">
                            <div className="flex items-center gap-1.5">
                              <AssetLogo symbol={e.symbol} instrument={instruments.find((i) => i.symbol === e.symbol)} size="xs" />
                              <span>{e.symbol} ({e.timeframe})</span>
                            </div>
                            {e.setupTag && (
                              <div className="text-[10px] font-normal text-[#A6A6A6] truncate max-w-[160px]">{e.setupTag}</div>
                            )}
                          </td>
                          <td className={`py-3 px-3 font-mono font-semibold ${e.direction === 'LONG' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {e.direction}
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-[#F5F5F5] tabular-nums">
                            {e.entryPrice} / {e.exitPrice || '—'}
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-[11px] text-[#A6A6A6] tabular-nums">
                            <div>{e.rMultiple ? `${e.rMultiple.toFixed(2)}R` : '—'}</div>
                            <div className="text-[10px] text-[#00D68F]">
                              {tpStageLabel}
                              {e.partialSlPct ? ` SL${e.partialSlPct}%` : ''}
                            </div>
                          </td>
                          <td className={`py-3 px-3 text-right font-mono font-semibold tabular-nums ${e.pnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {e.pnl >= 0 ? '+' : ''}${e.pnl.toFixed(2)}
                          </td>
                          <td className="py-3 px-3 font-mono">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                e.outcome === 'WIN'
                                  ? 'bg-[#00D68F]/15 text-[#00D68F]'
                                  : e.outcome === 'LOSS'
                                  ? 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                                  : e.outcome === 'BREAKEVEN'
                                  ? 'bg-[#F5D76E]/15 text-[#F5D76E]'
                                  : 'bg-[#3478F6]/15 text-[#6EA8FF]'
                              }`}
                            >
                              {e.outcome}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'signals' && (
        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#302719] flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-[#F5D76E]">
              AI Signal Outcome History ({signals.length})
            </h2>
            <span className="text-[11px] font-mono text-[#A6A6A6]">
              SL Hits, TP Completions &amp; Invalidations
            </span>
          </div>
          {signals.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#A6A6A6]">No AI signal history recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs font-mono">
                <thead>
                  <tr className="border-b border-[#302719] text-[#A6A6A6]">
                    <th className="py-3 px-4">Code</th>
                    <th className="py-3 px-3">Asset</th>
                    <th className="py-3 px-3">Side</th>
                    <th className="py-3 px-3 text-right">Entry</th>
                    <th className="py-3 px-3 text-right">SL</th>
                    <th className="py-3 px-3 text-right">TP1 / TP3</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-4">Outcome / Invalidation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#302719]/60">
                  {signals.map((s) => (
                    <tr key={s.id} className="hover:bg-[#111111]">
                      <td className="py-3 px-4 text-[#D4AF37] font-semibold">{s.tradeCode}</td>
                      <td className="py-3 px-3 text-[#F5F5F5]">
                        <div className="inline-flex items-center gap-1.5">
                          <AssetLogo symbol={s.symbol} instrument={instruments.find((i) => i.symbol === s.symbol)} size="xs" />
                          <span>{s.symbol} · {s.timeframe}</span>
                        </div>
                      </td>
                      <td className={`py-3 px-3 ${s.direction === 'LONG' ? 'text-[#00D68F]' : s.direction === 'SHORT' ? 'text-[#FF4D5A]' : 'text-[#A6A6A6]'}`}>
                        {s.direction}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-[#F5F5F5]">{s.entry}</td>
                      <td className="py-3 px-3 text-right tabular-nums text-[#FF4D5A]">{s.stopLoss}</td>
                      <td className="py-3 px-3 text-right tabular-nums text-[#00D68F]">{s.tp1} / {s.tp3}</td>
                      <td className={`py-3 px-3 font-semibold ${s.status === 'SL_HIT' ? 'text-[#FF4D5A]' : s.status.startsWith('TP') ? 'text-[#00D68F]' : 'text-[#F5D76E]'}`}>
                        {s.status}
                      </td>
                      <td className="py-3 px-4 font-sans text-[11px] text-[#A6A6A6] max-w-xs truncate">
                        {s.slApologyMessage || s.invalidationReasonSummary || s.reasonForEntry}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-6">
          <form onSubmit={handleAddAlert} className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3 sm:p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-[#F5D76E]">Create Price Alert</h2>
            <div className="flex items-center gap-2">
              <AssetLogo symbol={alertSymbol} instrument={instruments.find((i) => i.symbol === alertSymbol)} size="sm" />
              <select
                value={alertSymbol}
                onChange={(e) => setAlertSymbol(e.target.value)}
                className="flex-1 h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              >
                {instruments.map((i) => (
                  <option key={i.symbol} value={i.symbol}>{i.symbol}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <select
                value={alertCondition}
                onChange={(e) => setAlertCondition(e.target.value as 'ABOVE' | 'BELOW' | 'TOUCH')}
                className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              >
                <option value="ABOVE">Crosses Above</option>
                <option value="BELOW">Crosses Below</option>
                <option value="TOUCH">Exact Touch</option>
              </select>
              <input
                type="number"
                step="any"
                required
                placeholder="Target Price"
                value={targetPrice}
                onChange={(e) => setTargetPrice(e.target.value)}
                className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              />
            </div>
            <input
              type="text"
              placeholder="Alert note..."
              value={alertNote}
              onChange={(e) => setAlertNote(e.target.value)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
            <button
              type="submit"
              disabled={savingAlert}
              className="w-full h-10 rounded-md bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>{savingAlert ? 'Creating...' : 'Set Live Price Alert'}</span>
            </button>
          </form>

          <div className="lg:col-span-2 border border-[#302719] bg-[#0D0D0D] rounded-lg divide-y divide-[#302719]">
            {alerts.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#A6A6A6]">
                No active price alerts. Server monitors live quotes every 15 seconds and triggers alerts automatically.
              </div>
            ) : (
              alerts.map((a) => (
                <div key={a.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                  <div>
                    <div className="flex items-center gap-1.5 font-mono font-semibold text-[#F5F5F5]">
                      <AssetLogo symbol={a.symbol} instrument={instruments.find((i) => i.symbol === a.symbol)} size="xs" />
                      <span>{a.symbol} {a.condition} {a.targetPrice}</span>
                    </div>
                    <div className="mt-0.5 text-[#A6A6A6]">
                      {a.note || 'No note'} · Status:{' '}
                      <span className={a.status === 'TRIGGERED' ? 'text-[#00D68F] font-semibold' : 'text-[#F5D76E]'}>
                        {a.status}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteAlert(a.id)}
                    className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#302719] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#D4AF37]" />
              <h2 className="font-display text-base font-semibold text-[#F5D76E]">
                Trade &amp; AI Signal Audit Log ({auditLogs.length})
              </h2>
            </div>
            <button
              type="button"
              onClick={loadAuditLogs}
              disabled={loadingAudit}
              className="h-7 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingAudit ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
          {auditLogs.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#A6A6A6]">
              No audit log entries recorded yet. Signal transitions, invalidations, and backups appear here.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[420px]">
              <table className="w-full text-left border-collapse text-xs font-mono">
                <thead className="sticky top-0 bg-[#111111] border-b border-[#302719] text-[#A6A6A6]">
                  <tr>
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-3">Actor</th>
                    <th className="py-2.5 px-3">Action</th>
                    <th className="py-2.5 px-3">Target</th>
                    <th className="py-2.5 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#302719]/60">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#111111]">
                      <td className="py-2.5 px-4 text-[#A6A6A6] whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-[#F5F5F5]">{log.actor}</td>
                      <td className="py-2.5 px-3 text-[#D4AF37] font-semibold">{log.action}</td>
                      <td className="py-2.5 px-3 text-[#F5D76E]">{log.target}</td>
                      <td className="py-2.5 px-4 font-sans text-[#A6A6A6]">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
