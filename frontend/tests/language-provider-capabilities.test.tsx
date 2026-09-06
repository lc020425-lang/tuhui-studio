import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageProviderEditor, type ProviderRow } from '../src/pages/AdminDashboard';
import {
  getSub2ApiSyncConfig, syncSub2ApiModels, importSub2ApiModel,
  testCustomProviderConnection, testNewCustomProviderConnection, getAdminLanguageProviders, getSiteConfig,
} from '../src/api';

// The editor is rendered directly, never the administrator page or a Sub2API surface.
// No discovery, remote config, synchronization or import operation may run in these tests.
vi.mock('../src/api', async importOriginal => {
  const forbidden = () => { throw new Error('Remote/provider operations are forbidden in the editor fixture'); };
  return {
    ...await importOriginal<typeof import('../src/api')>(),
    getSub2ApiSyncConfig: vi.fn(forbidden), syncSub2ApiModels: vi.fn(forbidden), importSub2ApiModel: vi.fn(forbidden),
    testCustomProviderConnection: vi.fn(forbidden), testNewCustomProviderConnection: vi.fn(forbidden),
    getAdminLanguageProviders: vi.fn(forbidden), getSiteConfig: vi.fn(forbidden),
  };
});

const originalModel = 'fixture-vision-looking-model';
function provider(overrides: Partial<ProviderRow> = {}): ProviderRow {
  return {
    provider: 'custom-editor-fixture', displayName: 'Local editor fixture', kind: 'custom',
    apiKey: '', isActive: false, baseUrl: '', apiProtocol: 'openai-messages', models: [originalModel],
    ...overrides,
  };
}
function capability(multimodal?: boolean) {
  return { textToImage: false, imageToImage: false, strength: false, text: true, ...(multimodal === undefined ? {} : { multimodal }) };
}
function editor(initial = provider()) {
  const onSave = vi.fn(async (_value: ProviderRow) => {});
  render(<LanguageProviderEditor initial={initial} onSave={onSave} onDelete={() => {}} />);
  return onSave;
}
function modelRow(model = originalModel) {
  const row = screen.getByText(model).closest('div');
  if (!row) throw new Error('Model row is missing');
  return within(row);
}
async function save(onSave: ReturnType<typeof editor>) {
  fireEvent.click(screen.getByRole('button', { name: '保存供应商' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return onSave.mock.calls[0][0];
}

afterEach(() => {
  cleanup();
  for (const operation of [
    getSub2ApiSyncConfig, syncSub2ApiModels, importSub2ApiModel,
    testCustomProviderConnection, testNewCustomProviderConnection, getAdminLanguageProviders, getSiteConfig,
  ]) expect(operation).not.toHaveBeenCalled();
});

const unclassifiedCases: Array<{ name: string; capabilities: ProviderRow['capabilities'] }> = [
  { name: 'missing capability metadata', capabilities: undefined },
  { name: 'false-stripped metadata', capabilities: { [originalModel]: capability() } },
  { name: 'explicit false', capabilities: { [originalModel]: capability(false) } },
  { name: 'group-only image marker', capabilities: { __group: capability(true) } },
];

describe('language provider image capability requires an explicit per-model opt-in', () => {
  it.each(unclassifiedCases)('keeps $name unchecked and saves text-only capability without enabling images', async ({ capabilities }) => {
    const onSave = editor(provider({ capabilities }));
    expect(modelRow().getByRole('checkbox', { name: '看图' })).not.toBeChecked();
    expect(modelRow().getByRole('checkbox', { name: '文本' })).toBeChecked();
    fireEvent.change(screen.getByLabelText('供应商名称'), { target: { value: 'Renamed local fixture' } });
    const saved = await save(onSave);
    expect(saved.capabilities?.[originalModel]).toEqual({
      textToImage: false, imageToImage: false, strength: false, text: true, multimodal: false,
    });
  });

  it('keeps newly added models unknown/text-only without changing existing explicit image support', async () => {
    const explicit = 'fixture-explicit-image-model';
    const added = 'fixture-new-vision-looking-model';
    const onSave = editor(provider({
      models: [originalModel, explicit], capabilities: { [originalModel]: capability(), [explicit]: capability(true) },
    }));
    const field = screen.getByPlaceholderText('手动添加模型 ID（保留完整前缀）');
    fireEvent.change(field, { target: { value: added } });
    fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });
    expect(modelRow(added).getByRole('checkbox', { name: '看图' })).not.toBeChecked();
    expect(modelRow(originalModel).getByRole('checkbox', { name: '看图' })).not.toBeChecked();
    expect(modelRow(explicit).getByRole('checkbox', { name: '看图' })).toBeChecked();
    const saved = await save(onSave);
    expect(saved.models).toEqual([originalModel, explicit, added]);
    expect(saved.capabilities?.[added]).toMatchObject({ text: true, multimodal: false });
    expect(saved.capabilities?.[originalModel]).toMatchObject({ text: true, multimodal: false });
    expect(saved.capabilities?.[explicit]).toMatchObject({ text: true, multimodal: true });
  });

  it('does not turn unknown image capability on when only the text checkbox changes', async () => {
    const onSave = editor();
    fireEvent.click(modelRow().getByRole('checkbox', { name: '文本' }));
    expect(modelRow().getByRole('checkbox', { name: '看图' })).not.toBeChecked();
    expect((await save(onSave)).capabilities?.[originalModel]).toMatchObject({ text: false, multimodal: false });
  });

  it('saves a positive image declaration only after the user explicitly checks 看图', async () => {
    const onSave = editor();
    const checkbox = modelRow().getByRole('checkbox', { name: '看图' });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect((await save(onSave)).capabilities?.[originalModel]).toMatchObject({ text: true, multimodal: true });
  });

  it('preserves an explicit positive declaration through unrelated editing and allows explicit opt-out', async () => {
    const onSave = editor(provider({ capabilities: { [originalModel]: capability(true) } }));
    expect(modelRow().getByRole('checkbox', { name: '看图' })).toBeChecked();
    fireEvent.change(screen.getByLabelText('供应商名称'), { target: { value: 'Another local label' } });
    expect(modelRow().getByRole('checkbox', { name: '看图' })).toBeChecked();
    fireEvent.click(modelRow().getByRole('checkbox', { name: '看图' }));
    expect((await save(onSave)).capabilities?.[originalModel]).toMatchObject({ text: true, multimodal: false });
  });

  it.each(['openai-messages', 'anthropic-messages', 'google-gemini'] as const)('does not infer image capability when changing protocol to %s', async apiProtocol => {
    const onSave = editor(provider({ apiProtocol: 'openai-completions' }));
    fireEvent.change(screen.getByLabelText('调用协议'), { target: { value: apiProtocol } });
    expect(modelRow().getByRole('checkbox', { name: '看图' })).not.toBeChecked();
    expect((await save(onSave)).capabilities?.[originalModel]).toMatchObject({ text: true, multimodal: false });
  });

  it('explains that a model name, protocol or provider category does not establish image support', () => {
    editor();
    expect(screen.getByText(/模型名称、协议或供应商分类不代表图片能力/)).toBeVisible();
  });
});
