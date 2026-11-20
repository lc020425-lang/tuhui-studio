import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock('../src/utils/logger', () => ({ logger: { info: mocks.info, warn: mocks.warn } }));
import { logAgent } from '../src/services/agent/observability';

describe('Agent safe event logging', () => {
  beforeEach(() => vi.clearAllMocks());

  it('dispatches only to the statically selected info or warning logger', () => {
    logAgent('agent_started', { messageId: 'fixture' });
    logAgent('agent_event_failed', { messageId: 'fixture' }, 'warn');
    expect(mocks.info).toHaveBeenCalledWith('agent_started', expect.objectContaining({ traceId: 'fixture' }));
    expect(mocks.warn).toHaveBeenCalledWith('agent_event_failed', expect.objectContaining({ traceId: 'fixture' }));
  });
});
