import http from 'node:http';
import net from 'node:net';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '../src/config/environment';
import {
  composeProxyUrl,
  setGlobalOutboundProxyUrl,
} from '../src/services/aiProviders/proxyFetch';
import { LocalImageStorage, readGeneratedImageBuffer } from '../src/services/imageStorage';
import { LocalVideoStorage } from '../src/services/videoStorage';
import { CustomOpenAICompatibleProvider } from '../src/services/aiProviders/customOpenAICompatible';
import { GeminiProvider } from '../src/services/aiProviders/gemini';
import { isPublicHttpUrl } from '../src/modules/video/videoResult.service';
import { serialiseVideo } from '../src/modules/video/video.view';
import { parseLiangjiangNotes } from '../src/services/companionCare';

let mediaServer: http.Server;
let mediaPort: number;
let httpProxyServer: http.Server;
let httpProxyPort: number;
let socksProxyServer: net.Server;
let socksProxyPort: number;
let pngFixture: Buffer;
let tempRoot: string;

const httpProxyStats = { hits: 0, authHits: 0, targets: [] as string[] };
const socksProxyStats = { hits: 0, authHits: 0, targets: [] as string[] };
const mediaServerHeaders: Array<http.IncomingHttpHeaders> = [];

const HTTP_AUTH = `Basic ${Buffer.from('imguser:imgpass').toString('base64')}`;

