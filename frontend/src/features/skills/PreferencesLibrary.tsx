import { useCallback, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, LoadingState } from '../../components/studio-ui';
import { listPreferences } from './api';
import { PreferenceDialog } from './PreferenceDialog';
import { DateText, Pagination } from './presentation';
import { useResource } from './requests';
import type { SkillsScope } from './session';
import styles from './skills.module.css';

export function PreferencesLibrary({ scope }: { scope: SkillsScope }) {
  const [page, setPage] = useState(1); const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit' | 'delete'; id?: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const load = useCallback((signal: AbortSignal) => listPreferences(page, signal), [page]);
  const resource = useResource(scope, String(page), load);
  const disabled = resource.loading || Boolean(resource.error);
  return <section className={styles.stack} aria-label="长期偏好管理">
    <div className={styles.sectionHeader}><div><h2>手工维护的长期偏好</h2><p>仅当前账号可读写；管理员也不能在这里读取别人的偏好。不展示或虚构自动建议。</p></div>
      <div className={styles.actions}><Button variant="secondary" disabled={resource.loading} onClick={resource.reload}>刷新偏好</Button>
        <Button onClick={event => { opener.current = event.currentTarget; setDialog({ mode: 'create' }); }}>新增偏好</Button></div>
    </div>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {resource.loading && <LoadingState label="正在加载偏好列表" />}
    {resource.error && <ErrorState title="无法加载偏好" description={`${resource.error}${resource.data ? ' 显示上次读取的偏好，刷新成功前不可编辑或删除。' : ''}`} onRetry={resource.reload} />}
    {!resource.loading && !resource.error && resource.data?.items.length === 0 && <EmptyState title="暂无长期偏好" description="需要长期保留的规则，可手工新增并明确确认。临时要求不必保存。" />}
    <ul className={styles.grid} aria-label="长期偏好列表">{resource.data?.items.map(item => <li key={item.id}><article className={styles.card}>
      <h3>{item.name}</h3><p className={styles.prose}>{item.rule}</p>
      <p className={styles.hint}>修订号 {item.revision} · <DateText value={item.updatedAt} /></p>
      <div className={styles.actions}><Button variant="secondary" disabled={disabled} aria-label={`编辑${item.name}`} onClick={event => {
        opener.current = event.currentTarget; setDialog({ mode: 'edit', id: item.id });
      }}>编辑</Button><Button variant="danger" disabled={disabled} aria-label={`删除${item.name}`} onClick={event => {
        opener.current = event.currentTarget; setDialog({ mode: 'delete', id: item.id });
      }}>删除</Button></div>
    </article></li>)}</ul>
    <Pagination label="偏好分页" page={page} hasMore={resource.data?.hasMore} count={resource.data?.items.length} disabled={disabled} onPage={setPage} />
    {dialog && <PreferenceDialog {...dialog} scope={scope} returnFocusRef={opener} onClose={() => setDialog(null)} onSaved={() => {
      setNotice(dialog.mode === 'delete' ? '长期偏好已删除。' : '已明确确认并保存长期偏好。');
      if (dialog.mode === 'create') setPage(1);
      else if (dialog.mode === 'delete' && page > 1 && resource.data?.items.length === 1) setPage(page - 1);
      setDialog(null); resource.reload();
    }} />}
  </section>;
}
