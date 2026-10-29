import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderEditor } from '../src/components/admin/ProviderEditor';
import type { ProviderRow } from '../src/components/admin/providerModels';
const initial: ProviderRow = { provider: 'fixture-provider', kind: 'custom', displayName: '安全测试', apiKey: 'saved-fixture-secret-must-not-fill', apiKeyConfigured: true, apiKeyHint: 'sk-fi****ure', isActive: true, baseUrl: 'https://example.test/v1', apiProtocol: 'openai-messages', models: ['fixture-model'], capabilities: {} };
afterEach(cleanup);
describe('管理员已存密钥最小展示', () => {
  it('不回填已存密钥，留空保存只提交空值保持旧钥', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="language" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(document.body.innerHTML).not.toContain(initial.apiKey);
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0]).toMatchObject({ apiKey: '', apiKeyConfigured: true });
    expect(JSON.stringify(save.mock.calls)).not.toContain(initial.apiKey);
  });
  it('只有显式清除才提交clearApiKey', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="language" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的 API Key' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', clearApiKey: true })));
  });
});
