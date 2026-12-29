import React, { useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Bot,
  CalendarClock,
  CandlestickChart,
  Cpu,
  Crown,
  Database,
  Flame,
  Gauge,
  LayoutDashboard,
  LineChart,
  Lock,
  Menu,
  MessageSquare,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  User,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import type { SidebarTabId } from './TerminalSidebar';
import type { SectionEvaluationResult } from '../types/admin';

interface MobileBottomNavProps {
  activeTab: SidebarTabId;
  unreadNotifications: number;
  unreadChatCount?: number;
  activeSignalsCount: number;
  isAdmin: boolean;
  sectionPolicies?: Record<string, SectionEvaluationResult>;
  onSelectTab: (tab: SidebarTabId) => void;
}

interface MoreItemDef {
  id: SidebarTabId;
  label: string;
  group: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
}

export default function MobileBottomNav({
  activeTab,
  unreadNotifications,
  unreadChatCount = 0,
  activeSignalsCount,
  isAdmin,
  sectionPolicies,
  onSelectTab,
}: MobileBottomNavProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [query, setQuery] = useState('');

  const primaryIds = new Set<SidebarTabId>(['marketwatch', 'charts', 'dashboard', 'chat']);
  const isMoreActive = moreOpen || !primaryIds.has(activeTab);

  const moreItems: MoreItemDef[] = useMemo(
    () => [
      { id: 'marketdata', label: 'Market Data', group: 'Markets', icon: Database },
      { id: 'forexheatmap', label: 'Forex Liquidity Heatmap', group: 'Markets', icon: Flame },
      { id: 'sentiment', label: 'Sentiment Analysis', group: 'Markets', icon: Gauge },
      { id: 'fusion', label: 'AH Fusion Engine', group: 'Markets', icon: Cpu },
      { id: 'signals', label: 'Trading Signals', group: 'Trading', icon: Activity, badge: activeSignalsCount || undefined },
      { id: 'journal', label: 'LIVE ANALYTICS', group: 'Trading', icon: BookOpen },
      { id: 'calendar', label: 'Economic Calendar', group: 'Trading', icon: CalendarClock },
      { id: 'assistant', label: 'AI Assistant', group: 'AI & Tools', icon: Bot },
      { id: 'analysis', label: 'AI Analysis', group: 'AI & Tools', icon: Sparkles },
      { id: 'indicators', label: 'Indicators', group: 'AI & Tools', icon: SlidersHorizontal },
      { id: 'chartsettings', label: 'Chart Settings', group: 'AI & Tools', icon: Wrench },
      { id: 'chat', label: 'Chat & Status', group: 'Community', icon: MessageSquare, badge: unreadChatCount || undefined },
      { id: 'vipchat', label: 'VIP CHAT', group: 'Community', icon: Crown },
      { id: 'vip', label: 'Traders & Meetings', group: 'Community', icon: Sparkles },
      { id: 'profile', label: 'Your Profile', group: 'Account', icon: User },
      { id: 'notifications', label: 'Notifications', group: 'Account', icon: Bell, badge: unreadNotifications || undefined },
      { id: 'settings', label: 'Settings & Support', group: 'Account', icon: Settings },
      { id: 'dashboard', label: 'Account Overview', group: 'Account', icon: LayoutDashboard },
    ],
    [activeSignalsCount, unreadChatCount, unreadNotifications]
  );

  const visibleMoreItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return moreItems.filter((item) => {
      if (!isAdmin && sectionPolicies?.[item.id]?.effectiveMode === 'HIDDEN') {
        return false;
      }
      if (q && !item.label.toLowerCase().includes(q) && !item.group.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [moreItems, isAdmin, sectionPolicies, query]);

  const groupedItems = useMemo(() => {
    const map = new Map<string, MoreItemDef[]>();
    for (const item of visibleMoreItems) {
      const list = map.get(item.group) || [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [visibleMoreItems]);

  const primaryButtons: Array<{
    id: SidebarTabId;
    ariaLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'marketwatch', ariaLabel: 'Live Market', icon: CandlestickChart },
    { id: 'charts', ariaLabel: 'Live Chart', icon: LineChart },
    { id: 'dashboard', ariaLabel: 'Account', icon: Wallet },
    { id: 'chat', ariaLabel: 'Chat', icon: MessageSquare },
  ];

  const handleNav = (id: SidebarTabId) => {
    setMoreOpen(false);
    setQuery('');
    onSelectTab(id);
  };

  return (
    <>
      {moreOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm lg:hidden flex items-end"
          onClick={() => setMoreOpen(false)}
        >
          <div
            role="dialog"
            aria-label="More navigation options"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-h-[82dvh] bg-[#0D0D0D] border-t border-[#302719] rounded-t-3xl flex flex-col overflow-hidden pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 rounded-full bg-[#302719]" />
            </div>

            <div className="px-4 pb-3 flex items-center justify-between gap-3 border-b border-[#302719] shrink-0">
              <h2 className="font-display text-base font-bold text-[#F5D76E]">More</h2>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMoreOpen(false)}
                className="min-w-[40px] min-h-[40px] rounded-full bg-[#151515] text-[#A6A6A6] hover:text-[#F5F5F5] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 pt-3 pb-2 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-[#A6A6A6] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search features..."
                  className="w-full h-10 pl-9 pr-9 rounded-xl bg-[#050505] border border-[#302719] focus:border-[#D4AF37] outline-none text-sm text-[#F5F5F5]"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A6A6A6] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-3 space-y-4">
              {groupedItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#A6A6A6]">No matching options.</div>
              ) : (
                groupedItems.map(([group, list]) => (
                  <div key={group} className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#A6A6A6] px-1">{group}</div>
                    <div className="grid grid-cols-2 gap-2">
                      {list.map((item) => {
                        const Icon = item.icon;
                        const active = activeTab === item.id;
                        const pol = sectionPolicies?.[item.id];
                        const isLocked = Boolean(!isAdmin && pol && !pol.allowed);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleNav(item.id)}
                            className={`min-h-[48px] px-3 rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                                : 'bg-[#121212] text-[#F5F5F5] border border-[#302719]/80 hover:border-[#D4AF37]/60'
                            }`}
                          >
                            <Icon
                              className={`w-4 h-4 shrink-0 ${active ? 'text-[#050505]' : 'text-[#D4AF37]'}`}
                            />
                            <span className="text-xs font-medium leading-tight truncate flex-1">
                              {item.label}
                            </span>
                            {isLocked ? (
                              <Lock className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#050505]' : 'text-[#D4AF37]'}`} />
                            ) : item.badge !== undefined && item.badge > 0 ? (
                              <span
                                className={`text-[10px] font-mono font-bold tabular-nums shrink-0 ${
                                  active ? 'text-[#050505]' : 'text-[#F5D76E]'
                                }`}
                              >
                                {item.badge > 99 ? '99+' : item.badge}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fixed 5-Icon User Mobile Bottom Navigation Bar (Icons Only, No Text Labels) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0D0D0D]/95 backdrop-blur-md border-t border-[#302719] grid grid-cols-5 items-center h-[calc(48px+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] px-0.5 overflow-hidden select-none"
      >
        {primaryButtons.map(({ id, ariaLabel, icon: Icon }) => {
          const active = activeTab === id && !moreOpen;
          return (
            <button
              key={id}
              type="button"
              aria-label={ariaLabel}
              aria-current={active ? 'page' : undefined}
              onClick={() => handleNav(id)}
              className="relative min-h-[44px] h-full w-full flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
            >
              <span
                className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                  active
                    ? 'bg-[#D4AF37]/20 text-[#F5D76E]'
                    : 'text-[#8E8E8E] hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="w-[20px] h-[20px]" />
                {id === 'chat' && unreadChatCount > 0 && !active && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-extrabold leading-[16px] text-center">
                    {unreadChatCount > 99 ? '99+' : unreadChatCount}
                  </span>
                )}
              </span>
              {active && (
                <span className="absolute bottom-1 w-4 h-[2px] rounded-full bg-[#D4AF37]" />
              )}
            </button>
          );
        })}

        <button
          type="button"
          aria-label="More"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
          className="relative min-h-[44px] h-full w-full flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
        >
          <span
            className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors relative ${
              isMoreActive
                ? 'bg-[#D4AF37]/20 text-[#F5D76E]'
                : 'text-[#8E8E8E] hover:text-[#F5F5F5]'
            }`}
          >
            <Menu className="w-[20px] h-[20px]" />
            {unreadNotifications > 0 && !moreOpen && (
              <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-[#D4AF37]" />
            )}
          </span>
          {isMoreActive && (
            <span className="absolute bottom-1 w-4 h-[2px] rounded-full bg-[#D4AF37]" />
          )}
        </button>
      </nav>
    </>
  );
}
