import { useCallback, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, Select, StudioUiScope } from '../../components/studio-ui';
import { listSkills } from './api';
import { ImportSkillDialog } from './ImportSkillDialog';
import { DateText, Pagination } from './presentation';
import { PreferencesLibrary } from './PreferencesLibrary';
import { useResource } from './requests';
import { SkillDetails } from './SkillDetails';
import { SkillEditor } from './SkillEditor';
import { useSkillsScope, type SkillsActor, type SkillsScope } from './session';
import type { ArchiveFilter } from './types';
import styles from './skills.module.css';

export function SkillsLibrary({ actor }: { actor: SkillsActor }) {
  const scope = useSkillsScope(actor); const [view, setView] = useState<'skills' | 'preferences'>('skills');
  return <StudioUiScope className={styles.page}>
    <header className={styles.header}><p className={styles.eyebrow}>个人工作方式</p><h1>个人技能库</h1>
      <p>将可复用的工作规则保存为技能，将明确确认的长期习惯保存为偏好。规则只作声明，不执行脚本。</p>
      <p className={styles.hint}>技能通常由本人管理，管理员也可访问和管理。当前页面仅展示服务器允许读取的内容；所有权转移由统一成员管理流程处理。</p>
    </header>
    <div className={styles.viewSwitch} role="group" aria-label="资料分类">
      <Button variant={view === 'skills' ? 'primary' : 'secondary'} aria-pressed={view === 'skills'} onClick={() => setView('skills')}>技能库</Button>
      <Button variant={view === 'preferences' ? 'primary' : 'secondary'} aria-pressed={view === 'preferences'} onClick={() => setView('preferences')}>长期偏好</Button>
    </div>
    {view === 'skills' ? <SkillCollection scope={scope} /> : <PreferencesLibrary scope={scope} />}
  </StudioUiScope>;
}

function SkillCollection({ scope }: { scope: SkillsScope }) {
  const [page, setPage] = useState(1); const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<'create' | 'import' | null>(null); const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const load = useCallback((signal: AbortSignal) => listSkills(page, archived, signal), [page, archived]);
  const resource = useResource(scope, `${archived}:${page}`, load);
  const disabled = resource.loading || Boolean(resource.error);
  return <section className={styles.stack} aria-label="技能库管理">
    <div className={styles.toolbar}>
      <Select label="技能状态" value={archived} options={[{ value: 'exclude', label: '可用技能' }, { value: 'only', label: '已归档' }, { value: 'include', label: '全部状态' }]}
        onValueChange={value => { if (value === 'exclude' || value === 'only' || value === 'include') { setArchived(value); setPage(1); setNotice(''); } }} />
      <div className={styles.actions}><Button variant="secondary" disabled={resource.loading} onClick={resource.reload}>刷新技能</Button>
        <Button variant="secondary" onClick={event => { opener.current = event.currentTarget; setDialog('import'); }}>导入副本</Button>
        <Button onClick={event => { opener.current = event.currentTarget; setDialog('create'); }}>新建技能</Button></div>
    </div>
    <p className={styles.hint}>每次编辑创建新内容版本，归档只改变状态。作者主动导出的 JSON 可导入为独立副本，不提供他人技能的直接分享入口。</p>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {resource.loading && <LoadingState label="正在加载技能列表" />}
    {resource.error && <ErrorState title="无法加载技能" description={`${resource.error}${resource.data ? ' 当前显示上次读取的列表，刷新成功前不可操作这些记录。' : ''}`} onRetry={resource.reload} />}
    {!resource.loading && !resource.error && resource.data?.items.length === 0 && <EmptyState title="暂无技能" description={archived === 'only' ? '当前页没有已归档技能。可返回上一页或切换状态查看。' : '手工新建技能，或导入作者主动导出的独立副本。'} />}
    <ul className={styles.grid} aria-label="技能列表">{resource.data?.items.map(item => <li key={item.id}><article className={styles.card}>
      <div className={styles.cardTitle}><h2>{item.name}</h2><span className={styles.badge}>{item.archivedAt ? '已归档' : '可用'}</span></div>
      <p className={styles.prose}>{item.description || '暂无说明'}</p>
      <dl className={styles.metadata}><div><dt>所有者（只读）</dt><dd>{item.ownerId}</dd></div><div><dt>更新时间</dt><dd><DateText value={item.updatedAt} /></dd></div></dl>
      {item.sourceSkillId && <span className={styles.badge}>独立导入副本 · 来源可在详情查看</span>}
      <Button variant="secondary" disabled={disabled} aria-label={`查看${item.name}`} onClick={event => { opener.current = event.currentTarget; setSelected(item.id); }}>查看技能</Button>
    </article></li>)}</ul>
    <Pagination page={page} hasMore={resource.data?.hasMore} count={resource.data?.items.length} disabled={disabled} onPage={setPage} />
    {dialog === 'create' && <SkillEditor scope={scope} returnFocusRef={opener} onClose={() => setDialog(null)} onSaved={() => {
      setDialog(null); setPage(1); setArchived('exclude'); setNotice('技能已创建，已保存内容版本 1。'); resource.reload();
    }} />}
    {dialog === 'import' && <ImportSkillDialog scope={scope} returnFocusRef={opener} onClose={() => setDialog(null)} onSaved={copy => {
      setDialog(null); setPage(1); setArchived('exclude'); setNotice(`独立副本已创建：“${copy.name}”。本地内容版本 ${copy.currentVersion.number}，原技能未被修改。`); resource.reload();
    }} />}
    {selected && <SkillDetails id={selected} scope={scope} returnFocusRef={opener} onClose={() => setSelected(null)} onChanged={resource.reload} />}
  </section>;
}
