import path from 'path';
import { promises as fs } from 'fs';
import sharp from 'sharp';
import type { VideoMode } from './agnesVideo';
import { HttpError } from '../utils/httpError';
import { withAiConcurrencyLimit } from './aiConcurrency';
import { loadLanguageModelConfig, resolveLanguageModel } from './languageModelConfig';
import { languageChatErrorMessage, requestLanguageChat, type LanguageChatMessage } from './languageClient';
import { FEATURE_MODEL_GROUP } from './modelGroups';
import { getVideoUploadDirectory } from './videoStorage';
import { isValidVideoSourceFilename } from './videoAccess';
import { isPublicHttpUrl } from '../modules/video/videoResult.service';
import { outboundFetch } from './aiProviders/proxyFetch';

export interface VideoDirectorRequest {
  idea?: string;
  mode?: VideoMode;
  model?: string;
  duration?: number;
  aspectRatio?: string;
  generateAudio?: boolean;
  referenceImageUrl?: string;
}

export interface VideoDirectorResult {
  prompt: string;
  negativePrompt: string;
  cameraSummary: string;
  soundDesign: string;
  suggestedDuration: number;
}

const MAX_VISION_IMAGE_BYTES = 5 * 1024 * 1024;

function clampDurationForModel(model: string, mode: VideoMode, requested?: number): number {
  const normalized = (model || '').trim().toLowerCase();
  const isGemini = /gemini[-_.]?omni|genie[-_.]?\d/.test(normalized);
  const maxDur = isGemini
    ? 10
    : mode === 'extend'
      ? 10
      : /30s/.test(normalized)
        ? 30
        : /seedance-2\.0/.test(normalized)
          ? 12
          : 15;
  const minDur = isGemini ? 3 : mode === 'extend' ? 2 : 1;
  const fallback = isGemini ? 6 : 6;
  const raw = typeof requested === 'number' && Number.isFinite(requested) ? Math.round(requested) : fallback;
  return Math.max(minDur, Math.min(maxDur, raw));
}

