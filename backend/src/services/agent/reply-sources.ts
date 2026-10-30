/**
 * 回复正文与来源标签的归一边界。
 *
 * 产品要求：正文里不出现裸链接，所有来源统一放到回复结尾的标签区。
 * 这里只做纯文本处理，不访问网络，也不判断来源是否真实可访问。
 */

export interface ReplySource {
  title: string;
  url: string;
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

/** 只接受可点击的 HTTP(S) 地址，拒绝带凭据或非网页协议的 URL。 */
export function isSafeSourceUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * 把正文里的 Markdown 链接和裸 URL 收进来源列表，正文只保留可读标题。
 * 来源按正文出现顺序收集；代码块（``` 包裹）内的地址视为内容，不迁移。
 */
export function extractInlineSources(text: string): { body: string; sources: ReplySource[] } {
  const found: ReplySource[] = [];
  const segments = text.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g);
  const cleaned = segments.map(segment => {
    if (segment.startsWith('```') || segment.startsWith('~~~')) return segment;
    const pattern = /\[(\[[^\]\n]{1,118}\]|[^\]\n]{1,120})\]\(\s*(https?:\/\/)|https?:\/\//gi;
    let result = '';
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(segment))) {
      const markdown = Boolean(match[1]);
      const start = match.index;
      const urlStart = markdown ? pattern.lastIndex - match[2].length : start;
      let end = urlStart;
      let parentheses = 0;
      while (end < segment.length) {
        const char = segment[end];
        if (/[\s<>"'）】\]]/.test(char)) break;
        if (char === '(') parentheses += 1;
        if (char === ')') { if (parentheses === 0) break; parentheses -= 1; }
        end += 1;
      }
      const raw = segment.slice(urlStart, end);
      const url = raw.replace(/[.,;:!?，。；：！？、]+$/g, '');
      const punctuation = raw.slice(url.length);
      result += segment.slice(lastIndex, start);
      const label = markdown ? (match[1].trim().replace(/https?:\/\/\S+/gi, '').trim() || sourceHost(url)) : sourceHost(url);
      if (isSafeSourceUrl(url)) found.push({ title: label, url });
      if (markdown) result += label;
      result += punctuation;
      lastIndex = end + (markdown && segment[end] === ')' ? 1 : 0);
      pattern.lastIndex = Math.max(lastIndex, pattern.lastIndex);
    }
    result += segment.slice(lastIndex);
    return result.replace(/[ \t]+([，。；、])/g, '$1').replace(/[ \t]+$/gm, '');
  });
  return { body: cleaned.join(''), sources: found };
}

export interface AppendSourceOptions {
  /** 尾部最多展示多少条来源；正文与日志仍保留完整计数。 */
  limit?: number;
}

/**
 * 追加「来源：」标签区。相同 URL 只保留第一次出现，标题取首个非空值。
 * 返回正文，调用方负责落库与推送；前端按同一格式拆成尾部标签。
 */
export function appendSourceFooter(
  text: string,
  sources: ReplySource[],
  options: AppendSourceOptions = {},
): string {
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const extracted = extractInlineSources(text);
  const all = [...sources, ...extracted.sources]
    .filter(source => isSafeSourceUrl(source.url))
    .filter((source, index, list) => list.findIndex(item => item.url === source.url) === index)
    .slice(0, limit);
  const body = extracted.body.trim();
  if (!all.length) return body;
  const links = all
    .map(source => `[${(source.title || sourceHost(source.url)).replace(/[\[\]\r\n]/g, '')}](${source.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`)
    .join('  ');
  return `${body}\n\n来源：${links}`;
}

/** 只缓冲未结束的 URL、Markdown 链接或围栏前缀，普通单行正文即时释放。 */
export class ReplySourceFilter {
  private pending = '';
  private fence = '';
  readonly sources: ReplySource[] = [];

  push(chunk: string): string {
    this.pending += chunk;
    return this.drain(false);
  }

  flush(): string { return this.drain(true); }

  private drain(final: boolean): string {
    let result = '';
    while (this.pending) {
      if (this.fence) {
        const end = this.pending.indexOf(this.fence);
        if (end >= 0) {
          result += this.pending.slice(0, end + 3);
          this.pending = this.pending.slice(end + 3);
          this.fence = '';
          continue;
        }
        const suffix = !final ? this.pending.match(/[`~]{1,2}$/)?.[0].length || 0 : 0;
        result += this.pending.slice(0, this.pending.length - suffix);
        this.pending = this.pending.slice(this.pending.length - suffix);
        break;
      }
      const special = /https?:\/\/|\[|[`~]/i.exec(this.pending);
      let end = special?.index ?? this.pending.length;
      if (!special && !final) {
        const partial = this.pending.match(/(?:h(?:t(?:t(?:p(?:s(?::(?:\/)?)?|:(?:\/)?)?)?)?)?|[ \t]+)$/i)?.[0];
        if (partial) end -= partial.length;
      }
      if (end > 0) {
        result += this.clean(this.pending.slice(0, end));
        this.pending = this.pending.slice(end);
        continue;
      }
      if (!special) {
        if (final) { result += this.clean(this.pending); this.pending = ''; }
        break;
      }
      if (this.pending.startsWith('```') || this.pending.startsWith('~~~')) {
        this.fence = this.pending.slice(0, 3);
        result += this.fence;
        this.pending = this.pending.slice(3);
        continue;
      }
      if (/^[`~]/.test(this.pending)) {
        if (!final && /^[`~]{1,2}$/.test(this.pending)) break;
        result += this.pending[0]; this.pending = this.pending.slice(1); continue;
      }
      if (this.pending.startsWith('[')) {
        const close = this.pending.indexOf('](');
        const newline = this.pending.indexOf('\n');
        if (close < 0) {
          if (!final && newline < 0) break;
          result += this.pending[0]; this.pending = this.pending.slice(1); continue;
        }
        let depth = 1, index = close + 2;
        for (; index < this.pending.length && depth; index += 1) {
          if (this.pending[index] === '(') depth += 1;
          if (this.pending[index] === ')') depth -= 1;
        }
        if (depth && !final) break;
        result += this.clean(this.pending.slice(0, index));
        this.pending = this.pending.slice(index);
        continue;
      }
      const boundary = this.pending.search(/[\s<>"'）】\]]/);
      if (boundary < 0 && !final) break;
      const length = boundary < 0 ? this.pending.length : boundary;
      result += this.clean(this.pending.slice(0, length));
      this.pending = this.pending.slice(length);
    }
    return result;
  }

  private clean(text: string): string {
    const extracted = extractInlineSources(text);
    for (const source of extracted.sources) {
      if (!this.sources.some(item => item.url === source.url)) this.sources.push(source);
    }
    return extracted.body;
  }
}