beforeAll(async () => {
  pngFixture = await sharp({
    create: { width: 8, height: 8, channels: 4, background: { r: 32, g: 128, b: 224, alpha: 1 } },
  }).png().toBuffer();

  mediaServer = http.createServer((req, res) => {
    mediaServerHeaders.push(req.headers);
    if (req.url === '/image.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(pngFixture.length) });
      res.end(pngFixture);
      return;
    }
    if (req.url === '/redirect-image') {
      res.writeHead(302, { Location: '/image.png' });
      res.end();
      return;
    }
    if (req.url === '/redirect-private-image') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    if (req.url === '/video.mp4') {
      const payload = Buffer.from('proxied-video-mp4-payload');
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) });
      res.end(payload);
      return;
    }
    if (req.url === '/video-redirect') {
      res.writeHead(302, { Location: '/video.mp4' });
      res.end();
      return;
    }
    if (req.url === '/video-declared-too-big.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '999999' });
      res.end(Buffer.from('12345'));
      return;
    }
    if (req.url === '/video-streamed-too-big.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.write(Buffer.from('1234'));
      res.end(Buffer.from('5678'));
      return;
    }
    if (req.url === '/video-truncated.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '500' });
      res.end(Buffer.from('short-body'));
      return;
    }
    if (req.url === '/v1beta/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [{ name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] }],
      }));
      return;
    }
    if (req.url === '/v1/images/generations') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ url: `http://grok-cdn.test:${mediaPort}/image.png` }],
      }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>(resolve => mediaServer.listen(0, '127.0.0.1', resolve));
  mediaPort = (mediaServer.address() as net.AddressInfo).port;

  // Real HTTP proxy (supports both forward GET and CONNECT tunneling with Basic auth)
  httpProxyServer = http.createServer((clientReq, clientRes) => {
    if (clientReq.headers['proxy-authorization'] !== HTTP_AUTH) {
      clientRes.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' });
      clientRes.end();
      return;
    }
    httpProxyStats.hits += 1;
    httpProxyStats.authHits += 1;
    const parsed = new URL(clientReq.url || '/');
    httpProxyStats.targets.push(parsed.host);
    const upstream = http.request({
      hostname: '127.0.0.1',
      port: mediaPort,
      path: `${parsed.pathname}${parsed.search}`,
      method: clientReq.method,
      headers: { ...clientReq.headers, host: parsed.host },
    }, upstreamRes => {
      clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(clientRes);
    });
    upstream.on('error', () => {
      clientRes.writeHead(502);
      clientRes.end();
    });
    clientReq.pipe(upstream);
  });

  httpProxyServer.on('connect', (req, clientSocket, head) => {
    if (req.headers['proxy-authorization'] !== HTTP_AUTH) {
      clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n');
      clientSocket.end();
      return;
    }
    httpProxyStats.hits += 1;
    httpProxyStats.authHits += 1;
    httpProxyStats.targets.push(req.url || '');
    const upstream = net.connect(mediaPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  await new Promise<void>(resolve => httpProxyServer.listen(0, '127.0.0.1', resolve));
  httpProxyPort = (httpProxyServer.address() as net.AddressInfo).port;

  // Real SOCKS5h proxy (supports username/password auth and remote domain CONNECT)
  socksProxyServer = net.createServer(socket => {
    let stage: 'greeting' | 'auth' | 'request' | 'tunnel' = 'greeting';
    let buffer = Buffer.alloc(0);
    let upstream: net.Socket | null = null;

    socket.on('data', chunk => {
      if (stage === 'tunnel') {
        upstream?.write(chunk);
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const nmethods = buffer[1];
        if (buffer.length < 2 + nmethods) return;
        const methods = buffer.subarray(2, 2 + nmethods);
        buffer = buffer.subarray(2 + nmethods);
        if (!methods.includes(0x02)) {
          socket.end(Buffer.from([0x05, 0xff]));
          return;
        }
        socket.write(Buffer.from([0x05, 0x02]));
        stage = 'auth';
      }
      if (stage === 'auth') {
        if (buffer.length < 2) return;
        const ulen = buffer[1];
        if (buffer.length < 2 + ulen + 1) return;
        const user = buffer.subarray(2, 2 + ulen).toString('utf8');
        const plen = buffer[2 + ulen];
        if (buffer.length < 3 + ulen + plen) return;
        const pass = buffer.subarray(3 + ulen, 3 + ulen + plen).toString('utf8');
        buffer = buffer.subarray(3 + ulen + plen);
        if (user !== 'socksuser' || pass !== 'sockspass') {
          socket.end(Buffer.from([0x01, 0x01]));
          return;
        }
        socksProxyStats.authHits += 1;
        socket.write(Buffer.from([0x01, 0x00]));
        stage = 'request';
      }
      if (stage === 'request') {
        if (buffer.length < 4) return;
        const atyp = buffer[3];
        let host = '';
        let offset = 4;
        if (atyp === 0x01) {
          if (buffer.length < 10) return;
          host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`;
          offset = 8;
        } else if (atyp === 0x03) {
          if (buffer.length < 5) return;
          const len = buffer[4];
          if (buffer.length < 5 + len + 2) return;
          host = buffer.subarray(5, 5 + len).toString('utf8');
          offset = 5 + len;
        } else {
          socket.end();
          return;
        }
        const port = buffer.readUInt16BE(offset);
        const rest = buffer.subarray(offset + 2);
        socksProxyStats.hits += 1;
        socksProxyStats.targets.push(`${host}:${port}`);

        upstream = net.connect(mediaPort, '127.0.0.1', () => {
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          stage = 'tunnel';
          if (rest.length) upstream!.write(rest);
          upstream!.pipe(socket);
        });
        upstream.on('error', () => socket.destroy());
      }
    });
    socket.on('error', () => upstream?.destroy());
  });
  await new Promise<void>(resolve => socksProxyServer.listen(0, '127.0.0.1', resolve));
  socksProxyPort = (socksProxyServer.address() as net.AddressInfo).port;
});

afterAll(async () => {
  setGlobalOutboundProxyUrl(null);
  await Promise.all([
    new Promise<void>(resolve => mediaServer.close(() => resolve())),
    new Promise<void>(resolve => httpProxyServer.close(() => resolve())),
    new Promise<void>(resolve => socksProxyServer.close(() => resolve())),
  ]);
});

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'tuhui-media-proxy-'));
  httpProxyStats.hits = 0;
  httpProxyStats.authHits = 0;
  httpProxyStats.targets = [];
  socksProxyStats.hits = 0;
  socksProxyStats.authHits = 0;
  socksProxyStats.targets = [];
  mediaServerHeaders.length = 0;
  setGlobalOutboundProxyUrl(null);
});

afterEach(async () => {
  setGlobalOutboundProxyUrl(null);
  vi.restoreAllMocks();
  await rm(tempRoot, { recursive: true, force: true });
});

describe('generated image download through outbound and per-provider proxies', () => {
  it('downloads and persists a remote generated image via global HTTP proxy with auth', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const storage = new LocalImageStorage(tempRoot);
    const saved = await storage.save('proxied-img-1', {
      imageUrl: `http://remote-cdn.test:${mediaPort}/redirect-image`,
      duration: 120,
    });

    expect(saved.imageUrl).toBe('/uploads/proxied-img-1.png');
    expect(saved.thumbnailUrl).toBe('/uploads/thumbnails/proxied-img-1.webp');
    expect(httpProxyStats.hits).toBeGreaterThanOrEqual(1);
    expect(httpProxyStats.authHits).toBeGreaterThanOrEqual(1);
    const savedBytes = await readFile(path.join(tempRoot, 'proxied-img-1.png'));
    expect(savedBytes.equals(pngFixture)).toBe(true);
  });

  it('prefers per-provider SOCKS5h proxy over global HTTP proxy for image downloads', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const socksUrl = composeProxyUrl(`socks5h://127.0.0.1:${socksProxyPort}`, 'socksuser', 'sockspass');
    const storage = new LocalImageStorage(tempRoot);

    const saved = await storage.save('proxied-img-socks', {
      imageUrl: `http://remote-cdn.test:${mediaPort}/image.png`,
      duration: 100,
    }, { proxyUrl: socksUrl });

    expect(saved.imageUrl).toBe('/uploads/proxied-img-socks.png');
    expect(socksProxyStats.hits).toBe(1);
    expect(socksProxyStats.authHits).toBe(1);
    expect(httpProxyStats.hits).toBe(0);
  });

  it('blocks SSRF redirect to metadata IP even when routing through outbound proxy', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    await expect(readGeneratedImageBuffer(`http://remote-cdn.test:${mediaPort}/redirect-private-image`))
      .rejects.toThrow('Remote image URL is not allowed');
    expect(httpProxyStats.targets.every(target => !target.includes('169.254.169.254'))).toBe(true);
  });

  it('materializes custom Grok remote image URL via global outbound proxy without local DNS failure', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`socks5h://127.0.0.1:${socksProxyPort}`, 'socksuser', 'sockspass'));
    const provider = new CustomOpenAICompatibleProvider('custom_grok_proxy', 'openai-images');
    const result = await provider.generate({
      prompt: 'studio packshot',
      model: 'grok-imagine-image',
      width: 1024,
      height: 1024,
    }, {
      apiKey: 'fixture-key',
      baseUrl: `http://remote-gateway.test:${mediaPort}/v1`,
    });

    expect(result.imageUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(socksProxyStats.hits).toBeGreaterThanOrEqual(2);
    expect(socksProxyStats.targets).toContain(`remote-gateway.test:${mediaPort}`);
    expect(socksProxyStats.targets).toContain(`grok-cdn.test:${mediaPort}`);
  });
});

