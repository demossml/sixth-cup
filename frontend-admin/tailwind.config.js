/** @type {import('tailwindcss').Config} */
// Палитра и геометрия — только из @sixth-cup/ui-tokens (Steel).
// Имена классов не меняются (3243 className в админке), меняются значения.
// Плотность приходит из --ui-* токенов: на ноутбуке compact, на тач — phone-tier.
const tok = (name) => `rgb(var(${name}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: tok('--c-blue-rgb'),
          soft: tok('--c-soft-rgb'),
          dark: tok('--c-ink-rgb'),
          mid: tok('--c-blue-rgb'),
          light: tok('--c-soft-rgb'),
        },
        accent: {
          yellow: tok('--c-blue-rgb'),
          'yellow-strong': tok('--c-blue-rgb'),
          'yellow-soft': tok('--c-soft-rgb'),
          'yellow-ink': tok('--c-blue-rgb'),
          orange: tok('--c-warn-rgb'),
          gold: tok('--c-muted-rgb'),
          green: tok('--c-green-dark-rgb'),
        },
        page: tok('--c-invert-rgb'),
        surface: tok('--c-invert-rgb'),
        'surface-2': tok('--c-soft-rgb'),
        'surface-3': tok('--c-soft-rgb'),
        card: tok('--c-invert-rgb'),
        ink: {
          DEFAULT: tok('--c-ink-rgb'),
          secondary: tok('--c-secondary-rgb'),
          tertiary: tok('--c-muted-rgb'),
          faint: tok('--c-muted-rgb'),
        },
        line: tok('--c-line-rgb'),
        'line-2': tok('--c-line-rgb'),
        navy: {
          DEFAULT: tok('--c-app-rgb'),
          2: tok('--c-ink-rgb'),
          3: tok('--c-ink-rgb'),
          ink: tok('--c-invert-rgb'),
          muted: tok('--c-muted-rgb'),
        },
        ok: tok('--c-green-dark-rgb'),
        'ok-soft': tok('--c-ok-soft-rgb'),
        warn: tok('--c-warn-rgb'),
        'warn-soft': tok('--c-warn-soft-rgb'),
        bad: tok('--c-red-rgb'),
        'bad-soft': tok('--c-bad-soft-rgb'),
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['Inter', 'ui-monospace', 'monospace'],
        brand: ['Unbounded', 'Golos Text', 'sans-serif'],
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
        soft: 'var(--shadow-card)',
      },
      fontSize: {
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
