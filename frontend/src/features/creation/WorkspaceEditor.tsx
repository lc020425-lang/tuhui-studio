import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Dialog, Input, Textarea } from '../../components/studio-ui';
import { responseStatus } from '../assets/validation';
import { getWorkspace, requestPlan, saveWorkspace, selectDirection } from './api';
import { DirectionDetails, Directions } from './Directions';
import { EditDirectionDialog } from './EditDirectionDialog';
import { HistoryDialog } from './HistoryDialog';
import { AssetPicker } from './AssetPicker';
import { RuleDocument, SkillPicker } from './SkillPicker';
import { MaterialPreviewDialog } from './MaterialPreviewDialog';
import type { AssetVersionDTO } from '../assets/types';
import type { SkillSnapshot } from './types';
import { useCreationScope, type CreationScope } from './scope';
import type { CommercePlatform, DirectionContent, PlanningCatalog, PlanningDirection, PlanningRunView, SchemeSummary, WorkspaceDraft, WorkspaceView } from './types';
import { Choice, creationError, dependencyLabel, Notice } from './ui';
import { SamplesPanel } from '../samples/SamplesPanel';
import styles from './creation.module.css';

const stages = [['requirements', '需求与资料'], ['directions', '文字方向'], ['samples', '图片试样'], ['configuration', '整套配置准备'], ['results', '整套结果']] as const;
const draftOf = (view: WorkspaceView): WorkspaceDraft => ({ name: view.scheme.name, visibility: view.scheme.visibility, platformId: view.scheme.platformId, inputs: { requirements: view.inputs.requirements, productFacts: view.inputs.productFacts, modelSelection: view.inputs.modelSelection, references: view.inputs.references.map(ref => ({ assetVersionId: ref.assetVersionId, role: ref.role, description: ref.description })), skill: view.inputs.skill ? { skillId: view.inputs.skill.skillId, versionId: view.inputs.skill.versionId } : null } });
interface Props { identity: string; schemeId: string; projectId: string; platforms: CommercePlatform[]; catalog: PlanningCatalog | null; catalogError: string; onScope: (scope: CreationScope) => void; onDirty: (dirty: boolean) => void; confirmDiscard: (action: () => void) => void; onScheme: (scheme: SchemeSummary) => void; refreshCatalog: () => void }
export function WorkspaceEditor({ identity, schemeId, projectId, platforms, catalog, catalogError, onScope, onDirty, confirmDiscard, onScheme, refreshCatalog }: Props) {
  const scope = useCreationScope(identity);
  const [view, setView] = useState<WorkspaceView | null>(null); const [draft, setDraft] = useState<WorkspaceDraft | null>(null);
  const [dirty, setDirty] = useState(false); const dirtyRef = useRef(false);
  // A read may start while clean and finish after an edit. Never apply it across this monotonic boundary.
  const draftEpoch = useRef(0); const editingOpen = useRef(false);
  const [busy, setBusy] = useState(''); const mutation = useRef(false);
  const [reading, setReading] = useState(false); const readRequest = useRef<ReturnType<CreationScope['begin']> | null>(null);
  const [error, setError] = useState(''); const [message, setMessage] = useState(''); const [needsRefresh, setNeedsRefresh] = useState(false);
  const [adoptLegacy, setAdoptLegacy] = useState(false);
  const [attempt, setAttempt] = useState<{ key: string; checked: boolean } | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [editing, setEditing] = useState<{ run: PlanningRunView; direction: PlanningDirection } | null>(null); const editDirty = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false); const [focusedRun, setFocusedRun] = useState<PlanningRunView | null>(null);
  const [picker, setPicker] = useState<'asset' | 'skill' | null>(null);
  const [versions, setVersions] = useState<Record<string, AssetVersionDTO>>({});
  const [previewId, setPreviewId] = useState<string | null>(null); const [rulesOpen, setRulesOpen] = useState(false);
  const [chosenSkill, setChosenSkill] = useState<SkillSnapshot | null>(null);
  // Callbacks use refs to avoid rerunning reads when the parent renders its selectors.
  const callbacks = useRef({ onScope, onDirty, onScheme }); callbacks.current = { onScope, onDirty, onScheme };
  const accept = useCallback((data: WorkspaceView) => {
    if (data.scheme.id !== schemeId || data.scheme.projectId !== projectId) throw new Error('workspace-mismatch');
    draftEpoch.current++;
    setPreviewId(null); setRulesOpen(false); setChosenSkill(null); setVersions({}); setFocusedRun(null); setView(data); setDraft(draftOf(data)); setDirty(false); dirtyRef.current = false; callbacks.current.onDirty(editDirty.current); callbacks.current.onScheme({ ...data.scheme, managed: data.managed, stage: data.stage }); setAdoptLegacy(false); setNeedsRefresh(false);
  }, [schemeId, projectId]);
  const read = useCallback(async (check = false): Promise<'applied' | 'deferred' | 'failed'> => {
    // Only explicit, confirmed refreshes may replace an existing input draft.
    // Recheck refs here: a previously queued poll/online callback can outlive its scheduling render.
    if (!scope.isCurrent() || (!check && (dirtyRef.current || editDirty.current || editingOpen.current))) return 'deferred';
    const startedAtEpoch = draftEpoch.current;
    readRequest.current?.abort(); const request = scope.begin(); readRequest.current = request;
    if (!request.current()) return 'deferred';
    setReading(true);
    try {
      const data = await getWorkspace(schemeId, request.signal);
      if (!request.current()) return 'deferred';
      // Do not advance even the base revision when preserving a draft: the next save must still
      // use its original revision and let the backend detect concurrent writes.
      if (startedAtEpoch !== draftEpoch.current || (!check && (dirtyRef.current || editDirty.current || editingOpen.current))) return 'deferred';
      accept(data); setError('');
      if (check) setAttempt(a => a ? { ...a, checked: true } : null);
      return 'applied';
    }
    catch (e) {
      if (request.current()) {
        setError(creationError(e));
        if ([401, 403, 404].includes(responseStatus(e) || 0)) {
          scope.invalidatePending(); mutation.current = false; setBusy(''); setReading(false);
          setPreviewId(null); setRulesOpen(false); setView(null); setDraft(null); setVersions({}); setChosenSkill(null); setFocusedRun(null); setEditing(null); setPicker(null); setHistoryOpen(false); setNeedsRefresh(true);
          draftEpoch.current++; editingOpen.current = false; dirtyRef.current = false; editDirty.current = false; callbacks.current.onDirty(false);
        }
      }
      return 'failed';
    }
    finally { request.finish(); if (readRequest.current === request) { readRequest.current = null; if (request.current()) setReading(false); } }
  }, [scope, schemeId, accept]);
  useEffect(() => { callbacks.current.onScope(scope); void read(); return () => { readRequest.current?.abort(); }; }, [scope, read]);
  useEffect(() => { const beforeUnload = (event: BeforeUnloadEvent) => { if (scope.isCurrent() && (dirtyRef.current || editDirty.current)) { event.preventDefault(); event.returnValue = ''; } }; window.addEventListener('beforeunload', beforeUnload); return () => window.removeEventListener('beforeunload', beforeUnload); }, [scope]);
  useEffect(() => { const online = () => { if (!dirtyRef.current && !editDirty.current && !editingOpen.current && (!mutation.current || busy === 'plan')) void read(); }; window.addEventListener('online', online); return () => window.removeEventListener('online', online); }, [read, busy]);
  const running = !!view?.runs.some(run => run.status === 'running');
  useEffect(() => { if ((!running && busy !== 'plan') || (busy && busy !== 'plan') || reading || dirty || editing || editDirty.current || needsRefresh) return; const timer = window.setTimeout(() => { void read(); }, 2500); return () => window.clearTimeout(timer); }, [running, busy, reading, dirty, editing, needsRefresh, read]);
  const update = (next: WorkspaceDraft) => { if (!scope.isCurrent() || mutation.current) return; draftEpoch.current++; setDraft(next); const changed = !view || JSON.stringify(next) !== JSON.stringify(draftOf(view)) || adoptLegacy; setDirty(changed); dirtyRef.current = changed; callbacks.current.onDirty(changed || editDirty.current); setMessage(''); };
  const handleError = (e: unknown) => {
    setError(creationError(e, true));
    if ([401, 403, 404].includes(responseStatus(e) || 0)) {
      scope.invalidatePending(); mutation.current = false; setBusy(''); setReading(false);
      setPreviewId(null); setRulesOpen(false); setView(null); setDraft(null); setVersions({}); setChosenSkill(null); setFocusedRun(null); setEditing(null); setPicker(null); setHistoryOpen(false); setNeedsRefresh(true);
      draftEpoch.current++; editingOpen.current = false; dirtyRef.current = false; editDirty.current = false; callbacks.current.onDirty(false);
      return;
    } if (e instanceof Error && e.message === 'creation-body-too-large') return; if (!responseStatus(e) || responseStatus(e)! >= 500 || [403, 404, 409].includes(responseStatus(e)!)) setNeedsRefresh(true); };
  const save = async () => {
    if (!draft || !view || mutation.current || needsRefresh || !scope.isCurrent() || (view.legacyDraftPresent && !view.managed && !adoptLegacy)) return;
    mutation.current = true; setBusy('save'); setError(''); setMessage(''); const request = scope.begin();
    try { const data = await saveWorkspace(schemeId, { revision: view.revision, ...draft, ...(view.legacyDraftPresent && !view.managed ? { adoptLegacy: true } : {}) }, request.signal); if (request.current()) { readRequest.current?.abort(); accept(data); setMessage('资料已保存，当前输入版本以服务器记录为准。'); } }
    catch (e) { if (request.current()) handleError(e); }
    finally { request.finish(); if (request.current()) { mutation.current = false; setBusy(''); } }
  };
  const configured = !!catalog?.configured && !!catalog.models.some(model => model.selection === draft?.inputs.modelSelection);
  const planReady = !!view && view.inputRevision > 0 && !dirty && !view.dependencyWarnings.length && !view.references.some(ref => ref.available === false) && view.skill?.available !== false && !needsRefresh && !busy && !running && !reading && configured && !!draft?.inputs.requirements.trim() && !!draft.inputs.references.some(ref => ref.role === 'product-subject');
  const plan = async () => {
    if (!planReady || mutation.current || !view || !scope.isCurrent()) return;
    let key: string;
    try { key = crypto.randomUUID(); } catch { setError('当前浏览器无法生成安全的请求标识，请在安全连接或本机环境重试。未发送策划请求。'); return; }
    mutation.current = true; setBusy('plan'); setError(''); setMessage('');
    const request = scope.begin();
    setAttempt(null);
    try { await requestPlan(schemeId, view.revision, key, request.signal); if (request.current()) { if (await read() === 'failed') setAttempt({ key, checked: false }); } }
    catch (e) { if (request.current()) { const status = responseStatus(e); if (!status || status >= 500) { setAttempt({ key, checked: false }); } else { handleError(e); } } }
    finally { request.finish(); if (request.current()) { mutation.current = false; setBusy(''); } }
  };
  const select = async (run: PlanningRunView, direction: PlanningDirection, edited?: DirectionContent) => {
    if (!view || dirty || busy || mutation.current || needsRefresh || !scope.isCurrent() || run.stale || run.inputRevision !== view.inputRevision || run.status !== 'succeeded' || run.output?.conflicts.length || view.dependencyWarnings.length) return false;
    mutation.current = true; setBusy('select'); setError(''); const request = scope.begin();
    try { const data = await selectDirection(schemeId, view.revision, run.id, direction.id, edited, request.signal); if (request.current()) { readRequest.current?.abort(); accept(data); return true; } return false; }
    catch (e) { if (request.current()) handleError(e); return false; }
    finally { request.finish(); if (request.current()) { mutation.current = false; setBusy(''); } }
  };
  if (!view || !draft) return <section className={styles.panel}>{error ? <Notice error>{error}<Button onClick={() => void read()}>刷新工作区</Button></Notice> : <p role="status">正在读取正式工作区…</p>}</section>;
  const locked = !!busy || reading || running;
  const platform = platforms.find(item => item.id === draft.platformId);
  const selectedSkill = !draft.inputs.skill ? null
    : chosenSkill?.skillId === draft.inputs.skill.skillId && chosenSkill.versionId === draft.inputs.skill.versionId ? chosenSkill
      : view.skill?.available && view.skill.skillId === draft.inputs.skill.skillId && view.skill.versionId === draft.inputs.skill.versionId ? view.skill : null;
  const previewReference = draft.inputs.references.find(reference => reference.assetVersionId === previewId);
  const previewSnapshot = view.references.find(reference => reference.assetVersionId === previewId);
  const previewAssetId = previewSnapshot?.assetId || (previewId ? versions[previewId]?.assetId : undefined);
  return <>
    <ol className={styles.stages} aria-label="服务端创作阶段">{stages.map(([stage, label], index) => <li key={stage} aria-current={view.stage === stage ? 'step' : undefined}><span>{index + 1}. {label}</span><small>{index > 2 ? '尚未接入' : view.stage === stage ? '当前阶段' : '只读摘要'}</small></li>)}</ol>
    <section className={`${styles.panel} ${styles.stack}`}>
      <div className={styles.header}><div><h2>需求与正式资料</h2><p className={styles.muted}>工作区修订 {view.revision} · 输入版本 {view.inputRevision} · {dirty ? '有未保存修改' : '与服务器一致'}</p></div><Button variant="secondary" disabled={reading || busy === 'save' || busy === 'select'} onClick={() => confirmDiscard(() => void read(true))}>刷新工作区</Button></div>
      {error && <Notice error>{error}</Notice>}{message && <Notice>{message}</Notice>}
      {view.dependencyWarnings.map((warning, i) => <Notice error key={i}>{dependencyLabel(warning)}</Notice>)}
      {view.legacyDraftPresent && !view.managed && <Notice><p>此方案包含旧实验草稿。原数据会保留，但不会导入临时图片、规则、试样或阶段。</p><label className={styles.check}><input type="checkbox" checked={adoptLegacy} disabled={locked} onChange={e => { draftEpoch.current++; setAdoptLegacy(e.target.checked); const changed = e.target.checked || JSON.stringify(draft) !== JSON.stringify(draftOf(view)); setDirty(changed); dirtyRef.current = changed; callbacks.current.onDirty(changed || editDirty.current); }} />我明确承接旧方案，开始保存正式资料（不导入原草稿）</label></Notice>}
      <div className={styles.grid}><Input label="方案名称" maxLength={200} value={draft.name} disabled={locked} onChange={e => update({ ...draft, name: e.target.value })} />
        <Choice label="方案可见范围" value={draft.visibility} disabled={locked} onChange={e => update({ ...draft, visibility: e.target.value as WorkspaceDraft['visibility'] })}><option value="inherit">继承项目</option><option value="private">仅自己与管理员</option><option value="internal">团队内部</option></Choice>
        <Choice label="目标平台" value={draft.platformId} disabled={locked} onChange={e => update({ ...draft, platformId: e.target.value })}>{!platform && <option value={draft.platformId}>当前平台未在可选列表</option>}{platforms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Choice>
        <Choice label="规划模型" value={configured ? draft.inputs.modelSelection : ''} disabled={locked} onChange={e => update({ ...draft, inputs: { ...draft.inputs, modelSelection: e.target.value } })}><option value="">暂不选择模型</option>{catalog?.configured && catalog.models.map(model => <option value={model.selection} key={model.selection}>{model.label}</option>)}</Choice>
      </div>
      {platform && <details><summary>查看平台规范（版本 {platform.rulesVersion}）</summary><pre className={styles.pre}>{JSON.stringify(platform.rules, null, 2)}</pre></details>}
      {!configured && <Notice>{draft.inputs.modelSelection ? <>已保存的模型不可用：{draft.inputs.modelSelection}。不会自动替换，请明确选择已配置模型或清除。<Button variant="secondary" disabled={locked} onClick={() => update({ ...draft, inputs: { ...draft.inputs, modelSelection: '' } })}>清除模型选择</Button></> : '尚未选择可用规划模型，仍可保存资料、引用素材与个人规则。'}</Notice>}
      {catalogError && <Notice error>{catalogError}</Notice>}<div><Button variant="ghost" disabled={locked} onClick={refreshCatalog}>刷新模型目录</Button></div>
      <Textarea label="创作需求" maxLength={10000} value={draft.inputs.requirements} disabled={locked} rows={5} onChange={e => update({ ...draft, inputs: { ...draft.inputs, requirements: e.target.value } })} description="说明要做什么、用途和不能违反的要求。只有已保存的内容会进入策划快照。" />
      <Textarea label="产品事实" maxLength={5000} value={draft.inputs.productFacts} disabled={locked} rows={4} onChange={e => update({ ...draft, inputs: { ...draft.inputs, productFacts: e.target.value } })} description="如真实颜色、材质、结构、商标；与场景参考分开，不从试样推断事实。" />
      <div className={styles.stack}><h3>正式素材引用</h3><div><Button variant="secondary" disabled={locked || draft.inputs.references.length >= 8} onClick={() => setPicker('asset')}>选择正式素材</Button></div><p className={styles.muted}>产品主体是事实基准；产品细节用于局部补充；场景参考仅描述氛围、背景与构图，不能替代主体。</p>
        {draft.inputs.references.map((ref, index) => <article className={styles.card} key={`${ref.assetVersionId}/${index}`}><strong>{view.references.find(item => item.assetVersionId === ref.assetVersionId)?.available === false ? '不可用素材' : versions[ref.assetVersionId]?.name || view.references.find(item => item.assetVersionId === ref.assetVersionId)?.name || '已选素材版本'}</strong><p className={styles.code}>版本 ID：{ref.assetVersionId}</p><Button variant="secondary" disabled={view.references.find(item => item.assetVersionId === ref.assetVersionId)?.available === false || (!view.references.some(item => item.assetVersionId === ref.assetVersionId && item.assetId) && !versions[ref.assetVersionId]?.assetId)} onClick={() => setPreviewId(ref.assetVersionId)}>预览素材 {index + 1}</Button>
          <Choice label={`素材 ${index + 1} 的用途角色`} value={ref.role} disabled={locked} onChange={e => update({ ...draft, inputs: { ...draft.inputs, references: draft.inputs.references.map((item, i) => i === index ? { ...item, role: e.target.value as typeof ref.role } : item) } })}><option value="product-subject">产品主体（事实基准）</option><option value="product-detail">产品细节（局部补充）</option><option value="scene-reference">场景参考（不是产品事实）</option></Choice>
          <Textarea label={`素材 ${index + 1} 的本次用途说明`} maxLength={1000} value={ref.description} disabled={locked} onChange={e => update({ ...draft, inputs: { ...draft.inputs, references: draft.inputs.references.map((item, i) => i === index ? { ...item, description: e.target.value } : item) } })} />
          <Button variant="ghost" disabled={locked} onClick={() => update({ ...draft, inputs: { ...draft.inputs, references: draft.inputs.references.filter((_, i) => i !== index) } })}>移除素材 {index + 1}</Button>
        </article>)}
      </div>
      <section className={styles.stack}><h3>个人规则（Skill）</h3><div className={styles.row}><Button variant="secondary" disabled={locked} onClick={() => setPicker('skill')}>选择个人规则</Button>{draft.inputs.skill && <Button variant="ghost" disabled={locked} onClick={() => { setRulesOpen(false); setChosenSkill(null); update({ ...draft, inputs: { ...draft.inputs, skill: null } }); }}>移除个人规则</Button>}</div>
        {draft.inputs.skill && <><p className={styles.code}>规则 ID：{draft.inputs.skill.skillId} · 版本 ID：{draft.inputs.skill.versionId}</p>
          {selectedSkill ? <><strong>{selectedSkill.name} · 版本 {selectedSkill.number}</strong><div><Button variant="secondary" onClick={() => setRulesOpen(true)}>查看本次规则</Button></div></>
            : <Notice error>该个人规则当前不可读取，不能展示私有快照。请移除引用或重新选择可读版本。</Notice>}
        </>}
        {!draft.inputs.skill && <p className={styles.muted}>未选择个人规则。不会自动应用偏好或其他账号的规则。</p>}
      </section>
      <div className={styles.row}><Button loading={busy === 'save'} disabled={locked || needsRefresh || !draft.name.trim() || !draft.platformId || (view.legacyDraftPresent && !view.managed && !adoptLegacy)} onClick={() => void save()}>保存资料</Button>
        {!attempt && <Button disabled={!planReady} loading={busy === 'plan'} onClick={() => void plan()}>请求文字策划</Button>}</div>
      <ul className={styles.checklist} aria-label="策划前置条件"><li>{view.inputRevision > 0 && !dirty ? '已保存：本次输入已有服务端版本' : '待完成：保存本次输入'}</li><li>{draft.inputs.requirements.trim() ? '已有创作需求' : '待完成：填写创作需求'}</li><li>产品主体 {draft.inputs.references.filter(ref => ref.role === 'product-subject').length} 份 · 正式引用 {draft.inputs.references.length} / 8 份</li><li>{configured ? '已明确选择可用规划模型' : '待完成：明确选择已配置的规划模型'}</li></ul><p className={styles.muted}>策划条件：已保存、非空需求、至少一份产品主体素材、明确选择已配置的读图规划模型。输入有修改时请先保存。</p>
      {attempt && <Notice><p>策划结果尚不确定时请先核对服务器记录；不会静默重发原请求。</p><p>本次请求标识：</p><code className={styles.code}>{attempt.key}</code><div className={styles.row}><Button variant="secondary" disabled={reading || !!busy} onClick={() => confirmDiscard(() => void read(true))}>刷新核对结果</Button><Button disabled={!attempt.checked || !planReady} onClick={() => setConfirmNew(true)}>发起新的文字策划</Button></div></Notice>}
      {busy === 'plan' && <Notice>文字策划请求已提交，正在等待服务器；等待最长约 90 秒。关闭页面不代表服务端停止。</Notice>}
    </section>
    <div><Button variant="secondary" onClick={() => setHistoryOpen(true)}>策划历史与快照</Button>{view.runsHasMore && <span className={styles.muted}> 还有更早的策划记录</span>}</div>
    <Directions key={focusedRun?.id || 'recent'} workspace={focusedRun ? { ...view, runs: [focusedRun, ...view.runs.filter(run => run.id !== focusedRun.id)] } : view} blocked={dirty || !!busy || needsRefresh || reading} onSelect={(run, direction) => void select(run, direction)} onEdit={(run, direction) => { if (!scope.isCurrent() || editingOpen.current) return; draftEpoch.current++; editingOpen.current = true; setEditing({ run, direction }); }} />
    {view.selectedDirection && <section className={`${styles.panel} ${styles.stack}`}><h2>已采用方向</h2><article className={styles.card}><h3>{view.selectedDirection.content.title}</h3><DirectionDetails content={view.selectedDirection.content} /></article></section>}
    {view.managed && <SamplesPanel schemeId={schemeId} identity={identity} revision={view.revision} inputRevision={view.inputRevision}
      parentBlocked={{ dirty: dirty || editDirty.current || !!editing, busy: !!busy || running, needsRefresh, read: reading }}
      onWorkspaceChanged={async () => {
        if (!scope.isCurrent()) return;
        // read(true) is also used for confirmed discards. A child success is NOT discard consent.
        // Recheck live refs before calling it, then read's draftEpoch protects edits during the GET.
        if (dirtyRef.current || editDirty.current || editingOpen.current || mutation.current || readRequest.current) {
          setNeedsRefresh(true); setMessage('试样已采用，已保留未保存输入或正在处理的工作区；请核对后明确刷新，不会自动覆盖。'); return;
        }
        const outcome = await read(true);
        if (outcome !== 'applied' && scope.isCurrent()) {
          setNeedsRefresh(true); setMessage(outcome === 'deferred' ? '试样已采用，已保留未保存输入；请核对后明确刷新。' : '试样已采用，但工作区刷新失败；已保留现有输入，请手动刷新核对。');
        }
      }} />}
    {picker === 'asset' && <AssetPicker identity={identity} projectId={projectId} selectedIds={draft.inputs.references.map(ref => ref.assetVersionId)} onClose={() => setPicker(null)} onChoose={(reference, version) => { if (draft.inputs.references.length >= 8 || draft.inputs.references.some(ref => ref.assetVersionId === reference.assetVersionId)) return; setVersions(values => ({ ...values, [version.id]: version })); update({ ...draft, inputs: { ...draft.inputs, references: [...draft.inputs.references, reference] } }); setPicker(null); }} />}
    {picker === 'skill' && <SkillPicker identity={identity} onClose={() => setPicker(null)} onChoose={(skill, version) => { setRulesOpen(false); setChosenSkill(version); update({ ...draft, inputs: { ...draft.inputs, skill } }); setPicker(null); }} />}
    {historyOpen && <HistoryDialog identity={identity} schemeId={schemeId} onClose={() => setHistoryOpen(false)} onView={setFocusedRun} />}
    {previewReference && previewAssetId && <MaterialPreviewDialog key={`${previewAssetId}/${previewReference.assetVersionId}`} identity={identity} assetId={previewAssetId} reference={previewReference} available={previewSnapshot?.available !== false} onClose={() => setPreviewId(null)} />}
    {rulesOpen && selectedSkill && <Dialog open onOpenChange={setRulesOpen} title="本次个人规则" description="这是当前已选择的确切版本，内容只读，不会自动切换到最新版本。" size="lg" footer={<Button variant="secondary" onClick={() => setRulesOpen(false)}>关闭规则查看</Button>}><div className={styles.stack}><h3>{selectedSkill.name} · 版本 {selectedSkill.number}</h3><code className={styles.code}>{selectedSkill.versionId}</code><RuleDocument document={selectedSkill.document} /></div></Dialog>}
    {editing && <EditDirectionDialog direction={editing.direction} onClose={() => { draftEpoch.current++; editingOpen.current = false; setEditing(null); }} onDirty={value => { draftEpoch.current++; editDirty.current = value; callbacks.current.onDirty(dirtyRef.current || value); }} onAdopt={content => select(editing.run, editing.direction, content)} />}
    <Dialog open={confirmNew} onOpenChange={setConfirmNew} title="确认新的策划请求" description="旧请求即使断开也可能已执行。新请求会使用新的幂等标识，可能产生新的模型费用。" footer={<><Button variant="secondary" onClick={() => setConfirmNew(false)}>暂不请求</Button><Button disabled={!planReady} onClick={() => { setConfirmNew(false); void plan(); }}>确认新请求</Button></>}><p>请先核对上方服务器记录，再决定是否需要另一次文字策划。</p></Dialog>
  </>;
}
