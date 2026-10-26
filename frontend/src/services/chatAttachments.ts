export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'document';
  size: number;
  truncated: boolean;
}
export const CHAT_ATTACHMENT_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.docx,.txt,.md,.csv,.json';
export const CHAT_ATTACHMENT_LIMIT = 4;
export const CHAT_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const CHAT_ATTACHMENT_HELP = '图片、PDF、Word 或文本 · 最多 4 个，每个 8 MB';
export function attachmentSize(size: number): string { return size >= 1024 * 1024 ? (size / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(size / 1024)) + ' KB'; }
async function checkedResponse(response: Response): Promise<Response> {
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.error === 'string' ? data.error : typeof data?.message === 'string' ? data.message : '附件操作失败，请重试');
  }
  return response;
}
export async function uploadChatAttachment(file: File, request: typeof fetch, signal?: AbortSignal): Promise<ChatAttachment> {
  if (!file.size || file.size > CHAT_ATTACHMENT_BYTES) throw new Error('请选择非空文件，每个附件不能超过 8 MB');
  if (!/\.(jpe?g|png|webp|pdf|docx|txt|md|csv|json)$/i.test(file.name)) throw new Error('支持 JPG、PNG、WebP、PDF、DOCX、TXT、MD、CSV、JSON');
  const response = await checkedResponse(await request('/api/chat-attachments', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file, signal }));
  return response.json();
}
export async function attachmentBlob(attachment: ChatAttachment, request: typeof fetch, preview = false, signal?: AbortSignal): Promise<Blob> {
  if (!/^[a-f0-9-]{36}$/i.test(attachment.id)) throw new Error('附件标识无效');
  const response = await checkedResponse(await request('/api/chat-attachments/' + attachment.id + (preview ? '/preview' : '/content'), { signal }));
  return response.blob();
}
export async function downloadChatAttachment(attachment: ChatAttachment, request: typeof fetch): Promise<void> {
  const url = URL.createObjectURL(await attachmentBlob(attachment, request));
  const link = document.createElement('a');
  link.href = url; link.download = attachment.name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export interface AttachmentDraft {
  key: string; file: File; status: 'queued' | 'uploading' | 'ready' | 'error';
  attachment?: ChatAttachment; error?: string; preview?: string;
}
/** Both composers use the same serial queue. Removing a draft cancels its upload. */
export class AttachmentQueue {
  items: AttachmentDraft[] = [];
  error = '';
  private current?: { key: string; controller: AbortController };
  private disposed = false;
  constructor(private request: typeof fetch, private changed: () => void) {}
  get busy() { return this.items.some(item => item.status === 'queued' || item.status === 'uploading'); }
  get ready() { return this.items.flatMap(item => item.attachment ? [item.attachment] : []); }
  get blocked() { return this.items.some(item => item.status !== 'ready'); }
  add(files: File[]) {
    if (this.disposed) return;
    this.error = files.length + this.items.length > CHAT_ATTACHMENT_LIMIT ? '每条消息最多 4 个附件' : '';
    for (const file of files.slice(0, CHAT_ATTACHMENT_LIMIT - this.items.length)) this.items.push({ key: crypto.randomUUID(), file, status: 'queued', preview: /^image\/(jpeg|png|webp)$/.test(file.type) ? URL.createObjectURL(file) : undefined });
    this.changed(); void this.pump();
  }
  remove(key: string) {
    const item = this.items.find(value => value.key === key);
    if (item?.preview) URL.revokeObjectURL(item.preview);
    this.items = this.items.filter(value => value.key !== key);
    if (this.current?.key === key) this.current.controller.abort();
    this.error = ''; this.changed();
  }
  retry(key: string) { const item = this.items.find(value => value.key === key); if (item) { item.status = 'queued'; item.error = ''; this.changed(); void this.pump(); } }
  clear() { for (const item of [...this.items]) this.remove(item.key); }
  consume(ids: string[]) { for (const item of [...this.items]) if (item.attachment && ids.includes(item.attachment.id)) this.remove(item.key); }
  activate() { this.disposed = false; }
  dispose() { this.disposed = true; this.current?.controller.abort(); for (const item of this.items) if (item.preview) URL.revokeObjectURL(item.preview); this.items = []; }
  private async pump() {
    if (this.current || this.disposed) return;
    const item = this.items.find(value => value.status === 'queued');
    if (!item) return;
    const controller = new AbortController();
    this.current = { key: item.key, controller }; item.status = 'uploading'; this.changed();
    try {
      const attachment = await uploadChatAttachment(item.file, this.request, controller.signal);
      if (!controller.signal.aborted && !this.disposed) { item.attachment = attachment; item.status = 'ready'; }
    } catch (error) {
      if (!controller.signal.aborted && !this.disposed) { item.status = 'error'; item.error = error instanceof Error ? error.message : '上传失败，请重试'; }
    } finally { this.current = undefined; if (!this.disposed) { this.changed(); void this.pump(); } }
  }
}
