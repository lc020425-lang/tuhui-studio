import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Dialog, EmptyState, ErrorState, LoadingState, StudioUiScope } from '../../components/studio-ui';
import { useUserStore } from '../../store';
import { listMembers, updateMember } from './api';
import { formatDate, managementError } from './presentation';
import { RoleBadges, RoleFields } from './roles';
import type { Member, MemberPage, MemberUpdate, Role } from './types';
import { useRequestScope } from './useRequestScope';
import styles from './identity.module.css';

/** Embed within Main's administrator-only area; server authorization remains authoritative. */
export interface MemberManagementProps {
  /** Main handles own-account tokenVersion invalidation / re-login using the canonical member ID. */
  onMemberUpdated?: (member: Member) => void;
}

export function MemberManagement({ onMemberUpdated }: MemberManagementProps = {}) {
  const token = useUserStore(state => state.token);
  return <StudioUiScope className={styles.management}>
    {token ? <Members key={token} sessionToken={token} onMemberUpdated={onMemberUpdated} /> : <ErrorState title="需要登录" description="请重新登录后管理成员。" />}
  </StudioUiScope>;
}

function Members({ sessionToken, onMemberUpdated }: { sessionToken: string } & MemberManagementProps) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<MemberPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<Member | null>(null);
  const [refresh, setRefresh] = useState(0);
  const start = useRequestScope(sessionToken);
  const headingId = useId();
  useEffect(() => {
    const request = start();
    setLoading(true); setError('');
    listMembers(page, request.signal).then(result => {
      if (request.current()) setData(result);
    }).catch(reason => {
      if (request.current()) { setError(managementError(reason)); setData(null); }
    }).finally(() => {
      if (request.current()) setLoading(false);
      request.finish();
    });
    return request.cancel;
  }, [page, refresh, start]);
  const reload = useCallback(() => setRefresh(value => value + 1), []);

  return <section className={styles.section} aria-labelledby={headingId}>
    <header className={styles.header}>
      <div><h2 id={headingId} className={styles.heading}>成员管理</h2><p className={styles.help}>角色可兼任；权限与停用状态由服务端校验。</p></div>
      <Button variant="secondary" onClick={reload} disabled={loading}>刷新成员</Button>
    </header>
    {status && <p role="status" className={styles.status}>{status}</p>}
    {loading ? <LoadingState label="正在加载成员…" /> : error ? <ErrorState description={error} onRetry={reload} /> : data && <>
      {data.items.length === 0 ? <EmptyState title="暂无成员" description="可在邀请管理中创建邀请。" /> : <div className={styles.tableRegion} role="region" aria-label="成员列表" tabIndex={0}>
        <table className={styles.table} aria-label="成员列表">
          <thead><tr><th scope="col">成员</th><th scope="col">角色</th><th scope="col">状态</th><th scope="col">加入时间</th><th scope="col">操作</th></tr></thead>
          <tbody>{data.items.map(member => <tr key={member.id}>
            <td className={styles.name}>{member.username}</td>
            <td><RoleBadges roles={member.roles} /></td>
            <td>{member.isActive ? '已启用' : '已停用'}</td>
            <td><time dateTime={member.createdAt}>{formatDate(member.createdAt)}</time></td>
            <td><Button variant="secondary" size="sm" aria-label={`编辑成员 ${member.username}`} onClick={() => { setStatus(''); setSelected(member); }}>编辑</Button></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <nav className={styles.pagination} aria-label="成员分页">
        <Button variant="secondary" onClick={() => setPage(value => value - 1)} disabled={page <= 1}>上一页</Button>
        <span>第 {data.page} 页</span>
        <Button variant="secondary" onClick={() => setPage(value => value + 1)} disabled={!data.hasMore}>下一页</Button>
      </nav>
    </>}
    {selected && <MemberEditor member={selected} page={page} sessionToken={sessionToken}
      onReloaded={setData}
      onClose={pending => { setSelected(null); if (pending) setStatus('窗口已关闭；已提交的保存可能仍会完成，请刷新成员确认结果。'); }}
      onSaved={member => {
        setData(value => value && ({ ...value, items: value.items.map(item => item.id === member.id ? member : item) }));
        setSelected(null); setStatus('成员已更新；该成员的已有会话已失效，需要重新登录。');
        onMemberUpdated?.(member);
      }} />}
  </section>;
}

function MemberEditor({ member, page, sessionToken, onSaved, onClose, onReloaded }: {
  member: Member; page: number; sessionToken: string; onSaved: (member: Member) => void;
  onClose: (pending: boolean) => void; onReloaded: (page: MemberPage) => void;
}) {
  const [base, setBase] = useState(member);
  const [roles, setRoles] = useState<Role[]>(member.roles);
  const [active, setActive] = useState(member.isActive);
  const [error, setError] = useState('');
  const [roleError, setRoleError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const start = useRequestScope(sessionToken);
  const formId = useId();
  const rolesChanged = roles.length !== base.roles.length || roles.some(role => !base.roles.includes(role));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (roles.length === 0) { setRoleError('至少选择一个角色。'); return; }
    if (!rolesChanged && active === base.isActive) return;
    inFlight.current = true; setBusy(true); setError(''); setRoleError('');
    const request = start();
    const changes: MemberUpdate = { revision: base.revision };
    if (rolesChanged) changes.roles = roles;
    if (active !== base.isActive) changes.isActive = active;
    try {
      const result = await updateMember(base.id, changes, request.signal);
      if (request.current()) onSaved(result);
    } catch (reason) {
      if (request.current()) setError(managementError(reason, true));
    } finally {
      inFlight.current = false;
      if (request.current()) setBusy(false);
      request.finish();
    }
  }

  async function reloadMember() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true);
    const request = start();
    try {
      const result = await listMembers(page, request.signal);
      if (!request.current()) return;
      onReloaded(result);
      const current = result.items.find(item => item.id === base.id);
      if (!current) { setError('该成员不在当前页，请关闭窗口并刷新成员列表。'); return; }
      setBase(current); setRoles(current.roles); setActive(current.isActive); setError(''); setRoleError('');
    } catch (reason) {
      if (request.current()) setError(managementError(reason));
    } finally {
      inFlight.current = false;
      if (request.current()) setBusy(false);
      request.finish();
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose(inFlight.current); }} title="编辑成员"
    description="修改角色或账号状态。保存时校验版本，避免覆盖其他管理员的更改。"
    footer={<><Button variant="secondary" onClick={() => onClose(inFlight.current)}>取消</Button><Button type="submit" form={formId} loading={busy} disabled={!rolesChanged && active === base.isActive} >保存修改</Button></>}>
    <form id={formId} aria-label="编辑成员" className={styles.form} onSubmit={submit}>
      <p className={styles.help}>{base.username}</p>
      <RoleFields label="成员角色" value={roles} onChange={next => { setRoles(next); setRoleError(''); }} disabled={busy} error={roleError} />
      <div><label className={styles.check}><input type="checkbox" checked={active} disabled={busy} onChange={event => setActive(event.target.checked)} />启用账号</label>
        <p className={styles.help}>停用后服务端将拒绝登录和现有会话；不会删除项目、图片或 Skill，也不会公开个人资产。</p></div>
      <p className={styles.notice}>不能停用或降权最后一个有效管理员。资料交接是独立操作，本窗口不会转移资产。</p>
      {error && <><p role="alert" className={styles.error}>{error}</p><Button variant="secondary" onClick={reloadMember} disabled={busy}>重新加载成员</Button><p className={styles.help}>重新加载会放弃本窗口尚未保存的修改。</p></>}
    </form>
  </Dialog>;
}