export function buildDirectorSystemPrompt(options: {
  mode: VideoMode;
  model: string;
  duration: number;
  aspectRatio: string;
  generateAudio: boolean;
  hasVisionImage: boolean;
}): string {
  const normalized = (options.model || '').toLowerCase();
  const isGemini = /gemini[-_.]?omni|genie[-_.]?\d/.test(normalized);
  const isSeedanceOrWan = /seedance|wan[-_.]?\d/.test(normalized);

  const engineGuide = isGemini
    ? '目标引擎为 Google Gemini Omni（原生 4K 音画同出引擎）：擅长真实物理光影、细腻镜头调度与原生同步环境音/音效；请自然写出主体运动、景别推进与环境音效。'
    : isSeedanceOrWan
      ? `目标引擎为多镜头叙事视频模型（总长约 ${options.duration} 秒）：请按时间轴分段设计镜头节奏（例如 [0-3s] … [3-${options.duration}s] …），保证动作衔接顺滑、主体外观一致。`
      : '目标引擎为 Grok Imagine Video 1.5：擅长电影级运镜轨迹、自然物理动态与空间光影氛围，请明确镜头运动方式与主体动作细节。';

  const modeGuide = options.mode === 'edit'
    ? '当前是「视频二次编辑」模式：提示词必须聚焦“要修改的元素/风格/光线”，并明确要求保持原视频其余动作与主体结构不变。'
    : options.mode === 'extend'
      ? '当前是「视频无缝续写」模式：提示词必须自然承接上一镜头的动作惯性、运镜方向与光线色调，写出接下来几秒的延伸画面。'
      : options.mode === 'first_last'
        ? '当前是「首尾帧过渡」模式：请重点描述从起始画面平滑过渡到结束画面的运镜轨迹、光影流转与主体动态演变。'
        : options.mode === 'image'
          ? '当前是「图生视频」模式：已有首帧参考图，无需重复堆砌静态外貌，重点描写主体如何动起来、镜头如何推进/环绕以及光影微变化。'
          : options.mode === 'reference'
            ? '当前是「多图参考生视频」模式：请锁定参考图中的核心商品/人物特征，设计连贯的高质感商业展示动作与镜头调度。'
            : '当前是「文生视频」模式：请完整构建主体外观材质、场景空间、镜头调度（推拉摇移环绕跟拍）与光影层次。';

  const audioGuide = options.generateAudio
    ? '请同步设计简洁克制的原生音效/环境声描述（如材质摩擦声、水滴声、柔和商业氛围配乐），并融入提示词末尾。'
    : '无需加入复杂配音台词，专注视觉画面与运镜质感。';

  const visionGuide = options.hasVisionImage
    ? '已附带用户上传的真实参考图，请仔细观察图中的商品/人物材质、配色与构图，让分镜脚本忠实贴合实物细节并保持商业美感。'
    : '';

  return [
    '你是一位资深商业广告与电影分镜导演，专门为顶级 AI 视频生成模型撰写可直接出片的高质量中文分镜提示词。',
    engineGuide,
    modeGuide,
    audioGuide,
    visionGuide,
    `目标画幅比例：${options.aspectRatio}；建议时长：约 ${options.duration} 秒。`,
    '请严格只输出一个 JSON 对象（不要输出 Markdown 代码块以外的解释），格式如下：',
    '{',
    '  "prompt": "可直接提交给视频模型的完整中文导演提示词（120～360字，画面干净无水印无多余字幕）",',
    '  "negativePrompt": "针对该镜头的反向提示词（如：模糊、畸变、闪烁、多余文字、水印、主体变形）",',
    '  "cameraSummary": "15字以内的运镜与光影精炼概括（如：微距环绕推近 · 柔光轮廓）",',
    '  "soundDesign": "20字以内的环境音与音效概括（如：轻柔室内环境声 + 清脆玻璃质感音效）",',
    `  "suggestedDuration": ${options.duration}`,
    '}',
  ].filter(Boolean).join('\n');
}

