import { useEffect, useRef } from 'react';
import { Images, ArrowUpRight } from 'lucide-react';
import type { AgentChatMessage } from '../../api/agent';
import { ChatAttachmentCard } from './ChatAttachments';
import { agentFileLinks } from '../../services/agentResources';

interface AgentMessageListProps {
  messages: AgentChatMessage[];
  loading: boolean;
  /** 语言模型未配置时显示设置说明。 */
  modelsMissing: boolean;
  onOpenFiles: (messageId?: string) => void;
}

export const AGENT_EXAMPLES = [
  '帮我出一张白底产品图，主体是陶瓷杯',
  '给这款保温杯做三张不同场景的种草图',
  '把这些描述换成更专业的英文出图提示词',
];

function Bubble({ message, onOpenFiles }: { message: AgentChatMessage; onOpenFiles: (messageId?: string) => void }) {
  const isUser = message.role === 'user';
  const streaming = message.status === 'streaming';
  const failed = message.status === 'failed' || message.status === 'cancelled';
  const fileCount = message.images.length + agentFileLinks(message).length;

  if (isUser) {
    return (
      <div className="agent-message is-user">
        <div className="agent-bubble">
          {(message.attachments?.length || 0) > 0 && <div className="chat-message-attachments">{message.attachments!.map(attachment => <ChatAttachmentCard key={attachment.id} attachment={attachment} onPreview={() => onOpenFiles(message.id)} />)}</div>}
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="agent-message is-assistant">
      <div className="min-w-0 flex-1">
        <div className="agent-reply">
          {message.content ? (
            <p className="whitespace-pre-wrap break-words">
              {message.content}
              {streaming && <span aria-hidden="true" className="agent-caret" />}
            </p>
          ) : streaming ? (
            <p className="flex items-center gap-2 text-[var(--fg-muted)]">
              <span role="status" className="spinner h-3.5 w-3.5" />
              正在理解你的需求…
            </p>
          ) : (
            <p className="text-[var(--fg-subtle)]">（没有文字回复）</p>
          )}

          {fileCount > 0 && <button type="button" className="agent-resource-reference" onClick={() => onOpenFiles(message.id)}><Images size={17} /><span>{fileCount} 项内容已收进文件空间</span><ArrowUpRight size={15} /></button>}

          {failed && message.error && (
            <p role="alert" className="alert alert-danger mt-3">{message.error}</p>
          )}

          {message.status === 'cancelled' && !message.error && (
            <p className="mt-2 text-xs text-[var(--fg-subtle)]">已停止生成</p>
          )}
        </div>

        {(message.provider || message.model) && message.status === 'completed' && (
          <p className="agent-message-meta">
            {message.model}
            {message.images.length > 0 ? ` · ${message.images.length} 张图` : ''}
          </p>
        )}
      </div>
    </div>
  );
}

/** 消息流容器：自动滚到底、空状态引导、流式光标。 */
export function AgentMessageList({
  messages, loading, modelsMissing, onOpenFiles,
}: AgentMessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);
  const scrollKey = messages.length
    ? `${messages.length}:${messages[messages.length - 1]?.content.length ?? 0}:${messages[messages.length - 1]?.images.map(image => image.status).join('') ?? ''}`
    : '0';

  // 内容增长或图片状态变化时滚到底，让流式输出始终可见。
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    endRef.current?.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'end' });
  }, [scrollKey]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-16">
        <span role="status" aria-label="加载会话中" className="spinner h-6 w-6" />
      </div>
    );
  }

  if (messages.length === 0) {
    return (
      <div className="agent-empty">
        <h2 className="agent-welcome-title">今天想创作什么？</h2>
        <p className="empty-state-text">
          聊聊你的想法，或描述想要的画面。
        </p>
        {modelsMissing && <p role="alert" className="alert alert-warning mt-4 text-left">管理员还没有配置可用的语言模型，请联系管理员在「API 配置 → 语言模型」里填写 API Key 与 Base URL。</p>}
      </div>
    );
  }

  return (
    <div className="agent-thread">
      {messages.map(message => (
        <Bubble key={message.id} message={message} onOpenFiles={onOpenFiles} />
      ))}
      <div ref={endRef} />
    </div>
  );
}
