import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('http', () => ({ default: { request: mocks.request } }));

import { callUpdater, getUpdaterStatus } from '../src/services/updaterClient';
import { releaseToken, updaterToken, validUpdaterAuthorization } from '../src/services/updateCredentials';

const machineToken = 'local-machine-test-fixture-'.repeat(3);
const nextMachineToken = 'rotated-local-test-fixture-'.repeat(3);
const operation = { kind: 'upgrade', version: '1.2.0', expectedCurrentVersion: '1.1.0' };
const status = { protocol: 1, available: true, recoveryRequired: false, rollback: { available: false, reason: 'NO_PREVIOUS_RELEASE' } };
type MockUpdaterResponse = EventEmitter & { statusCode: number };
type MockUpdaterRequest = EventEmitter & {
  options: {
    socketPath?: string;
    host?: string;
    hostname?: string;
    path: string;
    method: string;
    headers: Record<string, string | number>;
  };
  timeoutMs?: number;
  expire: () => void;
  destroy: ReturnType<typeof vi.fn>;
  setTimeout: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
};
type Reply = (request: MockUpdaterRequest, respond: (response: MockUpdaterResponse) => void, payload?: Buffer) => void;
let directory: string;
let tokenFile: string;
let respondWith: Reply;
let requests: MockUpdaterRequest[];

