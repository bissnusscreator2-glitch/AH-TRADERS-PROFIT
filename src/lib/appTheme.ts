export type AppThemeMode = 'dark' | 'light';

export type BuiltInUserThemeId = 'dark' | 'light';

export interface AppThemeTokens {
  bgPrimary: string;
  bgSecondary: string;
  bgSidebar: string;
  bgHeader: string;
  bgCard: string;
  bgInput: string;
  borderColor: string;
  accentPrimary: string;
  accentSecondary: string;
  textPrimary: string;
  textSecondary: string;
  headingColor: string;
  buttonPrimaryBg: string;
  buttonPrimaryText: string;
  successColor: string;
  warningColor: string;
  errorColor: string;
}

export interface UserAppThemePreset {
  id: BuiltInUserThemeId;
  name: string;
  isDark: boolean;
  isCustom?: boolean;
  tokens: AppThemeTokens;
}

export const APP_THEME_STORAGE_KEY = 'ah_trading_theme_mode_v1';
export const USER_APP_THEME_ID_KEY = 'ah_user_app_theme_id_v1';
export const USER_CUSTOM_THEMES_KEY = 'ah_user_custom_themes_v1';
export const USER_THEME_UPDATED_AT_KEY = 'ah_user_theme_updated_at_v1';
export const APP_THEME_CHANGE_EVENT = 'ah-trading-theme-mode-change';

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;

