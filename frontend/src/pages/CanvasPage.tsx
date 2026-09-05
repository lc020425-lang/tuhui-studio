import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Maximize2, Minimize2, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { generate, getGenerateStatus, getImageModelProviders, keepGeneratedImage, PublicProvider } from '../api';
import { THEME_DEFINITIONS, useThemeStore } from '../store';

const CANVAS_RUNTIME_BASE = '/canvas-runtime-v016';
const BRIDGE_REQUEST = 'ai-drawing-platform:canvas-image-generate';
const BRIDGE_RESULT = 'ai-drawing-platform:canvas-image-result';
const BRIDGE_ACK = 'ai-drawing-platform:canvas-image-ack';
const MASK_SUPPORTED_PROTOCOL = 'openai-images';
const ALLOWED_SIZES = new Set(['256x256', '512x512', '1024x1024', '1792x1024', '1024x1792']);

type BridgeRequest = {
  type: typeof BRIDGE_REQUEST;
  requestId: string;
  provider: string;
  model: string;
  prompt: string;
  images?: unknown[];
  mask?: unknown;
  params?: { size?: unknown; quality?: unknown; count?: unknown };
};

function canvasOrigin(): string {
  if (typeof window === 'undefined') return 'http://127.0.0.1:8089';
  return window.location.origin;
}

function canvasSize(value: unknown): { width: number; height: number } {
  const raw = typeof value === 'string' ? value : '1024x1024';
  const normalized = raw === '1:1' ? '1024x1024' : raw === '16:9' ? '1792x1024' : raw === '9:16' ? '1024x1792' : raw;
  const safe = ALLOWED_SIZES.has(normalized) ? normalized : '1024x1024';
  const [width, height] = safe.split('x').map(Number);
  return { width, height };
}

function sourceImage(images: unknown[] | undefined): string | undefined {
  const first = Array.isArray(images) ? images.find(image => typeof image === 'string') : undefined;
  return typeof first === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(first) ? first : undefined;
}

async function waitForGeneration(id: string): Promise<string> {
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise(resolve => window.setTimeout(resolve, 2000));
    const status = await getGenerateStatus(id);
    if (status.status === 'completed' && status.imageUrl) return status.imageUrl;
    if (status.status === 'failed') throw new Error(status.error || '平台生成失败');
  }
  throw new Error('平台生成任务超时');
}