describe('generated video download through outbound and per-provider proxies', () => {
  it('streams and saves a remote video via global HTTP proxy with auth and trusted origin header', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const storage = new LocalVideoStorage(tempRoot);
    const saved = await storage.save('proxied-video-1', `http://video-provider.test:${mediaPort}/video-redirect`, {
      trustedOrigin: `http://video-provider.test:${mediaPort}/v1`,
      headers: { Authorization: 'Bearer video-secret-token' },
      allowPrivateHosts: true,
    });

    expect(saved.videoUrl).toBe('/videos/proxied-video-1.mp4');
    expect(httpProxyStats.hits).toBeGreaterThanOrEqual(1);
    expect(httpProxyStats.authHits).toBeGreaterThanOrEqual(1);
    expect(mediaServerHeaders.some(header => header.authorization === 'Bearer video-secret-token')).toBe(true);
    expect(await readFile(path.join(tempRoot, 'proxied-video-1.mp4'), 'utf8')).toBe('proxied-video-mp4-payload');
  });

  it('prefers per-provider SOCKS5h proxy over global HTTP proxy for video downloads', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const socksUrl = composeProxyUrl(`socks5h://127.0.0.1:${socksProxyPort}`, 'socksuser', 'sockspass');
    const storage = new LocalVideoStorage(tempRoot);

    const saved = await storage.save('proxied-video-socks', `http://video-provider.test:${mediaPort}/video.mp4`, {
      trustedOrigin: `http://video-provider.test:${mediaPort}/v1`,
      headers: { Authorization: 'Bearer video-secret-token' },
      allowPrivateHosts: true,
      proxyUrl: socksUrl,
    });

    expect(saved.videoUrl).toBe('/videos/proxied-video-socks.mp4');
    expect(socksProxyStats.hits).toBe(1);
    expect(socksProxyStats.authHits).toBe(1);
    expect(httpProxyStats.hits).toBe(0);
  });

  it('enforces video byte limits via proxy without leaving temporary files', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const previous = environment.maxVideoBytes;
    environment.maxVideoBytes = 4;
    try {
      const storage = new LocalVideoStorage(tempRoot);
      const opts = { trustedOrigin: `http://video-provider.test:${mediaPort}/v1`, allowPrivateHosts: true };
      await expect(storage.save('declared', `http://video-provider.test:${mediaPort}/video-declared-too-big.mp4`, opts))
        .rejects.toThrow('size limit');
      await expect(storage.save('streamed', `http://video-provider.test:${mediaPort}/video-streamed-too-big.mp4`, opts))
        .rejects.toThrow('size limit');
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      environment.maxVideoBytes = previous;
    }
  });

  it('preserves cross-origin auth stripping, HTTPS enforcement, and private-IP blocking in proxy mode', async () => {
    setGlobalOutboundProxyUrl(`socks5h://127.0.0.1:${socksProxyPort}`);
    const seenCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      seenCalls.push({ url, headers });
      if (url === 'https://provider.example/content') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example/clip.webm' } });
      }
      if (url === 'https://provider.example/downgrade') {
        return new Response(null, { status: 302, headers: { location: 'http://cdn.example/clip.mp4' } });
      }
      if (url === 'https://provider.example/private') {
        return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/secret.mp4' } });
      }
      return new Response(Buffer.from('cdn-webm-bytes'), { status: 200, headers: { 'content-type': 'video/webm' } });
    });

    const storage = new LocalVideoStorage(tempRoot);
    const providerOptions = {
      trustedOrigin: 'https://provider.example/v1',
      headers: { Authorization: 'Bearer video-secret' },
      allowPrivateHosts: true,
    };

    const saved = await storage.save('cross-origin', 'https://provider.example/content', providerOptions);
    expect(saved.videoUrl).toBe('/videos/cross-origin.webm');
    expect(seenCalls).toHaveLength(2);
    expect(seenCalls[0].headers.authorization).toBe('Bearer video-secret');
    expect(seenCalls[1].headers.authorization).toBeUndefined();

    await expect(storage.save('downgrade', 'https://provider.example/downgrade', providerOptions))
      .rejects.toThrow('External video URL must use HTTPS');
    await expect(storage.save('private', 'https://provider.example/private', providerOptions))
      .rejects.toThrow('Remote video URL is not allowed');
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('keeps loopback video providers direct even when global proxy is enabled', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const storage = new LocalVideoStorage(tempRoot);
    const saved = await storage.save('loopback-video', `http://127.0.0.1:${mediaPort}/video.mp4`, {
      trustedOrigin: `http://127.0.0.1:${mediaPort}/v1`,
      allowPrivateHosts: true,
    });
    expect(saved.videoUrl).toBe('/videos/loopback-video.mp4');
    expect(httpProxyStats.hits).toBe(0);
  });

  it('rejects truncated video downloads whose received bytes differ from Content-Length', async () => {
    setGlobalOutboundProxyUrl(composeProxyUrl(`http://127.0.0.1:${httpProxyPort}`, 'imguser', 'imgpass'));
    const storage = new LocalVideoStorage(tempRoot);
    await expect(storage.save('truncated-video', `http://video-provider.test:${mediaPort}/video-truncated.mp4`, {
      trustedOrigin: `http://video-provider.test:${mediaPort}/v1`,
      allowPrivateHosts: true,
    })).rejects.toThrow(/truncated|terminated|closed|other side/i);
    expect(await readdir(tempRoot)).toEqual([]);
  });
});

