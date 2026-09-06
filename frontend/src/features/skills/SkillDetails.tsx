import { useCallback, useRef, useState } from 'react';
import { Button, Dialog, EmptyState, ErrorState, LoadingState } from '../../components/studio-ui';
import { archiveSkill, exportSkill, getSkill, getVersion, listVersions, restoreSkill } from './api';
import { downloadPackage } from './download';
import { ActionError, DateText, Pagination, SkillMetadata, VersionDocument, type OverlayCallbacks } from './presentation';
import { useAction, useResource } from './requests';
import type { SkillsScope } from './session';
import { SkillEditor } from './SkillEditor';
import styles from './skills.module.css';

export function SkillDetails({ id, scope, onClose, onChanged, returnFocusRef }: OverlayCallbacks & {
  id: string; scope: SkillsScope; onChanged: () => void;
}) {
  const load = useCallback((signal: AbortSignal) => getSkill(id, signal), [id]);
  const resource = useResource(scope, id, load); const action = useAction(scope); const exporting = useAction(scope);
  const [editing, setEditing] = useState(false); const editRef = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState(false); const [historyPage, setHistoryPage] = useState(1);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false); const [notice, setNotice] = useState('');
  const loadVersions = useCallback((signal: AbortSignal) => listVersions(id, historyPage, signal), [id, historyPage]);
  const versions = useResource(scope, history && resource.data ? `${id}:${historyPage}` : null, loadVersions);
  const loadSelected = useCallback((signal: AbortSignal) => getVersion(id, versionId!, signal), [id, versionId]);
  const selection = useResource(scope, versionId, loadSelected);
  const data = action.unavailable || exporting.unavailable ? undefined : resource.data;
  const selected = versionId ? selection.data : data?.currentVersion;
  const readable = Boolean(data) && !resource.loading && !resource.error && !action.pending && !action.conflict;
  const canExport = readable && Boolean(selected) && !selection.loading && !selection.error && !exporting.pending;
  const reload = () => { setConfirm(false); setVersionId(null); setNotice(''); action.reset(); exporting.reset(); resource.reload(); if (history) versions.reload(); };
  if (editing && data) return <SkillEditor skill={data} scope={scope} returnFocusRef={editRef} onClose={() => setEditing(false)} onSaved={() => {
    setEditing(false); setNotice('已保存为新内容版本。历史版本保持不变。'); resource.reload(); versions.reload(); setVersionId(null); onChanged();
  }} />;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} title="技能详情" size="lg" returnFocusRef={returnFocusRef}
    description="当前账号可访问的技能与不可变历史内容。所有者、创建者及来源不可在这里修改。"
    footer={<><Button variant="secondary" onClick={onClose}>关闭</Button><Button variant="secondary" disabled={!canExport} loading={exporting.pending} onClick={() => {
      if (!selected || !canExport) return;
      void exporting.run(async request => {
        const value = await exportSkill(id, selected.id, request.signal);
        downloadPackage(value, selected, request, scope);
      }, () => setNotice(`已导出内容版本 ${selected.number}。导出包不包含所有者资料或个人偏好。`));
    }}>导出此版本</Button>
    {data && (data.archivedAt ? <Button variant="secondary" disabled={!readable || exporting.pending} onClick={() => setConfirm(true)}>恢复技能</Button> : <>
      <Button variant="danger" disabled={!readable || exporting.pending} onClick={() => setConfirm(true)}>归档技能</Button>
      <Button ref={editRef} disabled={!readable || exporting.pending} onClick={() => setEditing(true)}>编辑并新建版本</Button>
    </>)}</>}>
    <div className={styles.stack}>
      {resource.loading && <LoadingState label="正在读取技能详情" />}
      {resource.error && <ErrorState title="无法读取技能" description={`${resource.error}${data ? ' 当前内容是上次读取的副本，只能查看；刷新成功后才能操作。' : ''}`} onRetry={reload} />}
      <ActionError error={action.error} conflict={action.conflict} onReload={reload} />
      <ActionError error={exporting.error} conflict={exporting.conflict} onReload={reload} />
      {notice && <p role="status" className={styles.notice}>{notice}</p>}
      {data && <>
        <SkillMetadata skill={data} />
        {confirm && <section className={styles.confirmation} aria-label={data.archivedAt ? '确认恢复技能' : '确认归档技能'}>
          <h3>{data.archivedAt ? '恢复这项技能？' : '归档这项技能？'}</h3>
          <p>{data.archivedAt ? '恢复后可继续编辑；内容版本不会增加。' : '只归档，不删除文档或历史版本。归档后需恢复才能编辑；内容版本不会增加。'}</p>
          <div className={styles.actions}><Button variant="secondary" onClick={() => setConfirm(false)} disabled={action.pending}>暂不操作</Button>
            <Button variant={data.archivedAt ? 'primary' : 'danger'} loading={action.pending} disabled={!readable} onClick={() => {
              if (!readable) return;
              void action.run(request => data.archivedAt ? restoreSkill(id, data.revision, request.signal) : archiveSkill(id, data.revision, request.signal), updated => {
                setConfirm(false); setNotice(updated.archivedAt ? '技能已归档，历史版本保留。' : '技能已恢复，内容版本未改变。'); resource.reload(); onChanged();
              });
            }}>{data.archivedAt ? '确认恢复' : '确认归档'}</Button></div>
        </section>}
        <div className={styles.actions}>
          <Button variant="secondary" aria-pressed={!versionId} onClick={() => { setVersionId(null); exporting.reset(); }}>当前版本</Button>
          <Button variant="secondary" aria-pressed={history} disabled={!readable} onClick={() => setHistory(value => !value)}>历史版本</Button>
          <Button variant="ghost" disabled={resource.loading || action.pending || exporting.pending} onClick={reload}>刷新详情</Button>
        </div>
        {history && <section className={styles.history} aria-label="历史版本列表">
          <h3>历史版本</h3>
          {versions.loading && <LoadingState label="正在读取历史版本" />}
          {versions.error && <ErrorState title="无法读取版本列表" description={`${versions.error}${versions.data ? ' 保留上次读取的版本列表，暂不可选择。' : ''}`} onRetry={versions.reload} />}
          {!versions.loading && !versions.error && versions.data?.items.length === 0 && <EmptyState title="暂无历史版本" description="服务器未返回此页版本，可返回上一页或刷新。" />}
          <ul className={styles.versionList}>{versions.data?.items.map(item => <li key={item.id}>
            <div><strong>版本 {item.number}</strong><span>{item.name}</span><DateText value={item.createdAt} /></div>
            <Button variant="secondary" size="sm" aria-label={`预览版本 ${item.number}`} disabled={versions.loading || Boolean(versions.error) || !readable || exporting.pending}
              onClick={() => { setVersionId(item.id); exporting.reset(); setNotice(''); }}>预览</Button>
          </li>)}</ul>
          <Pagination label="历史版本分页" page={historyPage} hasMore={versions.data?.hasMore} count={versions.data?.items.length}
            disabled={versions.loading || Boolean(versions.error) || exporting.pending} onPage={setHistoryPage} />
        </section>}
        {selection.loading && <LoadingState label="正在读取所选版本" />}
        {selection.error && <ErrorState title="无法读取所选版本" description={selection.error} onRetry={selection.reload} />}
        {selected && <VersionDocument version={selected} />}
      </>}
    </div>
  </Dialog>;
}
