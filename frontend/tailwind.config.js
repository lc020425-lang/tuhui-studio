/** @type {import('tailwindcss').Config} */
export default {
  future: {
    hoverOnlyWhenSupported: true,
  },
  darkMode: ['class', '[data-color-mode="dark"]'],
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // ── 主色：琥珀暖金 ──────────────────────────────
        primary: {
          DEFAULT: 'rgb(var(--theme-primary-rgb) / <alpha-value>)',
          light:   'rgb(var(--theme-primary-soft-rgb) / <alpha-value>)',
          dark:    'rgb(var(--theme-dark-rgb) / <alpha-value>)',
        },
        // ── 页面表面 ───────────────────────────────────
        surface: {
          DEFAULT: 'rgb(var(--theme-surface-rgb) / <alpha-value>)',
          card:    'rgb(var(--theme-panel-rgb) / <alpha-value>)',
          border:  'rgb(var(--theme-border-rgb) / <alpha-value>)',
        },
        // ── 强调 ───────────────────────────────────────
        warm: {
          gold:   'rgb(var(--theme-accent-rgb) / <alpha-value>)',
          clay:   'rgb(var(--theme-dark-rgb) / <alpha-value>)',
          ivory:  'rgb(var(--theme-text-rgb) / <alpha-value>)',
          taupe:  'rgb(var(--theme-text-muted-rgb) / <alpha-value>)',
          sand:   'rgb(var(--theme-text-soft-rgb) / <alpha-value>)',
        },
        // ── 画布运行时（infinite-canvas）shadcn 兼容令牌 ──
        background: 'var(--canvas-bg)',
        foreground: 'var(--canvas-fg)',
        border: 'var(--canvas-border)',
        input: 'var(--canvas-input)',
        ring: 'var(--canvas-ring)',
        card: { DEFAULT: 'var(--canvas-card)', foreground: 'var(--canvas-card-fg)' },
        popover: { DEFAULT: 'var(--canvas-popover)', foreground: 'var(--canvas-popover-fg)' },
        muted: { DEFAULT: 'var(--canvas-muted)', foreground: 'var(--canvas-muted-fg)' },
        accent: { DEFAULT: 'var(--canvas-accent)', foreground: 'var(--canvas-accent-fg)' },
        secondary: { DEFAULT: 'var(--canvas-secondary)', foreground: 'var(--canvas-secondary-fg)' },
        destructive: { DEFAULT: 'var(--canvas-destructive)', foreground: 'var(--canvas-destructive-fg)' },
      },
      borderRadius: {
        'apple-sm': '6px',
        'apple-md': '10px',
        'apple-lg': '16px',
        'apple-xl': '20px',
        'apple-2xl': '28px',
      },
      transitionTimingFunction: {
        'out-strong': 'var(--ease-out-strong)',
      },
      fontFamily: {
        sans: ['var(--font-sans, system-ui)', 'sans-serif'],
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'warm-glow':       'linear-gradient(135deg, var(--theme-primary), var(--theme-primary-soft), var(--theme-accent))',
      },
      boxShadow: {
        warm:     '0 0 20px var(--theme-glow), 0 0 50px color-mix(in srgb, var(--theme-primary-soft) 18%, transparent)',
        'warm-lg':'0 0 40px var(--theme-glow), 0 0 80px color-mix(in srgb, var(--theme-primary-soft) 28%, transparent)',
        card:     '0 4px 28px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.04)',
      },
      animation: {
        float:       'float 6s ease-in-out infinite',
        pulse_glow:  'pulse-glow 3s ease-in-out infinite',
        shimmer:     'shimmer 2s linear infinite',
        gradient:    'gradient-shift 8s ease infinite',
        'spin-slow': 'spin 8s linear infinite',
      },
      keyframes: {
        float:            { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-12px)' } },
        'pulse-glow':     { '0%,100%': { opacity: '0.6', filter: 'blur(20px)' }, '50%': { opacity: '1', filter: 'blur(28px)' } },
        shimmer:          { '0%': { backgroundPosition: '-200% 0' }, '100%': { backgroundPosition: '200% 0' } },
        'gradient-shift': { '0%,100%': { backgroundPosition: '0% 50%' }, '50%': { backgroundPosition: '100% 50%' } },
      },
    },
  },
  plugins: [],
};
