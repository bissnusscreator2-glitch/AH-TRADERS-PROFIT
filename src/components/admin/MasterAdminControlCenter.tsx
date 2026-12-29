import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Bot,
  CandlestickChart,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Cloud,
  Coins,
  Cpu,
  CreditCard,
  Crown,
  Database,
  FileCheck2,
  Flame,
  Globe,
  HardDrive,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  Calendar,
  Megaphone,
  Menu,
  MessageSquare,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Search,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Sliders,
  SlidersHorizontal,
  Terminal,
  TrendingUp,
  Unlock,
  Users,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { AdminPermissionKey, AdminRoleId, DiagnosticLogEntry } from '../../types/admin';
import {
  ActivityMonitorModule,
  AnalyticsModule,
  MasterDashboardModule,
  RevenueAnalyticsModule,
} from './AdminOverviewModules';
import {
  FullAppUnlockModule,
  PackagesModule,
  PaymentMethodsModule,
  PaymentVerificationModule,
  TerminalControlModule,
} from './AdminAccessPaymentModules';
import AdminAiSelectionsModule from './AdminAiSelectionsModule';
import AdminAiManagementSuite from './AdminAiManagementSuite';
import AdminStrategyEngineControl from './AdminStrategyEngineControl';
import AdminOllamaManager from './AdminOllamaManager';
import {
  AccessOverrideRulesModule,
  BulkUserActionsModule,
  UserGroupsModule,
  UserManagementModule,
} from './AdminUserModules';
import {
  ChartsIndicatorsToolsModule,
  InstrumentsManagerModule,
  ProvidersCenterModule,
} from './AdminMarketModules';
import {
  AiAnalysisControlModule,
  AnnouncementsModule,
  BroadcastNotificationsModule,
  SignalsManagementModule,
  SupportCenterModule,
} from './AdminAiCommsModules';
import {
  BackupRecoveryModule,
  BrandingSettingsModule,
  DiagnosticsHealthAuditModule,
  GlobalAdminSearchModule,
  MaintenanceModeModule,
  RolesPermissionsModule,
  SecurityCenterModule,
} from './AdminSystemModules';
import { AdminFirebaseModule } from './AdminFirebaseModule';
import { AdminMeetingModule } from './AdminMeetingModule';
import { AdminAiLockModule } from './AdminAiLockModule';
import { AdminUserChatSupportModule } from './AdminUserChatSupportModule';
import { AdminNormalChatControlModule } from './AdminNormalChatControlModule';
import { AdminLockPaidByUidModule } from './AdminLockPaidByUidModule';
import AdminIdeWorkspace from './AdminIdeWorkspace';
import AdminConnectivityCenter from './AdminConnectivityCenter';
import AdminPerformanceCenter from './AdminPerformanceCenter';
import AdminLiveAccountsModule from './AdminLiveAccountsModule';
import AdminLoginSignInModule from './AdminLoginSignInModule';
import AdminSubscriptionControlModule from './AdminSubscriptionControlModule';
import AdminAiBrainControl from './AdminAiBrainControl';

interface MasterAdminControlCenterProps {
  adminRole?: AdminRoleId;
  permissions?: AdminPermissionKey[];
  syncVersion?: number;
  onLockConsole: () => void;
  onPolicyUpdated: () => void;
  onActiveModuleChange?: (moduleId: string) => void;
}

interface AdminModuleDef {
  id: string;
  num: string;
  label: string;
  group: string;
  perm: AdminPermissionKey;
  icon: React.ComponentType<{ className?: string }>;
}

