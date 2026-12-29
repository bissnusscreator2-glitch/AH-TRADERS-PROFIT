import React, { useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, ShieldCheck, Table2 } from 'lucide-react';
import type { TechnicalSnapshot, TradeSignal } from '../types/trading';

interface RomanUrduPlaybookPanelProps {
  snapshot: TechnicalSnapshot;
  activeSignal?: TradeSignal | null;
}

type TabId = 'blueprint' | 'guide' | 'execution';

function fmt(val: number | null | undefined, decimals: number): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return val.toFixed(decimals);
}

function guessDecimals(price: number): number {
  if (price >= 1000) return 2;
  if (price >= 10) return 2;
  if (price >= 1) return 4;
  return 5;
}

export default function RomanUrduPlaybookPanel({ snapshot, activeSignal }: RomanUrduPlaybookPanelProps) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<TabId>('blueprint');

  const d = guessDecimals(snapshot.price);
  const p = snapshot.price;
  const atr = snapshot.atr14 && snapshot.atr14 > 0 ? snapshot.atr14 : null;
  const isBear = snapshot.structure.trend === 'BEARISH';
  const dir = isBear ? -1 : 1;

  const sup = snapshot.structure.majorSupportLevels?.[0] ?? snapshot.structure.supportLevels?.[0] ?? null;
  const res = snapshot.structure.majorResistanceLevels?.[0] ?? snapshot.structure.resistanceLevels?.[0] ?? null;
  const vp = snapshot.methodologies?.volumeProfile;
  const bb = snapshot.masterStrategies?.bollinger;
  const vwap = snapshot.masterStrategies?.vwapBands;
  const ema8 = snapshot.masterStrategies?.ema8 ?? null;
  const ema9 = snapshot.masterStrategies?.ema9 ?? null;
  const ema13 = snapshot.masterStrategies?.ema13 ?? null;
  const ema21 = snapshot.masterStrategies?.ema21 ?? null;
  const ema20 = snapshot.ema20 ?? null;
  const ema50 = snapshot.ema50 ?? null;
  const ema100 = snapshot.ema100 ?? null;
  const ema200 = snapshot.ema200 ?? null;
  const ema500 = snapshot.ema500 ?? null;

  const supertrendInd = useMemo(() => {
    const groups = (snapshot.universalIndicators as unknown as {
      groups?: Array<{ indicators?: Array<{ id?: string; name?: string; signal?: string; valueText?: string }> }>;
    })?.groups;
    if (!Array.isArray(groups)) return null;
    for (const g of groups) {
      const hit = g.indicators?.find((ind) => ind.id?.includes('supertrend') || /supertrend/i.test(ind.name || ''));
      if (hit) return hit;
    }
    return null;
  }, [snapshot.universalIndicators]);

  const atrCalc = (multSl: number, multTp1: number, multTp2: number, multTp3: number) => {
    if (!atr) return { sl: 'N/A', tp1: 'N/A', tp2: 'N/A', tp3: 'N/A' };
    return {
      sl: fmt(p - dir * atr * multSl, d),
      tp1: fmt(p + dir * atr * multTp1, d),
      tp2: fmt(p + dir * atr * multTp2, d),
      tp3: fmt(p + dir * atr * multTp3, d),
    };
  };

  const atrRef = atrCalc(1.5, 1.5, 3.0, 4.5);
  const stdRef = atrCalc(1.2, 1.2, 2.4, 3.6);
  const isCrypto = !snapshot.marketIntelligence?.assetProfile || snapshot.marketIntelligence.assetProfile === 'CRYPTO';
  const liveObAvailable = isCrypto && typeof snapshot.marketIntelligence?.metrics?.orderbookImbalancePct === 'number';

  const sig = activeSignal && activeSignal.symbol === snapshot.symbol && activeSignal.direction !== 'NO_TRADE' ? activeSignal : null;
  const activeEntry = sig ? sig.entry : p;
  const activeSl = sig ? sig.stopLoss : atr ? Number((p - dir * atr * 1.5).toFixed(d)) : p;
  const activeTp1 = sig ? sig.tp1 : atr ? Number((p + dir * atr * 1.5).toFixed(d)) : p;
  const activeTp2 = sig ? sig.tp2 : atr ? Number((p + dir * atr * 3.0).toFixed(d)) : p;
  const activeTp3 = sig ? sig.tp3 : atr ? Number((p + dir * atr * 4.5).toFixed(d)) : p;
  const oneR = Math.abs(activeEntry - activeSl);

  const blueprintRows = [
    {
      concept: 'Support / Resistance',
      bias: sup && res ? `S: ${fmt(sup, d)} | R: ${fmt(res, d)}` : 'Live S/R Scan',
      entry: fmt(p, d),
      sl: isBear ? (res ? fmt(res + (atr ?? 0) * 0.35, d) : stdRef.sl) : (sup ? fmt(sup - (atr ?? 0) * 0.35, d) : stdRef.sl),
      tp1: stdRef.tp1,
      tp2: stdRef.tp2,
      tp3: stdRef.tp3,
    },
    {
      concept: 'Price Action',
      bias: snapshot.structure.candlePatterns[0] || snapshot.structure.trend,
      entry: fmt(p, d),
      sl: stdRef.sl,
      tp1: stdRef.tp1,
      tp2: stdRef.tp2,
      tp3: stdRef.tp3,
    },
    {
      concept: 'SMC (BOS / CHoCH / OB / FVG)',
      bias: `BOS: ${snapshot.structure.bos} | CHoCH: ${snapshot.structure.choch}`,
      entry: fmt(p, d),
      sl: atrCalc(1.15, 1.5, 2.5, 4.0).sl,
      tp1: atrCalc(1.15, 1.5, 2.5, 4.0).tp1,
      tp2: atrCalc(1.15, 1.5, 2.5, 4.0).tp2,
      tp3: atrCalc(1.15, 1.5, 2.5, 4.0).tp3,
    },
    {
      concept: 'ICT (Killzone / Silver Bullet)',
      bias: snapshot.smcPlaybook?.killzoneStatus.sessionName?.replace(/_/g, ' ') || 'OFF SESSION',
      entry: fmt(p, d),
      sl: atrCalc(1.1, 2.0, 3.0, 4.5).sl,
      tp1: atrCalc(1.1, 2.0, 3.0, 4.5).tp1,
      tp2: atrCalc(1.1, 2.0, 3.0, 4.5).tp2,
      tp3: atrCalc(1.1, 2.0, 3.0, 4.5).tp3,
    },
    {
      concept: 'EMAs (8/13/20/50/100/200/500)',
      bias: ema200 ? (p >= ema200 ? `Price > 200 EMA (${fmt(ema200, d)})` : `Price < 200 EMA (${fmt(ema200, d)})`) : 'EMA Stack Partial',
      entry: fmt(p, d),
      sl: ema50 ? fmt(ema50 - dir * (atr ?? 0) * 0.4, d) : stdRef.sl,
      tp1: stdRef.tp1,
      tp2: stdRef.tp2,
      tp3: 'Trail 21 EMA',
    },
    {
      concept: 'Bollinger Bands (20,2)',
      bias: bb ? `${bb.state} (Mid ${fmt(bb.middle, d)})` : 'N/A',
      entry: fmt(p, d),
      sl: stdRef.sl,
      tp1: bb ? fmt(bb.middle, d) : stdRef.tp1,
      tp2: bb ? fmt(isBear ? bb.lower : bb.upper, d) : stdRef.tp2,
      tp3: 'Trail Band Walk',
    },
    {
      concept: 'Supertrend (10,3)',
      bias: supertrendInd ? `${supertrendInd.signal || 'NEUTRAL'} ${supertrendInd.valueText ? `(${supertrendInd.valueText})` : ''}` : 'Check Universal Indicators',
      entry: fmt(p, d),
      sl: atrCalc(1.6, 1.5, 2.5, 4.0).sl,
      tp1: atrCalc(1.6, 1.5, 2.5, 4.0).tp1,
      tp2: atrCalc(1.6, 1.5, 2.5, 4.0).tp2,
      tp3: 'Flip Signal = Exit',
    },
    {
      concept: 'VWAP (Session + SD Bands)',
      bias: vwap ? (p >= vwap.vwap ? `> VWAP (${fmt(vwap.vwap, d)})` : `< VWAP (${fmt(vwap.vwap, d)})`) : 'N/A',
      entry: fmt(p, d),
      sl: vwap ? fmt(vwap.vwap - dir * (atr ?? 0) * 0.35, d) : stdRef.sl,
      tp1: stdRef.tp1,
      tp2: vwap ? fmt(isBear ? vwap.lower1 : vwap.upper1, d) : stdRef.tp2,
      tp3: vwap ? fmt(isBear ? vwap.lower2 : vwap.upper2, d) : stdRef.tp3,
    },
    {
      concept: 'MACD (12,26,9)',
      bias: `${snapshot.smcPlaybook?.macdShift || 'NEUTRAL'} (Hist ${snapshot.macd.histogram ?? 'N/A'})`,
      entry: fmt(p, d),
      sl: stdRef.sl,
      tp1: stdRef.tp1,
      tp2: stdRef.tp2,
      tp3: 'Opposite Cross',
    },
    {
      concept: `ATR (14 = ${atr ? fmt(atr, d) : 'N/A'})`,
      bias: 'Volatility Sizing (1.5×/3.0×/4.5×)',
      entry: fmt(p, d),
      sl: `${atrRef.sl} (1.5×ATR)`,
      tp1: `${atrRef.tp1} (1.5×ATR)`,
      tp2: `${atrRef.tp2} (3.0×ATR)`,
      tp3: `${atrRef.tp3} (4.5×ATR)`,
    },
    {
      concept: 'Volume & Profile (POC/VAH/VAL)',
      bias: vp ? `POC ${fmt(vp.poc, d)} · ${vp.vsaSignal || 'Active'}` : 'N/A',
      entry: fmt(p, d),
      sl: stdRef.sl,
      tp1: vp ? fmt(vp.poc, d) : stdRef.tp1,
      tp2: vp ? fmt(isBear ? vp.val : vp.vah, d) : stdRef.tp2,
      tp3: 'Volume Climax Exit',
    },
  ];

  const sixLayers = [
    {
      layer: '1. Heatmap & Sentiment',
      status: snapshot.marketIntelligence?.available ? (snapshot.marketIntelligence.verdictLabel || snapshot.marketIntelligence.sentiment) : 'UNAVAILABLE',
      rule: 'Liquidation cluster sweep + Funding/OI/Retail alignment. Conflict = NO TRADE.',
    },
    {
      layer: '2. Exchange / DOM Data',
      status: liveObAvailable ? `OB Imb ${snapshot.marketIntelligence!.metrics.orderbookImbalancePct!.toFixed(2)}%` : isCrypto ? 'UNAVAILABLE' : 'BROKER FEED (NO GLOBAL OB)',
      rule: 'Real absorption ticks par barqarar rehta hai; wall price aane se pehle cancel ho to Spoof samjho.',
    },
    {
      layer: '3. Bid / Ask & Spread',
      status: snapshot.methodologies?.spreadCheck || 'Normal Check',
      rule: 'Tight spread + aggressive market volume chahiye. Wide spread / thin book = skip.',
    },
    {
      layer: '4. EMAs + RSI + MACD',
      status: `${ema200 ? (p >= ema200 ? '>EMA200' : '<EMA200') : 'EMA200 N/A'} | RSI ${snapshot.rsi14 ?? 'N/A'}`,
      rule: 'EMA 8/9/13/16/20/21/50/100/200 alignment + pullback + RSI/MACD momentum sync.',
    },
    {
      layer: '5. SMC / ICT',
      status: `${snapshot.structure.bos} / ${snapshot.structure.choch}`,
      rule: 'Killzone (London 12–3 PM / NY 5–9 PM PKT) + Sweep + Displacement + OB/FVG.',
    },
    {
      layer: '6. Spoof / News Guard',
      status: snapshot.institutionalIntelligence?.newsProtection?.riskState?.replace(/_/g, ' ') || 'CHECK CALENDAR',
      rule: 'High-impact event lockdown ya fake wall pull hone par strict NO TRADE.',
    },
  ];

  return (
    <section className="rounded-lg border border-[#D4AF37]/40 bg-[#0D0D0D] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-4 py-3 bg-[#14110B] border-b border-[#302719] flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer hover:bg-[#1A160E]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-[#D4AF37] shrink-0" />
          <div className="min-w-0">
            <div className="font-mono text-xs font-bold text-[#F5D76E] truncate">
              COMPLETE LIVE BLUEPRINT &amp; ROMAN URDU PLAYBOOK ({snapshot.symbol} · {snapshot.timeframe})
            </div>
            <div className="text-[11px] text-[#A6A6A6] truncate">
              S/R, PA, SMC, ICT, EMAs, BB, Supertrend, VWAP, MACD, ATR (14), Volume &amp; Step-Trailing SL Rules — risk-managed (koi 100% guarantee nahi).
            </div>
          </div>
        </div>
        {open ? <ChevronUp className="w-4 h-4 text-[#A6A6A6]" /> : <ChevronDown className="w-4 h-4 text-[#A6A6A6]" />}
      </button>

      {open && (
        <div className="p-4 space-y-4">
          <div className="flex flex-wrap gap-2 border-b border-[#302719] pb-2.5 text-xs font-mono">
            {[
              { id: 'blueprint' as const, label: 'Live Concept Blueprint', icon: Table2 },
              { id: 'guide' as const, label: 'Roman Urdu Teacher Guide', icon: BookOpen },
              { id: 'execution' as const, label: 'Trailing SL, 6-Layer & Journal', icon: ShieldCheck },
            ].map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`h-8 px-3 rounded border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  tab === id
                    ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-semibold'
                    : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {tab === 'blueprint' && (
            <div className="space-y-2.5">
              <div className="text-[11px] text-[#A6A6A6] font-mono">
                Live Price: <strong className="text-[#F5D76E] tabular-nums">{fmt(p, d)}</strong> · Bias Reference:{' '}
                <strong className={isBear ? 'text-[#FF4D5A]' : 'text-[#00D68F]'}>{snapshot.structure.trend}</strong> ·{' '}
                EMAs: 8={fmt(ema8, d)}, 9={fmt(ema9, d)}, 13={fmt(ema13, d)}, 20={fmt(ema20, d)}, 21={fmt(ema21, d)}, 50={fmt(ema50, d)}, 100={fmt(ema100, d)}, 200={fmt(ema200, d)}, 500={fmt(ema500, d)}
              </div>
              <div className="overflow-x-auto rounded border border-[#302719]">
                <table className="w-full text-left font-mono text-[11px] border-collapse">
                  <thead>
                    <tr className="bg-[#14110B] text-[#F5D76E] border-b border-[#302719]">
                      <th className="py-2 px-2.5">Concept</th>
                      <th className="py-2 px-2.5">Live Bias / Trigger</th>
                      <th className="py-2 px-2.5">Live Entry</th>
                      <th className="py-2 px-2.5">SL</th>
                      <th className="py-2 px-2.5">TP1</th>
                      <th className="py-2 px-2.5">TP2</th>
                      <th className="py-2 px-2.5">TP3</th>
                    </tr>
                  </thead>
                  <tbody>
                    {blueprintRows.map((row) => (
                      <tr key={row.concept} className="border-b border-[#302719]/60 last:border-b-0 hover:bg-[#14110B]/50">
                        <td className="py-2 px-2.5 text-[#F5F5F5] font-semibold whitespace-nowrap">{row.concept}</td>
                        <td className="py-2 px-2.5 text-[#A6A6A6]">{row.bias}</td>
                        <td className="py-2 px-2.5 text-[#F5D76E] tabular-nums">{row.entry}</td>
                        <td className="py-2 px-2.5 text-[#FF4D5A] tabular-nums">{row.sl}</td>
                        <td className="py-2 px-2.5 text-[#00D68F] tabular-nums">{row.tp1}</td>
                        <td className="py-2 px-2.5 text-[#00D68F] tabular-nums">{row.tp2}</td>
                        <td className="py-2 px-2.5 text-[#00D68F] tabular-nums">{row.tp3}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[10px] text-[#A6A6A6]">
                Note: Upar wale ATR/Structure levels live chart data se reference guidance hain — actual execution sirf <strong className="text-[#F5D76E]">BUY NOW / SELL NOW</strong> confirmation aur Max 1% risk sizing ke sath karein.
              </p>
            </div>
          )}

          {tab === 'guide' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs leading-relaxed">
              <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-1.5">
                <div className="font-mono text-[11px] font-bold text-[#F5D76E]">Hissa 1 — Structure, S/R &amp; Price Action</div>
                <p className="text-[#A6A6A6]">
                  Market 3 haalaton mein hoti hai: <strong className="text-[#00D68F]">Uptrend (HH/HL)</strong>, <strong className="text-[#FF4D5A]">Downtrend (LH/LL)</strong>, ya <strong className="text-[#F5D76E]">Range</strong>. S/R patli line nahi, <strong>Zone</strong> hai — Breakout body close ke sath ho aur Retest par Engulfing/Pin Bar mile tabhi trigger lo.
                </p>
              </div>
              <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-1.5">
                <div className="font-mono text-[11px] font-bold text-[#F5D76E]">Hissa 2 — SMC (Smart Money Concepts)</div>
                <p className="text-[#A6A6A6]">
                  <strong>BOS</strong> = trend continue, <strong>CHoCH</strong> = trend badalne ki pehli ghanti. Equal Highs/Lows ke upar/neeche <strong>Liquidity Sweep</strong> hone do, phir displacement wala <strong>Order Block (OB)</strong> ya <strong>FVG</strong> confirm karo.
                </p>
              </div>
              <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-1.5">
                <div className="font-mono text-[11px] font-bold text-[#F5D76E]">Hissa 3 — ICT (Time + Price)</div>
                <p className="text-[#A6A6A6]">
                  Asli volume <strong>London Killzone (12 PM – 3 PM PKT)</strong> aur <strong>New York Killzone (5 PM – 9 PM PKT)</strong> mein aata hai. <strong>Silver Bullet</strong>: Sweep + Displacement + MSS + FVG ek sath mile to high-quality setup banta hai.
                </p>
              </div>
              <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-1.5">
                <div className="font-mono text-[11px] font-bold text-[#F5D76E]">Hissa 4 — EMAs, BB, Supertrend, VWAP, MACD, ATR, Volume</div>
                <p className="text-[#A6A6A6]">
                  <strong>200 EMA</strong> macro trend filter (upar = sirf Buy, neeche = sirf Sell). <strong>BB (20,2)</strong> squeeze ke baad breakout. <strong>Supertrend (10,3)</strong> green/red trail. <strong>VWAP</strong> institutional average. <strong>MACD</strong> divergence + cross. <strong>ATR (14)</strong> se SL = <strong>1.5×ATR</strong> aur TP = <strong>1.5×/3×/4.5×ATR</strong>. High <strong>Volume</strong> real breakout confirm karta hai.
                </p>
              </div>
              <div className="md:col-span-2 rounded border border-[#D4AF37]/35 bg-[#1A1710] p-3 space-y-1">
                <div className="font-mono text-[11px] font-bold text-[#F5D76E]">Hissa 5 — Ultimate Confluence Checklist (Step-by-Step)</div>
                <p className="text-[#F5F5F5]">
                  1) <strong>Daily/4H/1H Trend</strong> (200 EMA + Structure) → 2) <strong>Location</strong> (S/R, OB, FVG, VWAP, Sweep) → 3) <strong>Timing</strong> (London/NY Killzone) → 4) <strong>Trigger</strong> (CHoCH + Volume + MACD/Engulfing) → 5) <strong>Risk</strong> (ATR SL, Max 1% risk) → 6) <strong>Targets</strong> (TP1 50% book + SL→BE, TP2 30% + SL→TP1, TP3 20% + SL→TP2). Agar layers conflict karein = <strong>NO TRADE / WAIT</strong>.
                </p>
              </div>
            </div>
          )}

          {tab === 'execution' && (
            <div className="space-y-3 text-[11px] font-mono">
              {/* Step-Trailing SL Rule Ladder */}
              <div className="rounded border border-[#D4AF37]/40 bg-[#1A1710] p-3 space-y-1.5">
                <div className="font-bold text-[#F5D76E]">STEP-TRAILING STOP LOSS MANAGEMENT ({sig ? `${sig.direction} ${sig.symbol}` : `LIVE ${snapshot.symbol} REF`})</div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-[10px]">
                  <div className="rounded border border-[#302719] bg-[#050505] p-2">
                    <div className="text-[#00D68F] font-bold">TP1 Hit ({fmt(activeTp1, d)})</div>
                    <div className="text-[#F5F5F5]">SL → Entry / BE ({fmt(activeEntry, d)})</div>
                    <div className="text-[#A6A6A6]">Risk-Free (50% Book)</div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#050505] p-2">
                    <div className="text-[#00D68F] font-bold">TP2 Hit ({fmt(activeTp2, d)})</div>
                    <div className="text-[#F5F5F5]">SL → TP1 ({fmt(activeTp1, d)})</div>
                    <div className="text-[#A6A6A6]">TP1 Profit Locked (30%)</div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#050505] p-2">
                    <div className="text-[#00D68F] font-bold">TP3 Hit ({fmt(activeTp3, d)})</div>
                    <div className="text-[#F5F5F5]">SL → TP2 ({fmt(activeTp2, d)})</div>
                    <div className="text-[#A6A6A6]">TP2 Profit Locked (20%)</div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#050505] p-2">
                    <div className="text-[#F5D76E] font-bold">TP4+ Trailing</div>
                    <div className="text-[#F5F5F5]">SL → Previous TP</div>
                    <div className="text-[#A6A6A6]">Har TP par lock barhao</div>
                  </div>
                </div>
              </div>

              {/* 6-Layer Conflict = NO TRADE */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {sixLayers.map((l) => (
                  <div key={l.layer} className="rounded border border-[#302719] bg-[#050505] p-2.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#F5D76E] font-semibold">{l.layer}</span>
                      <span className={l.status.includes('UNAVAILABLE') || l.status.includes('LOCKDOWN') ? 'text-[#FF4D5A] text-[10px]' : 'text-[#00D68F] text-[10px]'}>
                        {l.status}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#A6A6A6] font-sans">{l.rule}</div>
                  </div>
                ))}
              </div>

              {/* Spoofing vs Absorption & Crypto vs Futures DOM */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10px] font-sans">
                <div className="rounded border border-[#302719] bg-[#050505] p-2.5 space-y-1">
                  <div className="font-mono font-bold text-[#F5D76E]">Spoofing vs Absorption Filter</div>
                  <p className="text-[#A6A6A6]">
                    <strong className="text-[#00D68F]">Genuine Absorption:</strong> Limit orders refill hon aur sellers/buyers market maarein par price na toote.{' '}
                    <strong className="text-[#FF4D5A]">Spoof / Fake Wall:</strong> Wall 2–3s mein price touch karne se pehle cancel ho jaye → <strong>NO TRADE</strong>.
                  </p>
                </div>
                <div className="rounded border border-[#302719] bg-[#050505] p-2.5 space-y-1">
                  <div className="font-mono font-bold text-[#F5D76E]">Crypto vs Futures DOM Difference</div>
                  <p className="text-[#A6A6A6]">
                    <strong>CME Futures:</strong> Centralized L2/L3 depth, COT aur RTH/ETH sessions clear. <strong>Crypto Perps:</strong> Venue-fragmented, funding/OI fast move karte hain — ek exchange wall par bharosa mat karo.
                  </p>
                </div>
              </div>

              {/* 1-Trade Journal Template (R-Multiples) */}
              <div className="rounded border border-[#302719] bg-[#050505] p-2.5 text-[10px] flex flex-wrap gap-x-4 gap-y-1">
                <span className="text-[#F5D76E] font-bold">1% RISK JOURNAL (R-MULTIPLES):</span>
                <span className="text-[#F5F5F5]">Entry {fmt(activeEntry, d)}</span>
                <span className="text-[#FF4D5A]">SL {fmt(activeSl, d)} (1R = {fmt(oneR, d)})</span>
                <span className="text-[#00D68F]">TP1 {fmt(activeTp1, d)} (+1R · 50% = +0.50R)</span>
                <span className="text-[#00D68F]">TP2 {fmt(activeTp2, d)} (+2R · 30% = +0.60R)</span>
                <span className="text-[#00D68F]">TP3 {fmt(activeTp3, d)} (+3R+ · 20% Trail)</span>
                <span className="text-[#A6A6A6]">Note: Koi strategy 100% profit guarantee nahi karti — discipline aur 1% risk hi account bachata hai.</span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
