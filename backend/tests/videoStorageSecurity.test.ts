import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import http, { IncomingMessage, RequestOptions } from 'node:http';
import https from 'node:https';
import { promises as dns } from 'node:dns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
import { environment } from '../src/config/environment';
import { LocalVideoStorage } from '../src/services/videoStorage';

type Reply = { status?: number; headers?: Record<string, string>; body?: Buffer[] };
let root: string;
let replies: Reply[];
let requests: RequestOptions[];

function fakeGet(options: RequestOptions, callback: (response: IncomingMessage) => void) {
  requests.push(options);
  const next = replies.shift();
  if (!next) throw new Error('测试未配置下载响应');
  const response = Readable.from(next.body ?? [Buffer.from('video-fixture')]) as IncomingMessage;
  response.statusCode = next.status ?? 200;
  response.headers = { 'content-type': 'video/mp4', ...next.headers };
  const request = new EventEmitter() as EventEmitter & { setTimeout: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
  request.setTimeout = vi.fn(() => request);
  request.destroy = vi.fn();
  queueMicrotask(() => callback(response));
  return request as unknown as http.ClientRequest;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'drawing-video-security-'));
  requests = [];
  replies = [];
  vi.spyOn(http, 'get').mockImplementation(fakeGet as typeof http.get);
  vi.spyOn(https, 'get').mockImplementation(fakeGet as typeof https.get);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const providerOptions = {
  trustedOrigin: 'https://provider.example/v1',
  headers: { Authorization: 'Bearer video-test-fixture' },
  allowPrivateHosts: true,
};

