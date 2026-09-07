import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { ImportSub2ApiModelPayload, Sub2ApiCatalogItem, Sub2ApiModelGroup, Sub2ApiSyncConfig } from '../../api';
import { Button, Input, Select, StudioUiScope } from '../../components/studio-ui';
import { useAdminStore } from '../../store';
import { useSub2ApiEditor, type OnSub2ApiImported } from './useSub2ApiEditor';
import { InvocationBindingEditor } from './InvocationBindingEditor';
import type { OnSub2ApiBound } from './invocationApi';
import styles from './sub2api.module.css';

type TargetGroup = 'language' | 'image' | 'video';
type Protocol = ImportSub2ApiModelPayload['apiProtocol'];
const groupLabels: Record<Sub2ApiModelGroup, string> = {
  language: '语言模型', text: '语言模型', multimodal: '语言模型', image: '绘图模型', video: '视频模型',
};
const groupOptions = [
  { value: 'language', label: '语言模型' }, { value: 'image', label: '绘图模型' }, { value: 'video', label: '视频模型' },
];
const protocols: Record<TargetGroup, Array<{ value: Protocol; label: string }>> = {
  language: [
    { value: 'openai-messages', label: 'OpenAI Chat Completions' },
    { value: 'openai-completions', label: 'OpenAI Completions' },
    { value: 'anthropic-messages', label: 'Anthropic Messages' },
    { value: 'google-gemini', label: 'Gemini generateContent' },
  ],
  image: [{ value: 'openai-images', label: 'OpenAI Images' }, { value: 'openai-chat', label: 'OpenAI Chat 图像' }],
  video: [{ value: 'agnes-video', label: 'Agnes Video' }, { value: 'grok-video', label: 'Grok Video' }],
};
const emptyCapabilities = () => ({
  textToImage: false, imageToImage: false, strength: false,
  textToVideo: false, imageToVideo: false, keyframes: false,
});

export function Sub2ApiSyncEditor({ onImported, onBound }: { onImported?: OnSub2ApiImported; onBound?: OnSub2ApiBound }) {
  const sessionToken = useAdminStore(state => state.token);
  // Account changes discard the key, selections and request ownership, even without route navigation.
  return <SessionEditor key={sessionToken} sessionToken={sessionToken} onImported={onImported} onBound={onBound} />;
}

