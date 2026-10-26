import { useId, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus';

interface ModuleDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  id?: string;
  side?: 'left' | 'right';
  actions?: ReactNode;
  children: ReactNode;
  /** A child viewer owns focus while it is open. */
  suspended?: boolean;
}

/** A module-scoped drawer: keeps lists out of the global navigation. */
export function ModuleDrawer({ open, onClose, title, id, side = 'left', actions, children, suspended = false }: ModuleDrawerProps) {
  const headingId = useId();
  const ref = useDialogFocus<HTMLElement>(open && !suspended, onClose);
  if (!open) return null;
  return (
    <div className="module-drawer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <aside ref={ref} id={id} className={'module-drawer is-' + side} role="dialog" aria-modal="true" aria-labelledby={headingId} tabIndex={-1}>
        <header className="module-drawer-header">
          <h2 id={headingId}>{title}</h2>
          {actions}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={'关闭' + title} title="收起"><X size={18} /></button>
        </header>
        <div className="module-drawer-body">{children}</div>
      </aside>
    </div>
  );
}
