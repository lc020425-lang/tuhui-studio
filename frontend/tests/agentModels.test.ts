import { beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ catalog: vi.fn(), detail: vi.fn(), create: vi.fn(), update: vi.fn(), stream: vi.fn(), sessions: vi.fn(), cancel: vi.fn(), remove: vi.fn() }));
vi.mock('../src/api/agent', () => ({ getAgentModels: api.catalog, getAgentSession: api.detail, createAgentSession: api.create, updateAgentSession: api.update, streamAgentMessage: api.stream, getAgentSessions: api.sessions, cancelAgentMessage: api.cancel, deleteAgentSession: api.remove }));
vi.mock('../src/store/agentTurnController', () => ({ connectAgentSession: vi.fn(() => () => {}), detachAgentMessageTransports: vi.fn(), startAgentMessageTransport: vi.fn(() => new AbortController()), finishAgentMessageTransport: vi.fn() }));
import { useAgentStore } from '../src/store/agentStore';
import { agentImageModelValue, agentLanguageSelection } from '../src/services/agentModels';
const initial = useAgentStore.getState();
const language = [
  { value: 'lang:model-a', provider: 'lang', model: 'model-a', label: '语言模型 A' },
  { value: 'lang:model-b', provider: 'lang', model: 'model-b', label: '语言模型 B' },
];
const images = [{ provider: 'image-one', model: 'image-a', label: '图片模型 A' }, { provider: 'image-two', model: 'image-b', label: '图片模型 B' }];
const session = { id: 's1', title: 'Existing', provider: 'lang', model: 'model-b', createdAt: '', updatedAt: '', messageCount: 0, lastMessagePreview: '' };
beforeEach(() => {
  vi.resetAllMocks();
  useAgentStore.setState(initial);
  api.catalog.mockResolvedValue({ items: language, defaultModel: language[0].value, imageModels: images });
  api.detail.mockResolvedValue({ session, messages: [], imageModels: images });
  api.create.mockResolvedValue({ ...session, provider: language[0].value, model: 'model-a' });
  api.update.mockImplementation(async (_id, input) => ({ ...session, provider: input.model, model: 'model-b' }));
  api.stream.mockResolvedValue(undefined);
});
describe('assistant model controls', () => {
  it('normalizes both catalog keys and legacy provider IDs to a real language option', () => {
    expect(agentLanguageSelection(language, session)).toBe('lang:model-b');
    expect(agentLanguageSelection(language, { provider: 'lang:model-a', model: 'model-a' })).toBe('lang:model-a');
  });
  it('loads image models for a new chat and retains them when starting another chat', async () => {
    await useAgentStore.getState().loadModels();
    expect(useAgentStore.getState().imageModels).toEqual(images);
    await useAgentStore.getState().openSession(null);
    expect(useAgentStore.getState().imageModels).toEqual(images);
  });
  it.each([true, false])('restores language labels regardless of catalog/session response ordering: %s', async catalogFirst => {
    if (catalogFirst) { await useAgentStore.getState().loadModels(); await useAgentStore.getState().openSession('s1'); }
    else { await useAgentStore.getState().openSession('s1'); await useAgentStore.getState().loadModels(); }
    expect(useAgentStore.getState().selectedModel).toBe('lang:model-b');
  });
  it('saves the language choice and includes both choices in the actual send payload', async () => {
    await useAgentStore.getState().loadModels();
    await useAgentStore.getState().openSession('s1');
    await useAgentStore.getState().selectModel('lang:model-a');
    useAgentStore.getState().selectImageModel(agentImageModelValue(images[1]));
    expect(api.update).toHaveBeenCalledWith('s1', { model: 'lang:model-a' });
    await useAgentStore.getState().send('make a mug');
    expect(api.stream).toHaveBeenCalledWith('s1', expect.objectContaining({ content: 'make a mug', model: 'lang:model-a', imageProvider: 'image-two', imageModel: 'image-b' }), expect.any(Object), expect.any(AbortSignal));
  });
  it('includes an image selection on the first message and omits it for site-default mode', async () => {
    await useAgentStore.getState().loadModels();
    useAgentStore.getState().selectImageModel(agentImageModelValue(images[0]));
    await useAgentStore.getState().send('first');
    expect(api.create).toHaveBeenCalledWith({ model: 'lang:model-a' });
    expect(api.stream.mock.calls[0][1]).toMatchObject({ imageProvider: 'image-one', imageModel: 'image-a' });
    useAgentStore.getState().selectImageModel('');
    await useAgentStore.getState().send('second');
    expect(api.stream.mock.calls[1][1]).not.toHaveProperty('imageProvider');
    expect(api.stream.mock.calls[1][1]).not.toHaveProperty('imageModel');
  });
  it('keeps in-flight selections stable and rolls back a failed language switch', async () => {
    await useAgentStore.getState().loadModels();
    await useAgentStore.getState().openSession('s1');
    api.update.mockRejectedValueOnce(new Error('save failed'));
    await useAgentStore.getState().selectModel('lang:model-a');
    expect(useAgentStore.getState().selectedModel).toBe('lang:model-b');
    expect(useAgentStore.getState().error).toBe('save failed');
    useAgentStore.setState({ streamingMessageId: 'active' });
    await useAgentStore.getState().selectModel('lang:model-a');
    useAgentStore.getState().selectImageModel(agentImageModelValue(images[0]));
    expect(useAgentStore.getState().selectedModel).toBe('lang:model-b');
    expect(useAgentStore.getState().selectedImageModel).toBe('');
  });
});