function SessionEditor({ sessionToken, onImported, onBound }: { sessionToken: string | null; onImported?: OnSub2ApiImported; onBound?: OnSub2ApiBound }) {
  const [bindingOpen, setBindingOpen] = useState(false);
  const editor = useSub2ApiEditor(sessionToken, onImported, bindingOpen);
  const { config } = editor;
  return <StudioUiScope className={styles.editor} aria-label="Sub2API 模型目录">
    <section className={styles.panel} aria-label="Sub2API 连接配置" aria-busy={editor.busy}>
      <header className={styles.header}>
        <div>
          <h3>Sub2API 模型中心</h3>
          <p className={styles.muted}>目录同步使用 Base URL 和管理 Key 读取管理端分组的目录候选；浏览器不会接收调用 Key，不验证调用、看图或生成能力。</p>
        </div>
        <span className={styles.badge}>{config?.adminKeyConfigured ? '管理 Key 已配置（不会回填）' : '管理 Key 未配置'}</span>
      </header>
      <p className={styles.muted}>目录可能包含平台默认候选，不是账号实测可用列表。管理 Key 仅用于服务器只读访问上游管理接口，不能作为绘图或其他模型的调用 Key。</p>
      <form onSubmit={event => { event.preventDefault(); void editor.sync(); }}>
        <div className={styles.fields}>
          <Input label="Sub2API Base URL" type="url" placeholder="https://api.example.com"
            value={editor.baseUrl} onChange={event => editor.changeBaseUrl(event.target.value)} disabled={!editor.editable}
            autoComplete="off" spellCheck={false} description="包含安装前缀；修改地址或前缀后必须重新输入管理 Key。" />
          <Input label="管理 Key" type="password" value={editor.apiKey} onChange={event => editor.changeKey(event.target.value)}
            disabled={!editor.editable} autoComplete="new-password" spellCheck={false} autoCapitalize="none"
            data-lpignore="true" data-1p-ignore="true"
            placeholder={config?.adminKeyConfigured && !editor.targetChanged ? '已配置；留空使用已保存的管理 Key' : '输入 Sub2API 管理 Key'}
            description="已保存的 Key 不会回填；新输入只随同步请求发送，不作为供应商调用 Key。" />
        </div>
        {editor.targetChanged && <p className={styles.warning}>Base URL 已更改（含安装前缀），请重新输入管理 Key 并同步；旧目录暂不可导入。</p>}
        {!editor.targetChanged && editor.apiKey && <p className={styles.warning}>管理 Key 已修改，请先同步新目录；旧目录暂不可导入。</p>}
        <div className={styles.actions}>
          <Button variant="secondary" disabled={editor.busy} onClick={() => void editor.reload()}>重新读取配置</Button>
          <Button type="submit" disabled={!editor.canSync} loading={editor.phase === 'syncing'}>
            {editor.phase !== 'syncing' && <RefreshCw size={16} aria-hidden="true" />}
            {editor.phase === 'syncing' ? '同步中' : '同步模型目录'}
          </Button>
        </div>
      </form>
      {editor.phase === 'loading' && <p role="status">正在读取目录配置…</p>}
      {editor.notice && <p role="status" className={styles.notice}>{editor.notice}</p>}
      {editor.error && <p role="alert" className={styles.error}>{editor.error}</p>}
      {config && <p className={styles.muted}>最近同步：{config.lastSyncedAt
        ? <time dateTime={config.lastSyncedAt}>{config.lastSyncedAt}</time> : '尚未同步'}</p>}
      {config && config.warnings.length > 0 && <aside aria-label="上游告警" className={styles.warning}>
        <h4>上游告警</h4>
        <ul>{config.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
      </aside>}
    </section>
    <section className={styles.panel} aria-label="目录候选与导入">
      <p className={styles.notice}>未绑定的分组先保存为未启用、无调用 Key 的本地配置，再在「调用绑定」中集中选择已有账号凭据。已有有效绑定的分组后续导入复用绑定并启用，无需逐模型填写 Key。重复导入不会覆盖已有供应商配置；调用能力仍需逐模型确认。</p>
      {config && config.catalog.length > 0 && (!config.catalogCurrent || editor.conflict) && <p className={styles.warning}>目录已失效，仅供参考，请重新同步后再导入。配置冲突时需先重新读取配置。</p>}
      {config && config.catalog.length > 0 ? <CatalogEditor key={editor.catalogEpoch} config={config}
        busy={editor.busy} importing={editor.phase === 'importing'} canImport={editor.canImport}
        onImport={editor.importDraft} />
        : <p className={styles.muted}>{editor.phase === 'loading' ? '正在读取已有目录…'
          : config && !config.lastSyncedAt ? '尚未同步目录。请填写 Base URL 和管理 Key 后同步目录候选。'
          : '暂无目录候选。请配置连接并同步；空目录不表示账号模型调用能力。'}</p>}
    </section>
    <InvocationBindingEditor disabled={editor.phase !== null || !config || editor.targetChanged || Boolean(editor.apiKey) || editor.conflict}
      onOpenChange={setBindingOpen} onBound={async (result, groupId, isCurrent) => {
        if (!isCurrent()) return;
        // Bridge to the existing parent refresh path without touching its other provider drafts.
        // One representative per affected category avoids repeatedly fetching the same list.
        const refreshed = new Set<TargetGroup>();
        const affected = result.view.groups.find(group => group.groupId === groupId)?.providers ?? [];
        const refreshes = affected.filter(provider => result.updatedProviders.includes(provider.provider)).map(async provider => {
          const group = (Object.keys(protocols) as TargetGroup[]).find(group => protocols[group].some(protocol => protocol.value === provider.apiProtocol));
          if (!group || refreshed.has(group) || !isCurrent()) return;
          refreshed.add(group);
          await onImported?.({ success: true, group, provider: provider.provider, model: provider.models[0] ?? '',
            requiresApiKey: !provider.apiKeyConfigured, isActive: provider.active, alreadyImported: true }, isCurrent);
        });
        await Promise.all(refreshes);
        if (isCurrent()) await onBound?.(result, groupId, isCurrent);
      }} />
  </StudioUiScope>;
}

function CatalogEditor({ config, busy, importing, canImport, onImport }: {
  config: Sub2ApiSyncConfig;
  busy: boolean;
  importing: boolean;
  canImport: boolean;
  onImport: (payload: ImportSub2ApiModelPayload) => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [group, setGroup] = useState<TargetGroup>('language');
  const [apiProtocol, setApiProtocol] = useState<Protocol>('openai-messages');
  const [capabilities, setCapabilities] = useState(emptyCapabilities);
  const selected = config.catalog.find(item => item.id === selectedId);
  const query = search.trim().toLowerCase();
  const filtered = config.catalog.filter(item => !query || item.model.toLowerCase().includes(query)
    || item.groupName.toLowerCase().includes(query) || String(item.groupId).includes(query));

  function changeGroup(next: TargetGroup) {
    if (busy || !canImport) return;
    setGroup(next);
    setApiProtocol(protocols[next][0].value);
    setCapabilities(emptyCapabilities());
  }
  function selectCandidate(item: Sub2ApiCatalogItem) {
    if (!canImport || busy) return;
    setSelectedId(item.id);
    changeGroup(item.suggestedGroup === 'text' || item.suggestedGroup === 'multimodal' ? 'language' : item.suggestedGroup);
  }
  function importSelected() {
    if (!selected || !canImport || busy) return;
    void onImport({ bindingId: selected.id, revision: config.revision, group, apiProtocol, ...capabilities });
  }

  return <div className={styles.catalog}>
    <div className={styles.stack}>
      <div className={styles.header}><h3>模型候选</h3><span>{filtered.length}/{config.catalog.length}</span></div>
      <Input label="搜索模型或分组" type="search" value={search} onChange={event => setSearch(event.target.value)} disabled={busy}
        placeholder="搜索模型、分组名称或分组 ID" />
      <div className={styles.candidates}>
        {filtered.map(item => <Button key={item.id} variant="secondary" className={styles.candidate}
          aria-pressed={selectedId === item.id} disabled={!canImport || busy} onClick={() => selectCandidate(item)}>
          <span className={styles.model}>{item.model}</span>
          <span className={styles.muted}>{item.groupName} · 分组 #{item.groupId} · 建议板块：{groupLabels[item.suggestedGroup]}</span>
          <span className={styles.muted}>目录候选 / 调用能力未验证</span>
        </Button>)}
        {filtered.length === 0 && <p className={styles.muted}>没有匹配的目录候选。</p>}
      </div>
    </div>
    <div className={styles.stack}>
      <h3>导入设置</h3>
      {!selected ? <p className={styles.muted}>请选择一个模型候选。相同模型可能来自不同管理分组；分类只用于建议板块，不代表能力确认。</p> : <>
        <div className={styles.selection}><code>{selected.model}</code><p className={styles.muted}>{selected.groupName} · 分组 #{selected.groupId}</p></div>
        <Select label="目标板块" value={group} options={groupOptions} disabled={busy || !canImport}
          onValueChange={value => changeGroup(value as TargetGroup)} />
        <Select label="调用协议" value={apiProtocol} options={protocols[group]} disabled={busy || !canImport}
          onValueChange={value => {
            if (busy || !canImport || value === apiProtocol) return;
            setApiProtocol(value as Protocol);
            setCapabilities(emptyCapabilities());
          }} description="协议是人工配置声明，请按上游说明确认，不会执行模型调用。" />
        <fieldset disabled={busy || !canImport} className={styles.capabilities}>
          <legend>能力声明（需人工确认）</legend>
          {group === 'language' ? <p className={styles.muted}>语言基础文本默认开启；看图默认关闭。请在供应商编辑区逐模型确认看图能力，不能仅凭名称或分类开启。</p>
            : group === 'image' ? <>
              <label><input type="checkbox" checked={capabilities.textToImage} onChange={event => setCapabilities(value => ({ ...value, textToImage: event.target.checked }))} />文生图（待确认）</label>
              <label><input type="checkbox" checked={capabilities.imageToImage} onChange={event => setCapabilities(value => ({ ...value, imageToImage: event.target.checked, strength: event.target.checked && value.strength }))} />图生图（参考图，待确认）</label>
              <label><input type="checkbox" checked={capabilities.strength} disabled={!capabilities.imageToImage} onChange={event => setCapabilities(value => ({ ...value, strength: event.target.checked }))} />强度参数（待确认）</label>
            </> : <>
              <label><input type="checkbox" checked={capabilities.textToVideo} onChange={event => setCapabilities(value => ({ ...value, textToVideo: event.target.checked }))} />文生视频（待确认）</label>
              <label><input type="checkbox" checked={capabilities.imageToVideo} onChange={event => setCapabilities(value => ({ ...value, imageToVideo: event.target.checked, keyframes: event.target.checked && value.keyframes }))} />图生视频（参考图，待确认）</label>
              <label><input type="checkbox" checked={capabilities.keyframes} disabled={!capabilities.imageToVideo} onChange={event => setCapabilities(value => ({ ...value, keyframes: event.target.checked }))} />关键帧（待确认）</label>
            </>}
        </fieldset>
        <Button disabled={!canImport || busy} loading={importing} onClick={importSelected}>
          {importing ? '保存中' : '导入模型配置'}
        </Button>
      </>}
    </div>
  </div>;
}
