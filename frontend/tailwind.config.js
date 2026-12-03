/** @type {import('tailwindcss').Config} */
// Палитра и геометрия — только из @sixth-cup/ui-tokens.
// Имена классов не меняются (862 className в приложении), меняются значения:
// brand → --c-blue, ink → --c-fg-ink, line → --c-line, page → --c-sheet.
// rgb(var(--…-rgb) / <alpha-value>) сохраняет синтаксис `bg-brand/95`.
const tok = (name) => `rgb(var(${name}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: tok('--c-blue-rgb'),
          deep: tok('--c-ink-rgb'),
          glow: tok('--c-blue-ring-rgb'),
          tint: tok('--c-soft-rgb'),
          soft: tok('--c-soft-rgb'),
          dark: tok('--c-ink-rgb'),
          mid: tok('--c-blue-rgb'),
          light: tok('--c-soft-rgb'),
          sub: tok('--c-soft-rgb'),
        },
        // Исторические имена без употребления оставлены, чтобы старые сборки не падали.
        tiffany: tok('--c-blue-rgb'),
        crema: tok('--c-blue-rgb'),
        night: { DEFAULT: tok('--c-ink-rgb'), soft: tok('--c-blue-rgb') },
        page: tok('--c-bg-page-rgb'),
        surface: tok('--c-card-rgb'),
        card: tok('--c-card-rgb'),
        cta: { DEFAULT: tok('--c-cta-rgb'), pressed: tok('--c-cta-pressed-rgb') },
        accent: {
          DEFAULT: tok('--c-accent-rgb'),
          orange: tok('--c-blue-rgb'),
          gold: tok('--c-blue-rgb'),
          green: tok('--c-green-dark-rgb'),
        },
        active: tok('--c-active-rgb'),
        nav: tok('--c-nav-rgb'),
        ice: tok('--c-soft-rgb'),
        pale: tok('--c-soft-rgb'),
        ink: {
          DEFAULT: tok('--c-ink-rgb'),
          secondary: tok('--c-secondary-rgb'),
          tertiary: tok('--c-muted-rgb'),
        },
        line: tok('--c-line-rgb'),
        ok: tok('--c-green-dark-rgb'),
        warn: { DEFAULT: tok('--c-warn-rgb'), bg: tok('--c-warn-soft-rgb') },
        off: { DEFAULT: tok('--c-muted-rgb'), bg: tok('--c-soft-rgb') },
        bad: tok('--c-red-rgb'),
      },
      fontFamily: {
        // Интерфейс — Inter (self-host в ui-tokens). Брендовый шрифт — только .brand-wordmark.
        sans: ['-apple-system', 'BlinkMacSystemFont', 'SF Pro Text', 'SF Pro Display', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
        display: ['-apple-system', 'BlinkMacSystemFont', 'SF Pro Text', 'SF Pro Display', 'system-ui', 'Segoe UI', 'sans-serif'],
        brand: ['Unbounded', 'Golos Text', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        DEFAULT: 'var(--r-card)',
        sm: 'var(--r-xs)',
        md: 'var(--r-control)',
        lg: 'var(--r-card)',
        xl: 'var(--r-card)',
        '2xl': 'var(--r-panel)',
        '3xl': 'var(--r-inner)',
        full: 'var(--r-pill)',
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        lift: 'var(--shadow-card)',
        soft: 'var(--shadow-card)',
      },
      fontSize: {
        // Шкала Steel: ниже 12px нет.
        xs: ['12px', '16px'],
        sm: ['13px', '16px'],
        base: ['15px', '20px'],
        lg: ['17px', '20px'],
        xl: ['19px', '24px'],
        '2xl': ['24px', '28px'],
        '3xl': ['28px', '32px'],
      },
    },
  },
  plugins: [],
}
