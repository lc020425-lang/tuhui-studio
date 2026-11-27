import { prisma } from '../utils/prisma';
import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { getUploadDirectory, localStoragePath, resolveImageStorageDirectory } from './imageStorage';
import type { GeminiContent, GeminiContentPart } from './aiProviders/types';

/**
 * 连续改图的多轮历史：存储格式 ⇄ Gemini generateContent `contents`。
 *
 * Gemini 规定（Thought signatures 文档）：自己管理多轮历史时，必须把模型每轮返回的
 * parts 原样回传，包括挂在 part 上的 thoughtSignature 和 thought 块，不能删改。
 * 所以模型返回的 parts 除了图片字节外全部原样存进 ImageChatTurn.modelParts；
 * 图片字节写入存储，用 storedImage 引用，回放时再还原成 inlineData。
 * Historical image-chat helpers still used by stored generation payloads.
 */

/** Completed turns replayed per request; older turns are dropped first. */
export const IMAGE_CHAT_HISTORY_MAX_TURNS = 6;
/** Decoded bytes of inline images per request (history + current references). */
export const IMAGE_CHAT_HISTORY_MAX_INLINE_BYTES = 14 * 1024 * 1024;

export type GeminiReferenceRole = 'reference' | 'subject' | 'character' | 'style' | 'scene' | 'layout';

const VALID_REFERENCE_ROLES = new Set<GeminiReferenceRole>([
  'reference', 'subject', 'character', 'style', 'scene', 'layout',
]);

const REFERENCE_ROLE_LABELS: Record<GeminiReferenceRole, string> = {
  reference: '参考图',
  subject: '商品/主体参考',
  character: '人物/角色一致性参考',
  style: '风格/光影/色调参考',
  scene: '场景/背景参考',
  layout: '构图/版式参考',
};

/** ImageChatTurn.referenceImages entry. The file is private; its URL needs accessToken. */
export interface StoredImageChatReference {
  url: string;
  mimeType: string;
  accessToken: string;
  role?: GeminiReferenceRole;
  label?: string;
}

/** ImageChatTurn.modelParts entry: a response part verbatim, with inlineData moved to storage. */
export type StoredGeminiPart = GeminiContentPart & {
  storedImage?: { url: string; mimeType: string };
};

/** One completed turn of the branch being continued. */
export interface ImageChatHistoryTurn {
  id: string;
  userText: string;
  referenceImages: StoredImageChatReference[];
  modelParts: StoredGeminiPart[];
}

/** The user turn being generated now. */
export interface ImageChatCurrentTurn {
  userText: string;
  referenceImages: StoredImageChatReference[];
}

export interface ImageChatHistoryBudget {
  maxTurns: number;
  maxInlineBytes: number;
}

export const DEFAULT_IMAGE_CHAT_HISTORY_BUDGET: ImageChatHistoryBudget = {
  maxTurns: IMAGE_CHAT_HISTORY_MAX_TURNS,
  maxInlineBytes: IMAGE_CHAT_HISTORY_MAX_INLINE_BYTES,
};

/** Higher budget for dedicated Gemini Studio sessions with 2K/4K outputs and up to 14 references. */
export const GEMINI_STUDIO_HISTORY_BUDGET: ImageChatHistoryBudget = {
  maxTurns: 8,
  maxInlineBytes: 28 * 1024 * 1024,
};

export function parseStoredReferences(value: string | null | undefined): StoredImageChatReference[] {
  const parsed = parseJsonArray(value);
  return parsed.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const { url, mimeType, accessToken, role, label } = item as Record<string, unknown>;
    if (typeof url !== 'string' || typeof mimeType !== 'string') return [];
    const normalizedRole = typeof role === 'string' && VALID_REFERENCE_ROLES.has(role as GeminiReferenceRole)
      ? (role as GeminiReferenceRole)
      : undefined;
    const normalizedLabel = typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : undefined;
    return [{
      url,
      mimeType,
      accessToken: typeof accessToken === 'string' ? accessToken : '',
      ...(normalizedRole ? { role: normalizedRole } : {}),
      ...(normalizedLabel ? { label: normalizedLabel } : {}),
    }];
  });
}

