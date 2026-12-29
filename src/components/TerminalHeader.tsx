import React from 'react';
import { Bell, BellOff, BellRing, Cloud, Sparkles, Wifi } from 'lucide-react';
import type { MarketInstrument, MarketQuote } from '../types/trading';
import ahTradingLogo from '../assets/images/ah_trading_logo_1795967832410.jpg';
import type { NativeNotificationPermission } from '../lib/nativeNotifications';
import { useOnlineStatus } from '../hooks/usePWAInstall';
import AssetLogo from './AssetLogo';

interface TerminalHeaderProps {
  selectedSymbol: string;
  activeInstrument?: MarketInstrument;
  activeQuote?: MarketQuote;
  wsConnected: boolean;
  clockFormat12h: boolean;
  firebaseConnected: boolean;
  unreadNotifications: number;
  notificationPermission: NativeNotificationPermission;
  nativeNotificationsEnabled: boolean;
  onEnableNativeNotifications: () => void;
  onOpenNotifications: () => void;
  onToggleClockFormat: () => void;
  onToggleMobileSidebar?: () => void;
  onOpenGoogleSync: () => void;
  onOpenCharts: () => void;
  onOpenMarketWatch: () => void;
  onOpenSmartSearch: () => void;
}

export default function TerminalHeader({
  selectedSymbol,
  activeInstrument,
  activeQuote,
  firebaseConnected,
  unreadNotifications,
  notificationPermission,
  nativeNotificationsEnabled,
  onEnableNativeNotifications,
  onOpenNotifications,
  onOpenGoogleSync,
  onOpenCharts,
  onOpenMarketWatch,
  onOpenSmartSearch,
}: TerminalHeaderProps) {
  const isOnline = useOnlineStatus();
  const decimals = activeInstrument?.decimals ?? 2;

  return (
    <header className="fixed top-0 left-0 right-0 z-50 h-12 bg-[#0D0D0D] border-b border-[#302719] px-1.5 sm:px-3 flex items-center justify-between gap-1 sm:gap-3 overflow-hidden">
      {/* Left: Brand + Active Ticker Strip */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenCharts}
          aria-label="AH TRADING Charts"
          className="flex items-center gap-2 cursor-pointer shrink-0 group"
        >
          <img
            src={ahTradingLogo}
            alt="AH TRADING"
            className="w-7 h-7 rounded border border-[#D4AF37]/50 object-cover"
          />
          <div className="hidden lg:flex flex-col text-left leading-none">
            <span className="font-display text-sm font-bold tracking-tight text-[#F5D76E] group-hover:text-[#FFD700] whitespace-nowrap">
              AH TRADING
            </span>
            <span className="text-[9px] font-mono tracking-wider text-[#A6A6A6]">
              INSTITUTIONAL DESK
            </span>
          </div>
        </button>

        <div className="hidden sm:block h-5 w-px bg-[#302719]" />

        {/* Active Instrument Quick Quote */}
        <button
          type="button"
          onClick={onOpenMarketWatch}
          title="Open Market Watch"
          className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded bg-[#111111] border border-[#302719] hover:border-[#D4AF37] text-xs font-mono cursor-pointer shrink-0"
        >
          <AssetLogo symbol={selectedSymbol} instrument={activeInstrument} size="xs" />
          <span className="font-semibold text-[#F5D76E]">{selectedSymbol}</span>
          {!isOnline ? (
            <span className="text-[11px] text-[#FF4D5A] font-semibold">Live Price Offline</span>
          ) : activeQuote && activeQuote.price > 0 ? (
            <>
              <span className="text-[#F5F5F5] tabular-nums">{activeQuote.price.toFixed(decimals)}</span>
              <span
                className={
                  activeQuote.change24hPct >= 0 ? 'text-[#00D68F] tabular-nums' : 'text-[#FF4D5A] tabular-nums'
                }
              >
                {activeQuote.change24hPct >= 0 ? '+' : ''}
                {activeQuote.change24hPct.toFixed(2)}%
              </span>
              {activeQuote.spread !== undefined && (
                <span className="hidden xl:inline text-[11px] text-[#A6A6A6]">
                  Spr {activeQuote.spread}
                </span>
              )}
            </>
          ) : (
            <span className="text-[#A6A6A6]">Loading...</span>
          )}
        </button>

      </div>

      {/* Right: Smart Search, Alerts & Cloud Sync */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">

        <button
          type="button"
          onClick={onOpenSmartSearch}
          title="Smart Search & Match (Strategies, Signals, Journal & Chart/Audio Upload)"
          className="inline-flex h-7 px-1.5 sm:px-2 rounded border border-[#D4AF37]/50 bg-[#14110A] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-[11px] font-semibold items-center gap-1 cursor-pointer whitespace-nowrap transition-colors shrink-0"
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">Smart Search</span>
        </button>



        {notificationPermission === 'default' ? (
          <button
            type="button"
            onClick={onEnableNativeNotifications}
            title="Enable Real Mobile & Desktop Notifications (AI, VIP, SL/TP)"
            className="inline-flex h-7 px-1.5 sm:px-2 rounded border border-[#D4AF37]/70 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-[11px] font-semibold items-center gap-1 cursor-pointer whitespace-nowrap transition-colors shrink-0"
          >
            <BellRing className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Enable Alerts</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenNotifications}
            title={
              notificationPermission === 'granted' && nativeNotificationsEnabled
                ? 'Mobile & Desktop OS Notifications Active'
                : notificationPermission === 'denied'
                ? 'Notifications blocked in browser settings'
                : 'Open Notifications'
            }
            className="relative inline-flex h-7 px-1.5 sm:px-2 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5F5F5] text-[11px] items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            {notificationPermission === 'denied' ? (
              <BellOff className="w-3.5 h-3.5 text-[#FF4D5A]" />
            ) : (
              <Bell
                className={`w-3.5 h-3.5 ${
                  notificationPermission === 'granted' && nativeNotificationsEnabled
                    ? 'text-[#00D68F]'
                    : 'text-[#D4AF37]'
                }`}
              />
            )}
            {unreadNotifications > 0 && (
              <span className="px-1 rounded bg-[#D4AF37] text-[#050505] font-mono text-[10px] font-bold leading-4">
                {unreadNotifications > 99 ? '99+' : unreadNotifications}
              </span>
            )}
          </button>
        )}

        {!firebaseConnected ? (
          <button
            type="button"
            onClick={onOpenGoogleSync}
            title="Connect Google Cloud Sync"
            className="hidden sm:inline-flex h-7 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[11px] text-[#F5F5F5] items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Cloud className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Sync</span>
          </button>
        ) : (
          <div
            title="Cloud Firestore Sync Connected"
            className="hidden sm:inline-flex h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[11px] font-mono text-[#00D68F] items-center gap-1"
          >
            <Wifi className="w-3 h-3" />
            <span className="hidden xl:inline">Synced</span>
          </div>
        )}
      </div>
    </header>
  );
}