const ALL_MODULES: AdminModuleDef[] = [
  { id: '01_dashboard', num: '01', label: 'Master Dashboard', group: 'Overview', perm: 'overview.view', icon: LayoutDashboard },
  { id: '02_analytics', num: '02', label: 'Live Analytics', group: 'Overview', perm: 'analytics.view', icon: BarChart3 },
  { id: '03_activity', num: '03', label: 'Activity Monitor', group: 'Overview', perm: 'logs.view', icon: Activity },
  { id: '04_revenue', num: '04', label: 'Revenue & Ledger', group: 'Overview', perm: 'payments.view', icon: Wallet },

  { id: '05_terminal_control', num: '05', label: 'Terminal Control', group: 'Access & Payments', perm: 'terminal.control', icon: Terminal },
  { id: '06_lock_ah', num: '06', label: 'Lock AH Control', group: 'Access & Payments', perm: 'lock.manage', icon: Lock },
  { id: '06b_lock_paid_uid', num: '06B', label: 'LOCK / PAID BY UID', group: 'Access & Payments', perm: 'lock.manage', icon: KeyRound },
  { id: '07_payments', num: '07', label: 'Payment Queue', group: 'Access & Payments', perm: 'payments.verify', icon: FileCheck2 },
  { id: '08_payment_methods', num: '08', label: 'Payment Methods', group: 'Access & Payments', perm: 'payment_methods.manage', icon: CreditCard },
  { id: '09_packages', num: '09', label: 'Packages & Plans', group: 'Access & Payments', perm: 'packages.manage', icon: Package },
  { id: '09b_subscriptions', num: '09B', label: 'Subscriptions & Access', group: 'Access & Payments', perm: 'packages.manage', icon: Crown },
  { id: '10_full_access', num: '10', label: 'Full App Unlock', group: 'Access & Payments', perm: 'users.full_access', icon: Unlock },

  { id: '11_users', num: '11', label: 'User Management', group: 'Users & VIP', perm: 'users.view', icon: Users },
  { id: '12_vip_members', num: '12', label: 'VIP & Paid Users', group: 'Users & VIP', perm: 'users.manage', icon: Crown },
  { id: '13_bulk_users', num: '13', label: 'Bulk Actions', group: 'Users & VIP', perm: 'users.bulk', icon: CheckSquare },
  { id: '14_overrides', num: '14', label: 'User Overrides', group: 'Users & VIP', perm: 'users.manage', icon: Sliders },
  { id: '14b_groups', num: '14B', label: 'User Groups', group: 'Users & VIP', perm: 'users.manage', icon: Users },

  { id: '15_crypto', num: '15', label: 'Crypto Coins', group: 'Markets & Tools', perm: 'markets.manage', icon: Coins },
  { id: '16_forex', num: '16', label: 'Forex / Gold Pairs', group: 'Markets & Tools', perm: 'markets.manage', icon: Globe },
  { id: '17_providers', num: '17', label: 'Market Providers', group: 'Markets & Tools', perm: 'providers.manage', icon: Server },
  { id: '17b_live_accounts', num: '17B', label: 'LIVE ACCOUNTS', group: 'Markets & Tools', perm: 'providers.manage', icon: Wallet },
  { id: '18_timeframes', num: '18', label: 'Charts & TFs', group: 'Markets & Tools', perm: 'tools.manage', icon: CandlestickChart },
  { id: '19_indicators', num: '19', label: 'Indicators Control', group: 'Markets & Tools', perm: 'tools.manage', icon: SlidersHorizontal },
  { id: '20_tools', num: '20', label: 'Trading Tools', group: 'Markets & Tools', perm: 'tools.manage', icon: Wrench },

  { id: '21_ai_control', num: '21', label: 'AI & ICT Engine', group: 'AI & Comms', perm: 'ai.manage', icon: Bot },
  { id: '22_signals', num: '22', label: 'Signals & Alerts', group: 'AI & Comms', perm: 'signals.manage', icon: TrendingUp },
  { id: '23_announcements', num: '23', label: 'Announcements', group: 'AI & Comms', perm: 'comms.manage', icon: Megaphone },
  { id: '24_broadcasts', num: '24', label: 'Push Broadcasts', group: 'AI & Comms', perm: 'comms.manage', icon: Bell },
  { id: '24b_meeting', num: '24B', label: 'Meeting Room', group: 'AI & Comms', perm: 'comms.manage', icon: Radio },
  { id: '25_support', num: '25', label: 'Support Tickets', group: 'AI & Comms', perm: 'comms.manage', icon: LifeBuoy },
  { id: '25b_user_chat_support', num: '25B', label: 'USER CHAT SUPPORT', group: 'AI & Comms', perm: 'comms.manage', icon: MessageSquare },
  { id: '25c_vip_chat_control', num: '25C', label: 'CHAT & GROUPS', group: 'AI & Comms', perm: 'lock.manage', icon: MessageSquare },

  { id: '26_branding', num: '26', label: 'App Branding', group: 'System & Security', perm: 'settings.manage', icon: Settings },
  { id: '27_maintenance', num: '27', label: 'Maintenance Mode', group: 'System & Security', perm: 'maintenance.manage', icon: Wrench },
  { id: '28_security', num: '28', label: 'Security & PIN', group: 'System & Security', perm: 'security.manage', icon: Shield },
  { id: '28b_login_signin', num: '28B', label: 'LOGIN + SIGN-IN', group: 'System & Security', perm: 'security.manage', icon: KeyRound },
  { id: '29_roles', num: '29', label: 'RBAC Staff Roles', group: 'System & Security', perm: 'roles.manage', icon: ShieldCheck },
  { id: '30_diagnostics', num: '30', label: 'AH Errors', group: 'System & Security', perm: 'logs.view', icon: AlertTriangle },
  { id: '31_health', num: '31', label: 'System Health', group: 'System & Security', perm: 'health.view', icon: HeartPulse },
  { id: '32_audit', num: '32', label: 'Audit Logs', group: 'System & Security', perm: 'logs.view', icon: FileCheck2 },
  { id: '33_backups', num: '33', label: 'Backup & Restore', group: 'System & Security', perm: 'backup.manage', icon: Database },
  { id: '34_search', num: '34', label: 'Global Search', group: 'System & Security', perm: 'overview.view', icon: Search },
  { id: '35_firebase', num: '35', label: 'Firebase & Cloud Sync', group: 'System & Security', perm: 'settings.manage', icon: Cloud },
  { id: '36_lock_ai', num: '36', label: 'LOCK AI', group: 'LOCK AI', perm: 'lock.manage', icon: Bot },
  { id: '36b_chart_ai', num: '36B', label: 'Chart AI Settings', group: 'LOCK AI', perm: 'lock.manage', icon: Sliders },
  { id: '36c_trade_setups', num: '36C', label: 'AI Trades Setups', group: 'LOCK AI', perm: 'lock.manage', icon: CandlestickChart },
  { id: '36d_sentiment_settings', num: '36D', label: 'Sentiment Analysis Settings', group: 'LOCK AI', perm: 'lock.manage', icon: TrendingUp },
  { id: '36e_calendar_settings', num: '36E', label: 'Economic Calendar Settings', group: 'LOCK AI', perm: 'lock.manage', icon: Calendar },
  { id: '36f_ai_error_monitor', num: '36F', label: 'AI Error Monitor & Auto Repair', group: 'LOCK AI', perm: 'lock.manage', icon: AlertTriangle },
  { id: 'ai_brain', num: 'BRN', label: 'AI BRAIN', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: Cpu },
  { id: 'ai_providers', num: 'AI', label: 'AI PROVIDERS', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: Server },
  { id: 'ai_ollama_manager', num: 'AI', label: 'OLLAMA & MODEL LIBRARY', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: HardDrive },
  { id: 'ai_selections', num: 'AI', label: 'AI SELECTIONS', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: Cpu },
  { id: 'ai_model_registry', num: 'AI', label: 'MODEL REGISTRY', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: Database },
  { id: 'ai_provider_health', num: 'AI', label: 'PROVIDER HEALTH', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: HeartPulse },
  { id: 'ai_usage_monitor', num: 'AI', label: 'AI USAGE MONITOR', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: Activity },
  { id: 'multi_strategy_engine', num: 'MS', label: 'MULTI-STRATEGY ENGINE', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: SlidersHorizontal },
  { id: 'ai_performance_center', num: 'PF', label: 'AI PERFORMANCE CENTER', group: 'AI MANAGEMENT', perm: 'lock.manage', icon: BarChart3 },
  { id: 'ah_admin_ide', num: 'IDE', label: 'AH ADMIN IDE', group: 'DEVELOPMENT', perm: 'lock.manage', icon: Terminal },
  { id: 'connectivity_center', num: 'CON', label: 'Brokers & WebSockets', group: 'DEVELOPMENT', perm: 'providers.manage', icon: Radio },
];