export function parseStoredModelParts(value: string | null | undefined): StoredGeminiPart[] {
  return parseJsonArray(value).filter((item): item is StoredGeminiPart => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
}

function parseJsonArray(value: string | null | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Storage URLs of every inline image a turn contributes to a request. */
export function turnInlineImageUrls(turn: ImageChatHistoryTurn | ImageChatCurrentTurn): string[] {
  const references = turn.referenceImages.map(reference => reference.url);
  const model = 'modelParts' in turn
    ? turn.modelParts.flatMap(part => (part.storedImage ? [part.storedImage.url] : []))
    : [];
  return [...references, ...model];
}

/**
 * Picks which completed turns of a branch to replay, oldest first.
 *
 * Whole turns are dropped from the oldest end until both the turn count and the decoded
 * inline-image bytes (including the current turn's references) fit. A dropped turn ends the
 * window, so the replayed history is always a contiguous suffix of the branch. The immediate
 * parent is always kept: it holds the image being edited.
 *
 * @param branch completed turns in root → parent order
 * @param bytesOf decoded size of the stored image at a URL
 */
export function selectHistoryWindow(
  branch: ImageChatHistoryTurn[],
  current: ImageChatCurrentTurn,
  bytesOf: (url: string) => number,
  budget: ImageChatHistoryBudget = DEFAULT_IMAGE_CHAT_HISTORY_BUDGET,
): ImageChatHistoryTurn[] {
  const sum = (urls: string[]) => urls.reduce((total, url) => total + bytesOf(url), 0);
  let bytes = sum(turnInlineImageUrls(current));
  const window: ImageChatHistoryTurn[] = [];
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const turn = branch[index];
    const turnBytes = sum(turnInlineImageUrls(turn));
    const isParent = index === branch.length - 1;
    if (!isParent && (window.length >= budget.maxTurns || bytes + turnBytes > budget.maxInlineBytes)) break;
    window.unshift(turn);
    bytes += turnBytes;
  }
  return window;
}

/**
 * Builds the complete `contents` for one request: the replayed history followed by the
 * current user turn. Model parts are sent back verbatim; only storedImage becomes inlineData.
 *
 * @param readBase64 base64 of the stored image at a URL (the original bytes, not a re-encode)
 */
export function toGeminiContents(
  window: ImageChatHistoryTurn[],
  current: ImageChatCurrentTurn,
  readBase64: (url: string) => string,
): GeminiContent[] {
  const contents: GeminiContent[] = [];
  for (const turn of window) {
    contents.push(userContent(turn, readBase64));
    contents.push({ role: 'model', parts: turn.modelParts.map(part => replayPart(part, readBase64)) });
  }
  contents.push(userContent(current, readBase64));
  return contents;
}

function userContent(turn: ImageChatCurrentTurn, readBase64: (url: string) => string): GeminiContent {
  const parts: GeminiContentPart[] = [{ text: turn.userText }];
  turn.referenceImages.forEach((reference, index) => {
    const roleTag = reference.role && reference.role !== 'reference' ? REFERENCE_ROLE_LABELS[reference.role] : '';
    const customLabel = reference.label?.trim() || '';
    if (roleTag || customLabel) {
      const descriptor = [roleTag, customLabel].filter(Boolean).join('：');
      parts.push({ text: `[参考图 ${index + 1} · ${descriptor}]` });
    }
    parts.push({
      inlineData: { mimeType: reference.mimeType, data: readBase64(reference.url) },
    });
  });
  return { role: 'user', parts };
}

function replayPart(part: StoredGeminiPart, readBase64: (url: string) => string): GeminiContentPart {
  const { storedImage, ...verbatim } = part;
  if (!storedImage) return verbatim;
  return { ...verbatim, inlineData: { mimeType: storedImage.mimeType, data: readBase64(storedImage.url) } };
}

/** The inline image of a part, accepting both camelCase and snake_case relays. */
export function partInlineImage(part: GeminiContentPart): { mimeType: string; data: string } | null {
  const raw = (part.inlineData ?? part.inline_data) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return null;
  const mimeType = raw.mimeType ?? raw.mime_type;
  const data = raw.data;
  return typeof mimeType === 'string' && typeof data === 'string' && data ? { mimeType, data } : null;
}

/**
 * Index of the image shown to the user: the last non-thought inline image. Thought images
 * (interim drafts) only appear when thoughts are requested and must not become the result.
 */
export function finalImagePartIndex(parts: GeminiContentPart[]): number {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (parts[index].thought !== true && partInlineImage(parts[index])) return index;
  }
  return -1;
}

/** Visible text the model returned with the image (thought text excluded). */
export function modelTextFromParts(parts: GeminiContentPart[]): string {
  return parts
    .filter(part => part.thought !== true && typeof part.text === 'string')
    .map(part => part.text as string)
    .join('')
    .trim();
}

