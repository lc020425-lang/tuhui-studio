export interface ParsedChangelogSection {
  version: string;
  date: string;
  items: Array<{ type: string; content: string }>;
}

/**
 * Parses markdown changelog (`## v1.2.0 - 2026-11-16` + `- [新增] ...`).
 */
export function parseStructuredChangelog(raw: string): ParsedChangelogSection[] {
  if (!raw || !raw.trim()) return [];
  const blocks = raw.split(/^##\s+/m).slice(1);
  return blocks
    .map(block => {
      const [headerLine = '', ...bodyLines] = block.trim().split(/\r?\n/);
      const headerMatch = headerLine.trim().match(/^(.+?)\s+-\s+(.+)$/);
      const version = (headerMatch?.[1] || headerLine).trim();
      const date = (headerMatch?.[2] || '').trim();
      const items: Array<{ type: string; content: string }> = [];
      for (const rawLine of bodyLines) {
        const line = rawLine.trim();
        const itemMatch = line.match(/^[+*-]\s+\[(.+?)\]\s+(.+)$/);
        if (itemMatch) {
          items.push({ type: itemMatch[1].trim(), content: itemMatch[2].trim() });
          continue;
        }
        if (line && items.length > 0 && !line.startsWith('#') && !line.startsWith('>')) {
          items[items.length - 1].content += ` ${line}`;
        }
      }
      return { version, date, items };
    })
    .filter(section => section.items.length > 0);
}

export function renderInlineCodeTokens(text: string): Array<{ kind: 'text' | 'code'; content: string }> {
  const tokens: Array<{ kind: 'text' | 'code'; content: string }> = [];
  const regex = /`([^`\n]+)`/g;
  let cursor = 0;
  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      tokens.push({ kind: 'text', content: text.slice(cursor, idx) });
    }
    tokens.push({ kind: 'code', content: match[1] });
    cursor = idx + match[0].length;
  }
  if (cursor < text.length) {
    tokens.push({ kind: 'text', content: text.slice(cursor) });
  }
  return tokens.length > 0 ? tokens : [{ kind: 'text', content: text }];
}

export function changelogTagClass(type: string): string {
  const normalized = type.trim();
  if (['新增', '添加', 'Added'].includes(normalized)) {
    return 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400';
  }
  if (['优化', '改进', 'Changed', 'Improved'].includes(normalized)) {
    return 'border-sky-500/30 bg-sky-500/12 text-sky-600 dark:text-sky-400';
  }
  if (['修复', '修正', 'Fixed'].includes(normalized)) {
    return 'border-amber-500/30 bg-amber-500/12 text-amber-600 dark:text-amber-400';
  }
  if (['移除', '删除', '废弃', 'Removed'].includes(normalized)) {
    return 'border-rose-500/30 bg-rose-500/12 text-rose-600 dark:text-rose-400';
  }
  return 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]';
}
