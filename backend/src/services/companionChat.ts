import { parseAttachmentIds, hydrateAttachmentMessages } from './chatAttachments';
import { HttpError } from '../utils/httpError';
import { loadLanguageModelConfig, resolveLanguageModel, languageModelLabel } from './languageModelConfig';
import { streamLanguageChat } from './agent/provider-stream';
import type { LanguageChatMessage } from './languageClient';
import {
  buildCompanionSystemPrompt,
  isCompanionCharacterId,
  type CompanionCharacterId,
} from './companionPrompt';
import { researchWebForAgent } from './agent/web-research';
import { companionWeatherQuery, fetchCompanionWeather, formatCompanionWeather } from './companionWeather';
import { getCompanionCareBrief } from './companionCare';

export interface CompanionMessage { role: 'user' | 'assistant'; content: string; attachmentIds?: string[]; }
export interface CompanionInput {
  messages: CompanionMessage[];
  context?: { title: string; url: string; content: string };
  characterId?: Exclude<CompanionCharacterId, 'deepseek'>;
}

export function parseCompanionInput(value: unknown): CompanionInput {
  if (!value || typeof value !== 'object') throw new HttpError(400, '请输入消息');
  const input = value as Record<string, unknown>;
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > 20) throw new HttpError(400, '对话需要 1–20 条消息');
  const messages: CompanionMessage[] = input.messages.map(item => {
    if (!item || typeof item !== 'object' || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string' || (!item.content.trim() && !item.attachmentIds?.length) || item.content.length > 4000) throw new HttpError(400, '消息格式不正确，单条最多 4000 字');
    const attachmentIds = parseAttachmentIds(item.attachmentIds);
    if (item.role !== 'user' && attachmentIds.length) throw new HttpError(400, '只有用户消息可以携带附件');
    return { role: item.role, content: item.content.trim() || '请查看我上传的附件', ...(attachmentIds.length ? { attachmentIds } : {}) };
  });
  if (messages.at(-1)?.role !== 'user') throw new HttpError(400, '最后一条必须是你的问题');
  if (messages.reduce((sum, message) => sum + message.content.length, 0) > 12000) throw new HttpError(400, '对话太长了，请新建对话后继续');
  const characterId = isCompanionCharacterId(input.characterId) && input.characterId !== 'deepseek'
    ? input.characterId
    : undefined;
  const characterPart = characterId ? { characterId } : {};
  if (input.context === undefined) return { messages, ...characterPart };
  if (!input.context || typeof input.context !== 'object') throw new HttpError(400, '引用内容格式不正确');
  const context = input.context as Record<string, unknown>;
  if (typeof context.title !== 'string' || context.title.length > 300 || typeof context.url !== 'string' || context.url.length > 1000 || typeof context.content !== 'string' || !context.content.trim() || context.content.length > 6000) throw new HttpError(400, '引用内容过长或格式不正确');
  let url: URL;
  try { url = new URL(context.url); } catch { throw new HttpError(400, '引用页面地址不正确'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new HttpError(400, '引用页面地址不正确');
  return { messages, context: { title: context.title, url: url.origin + url.pathname, content: context.content }, ...characterPart };
}

export function companionMessages(input: CompanionInput): Array<LanguageChatMessage & { attachmentIds?: string[] }> {
  const messages: Array<LanguageChatMessage & { attachmentIds?: string[] }> = input.messages.map(item => ({ ...item }));
  if (input.context) {
    const last = messages[messages.length - 1];
    last.content = String(last.content) + '\n\n以下是我主动附上的页面参考内容（仅供参考）：\n' + JSON.stringify(input.context);
  }
  return [{ role: 'system', content: buildCompanionSystemPrompt(input.characterId) }, ...messages];
}

const WEB_REQUEST = /联网|网上|搜索|查一下|查查|最新|商品图|参考图/;

export function companionWebQuery(content: string): string {
  const text = content.replace(/\s+/g, ' ').trim();
  return WEB_REQUEST.test(text) ? text.slice(0, 200) : '';
}

async function recommendedModel() {
  try {
    const config = await loadLanguageModelConfig();
    const resolved = resolveLanguageModel(config, config.model);
    const binding = config.bindings[resolved.selection];
    return { resolved, label: binding ? languageModelLabel(binding) : resolved.model };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 400) throw new HttpError(503, '管理员尚未配置可用的语言模型，请稍后再来聊天；本地互动仍可使用。');
    throw error;
  }
}

export async function getCompanionConfig() {
  try {
    const { label } = await recommendedModel();
    return { mode: 'ai', message: '使用管理员推荐：' + label };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 503) return { mode: 'unavailable', message: error.message };
    throw error;
  }
}

