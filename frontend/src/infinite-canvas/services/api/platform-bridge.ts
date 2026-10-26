import {
  createVideoGeneration,
  IMAGE_ASPECT_RATIOS,
  type ImageAspectRatio,
  getGenerateStatus,
  getImageModelProviders,
  getVideoGeneration,
  getVideoModelProviders,
  uploadVideoImage,
  type GenerateStatus,
  type PublicProvider,
} from "@/api";
import { submitGenerationWithIdempotency } from "@/services/generationSubmission";
import { maskEditAspectRatio, reducedImageAspectRatio, type ImageAspectRatioRequest } from "@/services/maskEdit";
import { publishGenerationPhase, publishGenerationProgress, type GenerationPhase } from "@/lib/generationPhase";

import { clampVideoSeconds, computeVideoSize, inferVideoRatio, parsePixelSize } from "@ic/lib/media-size";
import type { AiConfig, ChannelModel, ModelChannel } from "@ic/stores/use-config-store";
import { assertCanvasAccount, getCanvasAccount } from "@ic/lib/canvas-account";

/**
 * Platform adaptation seam.
 *
 * The vendored canvas expects every model to live in a user-configured
 * OpenAI-compatible channel (base URL + API key in the browser). On this
 * platform models and per-user credentials are admin-configured,
 * so the canvas gets one synthetic "platform" channel whose model names carry
 * the platform provider, and generation is routed through POST /generate +
 * status polling. Shared and per-user model keys stay on the server.
 */

