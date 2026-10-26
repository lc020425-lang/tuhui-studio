import { FormEvent, useState } from 'react';
import { Megaphone, MessageSquare, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { submitFeedback } from '../../api';
import { OverlayPortal } from '../common/OverlayPortal';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import type { Announcement } from './announcement';

function FeedbackDialog({ content, sending, onChange, onClose, onSubmit }: {
  content: string;
  sending: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
}) {
  const ref = useDialogFocus<HTMLFormElement>(true, onClose);
  return (
    <OverlayPortal>
      <div className="dialog-overlay is-sheet" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
        <form ref={ref} role="dialog" aria-modal="true" aria-labelledby="feedback-title" tabIndex={-1} className="dialog w-full max-w-md" onSubmit={onSubmit}>
          <header className="dialog-header">
            <div className="flex items-center gap-2"><MessageSquare size={18} className="text-[var(--fg-muted)]" /><h3 id="feedback-title" className="dialog-title">问题或建议</h3></div>
            <button type="button" className="icon-btn" onClick={onClose} disabled={sending} aria-label="关闭反馈"><X size={16} /></button>
          </header>
          <div className="dialog-body grid gap-2 p-5">
            <textarea className="input-field min-h-32" aria-label="遇到的问题或建议" value={content} disabled={sending} maxLength={1000} placeholder="遇到的问题或建议" onChange={event => onChange(event.target.value)} />
            <p className="field-hint text-right tabular">{content.trim().length}/1000</p>
          </div>
          <footer className="dialog-footer"><button type="submit" className="btn-primary" disabled={sending || !content.trim()}>{sending ? '发送中' : '发送'}</button></footer>
        </form>
      </div>
    </OverlayPortal>
  );
}

export function QueueBarTools({ announcement, onOpenAnnouncement }: {
  announcement: Announcement | null;
  onOpenAnnouncement: () => void;
}) {
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = content.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await submitFeedback(text);
      setContent('');
      setFeedbackOpen(false);
      toast.success('已收到反馈');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '反馈发送失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="queue-tools">
      {announcement && (
        <button type="button" className="queue-tool-button" onClick={onOpenAnnouncement} title="再看公告" aria-label="再看公告">
          <Megaphone size={13} />
          <span>公告</span>
        </button>
      )}
      <button type="button" className="queue-tool-button" onClick={() => setFeedbackOpen(true)} title="反馈" aria-haspopup="dialog" aria-expanded={feedbackOpen} aria-label="反馈">
        <MessageSquare size={13} />
        <span>反馈</span>
      </button>
      {feedbackOpen && (
        <FeedbackDialog content={content} sending={sending} onChange={setContent} onClose={() => { if (!sending) setFeedbackOpen(false); }} onSubmit={send} />
      )}
    </div>
  );
}
