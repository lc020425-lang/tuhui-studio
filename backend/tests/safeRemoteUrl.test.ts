import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assertSafeRemoteUrl, fetchSafeRemoteBytes, isBlockedIpAddress } from '../src/utils/safeRemoteUrl';
import { LocalImageStorage } from '../src/services/imageStorage';

describe('safe remote URL SSRF and streaming guards', () => {
  it('blocks private IPv4 and IPv4-compatible/mapped/translated/NAT64/6to4 IPv6 addresses', () => {
    for (const blocked of [
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '192.168.1.1',
      '::1',
      '::',
      '::127.0.0.1',
      '::7f00:1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:0:10.0.0.1',
      '64:ff9b::127.0.0.1',
      '2002:7f00:0001::1',
      'fc00::1',
      'fe80::1',
    ]) {
      expect(isBlockedIpAddress(blocked), blocked).toBe(true);
    }

    for (const allowed of ['93.184.216.34', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946']) {
      expect(isBlockedIpAddress(allowed), allowed).toBe(false);
    }
  });

  it('rejects DNS resolution to a private address', async () => {
    const lookup = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]) as unknown as NonNullable<Parameters<typeof assertSafeRemoteUrl>[1]>['lookup'];
    await expect(assertSafeRemoteUrl(new URL('https://rebind.example.com/skills.json'), { lookup }))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('strips Authorization header on cross-origin redirect and blocks redirects to private hosts', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) as unknown as NonNullable<Parameters<typeof fetchSafeRemoteBytes>[1]>['lookup'];
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      seenHeaders.push((init.headers || {}) as Record<string, string>);
      if (url.startsWith('http://127.0.0.1:8787/')) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/image.png' } });
      }
      return new Response(Buffer.from('ok-image'), { status: 200 });
    });

    const result = await fetchSafeRemoteBytes('http://127.0.0.1:8787/v1/image/1', {
      maxBytes: 1024,
      allowTrustedOrigin: 'http://127.0.0.1:8787',
      authHeaderForTrustedOrigin: 'Bearer secret-provider-key',
      fetcher,
      lookup,
    });
    expect(result.bytes.toString('utf8')).toBe('ok-image');
    expect(seenHeaders[0].Authorization).toBe('Bearer secret-provider-key');
    expect(seenHeaders[1].Authorization).toBeUndefined();

    const privateRedirectFetcher = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    }));
    await expect(fetchSafeRemoteBytes('https://public.example.com/skills.json', {
      maxBytes: 1024,
      fetcher: privateRedirectFetcher,
      lookup,
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('aborts streaming responses that exceed maxBytes', async () => {
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) as unknown as NonNullable<Parameters<typeof fetchSafeRemoteBytes>[1]>['lookup'];
    const fetcher = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
        controller.enqueue(new Uint8Array(64));
        controller.close();
      },
    }), { status: 200 }));

    await expect(fetchSafeRemoteBytes('https://public.example.com/big.json', {
      maxBytes: 100,
      tooLargeMessage: 'too-large',
      fetcher,
      lookup,
    })).rejects.toMatchObject({ statusCode: 400, message: 'too-large' });
  });
});

describe('saveStudyReference resilience', () => {
  it('returns null instead of throwing when the source image data URL is unsupported or malformed', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tuhui-study-ref-'));
    try {
      const storage = new LocalImageStorage(dir);
      await expect(storage.saveStudyReference('task-gif', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=')).resolves.toBeNull();
      await expect(storage.saveStudyReference('task-invalid', 'not-a-valid-image-source')).resolves.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
