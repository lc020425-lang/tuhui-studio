import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  catalog: vi.fn(), detail: vi.fn(), create: vi.fn(), update: vi.fn(), stream: vi.fn(),
  sessions: vi.fn(), cancel: vi.fn(), remove: vi.fn(),
}));
const transport = vi.hoisted(() => ({ observe: vi.fn(), detach: vi.fn(), start: vi.fn(), finish: vi.fn() }));
vi.mock('../src/api/agent', () => ({
  getAgentModels: api.catalog, getAgentSession: api.detail, createAgentSession: api.create,
  updateAgentSession: api.update, streamAgentMessage: api.stream, getAgentSessions: api.sessions,
  cancelAgentMessage: api.cancel, deleteAgentSession: api.remove,
}));
vi.mock('../src/store/agentTurnController', () => ({
  connectAgentSession: transport.observe, detachAgentMessageTransports: transport.detach,
  startAgentMessageTransport: transport.start, finishAgentMessageTransport: transport.finish,
}));

import { useUserStore } from '../src/store';
import { useAgentStore } from '../src/store/agentStore';

const initial = useAgentStore.getState();
const session = { id: 'alice-session', title: 'Alice private session', provider: 'provider', model: 'model', createdAt: '', updatedAt: '', messageCount: 1, lastMessagePreview: 'private text' };
const message = { id: 'alice-message', role: 'assistant' as const, content: 'Alice private message', status: 'completed' as const, error: '', images: [], imageCount: 0, provider: '', model: '', createdAt: '', completedAt: '' };
const model = { value: 'provider:model', provider: 'provider', model: 'model', label: 'Model' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function account(name: string) {
  useUserStore.getState().setAuth(`${name}-token`, name);
}
function seedPrivateState() {
  useAgentStore.setState({
    sessions: [session], sessionsLoaded: true, session, activeSessionId: session.id,
    messages: [message], models: [model], modelsLoaded: true, selectedModel: model.value,
    imageModels: [{ provider: 'images', model: 'private-model', label: 'Private image model' }],
    selectedImageModel: 'images::private-model', error: 'Alice private error',
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  useUserStore.getState().logout();
  useAgentStore.setState(initial);
  transport.observe.mockReturnValue(vi.fn());
  transport.start.mockImplementation(() => new AbortController());
  api.detail.mockResolvedValue({ session, messages: [message], imageModels: [] });
  api.catalog.mockResolvedValue({ items: [model], defaultModel: model.value, imageModels: [] });
  account('alice');
});
afterEach(() => { useUserStore.getState().logout(); useAgentStore.setState(initial); });

describe('Agent account isolation', () => {
  it('synchronously clears private messages, lists, model choices and active transports on logout', () => {
    seedPrivateState();
    const stop = useAgentStore.getState().observeSession(session.id);
    const disconnect = transport.observe.mock.results[0].value;
    useUserStore.getState().logout();
    expect(useAgentStore.getState()).toMatchObject({
      sessions: [], sessionsLoaded: false, session: null, activeSessionId: null, messages: [],
      models: [], modelsLoaded: false, selectedModel: '', imageModels: [], selectedImageModel: '',
      streamingMessageId: null, error: '',
    });
    expect(transport.detach).toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledTimes(1);
    stop();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('drops a previous account session list arriving after the next account logged in', async () => {
    const oldList = deferred<typeof session[]>();
    api.sessions.mockReturnValueOnce(oldList.promise).mockResolvedValueOnce([]);
    const loadingAlice = useAgentStore.getState().loadSessions();
    account('bob');
    await useAgentStore.getState().loadSessions();
    oldList.resolve([session]);
    await loadingAlice;
    expect(useAgentStore.getState().sessions).toEqual([]);
    expect(useAgentStore.getState().sessionsLoaded).toBe(true);
  });

  it('drops previous account catalog success and failure after a new account catalog loaded', async () => {
    const oldCatalog = deferred<unknown>();
    api.catalog.mockReturnValueOnce(oldCatalog.promise).mockResolvedValueOnce({ items: [], defaultModel: '', imageModels: [] });
    const loadingAlice = useAgentStore.getState().loadModels();
    account('bob');
    await useAgentStore.getState().loadModels();
    oldCatalog.reject(new Error('Alice connection error'));
    await loadingAlice;
    expect(useAgentStore.getState().models).toEqual([]);
    expect(useAgentStore.getState().modelsError).toBe('管理员还没有配置可用的语言模型');
  });

  it('does not repopulate a prior session even if its detail response arrives after logout and re-login', async () => {
    const detail = deferred<unknown>();
    api.detail.mockReturnValue(detail.promise);
    const loading = useAgentStore.getState().openSession(session.id);
    useUserStore.getState().logout();
    account('alice');
    detail.resolve({ session, messages: [message], imageModels: [] });
    await loading;
    expect(useAgentStore.getState().activeSessionId).toBeNull();
    expect(useAgentStore.getState().messages).toEqual([]);
  });

  it('never continues an old create-session send under the next account credentials', async () => {
    const created = deferred<typeof session>();
    api.create.mockReturnValue(created.promise);
    const sending = useAgentStore.getState().send('Alice request');
    account('bob');
    created.resolve(session);
    await sending;
    expect(api.stream).not.toHaveBeenCalled();
    expect(useAgentStore.getState().sessions).toEqual([]);
    expect(useAgentStore.getState().messages).toEqual([]);
  });

  it('ignores prior account stream callbacks and does not refresh old details under the next account', async () => {
    seedPrivateState();
    const stream = deferred<void>();
    api.stream.mockReturnValue(stream.promise);
    const sending = useAgentStore.getState().send('Alice request');
    const handlers = api.stream.mock.calls[0][2];
    account('bob');
    handlers.onStart({ sessionId: session.id, messageId: 'old-turn', userMessageId: 'old-user' });
    handlers.onError({ messageId: 'old-turn', message: 'Alice stream error' });
    stream.resolve();
    await sending;
    expect(useAgentStore.getState().messages).toEqual([]);
    expect(useAgentStore.getState().streamingMessageId).toBeNull();
    expect(useAgentStore.getState().error).toBe('');
    expect(api.detail).not.toHaveBeenCalled();
  });

  it.each([403, 404])('clears cached content if an existing session becomes unavailable (%s)', async status => {
    seedPrivateState();
    api.detail.mockRejectedValue({ response: { status }, message: 'Session unavailable' });
    await useAgentStore.getState().openSession(session.id);
    expect(useAgentStore.getState().session).toBeNull();
    expect(useAgentStore.getState().messages).toEqual([]);
    expect(useAgentStore.getState().activeSessionId).toBeNull();
    expect(useAgentStore.getState().sessions).toEqual([]);
  });

  it('preserves same-account cached content on a transient refresh error', async () => {
    seedPrivateState();
    api.detail.mockRejectedValue({ response: { status: 503 }, message: 'Try later' });
    await useAgentStore.getState().openSession(session.id);
    expect(useAgentStore.getState().messages).toEqual([message]);
  });
});