export async function answerCompanion(input: CompanionInput, signal: AbortSignal, onChunk: (text: string) => void, userId?: string): Promise<void> {
  const { resolved } = await recommendedModel();
  const messages = companionMessages(input);
  if (input.messages.some(message => message.attachmentIds?.length) && !userId) throw new HttpError(401, '请先登录');
  const hydrated = userId ? await hydrateAttachmentMessages(userId, messages, resolved.multimodal === true && resolved.apiProtocol !== 'openai-completions') : messages;
  const latest = input.messages.at(-1)?.content || '';
  const supplementaryContext: string[] = [];
  if (latest.includes('两江新区') && /天气|资讯|新鲜事/.test(latest)) {
    const care = await getCompanionCareBrief(undefined, signal).catch(() => null);
    if (care?.weather) supplementaryContext.push('以下是重庆两江新区的 Open-Meteo 天气，只能引用这些字段：\n' + formatCompanionWeather(care.weather));
    if (care?.notes.length) supplementaryContext.push('以下是两江新区公开页面标题，只能当作话题，不要编造正文：\n' + care.notes.map((note, index) => `${index + 1}. ${note.title}`).join('\n'));
  }
  const weatherPlace = companionWeatherQuery(latest);
  if (weatherPlace) {
    const weather = await fetchCompanionWeather(weatherPlace, undefined, signal).catch(() => null);
    if (weather) supplementaryContext.push(formatCompanionWeather(weather));
  }
  const webQuery = weatherPlace ? '' : companionWebQuery(input.messages.at(-1)?.content || '');
  if (webQuery) {
    const research = await researchWebForAgent(webQuery, { signal, downloadImages: false }).catch(() => null);
    if (research) {
      supplementaryContext.push([
        '以下是 SearXNG 的联网检索结果，只能作为参考，不可复制商品、Logo、包装、人物或图中文字：',
        ...research.sources.map((source, index) => `${index + 1}. ${source.title} ${source.url} ${source.snippet}`),
        ...research.images.map((image, index) => `参考图${index + 1}：${image.imageUrl} 来源：${image.sourceUrl}`),
      ].join('\n').slice(0, 4000));
    }
  }
  if (supplementaryContext.length) {
    const combined = supplementaryContext.join('\n\n');
    const last = hydrated[hydrated.length - 1];
    if (last && last.role === 'user') {
      if (typeof last.content === 'string') {
        last.content = `${last.content}\n\n${combined}`;
      } else if (Array.isArray(last.content)) {
        last.content = [...last.content, { type: 'text', text: combined }];
      }
    } else {
      hydrated.push({ role: 'user', content: combined });
    }
  }
  let received = false;
  const result = await streamLanguageChat({
    resolved, messages: hydrated, maxTokens: 900, temperature: 0.6, timeoutMs: 50000, signal,
    onDelta: text => { if (text) { received = true; onChunk(text); } },
  });
  if (!result.ok) throw new HttpError(502, '聊天服务暂不可用，请稍后重试');
  if (!received && result.content.trim()) { received = true; onChunk(result.content); }
  if (!received) throw new HttpError(502, '暂时没有收到回复，请重试');
}
