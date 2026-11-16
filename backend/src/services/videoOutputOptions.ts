import { HttpError } from '../utils/httpError';

export interface VideoSizeOption {
  label: string;
  width: number;
  height: number;
  aspectRatio: string;
  resolution?: '480p' | '720p';
}
export const GROK_VIDEO_SIZES: VideoSizeOption[] = [
  { label: '16:9 · 720p', width: 1280, height: 720, aspectRatio: '16:9', resolution: '720p' },
  { label: '9:16 · 720p', width: 720, height: 1280, aspectRatio: '9:16', resolution: '720p' },
  { label: '1:1 · 720p', width: 720, height: 720, aspectRatio: '1:1', resolution: '720p' },
  { label: '4:3 · 720p', width: 960, height: 720, aspectRatio: '4:3', resolution: '720p' },
  { label: '3:4 · 720p', width: 720, height: 960, aspectRatio: '3:4', resolution: '720p' },
  { label: '16:9 · 480p', width: 854, height: 480, aspectRatio: '16:9', resolution: '480p' },
  { label: '9:16 · 480p', width: 480, height: 854, aspectRatio: '9:16', resolution: '480p' },
  { label: '1:1 · 480p', width: 480, height: 480, aspectRatio: '1:1', resolution: '480p' },
  { label: '4:3 · 480p', width: 640, height: 480, aspectRatio: '4:3', resolution: '480p' },
  { label: '3:4 · 480p', width: 480, height: 640, aspectRatio: '3:4', resolution: '480p' },
];
const AGNES_VIDEO_SIZES: VideoSizeOption[] = [
  { label: '16:9', width: 1152, height: 648, aspectRatio: '16:9' },
  { label: '3:2', width: 1152, height: 768, aspectRatio: '3:2' },
  { label: '9:16', width: 648, height: 1152, aspectRatio: '9:16' },
  { label: '1:1', width: 768, height: 768, aspectRatio: '1:1' },
  { label: '4:3', width: 1024, height: 768, aspectRatio: '4:3' },
  { label: '3:4', width: 768, height: 1024, aspectRatio: '3:4' },
];
// Must use the same protocol selection as videoProviderForProtocol, including
// legacy configurations using a Grok model with the Agnes protocol field.
export function usesGrokVideo(protocol: string | null | undefined, model: string): boolean {
  return protocol === 'grok-video' || /grok[-_.]?imagine[-_.]?video/i.test(model);
}
export function videoOutputOptions(protocol: string | null | undefined, model: string) {
  const grok = usesGrokVideo(protocol, model);
  return { kind: grok ? 'grok' as const : 'agnes' as const, sizes: grok ? GROK_VIDEO_SIZES : AGNES_VIDEO_SIZES };
}
export function validateVideoSize(protocol: string | null | undefined, model: string, width: number, height: number): VideoSizeOption {
  const selected = videoOutputOptions(protocol, model).sizes.find(size => size.width === width && size.height === height);
  if (!selected) throw new HttpError(400, '当前视频通道不支持此尺寸，请刷新并重新选择比例和清晰度；不会自动转换比例');
  return selected;
}
