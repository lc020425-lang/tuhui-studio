import { Moon, Sun } from 'lucide-react';
import { useThemeStore } from '../../store';
import type { ThemeMode } from '../../store';

interface ThemeModeControlProps {
  className?: string;
  compact?: boolean;
}

const OPTIONS: Array<{ mode: ThemeMode; label: string; icon: typeof Sun }> = [
  { mode: 'light', label: '浅色', icon: Sun },
  { mode: 'dark', label: '夜间', icon: Moon },
];

export function ThemeModeControl({ className = '', compact = false }: ThemeModeControlProps) {
  const mode = useThemeStore(state => state.mode);
  const setMode = useThemeStore(state => state.setMode);

  return (
    <div className={`theme-mode-control ${compact ? 'compact' : ''} ${className}`.trim()} role="group" aria-label="选择界面明暗模式">
      {OPTIONS.map(option => {
        const Icon = option.icon;
        const active = mode === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            onClick={() => setMode(option.mode)}
            className={`theme-mode-option ${active ? 'active' : ''}`}
            aria-label={`切换到${option.label}模式`}
            title={`${option.label}模式`}
            aria-pressed={active}
          >
            <Icon size={14} />
            {!compact && <span>{option.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