export function CanvasPage() {
  const themeId = useThemeStore(state => state.theme);
  const mode = useThemeStore(state => state.mode);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const providersRef = useRef<PublicProvider[]>([]);
  const pendingRef = useRef(new Set<string>());
  const [frameVersion, setFrameVersion] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const theme = THEME_DEFINITIONS.find(item => item.id === themeId) || THEME_DEFINITIONS[0];
  const source = useMemo(() => {
    const url = new URL(`${CANVAS_RUNTIME_BASE}/canvas`, canvasOrigin());
    url.searchParams.set('embedTheme', mode);
    url.searchParams.set('embedPrimary', theme.primary);
    url.searchParams.set('embedBackground', mode === 'dark' ? theme.surface : '#f3f5f7');
    url.searchParams.set('embedPanel', mode === 'dark' ? theme.panel : '#ffffff');
    url.searchParams.set('embedBorder', mode === 'dark' ? theme.border : '#e3e7ed');
    url.searchParams.set('embedHost', 'ai-drawing-platform');
    url.searchParams.set('_v', `platform-models-4-${frameVersion}`);
    return url.toString();
  }, [frameVersion, mode, theme.border, theme.panel, theme.primary, theme.surface]);

  useEffect(() => {
    void getImageModelProviders().then(providers => { providersRef.current = providers; }).catch(() => { providersRef.current = []; });
  }, [frameVersion]);

  const reply = useCallback((target: Window, requestId: string, payload: { ok: boolean; images?: string[]; error?: string }) => {
    target.postMessage({ type: BRIDGE_RESULT, requestId, ...payload }, window.location.origin);
  }, []);

  useEffect(() => {
    const onMessage = async (event: MessageEvent<BridgeRequest>) => {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      const message = event.data;
      if (!message || message.type !== BRIDGE_REQUEST || typeof message.requestId !== 'string' || !/^[A-Za-z0-9-]{8,100}$/.test(message.requestId)) return;
      if (pendingRef.current.has(message.requestId)) return;
      const target = event.source as Window;
      target.postMessage({ type: BRIDGE_ACK, requestId: message.requestId, version: 3 }, window.location.origin);
      pendingRef.current.add(message.requestId);
      try {
        const provider = providersRef.current.find(item => item.provider === message.provider && item.models.includes(message.model));
        if (!provider) throw new Error('该共享模型未启用，请刷新画布后重试');
        const prompt = typeof message.prompt === 'string' ? message.prompt.trim() : '';
        if (!prompt || prompt.length > 4000) throw new Error('提示词应为 1 到 4000 个字符');
        const count = Math.max(1, Math.min(4, Math.floor(Number(message.params?.count) || 1)));
        const size = canvasSize(message.params?.size);
        const inputImage = sourceImage(message.images);
        const mask = typeof message.mask === 'string' && /^data:image\/png;base64,/i.test(message.mask) ? message.mask : undefined;
        if (message.mask && !mask) throw new Error('蒙版必须是 PNG 图片');
        const capability = provider.capabilities?.[message.model];
        if (inputImage && capability?.imageToImage === false) throw new Error('所选模型不支持图生图');
        if (mask && !inputImage) throw new Error('蒙版精修需要源图');
        if (mask && capability?.maskEditing !== true) throw new Error(`当前模型不支持精确蒙版，请选择支持蒙版的 ${MASK_SUPPORTED_PROTOCOL} 绘图模型`);
        const results: string[] = [];
        for (let index = 0; index < count; index += 1) {
          const task = await generate({
            prompt,
            provider: message.provider,
            model: message.model,
            width: size.width,
            height: size.height,
            quality: typeof message.params?.quality === 'string' ? message.params.quality : 'medium',
            ...(inputImage ? { sourceImage: inputImage } : {}),
            ...(mask ? { mask } : {}),
          });
          const imageUrl = task.pending ? await waitForGeneration(task.id) : task.imageUrl;
          if (!imageUrl) throw new Error('平台未返回生成图片');
          await keepGeneratedImage(task.id, true).catch(() => undefined);
          results.push(imageUrl);
        }
        reply(target, message.requestId, { ok: true, images: results });
      } catch (error) {
        const text = error instanceof Error ? error.message : '平台生成失败';
        reply(target, message.requestId, { ok: false, error: text });
        toast.error(text);
      } finally {
        pendingRef.current.delete(message.requestId);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [reply]);

  return <div className={`full-canvas-module ${fullscreen ? 'fullscreen' : ''}`}>
    <header className="full-canvas-module-bar glass">
      <div className="min-w-0"><p>INFINITE CANVAS · PLATFORM EDITION</p><h1>画布</h1><span>原版 infinite-canvas 完整功能 · 管理员共享模型 · 服务端安全调用</span></div>
      <div className="canvas-module-actions">
        <button type="button" className="canvas-tool-button" onClick={() => { setLoaded(false); setFrameVersion(value => value + 1); }} title="重新加载完整画布"><RefreshCw size={14} />刷新</button>
        <button type="button" className="canvas-tool-button" onClick={() => setFullscreen(value => !value)} title={fullscreen ? '退出全屏' : '画布全屏'}>{fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}{fullscreen ? '退出全屏' : '全屏'}</button>
        <a className="canvas-tool-button" href="/canvas" target="_blank" rel="noreferrer" title="在新窗口打开平台画布"><ExternalLink size={14} />独立打开</a>
      </div>
    </header>
    <div className="full-canvas-frame-wrap">
      {!loaded && <div className="full-canvas-loading"><div className="h-10 w-10 animate-spin rounded-full border-2 border-primary/25 border-t-primary" /><span>正在载入平台共享模型与无限画布…</span></div>}
      <iframe ref={frameRef} key={source} className="full-canvas-frame" src={source} title="完整无限画布" allow="clipboard-read; clipboard-write; fullscreen; microphone" onLoad={() => setLoaded(true)} />
    </div>
    <footer className="full-canvas-module-footer"><span>绘图模型由管理员统一配置，用户无需填写 API Key；生成计入当前账户额度并自动保存到画廊。</span><span>来源 basketikun/infinite-canvas v0.16.0 · MIT</span></footer>
  </div>;
}
