import type { ReactNode } from 'react';
import { XCircle } from 'lucide-react';
import { OverlayPortal } from '../common/OverlayPortal';
import { useDialogFocus } from '../../hooks/useDialogFocus';

/** Right-side editing surface: the provider list keeps its scroll and filter state. */
export function ProviderDrawer({ open, onClose, label, children }: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const panelRef = useDialogFocus<HTMLDivElement>(open, onClose);
  return <OverlayPortal>
    <div className="admin-drawer-backdrop" role="presentation"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} className="admin-drawer">
        <button type="button" className="admin-drawer-close" aria-label="关闭编辑面板" onClick={onClose}><XCircle size={18} /></button>
        {children}
      </div>
    </div>
  </OverlayPortal>;
}