function parseHex(hex: string): [number, number, number] {
  const clean = HEX_RE.test(hex.trim()) ? hex.trim().slice(1) : '050505';
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/** WCAG 2.1 relative luminance (0 = pure black, 1 = pure white). */
export function getRelativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio between two hex colors (1 to 21). */
export function getContrastRatio(hexA: string, hexB: string): number {
  const l1 = getRelativeLuminance(hexA);
  const l2 = getRelativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Automatically picks readable foreground text color for any background HEX. */
export function getAutoContrastText(bgHex: string, darkText = '#111827', lightText = '#F8FAFC'): string {
  const darkRatio = getContrastRatio(bgHex, darkText);
  const lightRatio = getContrastRatio(bgHex, lightText);
  return lightRatio >= darkRatio ? lightText : darkText;
}

export function isDarkBackground(bgHex: string): boolean {
  return getRelativeLuminance(bgHex) < 0.35;
}

/**
 * AH TRADING supports ONLY two official themes:
 * - Dark Mode: Rich Black & Metallic Gold
 * - Light Mode: Clean White & Gold with high-contrast readable text
 */
export const BUILT_IN_USER_THEMES: Record<BuiltInUserThemeId, UserAppThemePreset> = {
  dark: {
    id: 'dark',
    name: 'Dark Mode (Black & Gold)',
    isDark: true,
    tokens: {
      bgPrimary: '#050505',
      bgSecondary: '#0D0D0D',
      bgSidebar: '#0A0A0C',
      bgHeader: '#0B0B0D',
      bgCard: '#111111',
      bgInput: '#050505',
      borderColor: '#302719',
      accentPrimary: '#D4AF37',
      accentSecondary: '#F5D76E',
      textPrimary: '#F5F5F5',
      textSecondary: '#A6A6A6',
      headingColor: '#F5D76E',
      buttonPrimaryBg: '#D4AF37',
      buttonPrimaryText: '#050505',
      successColor: '#00D68F',
      warningColor: '#F59E0B',
      errorColor: '#FF4D5A',
    },
  },
  light: {
    id: 'light',
    name: 'Light Mode (White & Gold)',
    isDark: false,
    tokens: {
      bgPrimary: '#FAF8F3',
      bgSecondary: '#FFFFFF',
      bgSidebar: '#FFFFFF',
      bgHeader: '#FFFFFF',
      bgCard: '#FFFFFF',
      bgInput: '#F7F3E9',
      borderColor: '#E5CFA0',
      accentPrimary: '#C59B27',
      accentSecondary: '#8F6B00',
      textPrimary: '#1A160D',
      textSecondary: '#5A4F3A',
      headingColor: '#7A5900',
      buttonPrimaryBg: '#C59B27',
      buttonPrimaryText: '#0B0905',
      successColor: '#059669',
      warningColor: '#B45309',
      errorColor: '#DC2626',
    },
  },
};

function normalizeLegacyThemeId(raw: string | null | undefined): BuiltInUserThemeId {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'light' || clean === 'pink') {
    return 'light';
  }
  return 'dark';
}

export function loadAppThemeMode(): AppThemeMode {
  try {
    return normalizeLegacyThemeId(localStorage.getItem(APP_THEME_STORAGE_KEY));
  } catch {
    return 'dark';
  }
}

export function loadSavedCustomThemes(): UserAppThemePreset[] {
  return [];
}

export function saveCustomThemesLocal(_themes: UserAppThemePreset[]): void {
  try {
    localStorage.removeItem(USER_CUSTOM_THEMES_KEY);
  } catch {
    // ignore
  }
}

export function hasStoredUserTheme(): boolean {
  try {
    return Boolean(localStorage.getItem(USER_APP_THEME_ID_KEY));
  } catch {
    return false;
  }
}

export function loadUserThemeUpdatedAt(): string | null {
  try {
    return localStorage.getItem(USER_THEME_UPDATED_AT_KEY);
  } catch {
    return null;
  }
}

export function mergeCustomThemes(
  _local: UserAppThemePreset[],
  _server: UserAppThemePreset[]
): UserAppThemePreset[] {
  return [];
}

export function loadActiveUserThemeId(): BuiltInUserThemeId {
  try {
    const raw = localStorage.getItem(USER_APP_THEME_ID_KEY);
    if (!raw) return loadAppThemeMode();
    return normalizeLegacyThemeId(raw);
  } catch {
    return 'dark';
  }
}

export function resolveUserThemeById(
  themeId: string,
  _customThemes: UserAppThemePreset[] = []
): UserAppThemePreset {
  return BUILT_IN_USER_THEMES[normalizeLegacyThemeId(themeId)];
}

/**
 * Applies CSS variables globally across both User Terminal and Admin Panel
 * so the selected Dark/Light Gold theme stays synchronized everywhere.
 */
export function applyUserAppTheme(
  theme: UserAppThemePreset,
  save = true,
  persistedAt?: string
): void {
  if (typeof document === 'undefined') return;
  const normalized = BUILT_IN_USER_THEMES[normalizeLegacyThemeId(theme?.id)];
  const root = document.documentElement;
  const mode: AppThemeMode = normalized.isDark ? 'dark' : 'light';
  const tk = normalized.tokens;

  root.setAttribute('data-theme', mode);
  root.setAttribute('data-user-theme', normalized.id);
  root.classList.toggle('dark', mode === 'dark');
  root.classList.toggle('light', mode === 'light');
  root.style.colorScheme = mode;
  root.style.backgroundColor = tk.bgPrimary;

  const safeText = getContrastRatio(tk.bgPrimary, tk.textPrimary) >= 4.0
    ? tk.textPrimary
    : getAutoContrastText(tk.bgPrimary);
  const safeBtnText = getContrastRatio(tk.buttonPrimaryBg, tk.buttonPrimaryText) >= 4.0
    ? tk.buttonPrimaryText
    : getAutoContrastText(tk.buttonPrimaryBg);

  root.style.setProperty('--ah-bg-primary', tk.bgPrimary);
  root.style.setProperty('--ah-bg-secondary', tk.bgSecondary);
  root.style.setProperty('--ah-bg-sidebar', tk.bgSidebar);
  root.style.setProperty('--ah-bg-header', tk.bgHeader);
  root.style.setProperty('--ah-bg-card', tk.bgCard);
  root.style.setProperty('--ah-bg-input', tk.bgInput);
  root.style.setProperty('--ah-border', tk.borderColor);
  root.style.setProperty('--ah-accent', tk.accentPrimary);
  root.style.setProperty('--ah-accent-2', tk.accentSecondary);
  root.style.setProperty('--ah-text', safeText);
  root.style.setProperty('--ah-text-muted', tk.textSecondary);
  root.style.setProperty('--ah-heading', tk.headingColor);
  root.style.setProperty('--ah-btn-bg', tk.buttonPrimaryBg);
  root.style.setProperty('--ah-btn-text', safeBtnText);
  root.style.setProperty('--ah-success', tk.successColor);
  root.style.setProperty('--ah-warning', tk.warningColor);
  root.style.setProperty('--ah-error', tk.errorColor);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', tk.bgHeader);

  if (save) {
    try {
      localStorage.setItem(APP_THEME_STORAGE_KEY, mode);
      localStorage.setItem(USER_APP_THEME_ID_KEY, normalized.id);
      localStorage.setItem(USER_THEME_UPDATED_AT_KEY, persistedAt || new Date().toISOString());
      localStorage.removeItem(USER_CUSTOM_THEMES_KEY);
    } catch {
      // ignore
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<AppThemeMode>(APP_THEME_CHANGE_EVENT, { detail: mode }));
    window.dispatchEvent(new CustomEvent<UserAppThemePreset>('ah-user-theme-applied', { detail: normalized }));
  }
}

export function applyAppThemeMode(mode: AppThemeMode): void {
  if (typeof document === 'undefined') return;
  applyUserAppTheme(BUILT_IN_USER_THEMES[normalizeLegacyThemeId(mode)], false);
}

export function syncWorkspaceThemeModeOnly(mode: AppThemeMode): boolean {
  const existingId = (() => {
    try {
      return localStorage.getItem(USER_APP_THEME_ID_KEY);
    } catch {
      return null;
    }
  })();
  if (existingId === 'dark' || existingId === 'light') {
    return false;
  }
  const normalized = normalizeLegacyThemeId(mode);
  try {
    localStorage.setItem(APP_THEME_STORAGE_KEY, normalized);
    localStorage.setItem(USER_APP_THEME_ID_KEY, normalized);
  } catch {
    // Ignore storage quota errors
  }
  applyUserAppTheme(BUILT_IN_USER_THEMES[normalized], false);
  return true;
}

export function saveAppThemeMode(mode: AppThemeMode): void {
  applyUserAppTheme(BUILT_IN_USER_THEMES[normalizeLegacyThemeId(mode)], true);
}
