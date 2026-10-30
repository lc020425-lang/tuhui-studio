/** 图片状态机：与 `GeneratedImage.status` 同一套词汇。 */
export type AgentImageStatus = 'pending' | 'running' | 'completed' | 'failed';

export const AGENT_MAX_IMAGES_PER_TURN = 4;
export const AGENT_MAX_PROMPT_LENGTH = 1_000;
/** 标记块匹配：`<<<IMAGE_GEN {json} >>>`，JSON 部分允许跨行。 */
const IMAGE_BLOCK = /<<<IMAGE_GEN\s*([\s\S]*?)>>>/g;
const WEB_BLOCK = /<<<WEB_SEARCH\s*([\s\S]*?)>>>/g;

export interface AgentImageRequest {
  prompt: string;
  count: number;
}

export interface ParsedAgentReply {
  /** 移除标记块之后、给用户看的正文。 */
  text: string;
  /** 展开后的逐张出图请求，已按上限截断。 */
  images: AgentImageRequest[];
}

function normalizeCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(4, Math.floor(parsed));
}

/**
 * 解析模型输出里的出图标记。
 *
 * 规则：正则提取每个块的 JSON；解析失败或 prompt 为空的块**整块当普通文本保留**，
 * 绝不因为一个坏块让整轮失败。一轮合计最多 4 张，超出部分截断。
 */
export function parseAgentReply(content: string, maxImages = AGENT_MAX_IMAGES_PER_TURN): ParsedAgentReply {
  const source = typeof content === 'string' ? content : '';
  const keptSegments: string[] = [];
  const images: AgentImageRequest[] = [];
  let cursor = 0;
  let budget = Math.max(0, maxImages);

  IMAGE_BLOCK.lastIndex = 0;
  let match: RegExpExecArray | null = IMAGE_BLOCK.exec(source);
  while (match !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const rawJson = (match[1] || '').trim();

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      parsed = null;
    }

    const prompt = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as { prompt?: unknown }).prompt
      : undefined;
    const count = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as { count?: unknown }).count
      : undefined;

    const cleanPrompt = typeof prompt === 'string' ? prompt.trim().slice(0, AGENT_MAX_PROMPT_LENGTH) : '';

    if (!parsed || !cleanPrompt || budget <= 0) {
      // 保留原文，用户至少能看到模型想干什么（也便于排障）。
      keptSegments.push(source.slice(cursor, end));
      cursor = end;
      match = IMAGE_BLOCK.exec(source);
      continue;
    }

    const wanted = Math.min(normalizeCount(count), budget);
    for (let index = 0; index < wanted; index += 1) {
      images.push({ prompt: cleanPrompt, count: 1 });
    }
    budget -= wanted;

    keptSegments.push(source.slice(cursor, start));
    cursor = end;
    match = IMAGE_BLOCK.exec(source);
  }

  keptSegments.push(source.slice(cursor));
  const text = keptSegments
    .join('')
    .replace(WEB_BLOCK, block => isUsableMarkerBlock(block) ? '' : block)
    // 标记块被移除后常留下多余空行，收敛成最多一个空行。
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text, images };
}

/**
 * 流式增量过滤器：从推送文本中移除有效的图片和联网工具标记。
 *
 * 问题：标记块随 token 一点点到达，原样推给前端会先出现
 * `<<<IMAGE_GEN {"prompt":...` 再消失。做法是攒着可能是标记开头的尾巴，
 * 直到能确定它不是标记，或整个块收完。
 *
 * 关键：**只有能解析出有效 prompt 或 query 的块才丢弃**。解析失败或 prompt 为空的块
 * 要原样保留 —— 这与 `parseAgentReply` 的行为一致，否则流式过程中块会先消失
 * 再在 `done` 里重新出现。
 */
export class AgentMarkerFilter {
  private pending = '';

  /** 喂入一段增量，返回可以安全展示的部分（可能为空字符串）。 */
  push(chunk: string): string {
    this.pending += chunk;
    let output = '';

    for (;;) {
      const start = this.pending.search(/<<<(?:IMAGE_GEN|WEB_SEARCH)/);
      if (start < 0) {
        // 没有完整标记：只保留末尾可能是标记开头的部分，其余直接输出。
        const keep = trailingMarkerPrefix(this.pending);
        output += this.pending.slice(0, this.pending.length - keep.length);
        this.pending = keep;
        return output;
      }
      output += this.pending.slice(0, start);
      const rest = this.pending.slice(start);
      const end = rest.indexOf('>>>');
      if (end < 0) {
        // 标记还没收尾，整段扣住等后续增量。
        this.pending = rest;
        return output;
      }
      const block = rest.slice(0, end + 3);
      // 无效块保留原文，有效块丢弃（结构化图片卡片会替代它）。
      if (!isUsableMarkerBlock(block)) output += block;
      this.pending = rest.slice(end + 3);
    }
  }

  /** 流结束时把滞留的尾巴吐出来（未收尾的标记按普通文本处理）。 */
  flush(): string {
    const rest = this.pending;
    this.pending = '';
    return rest;
  }
}

/** 与最终解析同一判据：能 JSON.parse 且对应 prompt 或 query 非空。 */
function isUsableMarkerBlock(block: string): boolean {
  const match = /^<<<(IMAGE_GEN|WEB_SEARCH)\s*([\s\S]*?)>>>$/.exec(block);
  if (!match) return false;
  try {
    const parsed: unknown = JSON.parse(match[2].trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const value = match[1] === 'WEB_SEARCH' ? (parsed as { query?: unknown }).query : (parsed as { prompt?: unknown }).prompt;
    return typeof value === 'string' && value.trim().length > 0;
  } catch {
    return false;
  }
}

/** 末尾可能属于图片或联网标记前缀的最长部分。 */
function trailingMarkerPrefix(value: string): string {
  let prefix = '';
  for (const marker of ['<<<IMAGE_GEN', '<<<WEB_SEARCH']) {
    const maxLength = Math.min(marker.length - 1, value.length);
    for (let length = maxLength; length > prefix.length; length -= 1) {
      if (value.endsWith(marker.slice(0, length))) { prefix = value.slice(value.length - length); break; }
    }
  }
  return prefix;
}

export interface AgentWebSearchRequest { type: 'web_search'; query: string; position: number }
export function parseAgentWebSearches(content: string): AgentWebSearchRequest[] {
  const requests: AgentWebSearchRequest[] = [];
  for (const match of content.matchAll(WEB_BLOCK)) {
    try {
      const parsed: unknown = JSON.parse(match[1].trim());
      const query = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { query?: unknown }).query : '';
      if (typeof query === 'string' && query.trim()) requests.push({ type: 'web_search', query: query.trim().slice(0, 200), position: requests.length + 1 });
    } catch { /* Keep invalid blocks visible in the original text. */ }
  }
  return requests.slice(0, 1);
}
export interface AgentToolCall { type: 'image_generation'; prompt: string; count: number; position: number }
export function parseAgentToolCalls(content: string): { text: string; calls: AgentToolCall[]; rejectedBlocks: number } {
  const parsed=parseAgentReply(content);
  const rejectedBlocks = [...content.matchAll(/<<<IMAGE_GEN\s*([\s\S]*?)>>>/g)].filter(match=>!isUsableMarkerBlock(match[0])).length;
  return { rejectedBlocks, text:parsed.text,calls:parsed.images.map((image,index)=>({type:'image_generation',prompt:image.prompt,count:image.count,position:index+1})) };
}
