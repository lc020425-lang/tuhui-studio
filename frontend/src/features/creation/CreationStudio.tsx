import {CreationDirtyContext,useCreationDirtyRegistry} from './dirtyRegistry';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Button, StudioUiScope } from '../../components/studio-ui';
import { useUserStore } from '../../store';
import { getCatalog, listPlatforms, listProjects, listSchemes } from './api';
import { sessionIdentity, useCreationScope, useSessionEpoch, type CreationScope } from './scope';
import type { CommercePlatform, PlanningCatalog, ProductProject, SchemeSummary } from './types';
import { Choice, creationError, Notice, useDiscardGuard } from './ui';
import { WorkspaceEditor } from './WorkspaceEditor';
import { NewContextDialog } from './NewContextDialog';
import { useCreationRouteBlocker } from './routeBlocker';
import styles from './creation.module.css';

export function CreationStudio() {
  const userId = useUserStore(s => s.userId); const token = useUserStore(s => s.token);
  useUserStore(s => s.roles); const permissions = useUserStore(s => s.permissions);
  const epoch = useSessionEpoch(); const identity = sessionIdentity();
  if (!userId || !token) return <StudioUiScope className={styles.root}><h1>请先登录</h1><p>正式创作需要有效成员会话。</p></StudioUiScope>;
  if (permissions?.canUseWorkspace === false) return <StudioUiScope className={styles.root}><h1>暂无创作权限</h1><p>请联系管理员确认工作区权限。</p></StudioUiScope>;
  return <SessionStudio key={`${identity}/${epoch}`} identity={identity} />;
}

