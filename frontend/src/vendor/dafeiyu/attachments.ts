import { attachmentBlob, attachmentSize, downloadChatAttachment, type ChatAttachment } from '../../services/chatAttachments';
import { icon } from './icons';

/** Keep local history small and discard unknown fields instead of replaying browser-supplied content. */
export function restoredAttachments(value: unknown): ChatAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap(item => {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(item.id) || typeof item.name !== 'string' || !['image', 'document'].includes(item.kind) || !Number.isFinite(item.size)) return [];
    return [{ id: item.id, name: item.name.slice(0, 180), kind: item.kind, size: item.size, mimeType: String(item.mimeType || '').slice(0, 100), truncated: item.truncated === true }];
  });
}
export class CompanionAttachmentViews {
  private controller = new AbortController();
  private urls: string[] = [];
  constructor(private request: typeof fetch) {}
  clear() { this.controller.abort(); this.controller = new AbortController(); this.urls.forEach(url => URL.revokeObjectURL(url)); this.urls = []; }
  render(attachment: ChatAttachment): HTMLElement {
    const row = document.createElement('div'); row.className = 'attachment-row';
    const imageButton = document.createElement('button'); imageButton.type = 'button'; imageButton.className = 'attachment-preview'; imageButton.innerHTML = icon('file', 22); imageButton.setAttribute('aria-label', '展开图片 ' + attachment.name);
    if (attachment.kind === 'image') {
      row.append(imageButton);
      const signal = this.controller.signal;
      void attachmentBlob(attachment, this.request, true, signal).then(blob => {
        if (signal.aborted) return;
        const url = URL.createObjectURL(blob); this.urls.push(url);
        const image = document.createElement('img'); image.src = url; image.alt = attachment.name; imageButton.replaceChildren(image);
      }).catch(() => { if (!signal.aborted) imageButton.title = '图片暂不可用，可尝试下载'; });
      imageButton.addEventListener('click', () => { const expanded = row.classList.toggle('is-expanded'); imageButton.setAttribute('aria-expanded', String(expanded)); });
    } else { const iconElement = document.createElement('span'); iconElement.innerHTML = icon('file', 22); row.append(iconElement); }
    const label = document.createElement('span'); label.className = 'attachment-label';
    const name = document.createElement('strong'); name.textContent = attachment.name; name.title = attachment.name;
    const detail = document.createElement('small'); detail.textContent = attachmentSize(attachment.size) + (attachment.truncated ? ' · 部分内容' : '');
    label.append(name, detail);
    const download = document.createElement('button'); download.type = 'button'; download.className = 'icon-button'; download.innerHTML = icon('download', 16); download.setAttribute('aria-label', '下载 ' + attachment.name);
    download.addEventListener('click', async () => { download.disabled = true; try { await downloadChatAttachment(attachment, this.request); } catch (error) { detail.textContent = error instanceof Error ? error.message : '下载失败'; detail.setAttribute('role', 'alert'); } finally { download.disabled = false; } });
    row.append(label, download); return row;
  }
}
