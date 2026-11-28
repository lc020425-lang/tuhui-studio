import { useEffect, useMemo, useState } from 'react';
import { Download, FileText, RefreshCw, X } from 'lucide-react';
import { useUserStore } from '../../store';
import { createCompanionFetch } from '../../services/companion';
import { attachmentBlob, attachmentSize, downloadChatAttachment, type AttachmentQueue, type ChatAttachment } from '../../services/chatAttachments';

export function AttachmentDrafts({ queue }: { queue: AttachmentQueue }) {
  return <>{queue.items.length > 0 && <ul className="chat-attachment-drafts" aria-label="待发送附件">{queue.items.map(item => <li className="chat-attachment-draft" key={item.key}>
    {item.preview ? <img src={item.preview} alt="" /> : <FileText size={22} />}
    <span className="chat-attachment-label"><strong title={item.file.name}>{item.file.name}</strong><small role={item.status === 'error' ? 'alert' : 'status'}>{item.error || (item.status === 'ready' ? (item.attachment?.truncated ? '已读取前 24000 字' : attachmentSize(item.file.size)) : '上传并读取中…')}</small></span>
    {item.status === 'error' && <button type="button" className="btn-icon" onClick={() => queue.retry(item.key)} aria-label={'重试上传 ' + item.file.name}><RefreshCw size={14} /></button>}
    <button type="button" className="btn-icon" onClick={() => queue.remove(item.key)} aria-label={'移除附件 ' + item.file.name}><X size={14} /></button>
  </li>)}</ul>}{queue.error && <p role="alert" className="chat-attachment-error">{queue.error}</p>}</>;
}

export function ChatAttachmentCard({ attachment, onPreview }: { attachment: ChatAttachment; onPreview?: (url: string) => void }) {
  const token = useUserStore(state => state.token);
  const userId = useUserStore(state => state.userId);
  const request = useMemo(() => createCompanionFetch(userId || '', token || ''), [userId, token]);
  const [previewState, setPreviewState] = useState<{ id: string; url: string; error: string }>({ id: '', url: '', error: '' });
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const url = previewState.id === attachment.id ? previewState.url : '';
  const error = downloadError || (previewState.id === attachment.id ? previewState.error : '');
  useEffect(() => {
    const controller = new AbortController(); let objectUrl = '';
    if (attachment.kind === 'image') void attachmentBlob(attachment, request, true, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob); setPreviewState({ id: attachment.id, url: objectUrl, error: '' });
    }).catch(err => { if (!controller.signal.aborted) setPreviewState({ id: attachment.id, url: '', error: err instanceof Error ? err.message : '预览加载失败' }); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment, request]);
  const download = async () => {
    setDownloading(true); setDownloadError('');
    try { await downloadChatAttachment(attachment, request); } catch (err) { setDownloadError(err instanceof Error ? err.message : '下载失败'); } finally { setDownloading(false); }
  };
  return <div className="chat-attachment-card">
    {url ? <button type="button" className="chat-attachment-thumbnail" onClick={() => onPreview ? onPreview(url) : void download()} aria-label={'查看图片 ' + attachment.name}><img src={url} alt={attachment.name} /></button> : <FileText size={24} aria-hidden="true" />}
    <span className="chat-attachment-label"><strong title={attachment.name}>{attachment.name}</strong><small>{attachmentSize(attachment.size)}{attachment.truncated ? ' · 部分内容' : ''}</small>{error && <small role="alert" className="chat-attachment-error">{error}</small>}</span>
    <button type="button" className="btn-icon" onClick={() => void download()} disabled={downloading} aria-label={'下载 ' + attachment.name} title="下载原文件"><Download size={16} /></button>
  </div>;
}