function linkSelection(params: URLSearchParams) {
  const valid = (value: string | null) => value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : '';
  const projectId = valid(params.has('projectId') ? params.get('projectId') : params.get('project'));
  return { projectId, schemeId: projectId ? valid(params.get('schemeId')) : '', epoch: 0, projectEpoch: 0 };
}
function SessionStudio({ identity }: { identity: string }) {
  // Only target IDs go in the URL; no drafts, rules, credentials, stage, or request payloads are persisted locally.
  const [searchParams, setSearchParams] = useSearchParams(); const location = useLocation();
  const scope = useCreationScope(identity); const guard = useDiscardGuard();
  const {dirty,dirtyValue,reportDirty,clear:clearDirty,registry}=useCreationDirtyRegistry();
  const workspaceScope = useRef<CreationScope | null>(null);
  const forceReload = useRef(false);
  const routeBlocker = useCreationRouteBlocker({ scope, workspaceScope, dirty, dirtyValue, onDiscard: () => { workspaceScope.current?.invalidate(); clearDirty(); forceReload.current = true; } });
  useEffect(() => { if (!dirtyValue || routeBlocker.active) guard.cancel(); }, [dirtyValue, routeBlocker.active, guard.cancel]);
  const [projects, setProjects] = useState<ProductProject[]>([]); const [projectPage, setProjectPage] = useState(1); const [hasMore, setHasMore] = useState(false);
  const [platforms, setPlatforms] = useState<CommercePlatform[]>([]); const [catalog, setCatalog] = useState<PlanningCatalog | null>(null);
  const [selection, setSelection] = useState(() => linkSelection(searchParams));
  const selectionRef = useRef(selection); const schemeRequest = useRef<ReturnType<CreationScope['begin']> | null>(null);
  const [schemes, setSchemes] = useState<SchemeSummary[]>([]);
  const [catalogReload, setCatalogReload] = useState(0);
  const [newContext, setNewContext] = useState<'project' | 'scheme' | null>(null);
  const [pinnedProject, setPinnedProject] = useState<ProductProject | null>(null);
  const [error, setError] = useState(''); const [catalogError, setCatalogError] = useState(''); const [reload, setReload] = useState(0);
  useEffect(() => { const request = scope.begin(); void listProjects(projectPage, request.signal).then(data => { if (request.current()) { setProjects(data.items); setHasMore(data.hasMore); } }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(request.finish); return request.abort; }, [projectPage, reload, scope]);
  useEffect(() => { const request = scope.begin(); void listPlatforms(request.signal).then(data => { if (request.current()) setPlatforms(data); }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(request.finish); return request.abort; }, [reload, scope]);
  useEffect(() => { const request = scope.begin(); setCatalog(null); setCatalogError(''); void getCatalog(request.signal).then(data => { if (request.current()) setCatalog(data); }).catch(e => { if (request.current()) setCatalogError(creationError(e)); }).finally(request.finish); return request.abort; }, [catalogReload, reload, scope]);
  useEffect(() => {
    setSchemes([]); if (!selection.projectId) return;
    const request = scope.begin(); schemeRequest.current = request; void listSchemes(selection.projectId, request.signal).then(data => { if (request.current()) setSchemes(data); }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(request.finish);
    return request.abort;
  }, [selection.projectId, selection.projectEpoch, reload, scope]);
  const applySelection = useCallback((projectId: string, schemeId: string) => {
    workspaceScope.current?.invalidate(); workspaceScope.current = null; clearDirty();
    const previous = selectionRef.current; const projectChanged = previous.projectId !== projectId;
    if (projectChanged) { schemeRequest.current?.abort(); setSchemes([]); }
    const next = { projectId, schemeId, epoch: previous.epoch + 1, projectEpoch: previous.projectEpoch + (projectChanged ? 1 : 0) };
    selectionRef.current = next; setSelection(next); setNewContext(null);
  }, [clearDirty]);
  const commitTransition = (projectId: string, schemeId: string) => {
    // Internal selector confirmation is already complete. Clear dirty before the URL navigation.
    applySelection(projectId, schemeId);
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    if (schemeId) params.set('schemeId', schemeId);
    setSearchParams(params, { replace: true });
  };
  useLayoutEffect(() => {
    // The router leaves location unchanged while blocked. Apply only a committed PUSH/REPLACE/POP.
    // Even equivalent-ID query changes must discard after an explicit confirmation, not orphan dirty data.
    const target = linkSelection(new URLSearchParams(location.search));
    const previous = selectionRef.current;
    if (forceReload.current || target.projectId !== previous.projectId || target.schemeId !== previous.schemeId) {
      forceReload.current = false;
      applySelection(target.projectId, target.schemeId);
    }
  }, [location.key, location.search, applySelection]);  const transition = (projectId: string, schemeId: string) => guard.request(dirty.current, () => commitTransition(projectId, schemeId));
  const openContext = (kind: 'project' | 'scheme') => guard.request(dirty.current, () => { if (dirty.current) commitTransition(selection.projectId, selection.schemeId); setNewContext(kind); });
  return <CreationDirtyContext.Provider value={{...registry,blocked:routeBlocker.active}}><StudioUiScope className={styles.root}><div className={styles.shell}>
    <header className={styles.header}><div><h1>创作工作区</h1><p className={styles.muted}>先保存真实资料，再请求文字策划。所有阶段与结果以服务器记录为准。</p></div></header>
    <section className={`${styles.panel} ${styles.stack}`} aria-label="项目与方案">
      <div className={styles.grid}>
        <Choice label="产品项目" value={selection.projectId} onChange={e => transition(e.target.value, '')}><option value="">请选择产品项目</option>{selection.projectId && !projects.some(p => p.id === selection.projectId) && pinnedProject?.id !== selection.projectId && <option value={selection.projectId}>当前项目 · {selection.projectId}</option>}{(pinnedProject && !projects.some(p => p.id === pinnedProject.id) ? [pinnedProject, ...projects] : projects).map(p => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</Choice>
        <Choice label="创作方案" value={selection.schemeId} disabled={!selection.projectId} onChange={e => transition(selection.projectId, e.target.value)}><option value="">请选择创作方案</option>{schemes.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</Choice>
      </div>
      <div className={styles.row}><Button variant="secondary" onClick={() => openContext('project')}>新建项目</Button><Button variant="secondary" disabled={!selection.projectId} onClick={() => openContext('scheme')}>新建方案</Button><Button variant="secondary" disabled={projectPage === 1} onClick={() => guard.request(dirty.current, () => { commitTransition('', ''); setProjectPage(p => p - 1); })}>上一页项目</Button><span className={styles.muted}>项目第 {projectPage} 页</span><Button variant="secondary" disabled={!hasMore} onClick={() => guard.request(dirty.current, () => { commitTransition('', ''); setProjectPage(p => p + 1); })}>下一页项目</Button></div>
      {error && <Notice error>{error}<Button variant="secondary" onClick={() => { setError(''); setReload(n => n + 1); }}>刷新列表</Button></Notice>}
    </section>
    {selection.schemeId ? <WorkspaceEditor key={selection.epoch} identity={identity} schemeId={selection.schemeId} projectId={selection.projectId} platforms={platforms} catalog={catalog} catalogError={catalogError}
      onScope={value => { workspaceScope.current = value; }} onDirty={reportDirty} confirmDiscard={action => guard.request(dirty.current, action)}
      onScheme={value => setSchemes(items => items.some(item => item.id === value.id) ? items.map(item => item.id === value.id ? value : item) : [value, ...items])} refreshCatalog={() => setCatalogReload(n => n + 1)} />
      : <section className={styles.panel}><h2>选择一个创作方案</h2><p className={styles.muted}>请选择真实的产品项目和平台方案。不会读取或导入旧实验页面的临时图片。</p></section>}
    {newContext === 'project' && <NewContextDialog identity={identity} kind="project" platforms={platforms} onClose={() => setNewContext(null)} onCreated={project => { setNewContext(null); setPinnedProject(project); setProjects(items => [project, ...items.filter(p => p.id !== project.id)]); transition(project.id, ''); }} />}
    {newContext === 'scheme' && <NewContextDialog identity={identity} kind="scheme" projectId={selection.projectId} platforms={platforms} onClose={() => setNewContext(null)} onCreated={scheme => { setNewContext(null); setSchemes(items => [scheme, ...items.filter(s => s.id !== scheme.id)]); transition(selection.projectId, scheme.id); }} />}
    {routeBlocker.active ? routeBlocker.dialog : guard.dialog}
  </div></StudioUiScope></CreationDirtyContext.Provider>;
}
