import { useEffect, useState } from 'react';
import { Grid2X2, Moon, Sun } from 'lucide-react';

export type OpticalBackdropMode = 'studio' | 'checker' | 'white' | 'darkroom';

const STORAGE_KEY = 'tuhui:optical-backdrop:v1';
const backdropListeners = new Set<(mode: OpticalBackdropMode) => void>();

function readSavedBackdrop(): OpticalBackdropMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'checker' || raw === 'white' || raw === 'darkroom' || raw === 'studio') return raw;
  } catch {
    // ignore
  }
  return 'studio';
}

export function useOpticalBackdrop(): [OpticalBackdropMode, (next: OpticalBackdropMode) => void] {
  const [mode, setModeState] = useState<OpticalBackdropMode>(readSavedBackdrop);

  useEffect(() => {
    const onSync = (next: OpticalBackdropMode) => setModeState(next);
    backdropListeners.add(onSync);
    return () => {
      backdropListeners.delete(onSync);
    };
  }, []);

  const setMode = (next: OpticalBackdropMode) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setModeState(next);
    backdropListeners.forEach(fn => fn(next));
  };

  return [mode, setMode];
}

export function OpticalBackdropSwitch({
  value,
  onChange,
  compact = false,
}: {
  value: OpticalBackdropMode;
  onChange: (next: OpticalBackdropMode) => void;
  compact?: boolean;
}) {
  const options: Array<{ id: OpticalBackdropMode; label: string; short: string; title: string; icon?: typeof Grid2X2 }> = [
    { id: 'studio', label: '标准底', short: '标准', title: '跟随当前工作室明暗底色' },
    { id: 'checker', label: '透明格', short: '透明格', title: '16px 光学透明棋盘格，一键检验免抠 PNG 边缘与白边', icon: Grid2X2 },
    { id: 'white', label: '电商白底', short: '白底', title: '纯白商品主图背景，模拟淘宝/京东/Amazon 详情页效果', icon: Sun },
    { id: 'darkroom', label: '暗房展台', short: '暗房', title: '深邃黑曜石暗房背景，凸显 4K 光影层次与高光质感', icon: Moon },
  ];

  return (
    <div className="optical-backdrop-switch" role="group" aria-label="画布底色检视">
      {options.map(opt => {
        const Icon = opt.icon;
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.id)}
            title={opt.title}
            className={'optical-backdrop-pill' + (active ? ' is-active' : '')}
          >
            {Icon && <Icon size={11.5} aria-hidden="true" />}
            <span>{compact ? opt.short : opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
