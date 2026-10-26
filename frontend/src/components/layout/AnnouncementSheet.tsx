import { Megaphone, X } from 'lucide-react';
import { OverlayPortal } from '../common/OverlayPortal';
import { useDialogFocus } from '../../hooks/useDialogFocus';

export function AnnouncementSheet({ title, content, onClose }: { title: string; content: string; onClose: () => void }) {
  const ref = useDialogFocus<HTMLDivElement>(true, onClose);
  return (
    <OverlayPortal>
      <div className="dialog-overlay is-sheet" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="announcement-title" tabIndex={-1} className="dialog w-full max-w-md">
          <header className="dialog-header">
            <div className="flex min-w-0 items-center gap-2"><Megaphone size={18} className="shrink-0 text-[var(--fg-muted)]" /><h3 id="announcement-title" className="dialog-title">{title}</h3></div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭公告"><X size={16} /></button>
          </header>
          <div className="dialog-body grid gap-5 p-5">
            <div className="whitespace-pre-wrap break-words text-sm leading-7">{content}</div>
            <p className="field-hint">本次更新只提示一次，可在队列栏再次查看</p>
          </div>
          <footer className="dialog-footer"><button type="button" className="btn-primary" onClick={onClose}>知道了</button></footer>
        </div>
      </div>
    </OverlayPortal>
  );
}
