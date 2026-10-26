/** Optional media providers stay out of the initial canvas editor dependency graph. */
import { assertCanvasAccount, getCanvasAccount } from "@ic/lib/canvas-account";
async function guarded<M, T>(load: () => Promise<M>, run: (module: M) => Promise<T>, signal?: AbortSignal) {
    const scope = getCanvasAccount();
    assertCanvasAccount(scope);
    signal?.throwIfAborted();
    const module = await load();
    assertCanvasAccount(scope);
    signal?.throwIfAborted();
    const result = await run(module);
    assertCanvasAccount(scope);
    signal?.throwIfAborted();
    return result;
}
type Video = typeof import("@ic/services/api/video");
type Audio = typeof import("@ic/services/api/audio");
const video = () => import("@ic/services/api/video");
const audio = () => import("@ic/services/api/audio");
const image = () => import("@ic/services/api/image");
export const createVideoGenerationTask = (...args: Parameters<Video["createVideoGenerationTask"]>) => guarded(video, module => module.createVideoGenerationTask(...args), args[3]?.signal);
export const waitForVideoGenerationTask = (...args: Parameters<Video["waitForVideoGenerationTask"]>) => guarded(video, module => module.waitForVideoGenerationTask(...args), args[2]?.signal);
export const storeGeneratedVideo = (...args: Parameters<Video["storeGeneratedVideo"]>) => guarded(video, module => module.storeGeneratedVideo(...args));
export const requestVideoGeneration = (...args: Parameters<Video["requestVideoGeneration"]>) => guarded(video, module => module.requestVideoGeneration(...args), args[3]?.signal);
export const requestAudioGeneration = (...args: Parameters<Audio["requestAudioGeneration"]>) => guarded(audio, module => module.requestAudioGeneration(...args), args[2]?.signal);
export const storeGeneratedAudio = (...args: Parameters<Audio["storeGeneratedAudio"]>) => guarded(audio, module => module.storeGeneratedAudio(...args));
type ImageApi = typeof import("@ic/services/api/image");
export const requestGeneration = (...args: Parameters<ImageApi["requestGeneration"]>) => guarded(image, module => module.requestGeneration(...args), args[2]?.signal);
export const requestEdit = (...args: Parameters<ImageApi["requestEdit"]>) => guarded(image, module => module.requestEdit(...args), args[3]?.signal);
export const requestImageQuestion = (...args: Parameters<ImageApi["requestImageQuestion"]>) => guarded(image, module => module.requestImageQuestion(...args), args[3]?.signal);
export const isVideoTaskFailed = (error: unknown) => error instanceof Error && error.name === "VideoTaskFailed";