/** Chain-of-thought reasoning summary returned by Gemini thinking image models. */
export function thoughtTextFromParts(parts: GeminiContentPart[]): string {
  return parts
    .filter(part => part.thought === true && typeof part.text === 'string')
    .map(part => (part.text as string).trim())
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

/**
 * Converts a response's parts for storage. Every inline image is written through saveImage
 * (which returns its storage URL) and replaced by storedImage; every other field — text,
 * thought, thoughtSignature and fields this code does not know — stays verbatim.
 */
export async function toStoredModelParts(
  parts: GeminiContentPart[],
  saveImage: (image: { mimeType: string; data: string }, index: number) => Promise<string>,
): Promise<StoredGeminiPart[]> {
  const stored: StoredGeminiPart[] = [];
  for (const [index, part] of parts.entries()) {
    const image = partInlineImage(part);
    if (!image) {
      stored.push({ ...part });
      continue;
    }
    const { inlineData: _camel, inline_data: _snake, ...verbatim } = part;
    stored.push({ ...verbatim, storedImage: { url: await saveImage(image, index), mimeType: image.mimeType } });
  }
  return stored;
}

/**
 * Loads the branch that ends at parentTurnId, in root → parent order. Every turn on it must be
 * completed: a turn can only continue from a finished image.
 */
export async function loadImageChatBranch(sessionId: string, parentTurnId: string | null): Promise<ImageChatHistoryTurn[]> {
  if (!parentTurnId) return [];
  const turns = await withDatabaseRetry('Load image chat branch', () => prisma.imageChatTurn.findMany({
    where: { sessionId },
    select: { id: true, parentTurnId: true, status: true, userText: true, referenceImages: true, modelParts: true },
  }));
  const byId = new Map(turns.map(turn => [turn.id, turn]));
  const branch: ImageChatHistoryTurn[] = [];
  const seen = new Set<string>();
  for (let cursor: string | null = parentTurnId; cursor; ) {
    if (seen.has(cursor)) throw new Error('Image chat turns form a cycle');
    seen.add(cursor);
    const turn = byId.get(cursor);
    if (!turn) throw new Error('Image chat parent turn no longer exists');
    if (turn.status !== 'completed') throw new Error('Image chat history contains an unfinished turn');
    branch.unshift({
      id: turn.id,
      userText: turn.userText,
      referenceImages: parseStoredReferences(turn.referenceImages),
      modelParts: parseStoredModelParts(turn.modelParts),
    });
    cursor = turn.parentTurnId;
  }
  return branch;
}

async function storedImagePath(url: string): Promise<string> {
  const publicUrl = url.split('?', 1)[0];
  const activePath = localStoragePath(getUploadDirectory(), publicUrl);
  if (!activePath) throw new Error('Invalid stored image URL');
  try {
    await fs.access(activePath);
    return activePath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const record = await prisma.generatedImage.findFirst({
    where: { OR: [
      { imageUrl: publicUrl }, { thumbnailUrl: publicUrl },
      { imageChatTurn: { OR: [{ referenceImages: { contains: publicUrl } }, { modelParts: { contains: publicUrl } }] } },
    ] },
    select: { storageDir: true },
  });
  const root = await resolveImageStorageDirectory(record?.storageDir, [publicUrl]);
  const target = localStoragePath(root, publicUrl);
  if (!target) throw new Error('Invalid stored image URL');
  return target;
}

/** Original bytes are replayed without resizing or re-encoding. */
export async function readStoredImageBase64(url: string): Promise<string> {
  return (await fs.readFile(await storedImagePath(url))).toString('base64');
}

/** Decoded size, without loading images outside the selected history window. */
export async function storedImageBytes(url: string): Promise<number> {
  return (await fs.stat(await storedImagePath(url))).size;
}

/** Exact pixel dimensions of a stored image (reads header only, never re-encodes). */
export async function storedImageDimensions(url: string): Promise<{ width: number; height: number } | null> {
  try {
    const metadata = await sharp(await storedImagePath(url), { limitInputPixels: 100_000_000 }).metadata();
    const swaps = typeof metadata.orientation === 'number' && metadata.orientation >= 5 && metadata.orientation <= 8;
    const width = swaps ? metadata.height : metadata.width;
    const height = swaps ? metadata.width : metadata.height;
    return width && height ? { width, height } : null;
  } catch {
    return null;
  }
}

/** Private references and extra model images use separate files; originals stay byte-identical. */
export async function saveImageChatImage(sessionId: string, mimeType: string, bytes: Buffer, root = getUploadDirectory()): Promise<string> {
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mimeType];
  if (!extension || !bytes.length) throw new Error('Unsupported image chat image');
  const url = `/uploads/image-chat/${sessionId}/${randomUUID()}.${extension}`;
  const target = localStoragePath(root, url);
  if (!target) throw new Error('Invalid image chat storage path');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
  return url;
}