export default function MasterAdminControlCenter({
  adminRole = 'SUPER_ADMIN',
  permissions,
  syncVersion = 0,
  onLockConsole,
  onPolicyUpdated,
  onActiveModuleChange,
}: MasterAdminControlCenterProps) {
  const allowedModules = useMemo(() => {
    if (!permissions || permissions.length === 0 || adminRole === 'SUPER_ADMIN') {
      return ALL_MODULES;
    }
    const set = new Set(permissions);
    return ALL_MODULES.filter((m) => set.has(m.perm));
  }, [adminRole, permissions]);

  const [activeModule, setActiveModule] = useState<string>(
    () => allowedModules[0]?.id || '01_dashboard'
  );
  useEffect(() => {
    onActiveModuleChange?.(activeModule);
  }, [activeModule, onActiveModuleChange]);
  const isIdeMode = activeModule === 'ah_admin_ide';
  const [headerQuery, setHeaderQuery] = useState('');
  const [mobileNavQuery, setMobileNavQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ah_admin_sidebar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [unresolvedErrorsCount, setUnresolvedErrorsCount] = useState(0);
  const [unreadSupportCount, setUnreadSupportCount] = useState(0);
  const [openAiMonitorCount, setOpenAiMonitorCount] = useState(0);

  const canViewDiagnostics =
    adminRole === 'SUPER_ADMIN' || !permissions || permissions.includes('logs.view');
  const canManageComms =
    adminRole === 'SUPER_ADMIN' || !permissions || permissions.includes('comms.manage');
  const canManageLock =
    adminRole === 'SUPER_ADMIN' || !permissions || permissions.includes('lock.manage');

  const refreshErrorCount = useCallback(async () => {
    if (!canViewDiagnostics) return;
    try {
      const res = await apiFetch<{ diagnostics: DiagnosticLogEntry[] }>('/api/admin-center/diagnostics');
      const count = (res.diagnostics || []).filter((d) => !d.resolved && d.severity === 'ERROR').length;
      setUnresolvedErrorsCount(count);
    } catch {
      // ignore polling error
    }
  }, [canViewDiagnostics]);

  const refreshSupportCount = useCallback(async () => {
    if (!canManageComms) return;
    try {
      const res = await apiFetch<{ counts?: { unreadTotal?: number } }>('/api/admin/support/conversations');
      setUnreadSupportCount(res.counts?.unreadTotal ?? 0);
    } catch {
      // ignore polling error
    }
  }, [canManageComms]);

  const refreshAiMonitorCount = useCallback(async () => {
    if (!canManageLock) return;
    try {
      const res = await apiFetch<{ counts?: { open?: number } }>('/api/admin/ai-monitor/errors?status=OPEN');
      setOpenAiMonitorCount(res.counts?.open ?? 0);
    } catch {
      // ignore polling error
    }
  }, [canManageLock]);

  useEffect(() => {
    void refreshErrorCount();
    void refreshSupportCount();
    void refreshAiMonitorCount();
    const timer = setInterval(() => {
      void refreshErrorCount();
      void refreshSupportCount();
      void refreshAiMonitorCount();
    }, 30_000);
    const onSupEv = () => void refreshSupportCount();
    const onAiMonEv = () => void refreshAiMonitorCount();
    const onAdminSync = () => {
      void refreshErrorCount();
      void refreshSupportCount();
      void refreshAiMonitorCount();
    };
    window.addEventListener('ah:support-event', onSupEv);
    window.addEventListener('ah:ai-error-monitor', onAiMonEv);
    window.addEventListener('ah:ai-quota-updated', onAiMonEv);
    window.addEventListener('ah:admin-state-updated', onAdminSync);
    return () => {
      clearInterval(timer);
      window.removeEventListener('ah:support-event', onSupEv);
      window.removeEventListener('ah:ai-error-monitor', onAiMonEv);
      window.removeEventListener('ah:ai-quota-updated', onAiMonEv);
      window.removeEventListener('ah:admin-state-updated', onAdminSync);
    };
  }, [refreshErrorCount, refreshSupportCount, refreshAiMonitorCount, syncVersion]);

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('ah_admin_sidebar_collapsed_v1', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleGroupCollapsed = (groupName: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }));
  };

  const groups = useMemo(() => {
    const map = new Map<string, AdminModuleDef[]>();
    for (const m of allowedModules) {
      const list = map.get(m.group) || [];
      list.push(m);
      map.set(m.group, list);
    }
    return Array.from(map.entries());
  }, [allowedModules]);

  const formatMobileGroupLabel = (groupName: string) => {
    switch (groupName) {
      case 'LOCK AI':
        return 'Lock AI';
      case 'AI MANAGEMENT':
        return 'AI Management';
      case 'DEVELOPMENT':
        return 'Development';
      default:
        return groupName;
    }
  };

  const filteredMobileGroups = useMemo(() => {
    const q = mobileNavQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map(([groupName, mods]) => [
        groupName,
        mods.filter(
          (m) =>
            m.label.toLowerCase().includes(q) ||
            m.group.toLowerCase().includes(q) ||
            formatMobileGroupLabel(m.group).toLowerCase().includes(q)
        ),
      ] as [string, AdminModuleDef[]])
      .filter(([, mods]) => mods.length > 0);
  }, [groups, mobileNavQuery]);

  const renderModule = () => {
    switch (activeModule) {
      case '01_dashboard':
        return <MasterDashboardModule onJumpModule={setActiveModule} onPolicyUpdated={onPolicyUpdated} />;
      case '02_analytics':
        return <AnalyticsModule />;
      case '03_activity':
        return <ActivityMonitorModule />;
      case '04_revenue':
        return <RevenueAnalyticsModule />;
      case '05_terminal_control':
        return <TerminalControlModule onPolicyUpdated={onPolicyUpdated} />;
      case '06_lock_ah':
        return <TerminalControlModule lockAhFocus onPolicyUpdated={onPolicyUpdated} />;
      case '06b_lock_paid_uid':
        return <AdminLockPaidByUidModule onPolicyUpdated={onPolicyUpdated} />;
      case '07_payments':
        return <PaymentVerificationModule onPolicyUpdated={onPolicyUpdated} />;
      case '08_payment_methods':
        return <PaymentMethodsModule onPolicyUpdated={onPolicyUpdated} />;
      case '09_packages':
        return <PackagesModule onPolicyUpdated={onPolicyUpdated} />;
      case '09b_subscriptions':
        return <AdminSubscriptionControlModule onPolicyUpdated={onPolicyUpdated} />;
      case '10_full_access':
        return <FullAppUnlockModule onPolicyUpdated={onPolicyUpdated} />;
      case '11_users':
        return <UserManagementModule onPolicyUpdated={onPolicyUpdated} />;
      case '12_vip_members':
        return <UserManagementModule vipOnly onPolicyUpdated={onPolicyUpdated} />;
      case '13_bulk_users':
        return <BulkUserActionsModule onPolicyUpdated={onPolicyUpdated} />;
      case '14_overrides':
        return <AccessOverrideRulesModule onPolicyUpdated={onPolicyUpdated} />;
      case '14b_groups':
        return <UserGroupsModule onPolicyUpdated={onPolicyUpdated} />;
      case '15_crypto':
        return <InstrumentsManagerModule key="CRYPTO" categoryFilter="CRYPTO" onPolicyUpdated={onPolicyUpdated} />;
      case '16_forex':
        return <InstrumentsManagerModule key="FOREX_ALL" categoryFilter="FOREX_ALL" onPolicyUpdated={onPolicyUpdated} />;
      case '17_providers':
        return <ProvidersCenterModule />;
      case '17b_live_accounts':
        return <AdminLiveAccountsModule onPolicyUpdated={onPolicyUpdated} />;
      case '18_timeframes':
        return <ChartsIndicatorsToolsModule activeView="18_timeframes" onPolicyUpdated={onPolicyUpdated} />;
      case '19_indicators':
        return <ChartsIndicatorsToolsModule activeView="19_indicators" onPolicyUpdated={onPolicyUpdated} />;
      case '20_tools':
        return <ChartsIndicatorsToolsModule activeView="20_tools" onPolicyUpdated={onPolicyUpdated} />;
      case '21_ai_control':
        return <AiAnalysisControlModule onPolicyUpdated={onPolicyUpdated} />;
      case '22_signals':
        return <SignalsManagementModule />;
      case '23_announcements':
        return <AnnouncementsModule onPolicyUpdated={onPolicyUpdated} />;
      case '24_broadcasts':
        return <BroadcastNotificationsModule />;
      case '24b_meeting':
        return <AdminMeetingModule onPolicyUpdated={onPolicyUpdated} />;
      case '25_support':
        return <SupportCenterModule />;
      case '25b_user_chat_support':
        return <AdminUserChatSupportModule onUnreadChanged={setUnreadSupportCount} />;
      case '25c_vip_chat_control':
        return <AdminNormalChatControlModule onPolicyUpdated={onPolicyUpdated} />;
      case '26_branding':
        return <BrandingSettingsModule onPolicyUpdated={onPolicyUpdated} />;
      case '27_maintenance':
        return <MaintenanceModeModule onPolicyUpdated={onPolicyUpdated} />;
      case '28_security':
        return <SecurityCenterModule />;
      case '28b_login_signin':
        return <AdminLoginSignInModule />;
      case '29_roles':
        return <RolesPermissionsModule />;
      case '30_diagnostics':
        return (
          <DiagnosticsHealthAuditModule
            mode="30_diagnostics"
            onErrorsUpdated={refreshErrorCount}
            onJumpModule={setActiveModule}
          />
        );
      case '31_health':
        return <DiagnosticsHealthAuditModule mode="31_health" />;
      case '32_audit':
        return <DiagnosticsHealthAuditModule mode="32_audit" />;
      case '33_backups':
        return <BackupRecoveryModule onPolicyUpdated={onPolicyUpdated} />;
      case '34_search':
        return <GlobalAdminSearchModule initialQuery={headerQuery} onJumpModule={setActiveModule} />;
      case '35_firebase':
        return <AdminFirebaseModule />;
      case '36_lock_ai':
        return <AdminAiLockModule onPolicyUpdated={onPolicyUpdated} initialTab="ACCESS" />;
      case '36b_chart_ai':
        return <AdminAiLockModule onPolicyUpdated={onPolicyUpdated} initialTab="CHART_AI" />;
      case '36c_trade_setups':
        return <AdminAiLockModule onPolicyUpdated={onPolicyUpdated} initialTab="TRADE_SETUPS" />;
      case '36d_sentiment_settings':
        return <AdminAiLockModule onPolicyUpdated={onPolicyUpdated} initialTab="SENTIMENT" />;
      case '36e_calendar_settings':
        return <AdminAiLockModule onPolicyUpdated={onPolicyUpdated} initialTab="CALENDAR" />;
      case '36f_ai_error_monitor':
        return <AdminAiLockModule onPolicyUpdated={onPolicyUpdated} initialTab="ERROR_MONITOR" />;
      case 'ai_brain':
        return <AdminAiBrainControl />;
      case 'ai_providers':
        return <AdminAiManagementSuite view="PROVIDERS" onJumpModule={setActiveModule} />;
      case 'ai_ollama_manager':
        return <AdminOllamaManager onJumpModule={setActiveModule} />;
      case 'ai_selections':
        return <AdminAiSelectionsModule />;
      case 'ai_model_registry':
        return <AdminAiManagementSuite view="MODELS" onJumpModule={setActiveModule} />;
      case 'ai_provider_health':
        return <AdminAiManagementSuite view="HEALTH" onJumpModule={setActiveModule} />;
      case 'ai_usage_monitor':
        return <AdminAiManagementSuite view="USAGE" onJumpModule={setActiveModule} />;
      case 'multi_strategy_engine':
        return <AdminStrategyEngineControl />;
      case 'ai_performance_center':
        return <AdminPerformanceCenter />;
      case 'ah_admin_ide':
        return <AdminIdeWorkspace />;
      case 'connectivity_center':
        return <AdminConnectivityCenter />;
      default:
        return <MasterDashboardModule onJumpModule={setActiveModule} onPolicyUpdated={onPolicyUpdated} />;
    }
  };

  const renderSidebarBody = (isCompact: boolean, onSelectDone?: () => void, filterQuery = '') => {
    const q = filterQuery.trim().toLowerCase();
    const filteredGroups = q
      ? groups
          .map(([groupName, mods]) => [
            groupName,
            mods.filter(
              (m) =>
                m.label.toLowerCase().includes(q) ||
                m.num.toLowerCase().includes(q) ||
                m.group.toLowerCase().includes(q)
            ),
          ] as [string, AdminModuleDef[]])
          .filter(([, mods]) => mods.length > 0)
      : groups;

    return (
    <div className="space-y-2.5">
      {filteredGroups.map(([groupName, mods]) => {
        const isGroupClosed = !isCompact && !q && Boolean(collapsedGroups[groupName]);
        return (
          <div key={groupName} className="space-y-1">
            {isCompact ? (
              <div className="mx-2 my-1 border-t border-[#302719]/80" title={groupName} />
            ) : (
              <button
                type="button"
                onClick={() => toggleGroupCollapsed(groupName)}
                className="w-full px-2 py-1 rounded flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6] hover:text-[#F5D76E] hover:bg-[#14120D] cursor-pointer"
              >
                <span>{groupName}</span>
                {isGroupClosed ? (
                  <ChevronRight className="w-3 h-3 text-[#D4AF37]" />
                ) : (
                  <ChevronDown className="w-3 h-3 text-[#D4AF37]" />
                )}
              </button>
            )}
            {!isGroupClosed &&
              mods.map((m) => {
                const Icon = m.icon;
                const active = activeModule === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    title={`${m.num} · ${m.label}`}
                    onClick={() => {
                      setActiveModule(m.id);
                      onSelectDone?.();
                    }}
                    className={`w-full h-8 rounded flex items-center text-xs transition-colors cursor-pointer ${
                      isCompact ? 'justify-center px-0' : 'gap-2 px-2.5'
                    } ${
                      active
                        ? 'bg-[#D4AF37] text-[#050505] font-bold'
                        : 'text-[#A6A6A6] hover:bg-[#1A1710] hover:text-[#F5D76E]'
                    }`}
                  >
                    {!isCompact && (
                      <span
                        className={`font-mono text-[10px] w-4 shrink-0 ${
                          active ? 'text-[#050505]' : 'text-[#D4AF37]'
                        }`}
                      >
                        {m.num}
                      </span>
                    )}
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    {!isCompact && <span className="truncate text-left flex-1">{m.label}</span>}
                    {!isCompact && m.id === '30_diagnostics' && unresolvedErrorsCount > 0 && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${active ? 'bg-[#050505] text-[#FF4D5A]' : 'bg-[#FF4D5A]/20 text-[#FF4D5A]'}`}>
                        {unresolvedErrorsCount}
                      </span>
                    )}
                    {!isCompact && m.id === '25b_user_chat_support' && unreadSupportCount > 0 && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${active ? 'bg-[#050505] text-[#00D68F]' : 'bg-[#00D68F]/20 text-[#00D68F]'}`}>
                        {unreadSupportCount}
                      </span>
                    )}
                    {!isCompact && m.id === '36f_ai_error_monitor' && openAiMonitorCount > 0 && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${active ? 'bg-[#050505] text-[#FBBF24]' : 'bg-[#F59E0B]/20 text-[#FBBF24]'}`}>
                        {openAiMonitorCount}
                      </span>
                    )}
                  </button>
                );
              })}
          </div>
        );
      })}
    </div>
  );
  };

  return (
    <div className={`ah-admin-shell w-full flex-1 min-h-0 h-full flex flex-col overflow-hidden ${isIdeMode ? 'p-1.5 sm:p-2 gap-2' : 'p-2.5 sm:p-4 gap-3'}`}>
      {/* Top Admin Command Bar */}
      <div className={`shrink-0 bg-[#0D0D0D] border border-[#302719] rounded-lg flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 ${isIdeMode ? 'px-3 py-2' : 'p-3 sm:p-3.5'}`}>
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
            className="hidden lg:flex h-9 w-9 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#D4AF37] items-center justify-center cursor-pointer shrink-0"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
          <div className="w-9 h-9 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/50 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-[#D4AF37]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-sm sm:text-base lg:text-lg font-bold text-[#F5D76E] truncate">
                AH TRADING · MASTER ADMIN CONTROL CENTER
              </h1>
              <span className="px-2 py-0.5 rounded bg-[#1A1710] border border-[#D4AF37]/50 font-mono text-[10px] text-[#F5D76E] shrink-0">
                {adminRole}
              </span>
            </div>
            <p className="text-[11px] text-[#A6A6A6] truncate">
              {allowedModules.length} Centralized Enterprise Administration Modules · Zero-Damage Live Control
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setActiveModule('34_search');
            }}
            className="relative flex-1 sm:flex-initial min-w-0"
          >
            <Search className="w-3.5 h-3.5 text-[#D4AF37] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={headerQuery}
              onChange={(e) => setHeaderQuery(e.target.value)}
              placeholder="Global Admin Search..."
              className="h-8 w-full sm:w-56 pl-8 pr-2.5 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] outline-none text-xs text-[#F5F5F5]"
            />
          </form>

          <button
            type="button"
            onClick={onLockConsole}
            className="h-8 px-3 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 hover:bg-[#FF4D5A]/20 text-xs font-mono text-[#FF4D5A] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Lock Admin</span>
          </button>
        </div>
      </div>

      {/* Mobile More Bottom Sheet (Matches User Mobile More 2-Column Grid Design) */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm lg:hidden flex items-end"
          onClick={() => setMobileNavOpen(false)}
        >
          <div
            role="dialog"
            aria-label="More admin options"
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
                onClick={() => setMobileNavOpen(false)}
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
                  value={mobileNavQuery}
                  onChange={(e) => setMobileNavQuery(e.target.value)}
                  placeholder="Search admin modules..."
                  className="w-full h-10 pl-9 pr-9 rounded-xl bg-[#050505] border border-[#302719] focus:border-[#D4AF37] outline-none text-sm text-[#F5F5F5]"
                />
                {mobileNavQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setMobileNavQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-3 space-y-4">
              {filteredMobileGroups.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#A6A6A6]">No matching modules.</div>
              ) : (
                filteredMobileGroups.map(([groupName, mods]) => (
                  <div key={groupName} className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#A6A6A6] px-1">
                      {formatMobileGroupLabel(groupName)}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {mods.map((m) => {
                        const Icon = m.icon;
                        const active = activeModule === m.id;
                        const badgeCount =
                          m.id === '30_diagnostics'
                            ? unresolvedErrorsCount
                            : m.id === '25b_user_chat_support'
                            ? unreadSupportCount
                            : m.id === '36f_ai_error_monitor'
                            ? openAiMonitorCount
                            : 0;
                        const badgeColor =
                          m.id === '30_diagnostics'
                            ? 'text-[#FF4D5A]'
                            : m.id === '25b_user_chat_support'
                            ? 'text-[#00D68F]'
                            : 'text-[#FBBF24]';
                        return (
                          <button
                            key={m.id}
                            type="button"
                            title={m.label}
                            aria-label={m.label}
                            aria-current={active ? 'page' : undefined}
                            onClick={() => {
                              setActiveModule(m.id);
                              setMobileNavOpen(false);
                              setMobileNavQuery('');
                            }}
                            className={`min-w-0 min-h-[48px] px-3 rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer active:scale-[0.98] ${
                              active
                                ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                                : 'bg-[#121212] text-[#F5F5F5] border border-[#302719]/80 hover:border-[#D4AF37]/60'
                            }`}
                          >
                            <Icon
                              className={`w-4 h-4 shrink-0 ${active ? 'text-[#050505]' : 'text-[#D4AF37]'}`}
                            />
                            <span className="text-xs font-medium leading-tight truncate flex-1">
                              {m.label}
                            </span>
                            {badgeCount > 0 && (
                              <span
                                className={`text-[10px] font-mono font-bold tabular-nums shrink-0 ${
                                  active ? 'text-[#050505]' : badgeColor
                                }`}
                              >
                                {badgeCount > 99 ? '99+' : badgeCount}
                              </span>
                            )}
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

      {/* Full-Screen Split: Independent Scrollable Left Admin Navigation + Full-Width Module Workspace */}
      <div className={`flex-1 min-h-0 flex flex-col lg:flex-row items-stretch w-full min-w-0 overflow-hidden ${isIdeMode ? 'gap-2' : 'gap-3'}`}>
        <aside
          className={`hidden lg:flex flex-col shrink-0 h-full min-h-0 bg-[#0D0D0D] border border-[#302719] rounded-lg p-2.5 overflow-y-auto overscroll-contain transition-all duration-200 ${
            sidebarCollapsed ? 'w-16' : isIdeMode ? 'w-56' : 'w-64 xl:w-72'
          }`}
        >
          <div className={`flex items-center pb-2 mb-2 border-b border-[#302719] shrink-0 ${sidebarCollapsed ? 'justify-center' : 'justify-between px-1'}`}>
            {!sidebarCollapsed && (
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#F5D76E]">
                Navigation ({allowedModules.length})
              </span>
            )}
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title={sidebarCollapsed ? 'Expand Navigation Sidebar' : 'Collapse Navigation Sidebar'}
              className="p-1 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#D4AF37] cursor-pointer"
            >
              {sidebarCollapsed ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pr-0.5">
            {renderSidebarBody(sidebarCollapsed)}
          </div>
        </aside>

        <section
          className={`flex-1 min-w-0 min-h-0 h-full w-full overflow-x-hidden pb-[calc(58px+env(safe-area-inset-bottom))] lg:pb-0 ${
            isIdeMode ? 'overflow-hidden flex flex-col' : 'overflow-y-auto overscroll-contain pr-0.5'
          }`}
        >
          {renderModule()}
        </section>
      </div>

      {/* Mobile Fixed 4-Icon Bottom Navigation Bar (< lg): Icons Only, No Text Labels */}
      {(() => {
        const controlId = allowedModules.some((m) => m.id === '06_lock_ah')
          ? '06_lock_ah'
          : allowedModules.some((m) => m.id === '05_terminal_control')
          ? '05_terminal_control'
          : '01_dashboard';

        const primaryItems = [
          { id: '15_crypto', ariaLabel: 'Crypto Coins', icon: Flame },
          { id: '16_forex', ariaLabel: 'Forex and Gold', icon: Globe },
          { id: controlId, ariaLabel: 'AH Control', icon: ShieldCheck },
        ].filter((item) => allowedModules.some((m) => m.id === item.id));

        const totalCols = primaryItems.length + 1;
        const gridColsClass =
          totalCols === 4 ? 'grid-cols-4' : totalCols === 3 ? 'grid-cols-3' : totalCols === 2 ? 'grid-cols-2' : 'grid-cols-1';
        const activeInMore = !primaryItems.some((item) => item.id === activeModule);
        const activeModLabel = activeInMore
          ? allowedModules.find((m) => m.id === activeModule)?.label
          : undefined;

        return (
          <nav
            aria-label="Mobile Admin Navigation"
            className={`lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0D0D0D]/95 backdrop-blur-md border-t border-[#302719] px-2 h-[calc(54px+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] grid ${gridColsClass} items-center overflow-hidden select-none`}
          >
            {primaryItems.map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id && !mobileNavOpen;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-label={item.ariaLabel}
                  aria-current={active ? 'page' : undefined}
                  title={item.ariaLabel}
                  onClick={() => {
                    setMobileNavOpen(false);
                    setActiveModule(item.id);
                  }}
                  className="relative min-h-[44px] h-full w-full flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
                >
                  <span
                    className={`w-11 h-10 rounded-xl flex items-center justify-center transition-colors ${
                      active
                        ? 'bg-[#D4AF37]/18 text-[#F5D76E]'
                        : 'text-[#8E8E8E] hover:text-[#F5F5F5]'
                    }`}
                  >
                    <Icon className="w-[22px] h-[22px]" />
                  </span>
                  {active && (
                    <span className="absolute bottom-1 w-4 h-[2px] rounded-full bg-[#D4AF37]" />
                  )}
                </button>
              );
            })}
            <button
              type="button"
              aria-label={activeModLabel ? `More (${activeModLabel})` : 'More admin options'}
              aria-expanded={mobileNavOpen}
              title={activeModLabel ? `More · ${activeModLabel}` : 'More Admin Options'}
              onClick={() => setMobileNavOpen((v) => !v)}
              className="relative min-h-[44px] h-full w-full flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
            >
              <span
                className={`relative w-11 h-10 rounded-xl flex items-center justify-center transition-colors ${
                  mobileNavOpen || activeInMore
                    ? 'bg-[#D4AF37]/18 text-[#F5D76E]'
                    : 'text-[#8E8E8E] hover:text-[#F5F5F5]'
                }`}
              >
                <Menu className="w-[22px] h-[22px]" />
                {(unresolvedErrorsCount + unreadSupportCount + openAiMonitorCount) > 0 && (
                  <span className="absolute top-1.5 right-2 w-2 h-2 rounded-full bg-[#FF4D5A]" />
                )}
              </span>
              {(mobileNavOpen || activeInMore) && (
                <span className="absolute bottom-1 w-4 h-[2px] rounded-full bg-[#D4AF37]" />
              )}
            </button>
          </nav>
        );
      })()}
    </div>
  );
}
