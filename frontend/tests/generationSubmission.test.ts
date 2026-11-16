import { describe, expect, it, vi } from 'vitest';

const generate = vi.hoisted(() => vi.fn());
vi.mock('../src/api', () => ({ generate }));

import { isAmbiguousGenerationError, submitGenerationWithIdempotency } from '../src/services/generationSubmission';

describe('generation submission retry', () => {
  it('limits a five-image batch to two active uploads and eventually submits every original key', async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let maximum = 0;
    generate.mockReset().mockImplementation(() => new Promise(resolve => {
      active += 1; maximum = Math.max(maximum, active);
      releases.push(() => { active -= 1; resolve({ id: 'accepted', pending: true }); });
    }));
    const jobs = Array.from({ length: 5 }, (_, i) => submitGenerationWithIdempotency({ prompt: 'reference image batch', provider: 'test', model: 'image' }, `batch-key-${i}`));
    try {
      await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
      expect(maximum).toBe(2);
    } finally {
      for (let i = 0; i < 8; i += 1) {
        releases.splice(0).forEach(release => release());
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      await Promise.all(jobs);
    }
    expect(maximum).toBe(2);
    expect(generate.mock.calls.map(([data]) => data.idempotencyKey)).toEqual(Array.from({ length: 5 }, (_, i) => `batch-key-${i}`));
  });

  it('rechecks account ownership when a queued submission gets an upload slot', async () => {
    const releases: Array<() => void> = [];
    generate.mockReset().mockImplementation(() => new Promise(resolve => releases.push(() => resolve({ id: 'accepted' }))));
    let current = true;
    const jobs = Array.from({ length: 3 }, (_, i) => submitGenerationWithIdempotency({ prompt: 'a product', provider: 'test', model: 'image' }, `owner-key-${i}`, () => {
      if (!current) throw new DOMException('account changed', 'AbortError');
    }));
    const outcomes = Promise.allSettled(jobs);
    await new Promise(resolve => setTimeout(resolve, 0));
    current = false;
    releases.splice(0).forEach(release => release());
    const settled = await outcomes;
    expect(generate).toHaveBeenCalledTimes(2);
    expect(settled[2].status).toBe('rejected');
  });

  it('reuses one idempotency key after an ambiguous network failure', async () => {
    const networkError = Object.assign(new Error('network error'), { isAxiosError: true, code: 'ERR_NETWORK' });
    generate.mockReset()
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce({ id: 'generation-1', pending: true });

    await expect(submitGenerationWithIdempotency({ prompt: 'a product', provider: 'openai', model: 'image-1' }))
      .resolves.toMatchObject({ id: 'generation-1' });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[0][0].idempotencyKey).toBeTruthy();
    expect(generate.mock.calls[1][0].idempotencyKey).toBe(generate.mock.calls[0][0].idempotencyKey);
  });

  it('does not retry a rejected request or local validation error', async () => {
    const validationError = new Error('Prompt is required');
    const rejected = Object.assign(new Error('bad request'), { response: { status: 400 } });
    expect(isAmbiguousGenerationError(validationError)).toBe(false);
    expect(isAmbiguousGenerationError(rejected)).toBe(false);

    generate.mockReset().mockRejectedValue(rejected);
    await expect(submitGenerationWithIdempotency({ prompt: 'a product', provider: 'openai', model: 'image-1' }))
      .rejects.toBe(rejected);
    expect(generate).toHaveBeenCalledOnce();
  });
});
