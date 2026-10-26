import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ images: vi.fn(), language: vi.fn(), session: vi.fn(), last: vi.fn(), history: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { agentChatSession: { findFirst: mocks.session }, agentChatMessage: { findFirst: mocks.last, findMany: mocks.history } } }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/utils/databaseRetry', () => ({ withDatabaseRetry: async (_label: string, fn: () => Promise<unknown>) => fn() }));
vi.mock('../src/services/imageModelCatalog', () => ({ loadImageToolModels: mocks.images }));
vi.mock('../src/services/generation', () => ({ generateImage: vi.fn() }));
vi.mock('../src/services/agent/events', () => ({ onAgentEvent: vi.fn(() => () => {}), publishAgentEvent: vi.fn() }));
vi.mock('../src/services/languageModelConfig', () => ({ loadLanguageModelConfig: mocks.language, languageModelLabel: (binding: { model: string }) => binding.model + ' · language', resolveLanguageModel: (_config: unknown, selection: string) => ({ selection, provider: 'lang', model: 'text-model' }) }));
import { resolveAgentImageModel } from '../src/services/agent/image-tool';
import { listAgentModels } from '../src/services/agent/session-service';
import { prepareAgentTurn } from '../src/services/agent/turn-service';
import { HttpError } from '../src/utils/httpError';
const model = (provider: string, name: string, textToImage = true) => ({ id: provider + '|' + name, provider, model: name, name: name + ' · ' + provider, textToImage, imageToImage: true, ratios: ['1:1'] });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.images.mockResolvedValue({ models: [model('first', 'shared'), model('second', 'shared'), model('edit-only', 'edit', false), model('logical', 'retired')], defaultModel: 'first|shared' });
  mocks.language.mockResolvedValue({ model: 'lang:text-model', bindings: { 'lang:text-model': { provider: 'lang', model: 'text-model' } } });
  mocks.session.mockResolvedValue({ id: 'session', title: 'Existing', provider: 'lang:text-model', model: 'text-model' });
  mocks.last.mockResolvedValue(null);
  mocks.history.mockResolvedValue([]);
});
describe('Agent model selection', () => {
  it('returns separate public language and usable image catalogs before a session exists', async () => {
    const result = await listAgentModels();
    expect(result.items).toEqual([{ value: 'lang:text-model', provider: 'lang', model: 'text-model', label: 'text-model · language' }]);
    expect(result.imageModels).toEqual([{ provider: 'first', model: 'shared', label: 'shared · first' }, { provider: 'second', model: 'shared', label: 'shared · second' }, { provider: 'edit-only', model: 'edit', label: 'edit · edit-only' }]);
    expect(result.defaultModel).toBe('lang:text-model');
    expect(result.defaultImageModel).toEqual({ provider: 'first', model: 'shared', label: 'shared · first' });
    expect(mocks.session).not.toHaveBeenCalled();
  });
  it('exposes the administrator image recommendation rather than the first catalog item', async () => {
    mocks.images.mockResolvedValue({ models: [model('first', 'shared'), model('second', 'shared')], defaultModel: 'second|shared' });
    expect((await listAgentModels()).defaultImageModel).toEqual({ provider: 'second', model: 'shared', label: 'shared · second' });
    expect(await resolveAgentImageModel()).toEqual({ provider: 'second', model: 'shared' });
  });
  it('isolates missing language configuration and a failed image catalog', async () => {
    mocks.language.mockRejectedValueOnce(new HttpError(400, 'missing language config'));
    expect((await listAgentModels()).imageModels).toHaveLength(3);
    mocks.images.mockRejectedValueOnce(new Error('database detail is private'));
    const result = await listAgentModels();
    expect(result.items).toHaveLength(1);
    expect(result.imageModels).toEqual([]);
    expect(result.imageModelsError).toBe('生图模型列表暂不可用，请重试');
  });
  it('honors both supplier and model, including identical names at different suppliers', async () => {
    await expect(resolveAgentImageModel({ provider: 'second', model: 'shared' })).resolves.toEqual({ provider: 'second', model: 'shared' });
    await expect(resolveAgentImageModel()).resolves.toEqual({ provider: 'first', model: 'shared' });
  });
  it.each([{ provider: 'removed', model: 'shared' }, { provider: 'edit-only', model: 'edit' }, { provider: 'logical', model: 'retired' }])('rejects an unavailable explicit choice without silently substituting the default: %j', async choice => {
    await expect(resolveAgentImageModel(choice)).rejects.toMatchObject({ statusCode: 400 });
  });
  it('captures the requested image model in the turn plan without resolving it for text-only messages', async () => {
    const plan = await prepareAgentTurn('user', 'session', { content: 'Explain composition', model: 'lang:text-model', imageProvider: 'second', imageModel: 'shared' }, '127.0.0.1');
    expect(plan.requestedImageModel).toEqual({ provider: 'second', model: 'shared' });
    expect(plan.imageProvider).toBeNull();
    expect(mocks.images).not.toHaveBeenCalled();
  });
  it.each([{ imageProvider: 'second' }, { imageModel: 'shared' }])('requires a complete image selection: %j', async choice => {
    await expect(prepareAgentTurn('user', 'session', { content: 'hello', ...choice }, '')).rejects.toMatchObject({ statusCode: 400 });
  });
});

it('accepts image-only providers for uploaded references and rejects text-only providers', async () => {
  await expect(resolveAgentImageModel({ provider: 'edit-only', model: 'edit' }, true)).resolves.toEqual({ provider: 'edit-only', model: 'edit' });
  mocks.images.mockResolvedValue({ models: [{ ...model('text-only', 'draw'), imageToImage: false }], defaultModel: 'text-only|draw' });
  await expect(resolveAgentImageModel({ provider: 'text-only', model: 'draw' }, true)).rejects.toMatchObject({ statusCode: 400 });
});
