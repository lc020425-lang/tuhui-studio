import type { AgentChatMessage } from '../api/agent';

export interface AgentFileLink { name: string; url: string; }
const FILE_EXTENSIONS = /\.(?:pdf|docx?|xlsx?|csv|tsv|pptx?|txt|md|json|zip|mp4|webm|mp3|wav|png|jpe?g|webp|gif)$/i;

/** Existing downloadable links can share the resource panel with generated images. */
export function agentFileLinks(message: AgentChatMessage): AgentFileLink[] {
  const files: AgentFileLink[] = [];
  const seen = new Set<string>();
  const generated = new Set(message.images.flatMap(image => image.imageUrl ? [image.imageUrl] : []));
  for (const match of message.content.matchAll(/\[([^\]\n]+)\]\(([^\s)]+)\)/g)) {
    const [, name, href] = match;
    if (href.startsWith('//') || (!href.startsWith('/') && !/^https?:\/\//i.test(href))) continue;
    try {
      const url = new URL(href, 'https://local.invalid');
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !FILE_EXTENSIONS.test(url.pathname)) continue;
      if (seen.has(href) || generated.has(href)) continue;
      seen.add(href);
      files.push({ name, url: href });
    } catch { /* Malformed links stay in the message text. */ }
  }
  return files;
}