describe('视频下载与文件清理的安全边界', () => {
  it.each([401,403,404,410,429,503])('reports download HTTP %s structurally, without echoing source URLs',async status=>{
    replies=[{status}];const action=new LocalVideoStorage(root).save('server-generated-id','https://provider.example/content?token=PRIVATE',providerOptions);
    await expect(action).rejects.toMatchObject({statusCode:status,message:`Remote video request failed with HTTP ${status}`});
    expect(requests).toHaveLength(1);expect(requests[0].signal).toBeInstanceOf(AbortSignal);expect(await readdir(root)).toEqual([]);
  });
  it('同源相对重定向保留供应商授权和管理员允许的私网能力', async () => {
    replies = [{ status: 302, headers: { location: '/asset.webm' } }, { headers: { 'content-type': 'video/webm' } }];
    expect(await new LocalVideoStorage(root).save('server-generated-id', 'https://provider.example/v1/content', providerOptions))
      .toEqual({ videoUrl: '/videos/server-generated-id.webm' });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.headers).toMatchObject({ Authorization: 'Bearer video-test-fixture' });
      expect(request.lookup).toBeUndefined();
    }
    expect(await readFile(path.join(root, 'server-generated-id.webm'), 'utf8')).toBe('video-fixture');
  });

  it('跨源CDN不接收平台凭据，初次URL和后续跳转都重新启用公网DNS校验', async () => {
    replies = [{ status: 302, headers: { location: 'https://cdn.example/asset.mp4' } }, {}];
    await new LocalVideoStorage(root).save('redirect', 'https://provider.example/content', providerOptions);
    expect(requests[0].headers).toHaveProperty('Authorization');
    expect(requests[1].headers).not.toHaveProperty('Authorization');
    expect(requests[1].lookup).toBeTypeOf('function');

    requests = [];
    replies = [{}];
    await new LocalVideoStorage(root).save('direct-cdn', 'https://cdn.example/asset.mp4', providerOptions);
    expect(requests[0].headers).not.toHaveProperty('Authorization');
    expect(requests[0].lookup).toBeTypeOf('function');
  });

  it.each(['http://127.0.0.1/private.mp4', 'http://169.254.169.254/metadata', 'https://provider.example:8443/private.mp4', 'http://provider.example/private.mp4'])(
    '私网地址或不同origin不得继承授权：%s', async target => {
      replies = [{ status: 302, headers: { location: target } }, {}];
      const action = new LocalVideoStorage(root).save('origin-boundary', 'https://provider.example/content', providerOptions);
      if (target.includes('127.0.0.1') || target.includes('169.254')) {
        await expect(action).rejects.toThrow('Remote video URL is not allowed');
        expect(requests).toHaveLength(1);
      } else if (target.startsWith('http:')) {
        await expect(action).rejects.toThrow('External video URL must use HTTPS');
        expect(requests).toHaveLength(1);
      } else {
        await action;
        expect(requests[1].headers).not.toHaveProperty('Authorization');
        expect(requests[1].lookup).toBeTypeOf('function');
      }
    },
  );

  it('管理员显式配置的同源私网供应商仍可下载，但跳到另一个私网origin时会被拒绝', async () => {
    const options = { ...providerOptions, trustedOrigin: 'http://127.0.0.1:9000/v1' };
    replies = [{ status: 302, headers: { location: '/same-origin.mp4' } }, {}];
    await new LocalVideoStorage(root).save('private-provider', 'http://127.0.0.1:9000/content', options);
    expect(requests).toHaveLength(2);
    expect(requests[1].headers).toHaveProperty('Authorization');
    expect(requests[1].lookup).toBeUndefined();
    requests = [];
    replies = [{ status: 302, headers: { location: 'http://127.0.0.1:9001/other-service.mp4' } }];
    await expect(new LocalVideoStorage(root).save('blocked-private-redirect', 'http://127.0.0.1:9000/content', options))
      .rejects.toThrow('Remote video URL is not allowed');
    expect(requests).toHaveLength(1);
  });

  it('外部HTTP降级被拒绝，明确配置的同源HTTP模型仍可使用', async () => {
    replies = [{ status: 302, headers: { location: 'http://cdn.example/video.mp4' } }, {}];
    await expect(new LocalVideoStorage(root).save('downgrade', 'https://provider.example/content', providerOptions))
      .rejects.toThrow('External video URL must use HTTPS');
    expect(requests).toHaveLength(1);
    requests = []; replies = [{}];
    await new LocalVideoStorage(root).save('private-provider', 'http://192.168.1.2:8080/video.mp4', {
      trustedOrigin: 'http://192.168.1.2:8080/v1', allowPrivateHosts: true, headers: providerOptions.headers,
    });
    expect(requests[0].headers).toHaveProperty('Authorization');
    expect(requests[0].lookup).toBeUndefined();
  });

  it.each(['file:///private/video.mp4', 'https://user:password@cdn.example/video.mp4', 'http://localhost/video.mp4'])(
    '未配置可信origin时拒绝危险下载URL：%s', async source => {
      await expect(new LocalVideoStorage(root).save('blocked', source, { allowPrivateHosts: true, headers: providerOptions.headers }))
        .rejects.toThrow('Remote video URL is not allowed');
      expect(requests).toHaveLength(0);
    },
  );

  it('DNS混合公网和私网结果时失败关闭，IPv4映射IPv6也不能绕过', async () => {
    replies = [{}];
    await new LocalVideoStorage(root).save('dns', 'https://cdn.example/video.mp4');
    const lookup = requests[0].lookup!;
    const resolver = vi.spyOn(dns, 'lookup');
    for (const address of ['10.0.0.2', '127.0.0.1', '::ffff:7f00:1']) {
      resolver.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }] as never);
      const result = await new Promise<{ error: Error | null; addresses: unknown }>(resolve => {
        const resolveChecked = lookup as (hostname: string, options: { all: true }, callback: (error: Error | null, addresses: unknown) => void) => void;
        resolveChecked('cdn.example', { all: true }, (error, addresses) => resolve({ error, addresses }));
      });
      expect(result.error?.message).toBe('Remote video URL is not allowed');
      expect(result.addresses).toEqual([]);
    }
  });

  it('超过声明或实际字节上限的响应不会留下临时文件', async () => {
    const previous = environment.maxVideoBytes;
    environment.maxVideoBytes = 4;
    try {
      replies = [{ headers: { 'content-length': '5' } }];
      await expect(new LocalVideoStorage(root).save('declared', 'https://cdn.example/video.mp4')).rejects.toThrow('size limit');
      replies = [{ body: [Buffer.from('123'), Buffer.from('45')] }];
      await expect(new LocalVideoStorage(root).save('streamed', 'https://cdn.example/video.mp4')).rejects.toThrow('size limit');
      expect(await readdir(root)).toEqual([]);
    } finally { environment.maxVideoBytes = previous; }
  });

  it('删除拒绝编码穿越、同前缀旁路及畸形URL，只移除本地软链接本身', async context => {
    const outside = await mkdtemp(path.join(tmpdir(), 'drawing-video-outside-'));
    try {
      const sentinel = path.join(outside, 'sentinel.mp4');
      await writeFile(sentinel, '保留外部文件');
      const storage = new LocalVideoStorage(root);
      for (const url of ['/videos/../sentinel.mp4', '/videos/%2e%2e%2fsentinel.mp4', '/videos/%ZZ', '/videos-other/sentinel.mp4', '/videos/']) {
        expect(await storage.remove(url)).toBe(false);
      }
      try {
        await symlink(sentinel, path.join(root, 'link.mp4'));
      } catch (error) {
        // Windows file symlinks require Developer Mode or elevated privileges; Linux CI covers the link boundary.
        if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code || '')) {
          context.skip('Windows file symlink privilege unavailable; exercised in Linux verification');
        }
        throw error;
      }
      expect(await storage.remove('/videos/link.mp4')).toBe(true);
      expect(await readFile(sentinel, 'utf8')).toBe('保留外部文件');
      expect(await readdir(root)).toEqual([]);
    } finally { await rm(outside, { recursive: true, force: true }); }
  });
});
