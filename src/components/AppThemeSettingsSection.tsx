import React, { useEffect, useState } from 'react';
import { Check, Moon, Sun } from 'lucide-react';
import {
  applyUserAppTheme,
  BUILT_IN_USER_THEMES,
  hasStoredUserTheme,
  loadActiveUserThemeId,
  loadUserThemeUpdatedAt,
  resolveUserThemeById,
  type BuiltInUserThemeId,
  type UserAppThemePreset,
} from '../lib/appTheme';
import { apiFetch } from '../lib/api';

interface AppThemeSettingsSectionProps {
  compact?: boolean;
  onStatus?: (msg: string) => void;
  className?: string;
}

const THEME_OPTIONS: Array<{
  id: BuiltInUserThemeId;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  swatches: [string, string, string];
}> = [
  {
    id: 'dark',
    title: 'Dark Mode',
    subtitle: 'Rich Black & Metallic Gold',
    icon: Moon,
    swatches: ['#050505', '#111111', '#D4AF37'],
  },
  {
    id: 'light',
    title: 'Light Gold Mode',
    subtitle: 'Warm Cream White & Institutional Gold',
    icon: Sun,
    swatches: ['#FAF8F3', '#FFFFFF', '#C59B27'],
  },
];

export default function AppThemeSettingsSection({
  compact = false,
  onStatus,
  className = '',
}: AppThemeSettingsSectionProps) {
  const [activeId, setActiveId] = useState<BuiltInUserThemeId>(() => loadActiveUserThemeId());
  const [localStatus, setLocalStatus] = useState('');
  const [saving, setSaving] = useState(false);

  const reportStatus = (msg: string) => {
    setLocalStatus(msg);
    onStatus?.(msg);
    window.setTimeout(() => {
      setLocalStatus((cur) => (cur === msg ? '' : cur));
    }, 2800);
  };

  useEffect(() => {
    let alive = true;
    apiFetch<{
      ok: boolean;
      hasSavedPreferences?: boolean;
      preferences: {
        appThemeId: string;
        updatedAt?: string;
      };
    }>('/api/user/preferences/visual')
      .then((res) => {
        if (!alive || !res?.preferences?.appThemeId) return;
        const hasServerPref = Boolean(res.hasSavedPreferences);
        const localTs = Date.parse(loadUserThemeUpdatedAt() || '') || 0;
        const serverTs = Date.parse(res.preferences.updatedAt || '') || 0;
        if (hasStoredUserTheme() && (!hasServerPref || localTs > serverTs)) return;
        const resolved = resolveUserThemeById(res.preferences.appThemeId);
        setActiveId(resolved.id);
        applyUserAppTheme(resolved, true, res.preferences.updatedAt);
      })
      .catch(() => {
        // Offline keeps local preference
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onApplied = (ev: Event) => {
      const detail = (ev as CustomEvent<UserAppThemePreset>).detail;
      if (!detail) return;
      setActiveId(detail.id === 'light' ? 'light' : 'dark');
    };
    window.addEventListener('ah-user-theme-applied', onApplied);
    return () => window.removeEventListener('ah-user-theme-applied', onApplied);
  }, []);

  const handleSelect = async (id: BuiltInUserThemeId) => {
    const preset = BUILT_IN_USER_THEMES[id];
    const nowIso = new Date().toISOString();
    setActiveId(id);
    applyUserAppTheme(preset, true, nowIso);
    setSaving(true);
    try {
      await apiFetch('/api/user/preferences/visual', {
        method: 'PUT',
        body: JSON.stringify({ appThemeId: id, customThemes: [] }),
      });
      reportStatus(`${preset.name} applied.`);
    } catch {
      reportStatus(`${preset.name} applied locally.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-[var(--ah-heading,#F5D76E)]">
            Appearance Theme
          </h4>
          {!compact && (
            <p className="text-[11px] text-[var(--ah-text-muted,#A6A6A6)] mt-0.5">
              Choose between Dark Mode (black &amp; gold) and Light Gold Mode (warm white &amp; gold). Your active theme updates every page and exported card immediately.
            </p>
          )}
        </div>
        {localStatus && (
          <span className="text-[10px] font-mono text-[#00D68F] shrink-0">{localStatus}</span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {THEME_OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const isSelected = activeId === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              disabled={saving}
              onClick={() => void handleSelect(opt.id)}
              className={`rounded-xl border p-3.5 text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                isSelected
                  ? 'border-[#D4AF37] bg-[#D4AF37]/10 ring-1 ring-[#D4AF37]/50'
                  : 'border-[var(--ah-border,#302719)] bg-[var(--ah-bg-card,#111111)] hover:border-[#D4AF37]/60'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
                    opt.id === 'light'
                      ? 'bg-[#FFFFFF] border-[#E5CFA0] text-[#B8860B]'
                      : 'bg-[#050505] border-[#302719] text-[#F5D76E]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[var(--ah-text,#F5F5F5)] flex items-center gap-2">
                    <span>{opt.title}</span>
                  </div>
                  <div className="text-[11px] text-[var(--ah-text-muted,#A6A6A6)] truncate">
                    {opt.subtitle}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="flex items-center -space-x-1">
                  {opt.swatches.map((hex) => (
                    <span
                      key={hex}
                      style={{ backgroundColor: hex }}
                      className="w-4 h-4 rounded-full border border-[#8C836F]/40"
                    />
                  ))}
                </div>
                {isSelected && (
                  <span className="w-5 h-5 rounded-full bg-[#D4AF37] text-[#050505] flex items-center justify-center">
                    <Check className="w-3 h-3 stroke-[3]" />
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