function jsonReply(value: unknown, statusCode = 200): Reply {
  return (_request, respond) => {
    const response = Object.assign(new EventEmitter(), { statusCode }) as MockUpdaterResponse;
    respond(response);
    response.emit('data', Buffer.from(JSON.stringify(value)));
    response.emit('end');
  };
}

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'tuhui-updater-client-'));
  tokenFile = path.join(directory, 'machine-token');
  writeFileSync(tokenFile, `${machineToken}\n`);
  vi.stubEnv('UPDATE_TOKEN_FILE', tokenFile);
  vi.stubEnv('UPDATE_SOCKET_PATH', '/run/tuhui-update/updater.sock');
  vi.stubEnv('UPDATE_GITHUB_TOKEN_FILE', '');
  vi.stubEnv('UPDATE_GITHUB_TOKEN', '');
  requests = [];
  respondWith = jsonReply(status);
  mocks.request.mockReset().mockImplementation((options: MockUpdaterRequest['options'], respond: (response: MockUpdaterResponse) => void) => {
    const request = new EventEmitter() as MockUpdaterRequest;
    request.options = options;
    request.destroy = vi.fn((error: Error) => { request.emit('error', error); return request; });
    request.setTimeout = vi.fn((milliseconds: number, callback: () => void) => {
      request.timeoutMs = milliseconds;
      request.expire = callback;
      return request;
    });
    request.end = vi.fn((payload?: Buffer) => {
      const reply = respondWith;
      queueMicrotask(() => reply(request, respond, payload));
    });
    requests.push(request);
    return request;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe('independent updater transport', () => {
  it('uses only the configured Unix socket and sends the operation without credentials in its body or path', async () => {
    await expect(callUpdater('/status')).resolves.toEqual(status);
    const accepted = { operation: { id: 'accepted-operation', active: true, version: '1.2.0' } };
    respondWith = jsonReply(accepted, 202);
    await expect(callUpdater('/operations', operation)).resolves.toEqual(accepted);
    expect(requests.map(request => request.options.path)).toEqual(['/status', '/operations']);
    expect(requests.map(request => request.options.method)).toEqual(['GET', 'POST']);
    for (const request of requests) {
      expect(request.options.socketPath).toBe('/run/tuhui-update/updater.sock');
      expect(request.options.host).toBeUndefined();
      expect(request.options.hostname).toBeUndefined();
      expect(request.options.headers.Authorization).toBe(`Bearer ${machineToken}`);
      expect(request.options.path).not.toContain(machineToken);
    }
    const payload = requests[1].end.mock.calls[0][0] as Buffer;
    expect(JSON.parse(payload.toString())).toEqual(operation);
    expect(payload.toString()).not.toContain(machineToken);
    expect(requests[1].options.headers['Content-Length']).toBe(payload.byteLength);
  });

  it.each(['', 'relative/updater.sock', 'https://updater.example.invalid/socket'])('refuses invalid socket configuration %j before making any request', async socket => {
    vi.stubEnv('UPDATE_SOCKET_PATH', socket);
    await expect(callUpdater('/operations', operation)).rejects.toMatchObject({ statusCode: 503 });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(['absent', 'short', 'directory'])('refuses an unusable machine credential: %s', async kind => {
    if (kind === 'absent') vi.stubEnv('UPDATE_TOKEN_FILE', path.join(directory, 'missing'));
    if (kind === 'short') writeFileSync(tokenFile, 'short-fixture');
    if (kind === 'directory') vi.stubEnv('UPDATE_TOKEN_FILE', directory);
    await expect(callUpdater('/status')).rejects.toMatchObject({ statusCode: 503 });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('does not claim success when an operation was accepted but its acknowledgement was lost', async () => {
    let durablyAccepted = false;
    respondWith = request => {
      durablyAccepted = true;
      request.emit('error', new Error(`socket reset after write: Bearer ${machineToken}`));
    };
    const failure = await callUpdater('/operations', operation).catch(error => error);
    expect(durablyAccepted).toBe(true);
    expect(failure).toMatchObject({ statusCode: 503 });
    expect(failure.message).toContain('请求可能已接收');
    expect(failure.message).not.toContain(machineToken);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    // The transport never retries the mutation; a separate journal read settles it.
    respondWith = jsonReply({ ...status, operation: { id: 'durable-operation', active: true } });
    await expect(getUpdaterStatus()).resolves.toMatchObject({ available: true, operation: { id: 'durable-operation', active: true } });
    expect(requests.map(request => request.options.method)).toEqual(['POST', 'GET']);
  });

  it('bounds an unresponsive operation and preserves its uncertain acceptance instead of retrying', async () => {
    respondWith = request => request.expire();
    await expect(callUpdater('/operations', operation)).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining('请求可能已接收') });
    expect(requests[0].timeoutMs).toBe(5_000);
    expect(requests[0].destroy).toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized streamed responses cumulatively without exposing their contents', async () => {
    respondWith = (_request, respond) => {
      const response = Object.assign(new EventEmitter(), { statusCode: 200 }) as MockUpdaterResponse; respond(response);
      response.emit('data', Buffer.alloc(128 * 1024, 97));
      response.emit('data', Buffer.alloc(128 * 1024 + 1, 98));
      response.emit('end');
    };
    const failure = await callUpdater('/status').catch(error => error);
    expect(failure).toMatchObject({ statusCode: 503 });
    expect(requests[0].destroy).toHaveBeenCalled();
    expect(failure.message).not.toContain('aaaa');
  });

  it('does not accept a partial response after the connection interrupts', async () => {
    respondWith = (_request, respond) => {
      const response = Object.assign(new EventEmitter(), { statusCode: 202 }) as MockUpdaterResponse; respond(response);
      response.emit('data', Buffer.from('{"accepted":'));
      response.emit('error', new Error(`daemon detail ${machineToken}`));
      response.emit('end');
    };
    const failure = await callUpdater('/operations', operation).catch(error => error);
    expect(failure).toMatchObject({ statusCode: 503, message: expect.stringContaining('连接中断') });
    expect(failure.message).not.toContain(machineToken);
  });

  it('returns a deliberate daemon rejection and redacts unexpected non-code error details', async () => {
    respondWith = jsonReply({ error: 'UPDATE_BUSY' }, 409);
    await expect(callUpdater('/operations', operation)).rejects.toMatchObject({ statusCode: 409, message: 'UPDATE_BUSY' });
    respondWith = jsonReply({ error: `docker login --password ${machineToken}` }, 500);
    const failure = await callUpdater('/operations', operation).catch(error => error);
    expect(failure).toMatchObject({ statusCode: 503 });
    expect(failure.message).not.toContain(machineToken);
    expect(failure.message).not.toContain('docker login');
  });

  it.each([
    { ...status, protocol: 2 }, { ...status, rollback: null }, { ...status, available: 'yes' }, { ...status, recoveryRequired: undefined },
    ...[null, 'personal-edition-v1', [true], ['personal-edition-v1', 'personal-edition-v1'],
      ['unknown\ncapability'], [1], ['a'.repeat(65)], Array.from({ length: 33 }, (_, index) => `feature-${index}`)]
      .map(capabilities => ({ ...status, capabilities })),
  ])('disables operations for an incompatible host protocol instead of reporting a ready daemon: %j', async invalid => {
    respondWith = jsonReply(invalid);
    const result = await getUpdaterStatus();
    expect(result).toMatchObject({ available: false, rollback: { available: false }, reason: '更新服务协议不兼容' });
  });

  it.each([undefined, [], ['personal-edition-v1'], ['personal-edition-v1', 'future-feature-2']])('retains valid optional host capabilities %j without inventing legacy support', async capabilities => {
    respondWith = jsonReply({ ...status, capabilities });
    const result = await getUpdaterStatus();
    expect(result.available).toBe(true);
    expect(result.capabilities).toEqual(capabilities);
  });

  it('uses a disabled status with a safe reason when the daemon sends invalid JSON', async () => {
    respondWith = (_request, respond) => {
      const response = Object.assign(new EventEmitter(), { statusCode: 200 }) as MockUpdaterResponse; respond(response);
      response.emit('data', Buffer.from(`invalid response ${machineToken}`)); response.emit('end');
    };
    const result = await getUpdaterStatus();
    expect(result.available).toBe(false);
    expect(result.reason).toContain('无效状态');
    expect(result.reason).not.toContain(machineToken);
  });
});

describe('updater credential file boundaries', () => {
  it('re-reads rotated credentials for each request and invalidates the previous machine authorization', async () => {
    expect(validUpdaterAuthorization(`Bearer ${machineToken}`)).toBe(true);
    await callUpdater('/status');
    writeFileSync(tokenFile, ` ${nextMachineToken}\n`);
    expect(updaterToken()).toBe(nextMachineToken);
    expect(validUpdaterAuthorization(`Bearer ${machineToken}`)).toBe(false);
    expect(validUpdaterAuthorization(`Bearer ${nextMachineToken}`)).toBe(true);
    await callUpdater('/status');
    expect(requests.map(request => request.options.headers.Authorization)).toEqual([`Bearer ${machineToken}`, `Bearer ${nextMachineToken}`]);
  });

  it.each([undefined, '', machineToken, `bearer ${machineToken}`, `Bearer ${machineToken}suffix`])('rejects malformed or stale machine authorization %j', header => {
    expect(validUpdaterAuthorization(header)).toBe(false);
  });

  it('keeps GitHub credentials separate and does not silently fall back when a configured secret file is unreadable', () => {
    vi.stubEnv('UPDATE_GITHUB_TOKEN', 'environment-github-test-fixture');
    expect(releaseToken()).toBe('environment-github-test-fixture');
    const githubFile = path.join(directory, 'github-token');
    writeFileSync(githubFile, ' file-github-test-fixture\n');
    vi.stubEnv('UPDATE_GITHUB_TOKEN_FILE', githubFile);
    expect(releaseToken()).toBe('file-github-test-fixture');
    rmSync(githubFile);
    expect(releaseToken()).toBe('');
    expect(updaterToken()).toBe(machineToken);
  });
});
