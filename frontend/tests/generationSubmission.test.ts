import { describe, expect, it, vi } from 'vitest';

const generate = vi.hoisted(() => vi.fn());
vi.mock('../src/api', () => ({ generate }));

import { isAmbiguousGenerationError, submitGenerationWithIdempotency } from '../src/services/generationSubmission';

describe('generation submission retry', () => {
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