describe('proxy fallback and security hardening regressions', () => {
  it('allows built-in Gemini provider to fall back to the global outbound proxy', async () => {
    const provider = new GeminiProvider();
    await expect(provider.listModels({
      apiKey: 'fixture-key',
      baseUrl: `http://gemini-gateway.test:${mediaPort}/v1beta/`,
    })).rejects.toThrow('Gemini requires an HTTP proxy configuration');

    setGlobalOutboundProxyUrl(composeProxyUrl(`socks5h://127.0.0.1:${socksProxyPort}`, 'socksuser', 'sockspass'));
    const models = await provider.listModels({
      apiKey: 'fixture-key',
      baseUrl: `http://gemini-gateway.test:${mediaPort}/v1beta/`,
    });
    expect(models).toContain('gemini-2.5-flash-image');
    expect(socksProxyStats.targets).toContain(`gemini-gateway.test:${mediaPort}`);
  });

  it('blocks private and internal addresses in isPublicHttpUrl and strips internal video fields', () => {
    for (const blocked of [
      'http://127.0.0.1:9000/video.mp4',
      'http://192.168.1.2:8080/video.mp4',
      'http://169.254.169.254/latest/meta-data',
      'https://localhost/video.mp4',
      'https://service.internal/video.mp4',
      'https://user:pass@cdn.example/video.mp4',
    ]) {
      expect(isPublicHttpUrl(blocked), blocked).toBe(false);
    }
    expect(isPublicHttpUrl('https://cdn.example/video.mp4')).toBe(true);

    const view = serialiseVideo({
      id: 'vid-1',
      userId: 'user-1',
      videoUrl: 'https://cdn.example/video.mp4',
      keyframeUrls: '[]',
      storageDir: '/data/videos',
      submissionOwner: 'worker-secret',
      pollOwner: 'poll-secret',
      createdAt: new Date('2026-11-21T00:00:00Z'),
      updatedAt: new Date('2026-11-21T00:00:00Z'),
      completedAt: null,
    } as never);
    expect(view).not.toHaveProperty('storageDir');
    expect(view).not.toHaveProperty('submissionOwner');
    expect(view).not.toHaveProperty('pollOwner');
  });

  it('rejects lookalike domains in Liangjiang companion news parser', () => {
    const html = [
      '<a href="https://evil-liangjiang.gov.cn/news/1">伪造两江新区新闻标题测试条目</a>',
      '<a href="https://www.liangjiang.gov.cn/news/2">合法两江新区公告标题测试条目</a>',
    ].join('');
    expect(parseLiangjiangNotes(html)).toEqual([
      { title: '合法两江新区公告标题测试条目', url: 'https://www.liangjiang.gov.cn/news/2' },
    ]);
  });
});