export const PLATFORM_CHANNEL_ID = "platform";
export const PLATFORM_CHANNEL_NAME = "平台共享模型";
const PLATFORM_MODEL_SEPARATOR = "|";
const PLATFORM_BASE_URL = "platform://managed-models";
const PLATFORM_API_KEY = "platform-managed";
const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;
const PLATFORM_VIDEO_SIZES = [
  { width: 1152, height: 768 },
  { width: 1152, height: 648 },
  { width: 648, height: 1152 },
  { width: 768, height: 768 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
] as const;

export type PlatformModelRef = { provider: string; model: string };

export function platformModelName(provider: string, model: string) {
    return `${provider}${PLATFORM_MODEL_SEPARATOR}${model}`;
}

export function parsePlatformModelName(name: string): PlatformModelRef | null {
    const index = name.indexOf(PLATFORM_MODEL_SEPARATOR);
    if (index <= 0) return null;
    const provider = name.slice(0, index).trim();
    const model = name.slice(index + 1).trim();
    return provider && model ? { provider, model } : null;
}

export function isPlatformModelValue(value: string | undefined) {
    return Boolean(value && value.startsWith(`${PLATFORM_CHANNEL_ID}::`));
}

export function isPlatformChannelId(channelId: string | undefined) {
    return channelId === PLATFORM_CHANNEL_ID;
}

function platformModelLabel(provider: PublicProvider, model: string) {
    return `${provider.modelLabels?.[model] || model} · ${provider.label || provider.provider}`;
}

/** Platform providers -> a single canvas channel. Image and video models share the managed channel. */
export function buildPlatformChannel(imageProviders: PublicProvider[], videoProviders: PublicProvider[] = []): ModelChannel {
    const models: ChannelModel[] = [];
    for (const provider of imageProviders) {
        for (const model of provider.models) {
            const capability = provider.capabilities?.[model];
            if (capability && capability.textToImage === false && capability.imageToImage !== true) continue;
            models.push({ name: platformModelName(provider.provider, model), capability: "image", label: platformModelLabel(provider, model), aspectRatios: [...(provider.aspectRatios?.[model] ?? IMAGE_ASPECT_RATIOS)] });
        }
    }
    for (const provider of videoProviders) {
        for (const model of provider.models) {
            const capability = provider.capabilities?.[model];
            if (capability && capability.textToVideo !== true && capability.imageToVideo !== true && capability.keyframes !== true) continue;
            models.push({ name: platformModelName(provider.provider, model), capability: "video", label: platformModelLabel(provider, model) });
        }
    }
    return {
        id: PLATFORM_CHANNEL_ID,
        name: PLATFORM_CHANNEL_NAME,
        baseUrl: PLATFORM_BASE_URL,
        apiKey: PLATFORM_API_KEY,
        apiFormat: "openai",
        models,
    };
}

export async function fetchPlatformChannel(): Promise<ModelChannel> {
    const [imageProviders, videoProviders] = await Promise.all([
        getImageModelProviders(),
        getVideoModelProviders(),
    ]);
    return buildPlatformChannel(imageProviders, videoProviders);
}

/** Keep named presets on the admin preset path; custom ratios use its resolution budget. */
export function toPlatformSize(value: string | undefined, ratios: readonly ImageAspectRatio[] = IMAGE_ASPECT_RATIOS): ImageAspectRatioRequest {
    const raw = (value || "").trim().toLowerCase();
    if (!ratios.length) throw new Error("当前模型没有可用的出图比例");
    if (!raw || raw === "auto") return { aspectRatio: ratios[0] };
    if ((IMAGE_ASPECT_RATIOS as readonly string[]).includes(raw)) {
        if (!ratios.includes(raw as ImageAspectRatio)) throw new Error("当前模型不支持比例 " + raw + "，可用比例：" + ratios.join("、"));
        return { aspectRatio: raw as ImageAspectRatio };
    }
    const match = /^(\d+)\s*[:x]\s*(\d+)$/.exec(raw);
    const customAspectRatio = match ? reducedImageAspectRatio(Number(match[1]), Number(match[2])) : null;
    if (!customAspectRatio) throw new Error("自定义比例需为正整数 a:b 或 WxH，约分后每项为 1–1000，比例范围为 1:3 至 3:1");
    return { customAspectRatio };
}

export function platformModelAspectRatios(config: Pick<AiConfig, "channels">, modelValue: string): readonly ImageAspectRatio[] {
    const name = modelValue.replace(PLATFORM_CHANNEL_ID + "::", "");
    const model = config.channels.find(channel => channel.id === PLATFORM_CHANNEL_ID)?.models.find(model => model.name === name && model.capability === "image");
    if (!model) throw new Error("平台模型未配置，请在管理后台启用绘图模型");
    return model.aspectRatios ?? IMAGE_ASPECT_RATIOS;
}

async function platformMaskAspectRatio(source: string, ratios: readonly ImageAspectRatio[]): Promise<ImageAspectRatioRequest> {
    const image = new Image();
    image.src = source;
    try { await image.decode(); } catch { throw new Error("无法读取蒙版原图尺寸，请重新选择原图"); }
    return maskEditAspectRatio(image.naturalWidth, image.naturalHeight, ratios);
}

/** Canvas video size/ratio -> a platform-accepted video size. */
export function toPlatformVideoSize(size: string | undefined, quality?: string): { width: number; height: number } {
    const computed = computeVideoSize(quality || "720", inferVideoRatio(size || ""));
    const pixels = parsePixelSize(computed) || parsePixelSize(size || "") || { width: 1152, height: 768 };
    const target = pixels.width / Math.max(1, pixels.height);
    const match = PLATFORM_VIDEO_SIZES.reduce((best, item) => {
        const current = item.width / item.height;
        const bestRatio = best.width / best.height;
        return Math.abs(current - target) < Math.abs(bestRatio - target) ? item : best;
    }, PLATFORM_VIDEO_SIZES[0]);
    return { width: match.width, height: match.height };
}

export function toPlatformVideoFrames(seconds: string | undefined, frameRate = 24): number {
    const duration = Number(clampVideoSeconds(seconds || "5"));
    const raw = Math.round(duration * frameRate);
    const frames = Math.round((raw - 1) / 8) * 8 + 1;
    return Math.max(1, Math.min(441, frames));
}

function publishImageProgress(status: Pick<GenerateStatus, "phase" | "attempt" | "timings" | "phaseStartedAt">, phase?: GenerationPhase) {
    publishGenerationProgress({
        phase: phase || status.phase || "request",
        attempt: status.attempt ?? null,
        timings: status.timings ?? null,
        phaseStartedAt: phase ? null : status.phaseStartedAt ?? null,
    });
}

async function waitForPlatformImage(id: string, signal?: AbortSignal): Promise<string> {
    const scope = getCanvasAccount();
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    publishGenerationPhase("request");
    while (Date.now() < deadline) {
        assertCanvasAccount(scope);
        signal?.throwIfAborted();
        await new Promise(resolve => window.setTimeout(resolve, POLL_INTERVAL_MS));
        assertCanvasAccount(scope);
        signal?.throwIfAborted();
        const status = await getGenerateStatus(id);
        assertCanvasAccount(scope);
        signal?.throwIfAborted();
        publishImageProgress(status);
        if (status.status === "completed" && status.imageUrl) {
            publishImageProgress(status, "download");
            return status.imageUrl;
        }
        if (status.status === "failed") throw new Error(status.error || "平台生成失败");
    }
    throw new Error("平台生成任务超时");
}

export type PlatformGenerationParams = {
    modelValue: string;
    aspectRatios: readonly ImageAspectRatio[];
    prompt: string;
    count: number;
    size?: string;
    quality?: string;
    sourceImage?: string;
    mask?: string;
    maskMode?: 'guided' | 'native';
    signal?: AbortSignal;
};

/**
 * Runs one canvas generation request through the platform queue.
 * Returns the same `{ id, dataUrl }[]` shape the canvas expects; `dataUrl` may
 * be a platform URL, which the canvas storage layer fetches and persists.
 */
export async function platformRequestImages(params: PlatformGenerationParams): Promise<Array<{ id: string; dataUrl: string }>> {
    const scope = getCanvasAccount();
    assertCanvasAccount(scope);
    const ref = parsePlatformModelName(params.modelValue.replace(`${PLATFORM_CHANNEL_ID}::`, ""));
    if (!ref) throw new Error("平台模型未配置，请在管理后台启用绘图模型");
    params.signal?.throwIfAborted();
    const ratio = params.mask && params.sourceImage
        ? await platformMaskAspectRatio(params.sourceImage, params.aspectRatios)
        : toPlatformSize(params.size, params.aspectRatios);
    const count = Math.max(1, Math.min(15, Math.floor(Math.abs(params.count) || 1)));
    const results: Array<{ id: string; dataUrl: string }> = [];
    for (let index = 0; index < count; index += 1) {
        assertCanvasAccount(scope);
        params.signal?.throwIfAborted();
        publishGenerationPhase("request");
        const task = await submitGenerationWithIdempotency({
            prompt: params.prompt,
            provider: ref.provider,
            model: ref.model,
            ...ratio,
            ...(params.sourceImage ? { sourceImage: params.sourceImage } : {}),
            ...(params.mask ? { mask: params.mask, ...(params.maskMode ? { maskMode: params.maskMode } : {}) } : {}),
        }, undefined, () => { assertCanvasAccount(scope); params.signal?.throwIfAborted(); });
        assertCanvasAccount(scope);
        params.signal?.throwIfAborted();
        const imageUrl = task.pending ? await waitForPlatformImage(task.id, params.signal) : task.imageUrl;
        assertCanvasAccount(scope);
        params.signal?.throwIfAborted();
        if (!imageUrl) throw new Error("平台未返回生成图片");
        assertCanvasAccount(scope);
        params.signal?.throwIfAborted();
        results.push({ id: task.id, dataUrl: imageUrl });
    }
    return results;
}

export type PlatformVideoParams = {
    modelValue: string;
    prompt: string;
    size?: string;
    quality?: string;
    seconds?: string;
    sourceImages?: string[];
    signal?: AbortSignal;
};

export type PlatformVideoTask = {
    id: string;
    provider: "platform";
    model: string;
};

async function waitForPlatformVideo(id: string, signal?: AbortSignal): Promise<{ url: string; mimeType: string }> {
    const scope = getCanvasAccount();
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
        assertCanvasAccount(scope);
        signal?.throwIfAborted();
        await new Promise(resolve => window.setTimeout(resolve, POLL_INTERVAL_MS));
        assertCanvasAccount(scope);
        signal?.throwIfAborted();
        const status = await getVideoGeneration(id);
        assertCanvasAccount(scope);
        signal?.throwIfAborted();
        if (status.status === "completed" && status.videoUrl) return { url: status.videoUrl, mimeType: "video/mp4" };
        if (status.status === "failed") throw new Error(status.error || "平台视频生成失败");
    }
    throw new Error("平台视频任务超时");
}

