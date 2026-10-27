import type { LanguageChatMessage } from '../languageClient';
import type { AgentMessageRole } from './contracts';
import { AGENT_HISTORY_MESSAGE_LIMIT, AGENT_HISTORY_MESSAGE_CHAR_LIMIT, AGENT_HISTORY_CHAR_BUDGET, AGENT_ANCHOR_CHAR_LIMIT } from './contracts';
export const AGENT_SYSTEM_PROMPT = [
  '你是「图绘 TUHUI」平台里的作图助手，用中文和用户对话，帮助用户把想法变成可交付的图片。',
  '',
  '对话规则：',
  '1. 自然语言部分一律用简体中文回答，语气自然、简洁，不要用 Markdown 表格，不要写图片链接。',
  '2. 只在确实需要出图时调用出图标记；只是答疑、追问、解释时不要输出标记块。',
  '3. 需要出图时，在回复文本的最后附上标记块，格式必须完全如下（标记块前后不要加代码围栏）：',
  '<<<IMAGE_GEN',
  '{"prompt":"完整的英文出图提示词","count":1}',
  '>>>',
  '4. prompt 必须是可直接提交给绘图模型的完整英文提示词，写清主体、材质、构图、光线、背景、风格和质量要求；一次多张时每张单独一个标记块，不要用同一个 prompt 凑数。',
  '5. count 表示这个提示词出几张，取值 1-4；整轮合计最多 4 张，超出会被丢弃。',
  '6. 一轮里如果需要 2-3 个不同方向，就写 2-3 个标记块，每个 prompt 各自描述清楚。',
  '7. prompt 不能为空；写不出合适的提示词时就不要输出标记块，先用中文问清楚需求。',
  '8. 不要在自然语言正文里重复提示词内容，正文只需要告诉用户「我准备出什么」。',
  '9. 只有用户要求查最新网页、商品资料或商品参考图时，才在正文最后输出一个联网标记：',
  '<<<WEB_SEARCH',
  '{"query":"简洁的搜索词"}',
  '>>>',
  '10. 联网结果只借鉴公开页面信息和光线、构图、背景；不要复制商品、Logo、包装、人物或图中文字。',
].join('\n');

// ─── 上下文组装 ──────────────────────────────────────────────────────────────

export interface AgentHistoryTurn {
  role: AgentMessageRole;
  content: string;
  attachmentIds?: string[];
}

/**
 * 组装发送给语言模型的消息数组。
 *
 * 预算策略：取最近 20 条（user + assistant），单条截断到 4000 字，总预算 24000 字，
 * 超出从最旧的丢。system prompt 固定在最前，当前用户输入永远在最后且不参与截断。
 *
 * **首条需求锚点**：长会话里用户最初说的「给这款保温杯做秋季新品图」会被预算滚掉，
 * 模型后面就开始瞎猜主体。所以若首条 user 消息已被丢，把它（截 300 字）补回最前，
 * 并用一条 assistant 占位说明中间有省略。
 */
export function buildAgentMessages(history: AgentHistoryTurn[], currentText: string, attachmentIds: string[] = []): Array<LanguageChatMessage & { attachmentIds?: string[] }> {
  const recent = history.slice(-AGENT_HISTORY_MESSAGE_LIMIT).map(turn => ({
    role: turn.role,
    attachmentIds: turn.attachmentIds,
    content: (turn.content || '').slice(0, AGENT_HISTORY_MESSAGE_CHAR_LIMIT),
  }));

  // 从最新往回取，直到预算用尽，保证最近的上下文优先。
  const kept: AgentHistoryTurn[] = [];
  let used = 0;
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const turn = recent[index];
    if (used + turn.content.length > AGENT_HISTORY_CHAR_BUDGET && kept.length > 0) break;
    kept.unshift(turn);
    used += turn.content.length;
  }

  const anchor = firstUserTurn(recent);
  const anchorDropped = Boolean(anchor) && !kept.some(turn => turn === anchor);
  const omitted = recent.length - kept.length;

  const prefix: LanguageChatMessage[] = anchor && anchorDropped
    ? [
      { role: 'user', content: anchor.content.slice(0, AGENT_ANCHOR_CHAR_LIMIT) },
      ...(omitted > 1
        ? [{ role: 'assistant' as const, content: `（此处省略中间 ${omitted - 1} 条历史消息，以上是最初的需求）` }]
        : []),
    ]
    : [];

  return [
    { role: 'system', content: AGENT_SYSTEM_PROMPT },
    ...prefix,
    ...kept.map(turn => ({ role: turn.role, content: turn.content, attachmentIds: turn.attachmentIds })),
    { role: 'user', content: currentText, attachmentIds },
  ];
}

/** 会话里第一条用户消息，作为需求锚点。 */
function firstUserTurn(turns: AgentHistoryTurn[]): AgentHistoryTurn | undefined {
  return turns.find(turn => turn.role === 'user');
}
