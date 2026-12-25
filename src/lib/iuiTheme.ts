import type { Design } from '@open-intelligent-ui/core'
import type { ThemeName } from '@/lib/store'

const SANS_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif"
const MONO_STACK = "ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace"

const SHARED_TYPOGRAPHY: Design['typography'] = {
  display: { fontFamily: SANS_STACK, fontSize: '2rem', fontWeight: '650', lineHeight: '1.15', letterSpacing: '-0.02em' },
  'headline-lg': { fontFamily: SANS_STACK, fontSize: '1.35rem', fontWeight: '650', lineHeight: '1.25', letterSpacing: '-0.015em' },
  'headline-md': { fontFamily: SANS_STACK, fontSize: '1.125rem', fontWeight: '600', lineHeight: '1.3', letterSpacing: '-0.01em' },
  'headline-sm': { fontFamily: SANS_STACK, fontSize: '1rem', fontWeight: '600', lineHeight: '1.35', letterSpacing: '-0.005em' },
  'body-md': { fontFamily: SANS_STACK, fontSize: '0.9375rem', fontWeight: '400', lineHeight: '1.6' },
  'body-sm': { fontFamily: SANS_STACK, fontSize: '0.8125rem', fontWeight: '400', lineHeight: '1.5' },
  'label-md': { fontFamily: SANS_STACK, fontSize: '0.8125rem', fontWeight: '500', lineHeight: '1.4' },
  code: { fontFamily: MONO_STACK, fontSize: '0.8125rem', fontWeight: '400', lineHeight: '1.6' },
}

const SHARED_ROUNDED: Design['rounded'] = {
  sm: '8px',
  md: '11px',
  lg: '15px',
  xl: '19px',
  full: '9999px',
}

const SHARED_SPACING: Design['spacing'] = {
  unit: '4px',
}

const SHARED_MOTION: Design['motion'] = {
  'state-change': { duration: '120ms', timingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)' },
  'surface-enter': { duration: '200ms', timingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  'surface-exit': { duration: '140ms', timingFunction: 'cubic-bezier(0.4, 0, 1, 1)' },
  layout: { duration: '240ms', timingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  emphasis: { duration: '360ms', timingFunction: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
}

const THEME_COLORS: Record<ThemeName, Record<string, string>> = {
  light: {
    background: '#ffffff',
    surface: '#ffffff',
    foreground: '#0d0d0d',
    muted: '#f4f4f4',
    'muted-foreground': '#6b6b6b',
    secondary: '#4a4a4a',
    border: '#e5e5e5',
    primary: '#0d0d0d',
    'primary-foreground': '#ffffff',
    accent: '#007aff',
    'accent-foreground': '#ffffff',
    ring: '#007aff',
    success: '#147356',
    warning: '#9b5020',
    danger: '#d92d20',
    info: '#294b60',
    'chart-1': '#007aff',
    'chart-2': '#147356',
    'chart-3': '#9b5020',
    'chart-4': '#294b60',
    'chart-5': '#6d559b',
    'chart-6': '#6b6b6b',
  },
  dark: {
    background: '#212121',
    surface: '#2f2f2f',
    foreground: '#ececec',
    muted: '#383838',
    'muted-foreground': '#a5a5a5',
    secondary: '#b4b4b4',
    border: '#3a3a3a',
    primary: '#ffffff',
    'primary-foreground': '#0d0d0d',
    accent: '#0a84ff',
    'accent-foreground': '#ffffff',
    ring: '#0a84ff',
    success: '#88dbc1',
    warning: '#f1ba97',
    danger: '#ff6b6b',
    info: '#aad0e1',
    'chart-1': '#0a84ff',
    'chart-2': '#88dbc1',
    'chart-3': '#f1ba97',
    'chart-4': '#aad0e1',
    'chart-5': '#b8a4e3',
    'chart-6': '#a5a5a5',
  },
  mono: {
    background: '#ffffff',
    surface: '#ffffff',
    foreground: '#000000',
    muted: '#ebebeb',
    'muted-foreground': '#656565',
    secondary: '#3d3d3d',
    border: '#d4d4d4',
    primary: '#000000',
    'primary-foreground': '#ffffff',
    accent: '#007aff',
    'accent-foreground': '#ffffff',
    ring: '#007aff',
    success: '#147356',
    warning: '#9b5020',
    danger: '#d92d20',
    info: '#294b60',
    'chart-1': '#000000',
    'chart-2': '#4a4a4a',
    'chart-3': '#007aff',
    'chart-4': '#737373',
    'chart-5': '#294b60',
    'chart-6': '#9a9a9a',
  },
  cream: {
    background: '#faf7f0',
    surface: '#fffdf9',
    foreground: '#221f18',
    muted: '#f1ece1',
    'muted-foreground': '#706650',
    secondary: '#55503f',
    border: '#e2dbcb',
    primary: '#221f18',
    'primary-foreground': '#fffdf9',
    accent: '#007aff',
    'accent-foreground': '#ffffff',
    ring: '#007aff',
    success: '#147356',
    warning: '#9b5020',
    danger: '#d92d20',
    info: '#294b60',
    'chart-1': '#221f18',
    'chart-2': '#147356',
    'chart-3': '#9b5020',
    'chart-4': '#294b60',
    'chart-5': '#007aff',
    'chart-6': '#706650',
  },
}

function buildDesign(theme: ThemeName): Design {
  const colors = THEME_COLORS[theme]
  return {
    name: `Lumen ${theme}`,
    description: `Lumen native ${theme} paper-and-ink design tokens`,
    colors,
    // Keep darkColors empty so `designToCss` emits the explicit theme palette directly
    // (including `color-scheme: dark` when background luminance is dark) without
    // colliding with system `prefers-color-scheme`.
    darkColors: {},
    typography: SHARED_TYPOGRAPHY,
    rounded: SHARED_ROUNDED,
    spacing: SHARED_SPACING,
    motion: SHARED_MOTION,
    components: {
      card: {
        backgroundColor: colors.surface!,
        borderColor: colors.border!,
        rounded: '15px',
        padding: '14px',
      },
      'button-primary': {
        backgroundColor: colors.primary!,
        textColor: colors['primary-foreground']!,
        rounded: '11px',
      },
      button: {
        rounded: '11px',
      },
      badge: {
        rounded: '9999px',
      },
    },
    prose: '',
    issues: [],
    source: 'tokens',
  }
}

const DESIGN_CACHE: Record<ThemeName, Design> = {
  light: buildDesign('light'),
  dark: buildDesign('dark'),
  mono: buildDesign('mono'),
  cream: buildDesign('cream'),
}

export function iuiSchemeForTheme(theme: ThemeName): 'light' | 'dark' {
  return theme === 'dark' ? 'dark' : 'light'
}

export function lumenIuiDesign(theme: ThemeName): Design {
  return DESIGN_CACHE[theme] ?? DESIGN_CACHE.light
}
