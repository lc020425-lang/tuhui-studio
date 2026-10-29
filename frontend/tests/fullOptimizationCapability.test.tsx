import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderEditor } from '../src/components/admin/ProviderEditor';
import { verifiedWebSearch } from '../src/components/admin/ModelCapabilityFields';
import type { ProviderRow } from '../src/components/admin/providerModels';
import type { CapabilityVerification } from '../src/api';
const record: CapabilityVerification = { status: 'verified', verifiedAt: '2026-10-29T00:00:00Z', checkedActions: ['text', 'web_search'], protocol: 'openai-responses', errorCode: null };
const provider = (extra: Partial<ProviderRow> = {}): ProviderRow => ({ provider: 'gateway', kind: 'custom', displayName: '能力通道', apiKey: '', apiKeyConfigured: true, isActive: true, baseUrl: 'https://example.test/v1', apiProtocol: 'openai-responses', models: ['unknown-alias'], capabilities: { 'unknown-alias': { textToImage: false, imageToImage: false, strength: false, text: true, multimodal: false, streaming: true, nativeWebSearch: true, structuredOutput: false } }, ...extra });
afterEach(cleanup);
describe('按模型能力矩阵与验证记录', () => {
  it('未知别名无验证默认未验证，不按名称自动绿色', () => {
    render(<ProviderEditor initial={provider()} group="language" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('未验证')).not.toHaveClass('badge-success');
    expect(screen.getByText(/当前不能自动启用原生联网/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /验证能力|标记已验证/ })).not.toBeInTheDocument();
  });
  it('web_search必须支持、已验证、动作和协议全匹配', () => {
    const caps = provider().capabilities!['unknown-alias'];
    expect(verifiedWebSearch(caps, record, 'openai-responses')).toBe(true);
    expect(verifiedWebSearch(caps, { ...record, checkedActions: ['text'] }, 'openai-responses')).toBe(false);
    expect(verifiedWebSearch(caps, { ...record, status: 'unverified' }, 'openai-responses')).toBe(false);
    expect(verifiedWebSearch(caps, record, 'openai-messages')).toBe(false);
    expect(verifiedWebSearch({ ...caps, nativeWebSearch: false }, record, 'openai-responses')).toBe(false);
  });
  it('修改单模型能力保留其他能力并清除验证，不伪造时间', async () => {
    const initial = provider({ models: ['unknown-alias', 'other-model'], capabilityVerification: { 'unknown-alias': record } });
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="language" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('已验证记录')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'unknown-alias 结构化输出' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'unknown-alias 最大工具调用次数' }), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const payload = save.mock.calls[0][0];
    expect(payload.capabilities['unknown-alias']).toMatchObject({ nativeWebSearch: true, structuredOutput: true, maxToolCalls: 3, streaming: true });
    expect(payload.capabilityVerification['unknown-alias']).toEqual({ status: 'unverified', verifiedAt: null, checkedActions: [], protocol: 'openai-responses', errorCode: null });
    expect(payload.capabilities['other-model'].nativeWebSearch).toBe(false);
    expect(payload.capabilities['other-model'].maxToolCalls).toBeUndefined();
  });
  it('非正整数工具上限阻止保存', async () => {
    const save = vi.fn();
    render(<ProviderEditor initial={provider()} group="language" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'unknown-alias 最大工具调用次数' }), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('最大工具调用次数必须为正整数或留空');
    expect(save).not.toHaveBeenCalled();
  });
});
