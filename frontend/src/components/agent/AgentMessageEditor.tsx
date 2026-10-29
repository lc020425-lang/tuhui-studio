import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, FileText, LoaderCircle, X } from 'lucide-react';
import { AGENT_MAX_TEXT_LENGTH, type AgentChatMessage } from '../../api/agent';
import type { AgentComposerDraft } from '../../store/agentStore';

interface AgentMessageEditorProps {
  message: AgentChatMessage;
  disabled: boolean;
  onCancel: () => void;
  onSend: (draft: AgentComposerDraft) => Promise<void>;
}

export function AgentMessageEditor({ message, disabled, onCancel, onSend }: AgentMessageEditorProps) {
  const [content, setContent] = useState(message.content);
  const [attachments, setAttachments] = useState(message.attachments || []);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const hintId = useId();
  const canSend = !disabled && !submitting && (content.trim().length > 0 || attachments.length > 0) && content.length <= AGENT_MAX_TEXT_LENGTH;
  useEffect(() => {
    mounted.current = true;
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(Math.max(input.scrollHeight, 88), 280) + 'px';
  }, [content]);
  const submit = async () => {
    if (!canSend || pending.current) return;
    pending.current = true;
    setSubmitting(true);
    setError('');
    try { await onSend({ content, attachments }); }
    catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : '发送失败，修改内容已保留。'); }
    finally { pending.current = false; if (mounted.current) setSubmitting(false); }
  };
  return <form className="agent-inline-editor" aria-label="编辑消息" aria-busy={submitting} onSubmit={event => { event.preventDefault(); void submit(); }}>
    {attachments.length > 0 && <ul className="agent-edit-attachments" aria-label="保留附件">{attachments.map(file => <li key={file.id}><FileText size={14} aria-hidden="true" /><span title={file.name}>{file.name}</span><button type="button" aria-label={'移除附件 ' + file.name} disabled={submitting || disabled} onClick={() => setAttachments(files => files.filter(item => item.id !== file.id))}><X size={13} aria-hidden="true" /></button></li>)}</ul>}
    <textarea ref={inputRef} aria-label="编辑消息内容" aria-describedby={hintId} value={content} onChange={event => setContent(event.target.value)} maxLength={AGENT_MAX_TEXT_LENGTH} rows={3} disabled={submitting} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && !submitting && !disabled) { event.preventDefault(); onCancel(); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submit(); }
    }} />
    {error && <p className="agent-edit-error" role="alert">{error}</p>}
    <div className="agent-edit-footer"><p id={hintId}>原对话会保留</p><div>
      <button type="button" className="agent-edit-cancel" aria-label="取消编辑" disabled={submitting || disabled} onClick={onCancel}>取消</button>
      <button type="submit" className="agent-edit-send" aria-label="发送修改" disabled={!canSend}>{submitting ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={14} aria-hidden="true" />}{submitting ? '发送中…' : '发送'}</button>
    </div></div>
  </form>;
}
