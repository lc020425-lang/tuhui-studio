import { useContext, useEffect, useRef, useState } from 'react';
import { Film, Images, ArrowUpRight, GitBranch, LoaderCircle, PencilLine, RotateCcw } from 'lucide-react';
import { UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import type { AgentBranchMode, AgentChatMessage, SourceRecord } from '../../api/agent';
import { ChatAttachmentCard } from './ChatAttachments';
import { agentFileLinks } from '../../services/agentResources';
import { handOffAsset } from '../../services/assetHandoff';
import { toReferenceDataUrl } from '../../services/referenceImages';
import { useUserStore } from '../../store';
import { AgentMessageEditor } from './AgentMessageEditor';
import type { AgentComposerDraft } from '../../store/agentStore';

interface AgentMessageListProps {
  messages: AgentChatMessage[];
  loading: boolean;
  modelsMissing: boolean;
  onOpenFiles: (messageId?: string) => void;
  onRecover?: (messageId: string, mode: AgentBranchMode) => void;
  recoveryBusy?: boolean;
  running?: boolean;
  editingMessageId?: string | null;
  onEdit?: (messageId: string) => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: (messageId: string, draft: AgentComposerDraft) => Promise<void>;
}
export const AGENT_EXAMPLES = [
  '帮我出一张白底产品图，主体是陶瓷杯',
  '给这款保温杯做三张不同场景的种草图',
  '把这些描述换成更专业的英文出图提示词',
  '帮我为这款黑金香水策划 6 秒微距开箱视频分镜并先出一张首帧图',
];
const SOURCE_LABELS: Record<SourceRecord['type'], string> = { provider_search: '供应商检索', provider_summary: '供应商公开摘要', application_search: '应用检索', text_link: '正文链接 · 非检索证据' };
function safeSourceUrl(value: string): boolean {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && ![...url.searchParams.keys()].some(key => /token|secret|key|signature|credential|authorization/i.test(key)); }
  catch { return false; }
}
function splitSourceFooter(content: string): { body: string; sources: SourceRecord[] } {
  const match = content.match(/\n\n来源：([\s\S]*)$/);
  if (!match || match.index === undefined) return { body: content, sources: [] };
  const sources = [...match[1].matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)]
    .filter(item => safeSourceUrl(item[2]))
    .map((item, index) => ({ id: 'legacy-' + index, title: item[1], url: item[2], type: 'text_link' as const, observedAt: '', eventId: '' }));
  return { body: content.slice(0, match.index).trim(), sources };
}
function activityLabel(message: AgentChatMessage): string {
  const activity = message.activity || message.activities?.at(-1);
  if (activity?.label && ['searching', 'reading'].includes(activity.phase)) return activity.label;
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(message.createdAt)) / 1_000));
  return `等待供应商响应 · 已等待 ${Number.isFinite(seconds) ? seconds : 0} 秒`;
}
function ReplyContent({ message, streaming }: { message: AgentChatMessage; streaming: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const legacy = splitSourceFooter(message.content);
  const records = Array.isArray(message.sources) ? message.sources : legacy.sources;
  const sources = records.filter(source => source && typeof source.url === 'string' && safeSourceUrl(source.url)).map(source => ({ ...source, type: Object.hasOwn(SOURCE_LABELS, source.type) ? source.type : 'text_link' as const }));
  const visible = expanded ? sources : sources.slice(0, 8);
  return <>
    <p className="whitespace-pre-wrap break-words">{legacy.body}{streaming && <span aria-hidden="true" className="agent-caret" />}</p>
    {(message.publicSummaries?.length || 0) > 0 && <details className="mt-3 text-xs text-[var(--fg-muted)]"><summary>供应商公开摘要（非隐藏思考）</summary>{message.publicSummaries!.map((summary, index) => <p key={summary.id || index} className="mt-2 whitespace-pre-wrap break-words">{summary.text}<span className="block">出处：{'供应商公开返回（publicSummary）'}{summary.observedAt ? ' · ' + new Date(summary.observedAt).toLocaleString() : ''}</span></p>)}</details>}
    {sources.length > 0 && <section className="mt-3" aria-label="回答来源">
      <p className="mb-2 text-xs text-[var(--fg-muted)]">来源 {sources.length} 条</p>
      <div className="flex flex-wrap gap-2">{visible.map(source => <a key={source.id || source.url} href={source.url} target="_blank" rel="noreferrer" className="inline-flex max-w-full flex-col rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--theme-primary)] hover:underline" title={SOURCE_LABELS[source.type] + (source.observedAt ? ' · 观测于 ' + new Date(source.observedAt).toLocaleString() : ' · 历史观测时间未知')}><span className="truncate">{source.title || new URL(source.url).hostname}</span><span className="text-[10px] text-[var(--fg-muted)]">{SOURCE_LABELS[source.type]}</span></a>)}</div>
      {sources.length > 8 && <button type="button" className="btn-quiet btn-sm mt-2" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起来源' : `展开全部 ${sources.length} 条来源`}</button>}
    </section>}
  </>;
}
function RecoveryButtons({ message, onRecover, onEdit, disabled }: { message: AgentChatMessage; onRecover?: AgentMessageListProps['onRecover']; onEdit?: AgentMessageListProps['onEdit']; disabled: boolean }) {
  const inRouter = useInRouterContext();
  const navigation = useContext(UNSAFE_NavigationContext);
  const [sendingVideo, setSendingVideo] = useState(false);

  if ((!onRecover && !onEdit) || message.status === 'pending' || message.status === 'streaming' || message.id.startsWith('local-')) return null;

  const completedImages = message.images.filter(img => img.status === 'completed' && img.imageUrl);
  const canSendToVideo =
    inRouter
    && message.role === 'assistant'
    && message.status === 'completed'
    && (Boolean(message.content.trim()) || completedImages.length > 0);

  const sendReplyToVideoStudio = async () => {
    const owner = useUserStore.getState().userId;
    if (!owner || sendingVideo) return;
    setSendingVideo(true);
    try {
      const dataUrls = completedImages.length
        ? await Promise.all(completedImages.slice(0, 2).map(img => toReferenceDataUrl(img.imageUrl!)))
        : [];
      const cleanedPrompt = splitSourceFooter(message.content).body.trim().slice(0, 1200);
      handOffAsset(owner, 'video', {
        imageDataUrl: dataUrls[0] || '',
        ...(dataUrls.length ? { imageDataUrls: dataUrls } : {}),
        ...(dataUrls.length === 1 ? { videoMode: 'image' as const } : dataUrls.length >= 2 ? { videoMode: 'first_last' as const } : {}),
        prompt: cleanedPrompt,
      });
      navigation?.navigator.push('/video', { assetSource: { prompt: cleanedPrompt } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '准备视频导播素材失败');
    } finally {
      setSendingVideo(false);
    }
  };

  return <div className="agent-message-actions" aria-label={message.role === 'user' ? '用户消息操作' : '回复操作'}>
    {message.role === 'user' && <button type="button" className="agent-message-action" aria-label="编辑消息" title="编辑消息" disabled={disabled} onClick={() => onEdit ? onEdit(message.id) : onRecover?.(message.id, 'edit')}><PencilLine size={15} aria-hidden="true" /></button>}
    {message.role === 'assistant' && onRecover && <>
      {['failed', 'cancelled'].includes(message.status) && <button type="button" className="agent-message-action" aria-label="重试" title="重试" disabled={disabled} onClick={() => onRecover(message.id, 'retry')}><RotateCcw size={15} aria-hidden="true" /></button>}
      <button type="button" className="agent-message-action" aria-label="从此处分支" title="从此处分支" disabled={disabled} onClick={() => onRecover(message.id, 'continue')}><GitBranch size={15} aria-hidden="true" /></button>
      {canSendToVideo && (
        <button
          type="button"
          className="agent-message-action"
          aria-label="转入视频导播台"
          title="将本轮策划文案与成图一键送入 AI 视频导播台"
          disabled={disabled || sendingVideo}
          onClick={() => void sendReplyToVideoStudio()}
        >
          {sendingVideo ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Film size={15} aria-hidden="true" />}
        </button>
      )}
    </>}
  </div>;
}
function Bubble({ message, onOpenFiles, onRecover, recoveryDisabled, editing, onEdit, onCancelEdit, onSubmitEdit }: {
  message: AgentChatMessage; onOpenFiles: (messageId?: string) => void;
  onRecover?: AgentMessageListProps['onRecover']; recoveryDisabled: boolean; editing: boolean;
  onEdit?: AgentMessageListProps['onEdit']; onCancelEdit?: AgentMessageListProps['onCancelEdit']; onSubmitEdit?: AgentMessageListProps['onSubmitEdit'];
}) {
  const isUser = message.role === 'user';
  const streaming = message.status === 'streaming' || message.status === 'pending';
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 2_000);
    return () => window.clearInterval(timer);
  }, [streaming]);
  const failed = message.status === 'failed' || message.status === 'cancelled';
  const fileCount = message.images.length + agentFileLinks(message).length;
  if (isUser) return <div id={'agent-message-' + message.id} className={'agent-message is-user' + (editing ? ' is-editing' : '')}>
    {editing && onSubmitEdit ? <AgentMessageEditor message={message} disabled={recoveryDisabled} onCancel={() => onCancelEdit?.()} onSend={draft => onSubmitEdit(message.id, draft)} /> : <div className="agent-user-message">
      <div className="agent-bubble">
        {(message.attachments?.length || 0) > 0 && <div className="chat-message-attachments">{message.attachments!.map(attachment => <ChatAttachmentCard key={attachment.id} attachment={attachment} onPreview={() => onOpenFiles(message.id)} />)}</div>}
        <p className="whitespace-pre-wrap break-words">{message.content}</p>
      </div>
      <RecoveryButtons message={message} onRecover={onRecover} onEdit={onEdit} disabled={recoveryDisabled} />
    </div>}
  </div>;
  const cancel = message.cancel;
  const pendingImages = cancel?.pendingImages;
  const continuing = cancel?.acceptedImagesContinue;
  return <div id={'agent-message-' + message.id} className="agent-message is-assistant"><div className="min-w-0 flex-1"><div className="agent-reply">
    {streaming && <p role="status" className="mb-2 flex items-center gap-2 text-xs text-[var(--fg-muted)]"><span className="spinner h-3.5 w-3.5" />{activityLabel(message)}</p>}
    {message.content || message.sources?.length || message.publicSummaries?.length ? <ReplyContent message={message} streaming={streaming} /> : !streaming && <p className="text-[var(--fg-subtle)]">（没有文字回复）</p>}
    {message.needsDetail && <p role="status" className="mt-2 text-xs text-[var(--fg-muted)]">正在核对服务端正文，暂不拼接不完整事件。</p>}
    {!streaming && <p className="mt-2 text-xs text-[var(--fg-subtle)]">{message.sources?.some(source => source && (source.type === 'provider_search' || source.type === 'application_search')) ? '本轮包含真实检索来源，详见来源标签。' : '本轮未确认联网检索；正文链接和公开摘要不等于检索证据。'}</p>}
    {fileCount > 0 && <button type="button" className="agent-resource-reference" onClick={() => onOpenFiles(message.id)}><Images size={17} /><span>{fileCount} 项内容已收进文件空间</span><ArrowUpRight size={15} /></button>}
    {failed && message.error && <p role="alert" className="alert alert-danger mt-3">{message.error}</p>}
    {cancel && <div role="status" className="alert alert-warning mt-3 text-xs"><p>{cancel.textStopped ? '文本已停止。' : '文本停止结果待核对。'}</p><p>{continuing === 'unknown' || pendingImages === null ? '图片继续情况尚未确认，请在任务中心核对；已提交的图片不会被停止。' : continuing ? typeof pendingImages === 'number' && pendingImages > 0 ? `已提交的 ${pendingImages} 张图片会继续生成。` : '已提交的图片会继续生成。' : '没有待完成的已提交图片。'}</p>{cancel.unsubmittedStopped && <p>尚未提交的任务已阻止。</p>}{cancel.reason && <p>{cancel.reason}</p>}</div>}
    {message.status === 'cancelled' && !message.error && !cancel && <p className="mt-2 text-xs text-[var(--fg-subtle)]">文本已停止，图片任务请到任务中心核对。</p>}
    <RecoveryButtons message={message} onRecover={onRecover} disabled={recoveryDisabled} />
  </div>{(message.provider || message.model) && message.status === 'completed' && <p className="agent-message-meta">{message.model}{message.images.length > 0 ? ` · ${message.images.length} 张图` : ''}</p>}</div></div>;
}
export function AgentMessageList({ messages, loading, modelsMissing, onOpenFiles, onRecover, recoveryBusy = false, running = false, editingMessageId, onEdit, onCancelEdit, onSubmitEdit }: AgentMessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);
  const last = messages[messages.length - 1];
  const scrollKey = `${messages.length}:${last?.content.length ?? 0}:${last?.images.map(image => image.status).join('') ?? ''}`;
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    endRef.current?.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'end' });
  }, [scrollKey]);
  if (loading) return <div className="flex flex-1 items-center justify-center py-16"><span role="status" aria-label="加载会话中" className="spinner h-6 w-6" /></div>;
  if (!messages.length) return <div className="agent-empty"><h2 className="agent-welcome-title">今天想创作什么？</h2><p className="empty-state-text">聊聊你的想法，或描述想要的画面。</p>{modelsMissing && <p role="alert" className="alert alert-warning mt-4 text-left">管理员还没有配置可用的语言模型，请联系管理员在「API 配置 → 语言模型」里设置连接。</p>}</div>;
  return <div className="agent-thread">{messages.map(message => <Bubble key={message.id} message={message} onOpenFiles={onOpenFiles} onRecover={onRecover} editing={editingMessageId === message.id} onEdit={onEdit} onCancelEdit={onCancelEdit} onSubmitEdit={onSubmitEdit} recoveryDisabled={recoveryBusy || running || Boolean(editingMessageId && editingMessageId !== message.id) || messages.some(item => item.status === 'pending' || item.status === 'streaming')} />)}<div ref={endRef} /></div>;
}