async function hostPlatformImage(dataUrl: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error("已取消生成");
    if (/^https?:\/\//i.test(dataUrl)) return dataUrl;
    const hosted = await uploadVideoImage({ image: dataUrl });
    return hosted.url;
}

export async function platformCreateVideoTask(params: PlatformVideoParams): Promise<PlatformVideoTask> {
    const scope = getCanvasAccount();
    assertCanvasAccount(scope);
    params.signal?.throwIfAborted();
    const ref = parsePlatformModelName(params.modelValue.replace(`${PLATFORM_CHANNEL_ID}::`, ""));
    if (!ref) throw new Error("平台视频模型未配置，请在管理后台启用视频模型");
    const { width, height } = toPlatformVideoSize(params.size, params.quality);
    const sourceImages = (params.sourceImages || []).filter(Boolean);
    const mode = sourceImages.length >= 2 ? "keyframes" : sourceImages.length === 1 ? "image" : "text";
    const hosted = await Promise.all(sourceImages.map(image => hostPlatformImage(image, params.signal)));
    assertCanvasAccount(scope);
    params.signal?.throwIfAborted();
    const task = await createVideoGeneration({
        provider: ref.provider,
        model: ref.model,
        prompt: params.prompt,
        mode,
        sourceImageUrl: mode === "image" ? hosted[0] : undefined,
        keyframeUrls: mode === "keyframes" ? hosted : undefined,
        width,
        height,
        numFrames: toPlatformVideoFrames(params.seconds),
        frameRate: 24,
    });
    assertCanvasAccount(scope);
    params.signal?.throwIfAborted();
    return { id: task.id, provider: "platform", model: params.modelValue };
}

export async function platformWaitForVideo(id: string, signal?: AbortSignal): Promise<{ url: string; mimeType: string }> {
    return waitForPlatformVideo(id, signal);
}

/** Keeps the canvas config pointing at the platform channel without touching the UI. */
export function applyPlatformChannel(config: AiConfig, channel: ModelChannel): Partial<AiConfig> {
    const modelValues = channel.models.map(model => `${PLATFORM_CHANNEL_ID}::${model.name}`);
    const imageValues = channel.models.filter(model => model.capability === "image").map(model => `${PLATFORM_CHANNEL_ID}::${model.name}`);
    const videoValues = channel.models.filter(model => model.capability === "video").map(model => `${PLATFORM_CHANNEL_ID}::${model.name}`);
    const currentImage = isPlatformModelValue(config.imageModel) ? config.imageModel : "";
    const currentModel = isPlatformModelValue(config.model) ? config.model : "";
    const currentVideo = isPlatformModelValue(config.videoModel) ? config.videoModel : "";
    const knownImage = imageValues.includes(currentImage);
    const knownModel = imageValues.includes(currentModel);
    const knownVideo = videoValues.includes(currentVideo);
    const imageFallback = imageValues[0];
    const videoFallback = videoValues[0];
    return {
        channels: [channel],
        models: modelValues,
        imageModel: knownImage ? currentImage : imageFallback || "",
        model: knownModel ? currentModel : imageFallback || "",
        videoModel: knownVideo ? currentVideo : videoFallback || "",
        textModel: "",
        audioModel: "",
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: channel.apiFormat,
    };
}
