import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/siteConfig', () => ({
  getSiteConfigValue: vi.fn(async () => null),
}));

import { videoImageUploadRateLimit } from '../src/middleware/rateLimits';

function createMockResponse() {
  const status = vi.fn();
  const json = vi.fn();
  const send = vi.fn();
  const setHeader = vi.fn();
  const res = {
    status,
    json,
    send,
    setHeader,
  } as unknown as Response;

  return { res, status, json, send, setHeader };
}

describe('videoImageUploadRateLimit', () => {
  it('invokes next() on 120 consecutive requests from the same IP without returning 429 or throwing', () => {
    const { res, status, json, send, setHeader } = createMockResponse();

    for (let i = 0; i < 120; i += 1) {
      const req = {
        ip: '198.51.100.10',
        headers: {},
        socket: { remoteAddress: '198.51.100.10' },
      } as unknown as Request;
      const next = vi.fn();

      expect(() => videoImageUploadRateLimit(req, res, next as unknown as NextFunction)).not.toThrow();
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    }

    expect(status).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
  });

  it('invokes next() unconditionally across repeated authenticated upload requests', () => {
    const { res, status, json, send, setHeader } = createMockResponse();

    for (let i = 0; i < 120; i += 1) {
      const req = {
        ip: '203.0.113.42',
        userId: 'user-heavy-uploader',
        headers: { 'x-forwarded-for': '203.0.113.42' },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as Request;
      const next = vi.fn();

      expect(() => videoImageUploadRateLimit(req, res, next as unknown as NextFunction)).not.toThrow();
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    }

    expect(status).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
  });
});
