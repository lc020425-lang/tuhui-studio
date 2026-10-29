import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Square, Paperclip, FileText, X } from 'lucide-react';
import { AGENT_MAX_TEXT_LENGTH } from '../../api/agent';

import { AttachmentDrafts } from './ChatAttachments';
import { CHAT_ATTACHMENT_ACCEPT, CHAT_ATTACHMENT_HELP, type AttachmentQueue, type ChatAttachment } from '../../services/chatAttachments';

interface AgentComposerProps {
  attachments?: AttachmentQueue;
  recoveryAttachments?: ChatAttachment[];
  onRemoveRecoveryAttachment?: (id: string) => void;
  retryDraft?: boolean;
  actionBusy?: boolean;
  text: string;
  onTextChange: (value: string) => void;
  modelsLoading: boolean;
  /** 正在流式接收回复：发送按钮变成停止按钮。 */
  streaming: boolean;
  /** 语言模型缺失时禁用输入并给出原因。 */
  disabled: boolean;
  onSend: () => void;
  onStop: () => void;
}

/**
 * 输入框 + 发送/停止；模型选择由右上角设置管理，与商品出图共用 Composer 样式。
 * 文本域随内容自动长高，但高度上限按视口算，320px 宽也不会把消息流挤没。
 */
export function AgentComposer({
  text, onTextChange, modelsLoading, streaming, disabled, onSend, onStop, attachments,
  recoveryAttachments = [], onRemoveRecoveryAttachment, retryDraft = false, actionBusy = false,
}: AgentComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachmentLimitError, setAttachmentLimitError] = useState('');
  const attachmentCount = new Set([...recoveryAttachments, ...(attachments?.ready || [])].map(file => file.id)).size;
  const canSend = !disabled && !actionBusy && !streaming && !attachments?.blocked && attachmentCount <= 4 && (text.trim().length > 0 || attachmentCount > 0);
  const addFiles = (files: File[]) => {
    if (!attachments || disabled || streaming || actionBusy) return;
    const remainingSlots = Math.max(0, 4 - recoveryAttachments.length - attachments.items.length);
    setAttachmentLimitError(files.length > remainingSlots ? '每条消息最多 4 个附件，请先移除部分附件' : '');
    attachments.add(files.slice(0, remainingSlots));
  };
  const remaining = AGENT_MAX_TEXT_LENGTH - text.length;
  useEffect(() => { if (recoveryAttachments.length + (attachments?.items.length || 0) < 4) setAttachmentLimitError(''); }, [recoveryAttachments.length, attachments?.items.length]);

  // 输入变化后重新计算高度：先归零再按 scrollHeight 设置，才能正确收缩。
  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 200)}px`;
  }, [text]);

  return (
    <div className="agent-composer">
      <div className="composer" onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); addFiles(Array.from(event.dataTransfer.files)); } }}>
        {recoveryAttachments.length > 0 && <ul className="chat-attachment-drafts agent-recovery-attachments" aria-label="已保留的待发送附件">{recoveryAttachments.map(file => <li className="chat-attachment-draft" key={file.id}><FileText size={20} aria-hidden="true" /><span className="chat-attachment-label"><strong title={file.name}>{file.name}</strong><small>已上传 · 不会重复上传</small></span><button type="button" className="btn-icon" disabled={actionBusy || streaming} onClick={() => onRemoveRecoveryAttachment?.(file.id)} aria-label={'移除保留附件 ' + file.name}><X size={14} /></button></li>)}</ul>}
        {attachments && <AttachmentDrafts queue={attachments} />}
        <input ref={fileInputRef} type="file" multiple accept={CHAT_ATTACHMENT_ACCEPT} hidden aria-label="添加图片或附件" onChange={event => { if (event.target.files) addFiles(Array.from(event.target.files)); event.target.value = ''; }} />
        <textarea
          ref={textareaRef}
          aria-label="给 AI 助手的消息"
          rows={1}
          className="composer-input max-h-[200px] min-h-[48px] disabled:opacity-60"
          placeholder={modelsLoading ? '正在加载模型…' : disabled ? '语言模型未配置，暂时无法发送' : '描述你想要的画面，或直接问点什么…'}
          value={text}
          disabled={disabled || actionBusy}
          maxLength={AGENT_MAX_TEXT_LENGTH}
          onChange={event => onTextChange(event.target.value)}
          onPaste={event => { const files = Array.from(event.clipboardData.files); if (files.length && attachments && !disabled && !streaming) { event.preventDefault(); addFiles(files); } }}
          onKeyDown={event => {
            // 中文输入法组合期间的回车不能当发送。
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
              event.preventDefault();
              if (canSend) onSend();
            }
          }}
        />

        <div className="composer-bar agent-composer-actions">
          {attachments && <button type="button" className="icon-btn" disabled={disabled || actionBusy || streaming || attachments.items.length + recoveryAttachments.length >= 4} onClick={() => fileInputRef.current?.click()} aria-label="添加图片或附件" title={CHAT_ATTACHMENT_HELP}><Paperclip size={18} /></button>}
          <span className="chat-attachment-hint">{attachments?.busy ? '正在上传并读取…' : '可粘贴图片、拖入文件'}</span>
          {streaming ? (
            <button type="button" className="btn-ghost btn-sm ml-auto" onClick={onStop}>
              <Square size={12} /> 停止
            </button>
          ) : (
            <button type="button" className="composer-send" disabled={!canSend} onClick={onSend} aria-label="发送消息" title="发送（Enter）">
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </div>
      {retryDraft && <p className="agent-retry-hint" role="status">已恢复原消息与附件，可编辑后点击发送重试。创建分支尚未调用模型。</p>}
      {(attachmentLimitError || attachmentCount > 4) && <p role="alert" className="chat-attachment-error">{attachmentLimitError || '每条消息最多 4 个附件，请先移除部分附件。'}</p>}
      {remaining <= 500 && <p className="composer-hint tabular">剩 {remaining} 字</p>}
      <p className="composer-hint">AI 助手会自行判断是否出图；一轮最多 4 张，出图会消耗今日额度。Enter 发送，Shift+Enter 换行。</p>
    </div>
  );
}
