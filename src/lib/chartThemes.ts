import type { ChartColorThemeConfig, ChartThemeId } from '../types/trading';

export const GOLDEN_CANDLE_DEFAULTS = {
  bullishCandle: '#E5C15A',
  bearishCandle: '#B58A2A',
  bullishBorder: '#F1D77A',
  bearishBorder: '#F1D77A',
  bullishWick: '#E8C65B',
  bearishWick: '#E8C65B',
} as const;

export const CHART_THEME_CHANGE_EVENT = 'ah-chart-theme-change';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const THEME_COLOR_KEYS: Array<keyof Omit<ChartColorThemeConfig, 'id' | 'name'>> = [
  'bullishCandle',
  'bearishCandle',
  'bullishBorder',
  'bearishBorder',
  'bullishWick',
  'bearishWick',
  'chartBg',
  'gridLines',
  'textColor',
  'crosshairColor',
  'priceLineColor',
  'volumeColor',
  'supportColor',
  'resistanceColor',
  'trendlineColor',
  'supplyZoneColor',
  'demandZoneColor',
];

export const CHART_THEME_PRESETS: Record<ChartThemeId, ChartColorThemeConfig> = {
  institutional_dark: {
    id: 'institutional_dark',
    name: 'Premium Golden (Default)',
    bullishCandle: GOLDEN_CANDLE_DEFAULTS.bullishCandle,
    bearishCandle: GOLDEN_CANDLE_DEFAULTS.bearishCandle,
    bullishBorder: GOLDEN_CANDLE_DEFAULTS.bullishBorder,
    bearishBorder: GOLDEN_CANDLE_DEFAULTS.bearishBorder,
    bullishWick: GOLDEN_CANDLE_DEFAULTS.bullishWick,
    bearishWick: GOLDEN_CANDLE_DEFAULTS.bearishWick,
    chartBg: '#050505',
    gridLines: '#171717',
    textColor: '#A6A6A6',
    crosshairColor: '#D4AF37',
    priceLineColor: '#D4AF37',
    volumeColor: '#D4AF37',
    supportColor: '#E5C15A',
    resistanceColor: '#B58A2A',
    trendlineColor: '#D4AF37',
    supplyZoneColor: '#B58A2A',
    demandZoneColor: '#E5C15A',
  },
  ict_dark: {
    id: 'ict_dark',
    name: 'ICT Dark',
    bullishCandle: '#D4AF37',
    bearishCandle: '#404040',
    bullishBorder: '#F5D76E',
    bearishBorder: '#666666',
    bullishWick: '#F5D76E',
    bearishWick: '#7A7A7A',
    chartBg: '#070707',
    gridLines: '#181510',
    textColor: '#B5B0A6',
    crosshairColor: '#F5D76E',
    priceLineColor: '#D4AF37',
    volumeColor: '#9C7925',
    supportColor: '#00D68F',
    resistanceColor: '#FF4D5A',
    trendlineColor: '#F5D76E',
    supplyZoneColor: '#FF4D5A',
    demandZoneColor: '#00D68F',
  },
  midnight_blue: {
    id: 'midnight_blue',
    name: 'Midnight Blue',
    bullishCandle: '#00D68F',
    bearishCandle: '#FF4D5A',
    bullishBorder: '#00D68F',
    bearishBorder: '#FF4D5A',
    bullishWick: '#2BE4A6',
    bearishWick: '#FF6874',
    chartBg: '#070B14',
    gridLines: '#141D2E',
    textColor: '#94A3B8',
    crosshairColor: '#D4AF37',
    priceLineColor: '#F5D76E',
    volumeColor: '#3B82F6',
    supportColor: '#00D68F',
    resistanceColor: '#FF4D5A',
    trendlineColor: '#F5D76E',
    supplyZoneColor: '#FF4D5A',
    demandZoneColor: '#00D68F',
  },
  pure_black: {
    id: 'pure_black',
    name: 'Pure Black',
    bullishCandle: '#00D68F',
    bearishCandle: '#FF4D5A',
    bullishBorder: '#00D68F',
    bearishBorder: '#FF4D5A',
    bullishWick: '#00D68F',
    bearishWick: '#FF4D5A',
    chartBg: '#000000',
    gridLines: '#111111',
    textColor: '#999999',
    crosshairColor: '#FFD700',
    priceLineColor: '#D4AF37',
    volumeColor: '#737373',
    supportColor: '#00D68F',
    resistanceColor: '#FF4D5A',
    trendlineColor: '#FFD700',
    supplyZoneColor: '#FF4D5A',
    demandZoneColor: '#00D68F',
  },
  professional_light: {
    id: 'professional_light',
    name: 'Professional Light (Gold)',
    bullishCandle: '#D4A024',
    bearishCandle: '#8A6312',
    bullishBorder: '#B88918',
    bearishBorder: '#6B4B0D',
    bullishWick: '#C4931C',
    bearishWick: '#7A560F',
    chartBg: '#FFFFFF',
    gridLines: '#E6DEC8',
    textColor: '#09090B',
    crosshairColor: '#7A5300',
    priceLineColor: '#7A5300',
    volumeColor: '#8F6500',
    supportColor: '#9E7312',
    resistanceColor: '#6B4B0D',
    trendlineColor: '#7A5300',
    supplyZoneColor: '#8A6312',
    demandZoneColor: '#D4A024',
  },
};

export const DEFAULT_CHART_THEME: ChartColorThemeConfig = CHART_THEME_PRESETS.institutional_dark;

const THEME_STORAGE_KEY = 'ah_trading_chart_theme_v1';

export function sanitizeChartColorTheme(
  input?: Partial<ChartColorThemeConfig> | null
): Partial<ChartColorThemeConfig> {
  if (!input || typeof input !== 'object') return {};
  const clean: Partial<ChartColorThemeConfig> = {};
  if (typeof input.id === 'string' && input.id in CHART_THEME_PRESETS) {
    clean.id = input.id as ChartThemeId;
  }
  if (typeof input.name === 'string' && input.name.trim()) {
    clean.name = input.name.trim().slice(0, 60);
  }
  for (const key of THEME_COLOR_KEYS) {
    const val = input[key];
    if (typeof val === 'string' && HEX_COLOR_RE.test(val.trim())) {
      clean[key] = val.trim().toUpperCase();
    }
  }
  return clean;
}

export function loadSavedChartTheme(): ChartColorThemeConfig {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return DEFAULT_CHART_THEME;
    const parsed = sanitizeChartColorTheme(JSON.parse(raw) as Partial<ChartColorThemeConfig>);
    return { ...DEFAULT_CHART_THEME, ...parsed };
  } catch {
    return DEFAULT_CHART_THEME;
  }
}

export function resolveEffectiveChartTheme(
  accountTheme?: Partial<ChartColorThemeConfig> | null
): ChartColorThemeConfig {
  const cleanAccount = sanitizeChartColorTheme(accountTheme);
  if (Object.keys(cleanAccount).length > 0) {
    return { ...DEFAULT_CHART_THEME, ...cleanAccount };
  }
  return loadSavedChartTheme();
}

export function saveChartTheme(theme: ChartColorThemeConfig, emitEvent = true): void {
  const sanitized = { ...DEFAULT_CHART_THEME, ...sanitizeChartColorTheme(theme) };
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors
  }
  if (emitEvent && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CHART_THEME_CHANGE_EVENT, { detail: sanitized }));
  }
}