export function parseDirectorResponse(
  raw: string,
  fallbackDuration: number,
  model = '',
  mode: VideoMode = 'text',
): VideoDirectorResult {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
      if (prompt) {
        const negativePrompt = typeof parsed.negativePrompt === 'string' && parsed.negativePrompt.trim()
          ? parsed.negativePrompt.trim()
          : '模糊、畸变、闪烁、多余文字、水印、画面崩坏';
        const cameraSummary = typeof parsed.cameraSummary === 'string' && parsed.cameraSummary.trim()
          ? parsed.cameraSummary.trim().slice(0, 60)
          : '电影感平稳运镜 · 商业柔光';
        const soundDesign = typeof parsed.soundDesign === 'string' && parsed.soundDesign.trim()
          ? parsed.soundDesign.trim().slice(0, 80)
          : '自然环境声与细腻质感音效';
        const suggestedDuration = clampDurationForModel(
          model,
          mode,
          typeof parsed.suggestedDuration === 'number' ? parsed.suggestedDuration : fallbackDuration,
        );
        return {
          prompt: prompt.slice(0, 3800),
          negativePrompt: negativePrompt.slice(0, 1000),
          cameraSummary,
          soundDesign,
          suggestedDuration,
        };
      }
    } catch {
      // fall through to plain text extraction
    }
  }

  const plainPrompt = cleaned.replace(/^["']|["']$/g, '').trim();
  if (!plainPrompt) {
    throw new HttpError(502, 'AI 分镜导演未返回有效内容，请稍后重试');
  }
  return {
    prompt: plainPrompt.slice(0, 3800),
    negativePrompt: '模糊、畸变、闪烁、多余文字、水印、画面崩坏',
    cameraSummary: '电影级镜头调度',
    soundDesign: '自然同步环境音效',
    suggestedDuration: clampDurationForModel(model, mode, fallbackDuration),
  };
}

async function loadVisionImageAsDataUri(imageUrl: string): Promise<string | null> {
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;
  if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(trimmed)) {
    return trimmed;
  }

  let rawBuffer: Buffer | null = null;
  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      pathname = '';
    }
  } else {
    pathname = trimmed.split('?', 1)[0];
  }

  const localMatch = /^\/(?:api\/)?videos\/sources\/([^/]+)$/.exec(pathname);
  if (localMatch) {
    const filename = decodeURIComponent(localMatch[1]);
    if (isValidVideoSourceFilename(filename) && /\.(?:jpg|jpeg|png|webp)$/i.test(filename)) {
      const sourcesRoot = path.resolve(getVideoUploadDirectory(), 'sources');
      const target = path.resolve(sourcesRoot, filename);
      if (target.startsWith(`${sourcesRoot}${path.sep}`)) {
        rawBuffer = await fs.readFile(target).catch(() => null);
      }
    }
  }

  if (!rawBuffer && isPublicHttpUrl(trimmed)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const resp = await outboundFetch(trimmed, { method: 'GET', signal: controller.signal });
        if (resp.ok) {
          const arr = await resp.arrayBuffer();
          if (arr.byteLength > 0 && arr.byteLength <= MAX_VISION_IMAGE_BYTES) {
            rawBuffer = Buffer.from(arr);
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      rawBuffer = null;
    }
  }

  if (!rawBuffer || !rawBuffer.length || rawBuffer.length > MAX_VISION_IMAGE_BYTES) return null;
  try {
    const resized = await sharp(rawBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 84 })
      .toBuffer();
    return `data:image/jpeg;base64,${resized.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function generateVideoDirectorScript(input: VideoDirectorRequest): Promise<VideoDirectorResult> {
  const mode: VideoMode = input.mode || 'text';
  const model = (input.model || '').trim();
  const idea = (input.idea || '').trim();
  const aspectRatio = (input.aspectRatio || '16:9').trim();
  const generateAudio = input.generateAudio !== false;
  const duration = clampDurationForModel(model, mode, input.duration);

  if (!idea && !input.referenceImageUrl?.trim()) {
    throw new HttpError(400, '请先输入简短拍摄想法，或先上传一张参考图');
  }

  const lmConfig = await loadLanguageModelConfig(FEATURE_MODEL_GROUP.productAnalysis);
  const resolved = resolveLanguageModel(lmConfig);

  const visionDataUri = resolved.multimodal && input.referenceImageUrl
    ? await loadVisionImageAsDataUri(input.referenceImageUrl)
    : null;

  const systemPrompt = buildDirectorSystemPrompt({
    mode,
    model,
    duration,
    aspectRatio,
    generateAudio,
    hasVisionImage: Boolean(visionDataUri),
  });

  const userText = idea
    ? `用户的拍摄构想：${idea}\n请扩写并升级为专业 AI 视频分镜提示词。`
    : '请根据上传的参考图画面主体与构图，设计一段极具商业高级感的动态运镜分镜脚本。';

  const messages: LanguageChatMessage[] = [
    { role: 'system', content: systemPrompt },
    visionDataUri
      ? {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: visionDataUri } },
            { type: 'text', text: userText },
          ],
        }
      : { role: 'user', content: userText },
  ];

  const response = await withAiConcurrencyLimit(() => requestLanguageChat({
    model: resolved.model,
    apiKey: resolved.apiKey,
    baseUrl: resolved.baseUrl,
    apiProtocol: resolved.apiProtocol,
    messages,
    temperature: 0.7,
    maxTokens: 900,
    timeoutMs: 45_000,
    ...(resolved.capabilities ? { capabilities: resolved.capabilities } : {}),
    ...(resolved.capabilityVerification ? { capabilityVerification: resolved.capabilityVerification } : {}),
  }));

  if (!response.ok) {
    throw new HttpError(502, `AI 分镜导演调用失败：${languageChatErrorMessage(response.payload, response.status, 'AI 分镜导演服务响应异常')}`);
  }

  return parseDirectorResponse(response.content, duration, model, mode);
}
