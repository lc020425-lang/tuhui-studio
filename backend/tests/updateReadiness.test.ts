import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ storage: vi.fn(), health: vi.fn(), queue: vi.fn(), image: vi.fn(), video: vi.fn(),
  message: vi.fn(), agentImage: vi.fn(), creativeRun: vi.fn(), creativeTask: vi.fn(), run: vi.fn(), shot: vi.fn(), chat: vi.fn() }));
vi.mock('../src/services/runtimeStatus', () => ({ getHealthStatus: mocks.health }));
vi.mock('../src/queue/generationQueue', () => ({ getGenerationQueueCounts: mocks.queue }));
vi.mock('../src/services/buildInfo', () => ({ getBuildInfo: () => ({ version: '1.1.0', migrations: [{}] }) }));
vi.mock('../src/services/maintenance', () => ({ maintenanceStatus: () => ({ enabled: true, drained: true, uncertain: false }) }));
vi.mock('../src/services/updateStorage', () => ({ isUpdateStorageSafe: mocks.storage }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  generatedImage: { count: mocks.image }, generatedVideo: { count: mocks.video }, agentChatMessage: { count: mocks.message },
  agentChatImage: { count: mocks.agentImage }, creativeRun: { count: mocks.creativeRun }, creativeTask: { count: mocks.creativeTask },
  agentRun: { count: mocks.run }, agentShot: { count: mocks.shot }, imageChatTurn: { count: mocks.chat },
} }));
import { getUpdateReadiness } from '../src/services/updateReadiness';
beforeEach(() => {
  vi.resetAllMocks(); mocks.health.mockResolvedValue({ degraded: false, database: 'ok' });
  mocks.queue.mockResolvedValue({ active: 0, waiting: 0 });
  for (const [name, fn] of Object.entries(mocks)) if (!['queue', 'health', 'storage'].includes(name)) fn.mockResolvedValue(0);
  mocks.storage.mockResolvedValue(true);
  vi.stubEnv('UPDATE_MAINTENANCE_FILE', '/run/tuhui-update/maintenance.lock');
});
describe('cross-process update drain inventory', () => {
  it('includes persisted remote videos even when image Redis queue and local request drain are idle', async () => {
    mocks.video.mockResolvedValue(1);
    expect(await getUpdateReadiness()).toMatchObject({ ready: true, blockingJobs: 1, queuedJobs: 0, work: { videos: 1 } });
  });
  it('uses linked generation truth instead of stale Agent display cache status', async () => {
    const rows: Array<{ generationId: string | null; status: string }> = [{ generationId: 'finished-generation', status: 'pending' }];
    mocks.agentImage.mockImplementation(({ where }) => rows.filter(row => row.generationId === where.generationId).length);
    expect((await getUpdateReadiness()).blockingJobs).toBe(0);
    rows.push({ generationId: null, status: 'pending' });
    expect((await getUpdateReadiness()).blockingJobs).toBe(1);
  });
  it('blocks unknown persisted workflow states and delayed/active image work', async () => {
    mocks.creativeRun.mockResolvedValue(1); mocks.message.mockResolvedValue(1);
    mocks.queue.mockResolvedValue({ active: 1, waiting: 2 });
    expect(await getUpdateReadiness()).toMatchObject({ blockingJobs: 2, queuedJobs: 3 });
    expect(mocks.creativeRun.mock.calls[0][0].where.status.notIn).not.toContain('new-unknown-state');
  });
  it('fails closed when database or queue inventory cannot be established', async () => {
    mocks.video.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(getUpdateReadiness()).rejects.toThrow();
    mocks.video.mockResolvedValue(0); mocks.queue.mockRejectedValueOnce(new Error('redis unavailable'));
    await expect(getUpdateReadiness()).rejects.toThrow();
  });
  it('does not declare safe configured storage or readiness from a health failure', async () => {
    vi.stubEnv('UPDATE_MAINTENANCE_FILE', ''); mocks.health.mockResolvedValue({ degraded: true, database: 'unavailable' });
    expect(await getUpdateReadiness()).toMatchObject({ ready: false, storageSafe: false });
  });
  it('rejects a hot or historical media directory outside the preserved data mount', async () => {
    mocks.storage.mockResolvedValue(false);
    expect((await getUpdateReadiness()).storageSafe).toBe(false);
  });
});
