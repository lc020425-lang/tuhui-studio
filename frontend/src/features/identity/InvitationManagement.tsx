import { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, EmptyState, ErrorState, LoadingState, StudioUiScope } from '../../components/studio-ui';
import { useUserStore } from '../../store';
import { listInvitations, revokeInvitation } from './api';
import { CreateInvitationDialog } from './CreateInvitationDialog';
import { formatDate, managementError } from './presentation';
import { RoleBadges } from './roles';
import type { Invitation, InvitationList } from './types';
import { useRequestScope } from './useRequestScope';
import styles from './identity.module.css';

function invitationStatus(invitation: Invitation) {
  if (invitation.usedAt) return '已使用';
  if (invitation.revokedAt) return '已撤销';
  const expiresAt = Date.parse(invitation.expiresAt);
  if (!Number.isFinite(expiresAt)) return '有效期未知';
  return expiresAt <= Date.now() ? '已过期' : '待使用';
}

export function InvitationManagement() {
  const token = useUserStore(state => state.token);
  return <StudioUiScope className={styles.management}>
    {token ? <Invitations key={token} sessionToken={token} /> : <ErrorState title="需要登录" description="请重新登录后管理邀请。" />}
  </StudioUiScope>;
}

function Invitations({ sessionToken }: { sessionToken: string }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<InvitationList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  const [, tick] = useState(0);
  const start = useRequestScope(sessionToken);
  const headingId = useId();
  useEffect(() => {
    const timer = window.setInterval(() => tick(value => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const request = start();
    setLoading(true); setError('');
    listInvitations(page, request.signal).then(result => {
      if (request.current()) setData(result);
    }).catch(reason => {
      if (request.current()) { setError(managementError(reason)); setData(null); }
    }).finally(() => {
      if (request.current()) setLoading(false);
      request.finish();
    });
    return request.cancel;
  }, [page, refresh, start]);
  const reload = () => setRefresh(value => value + 1);

  return <section className={styles.section} aria-labelledby={headingId}>
    <header className={styles.header}>
      <div><h2 id={headingId} className={styles.heading}>邀请管理</h2><p className={styles.help}>邀请单次有效、可撤销。有效性在接受前由服务端校验；历史列表不包含邀请密钥。</p></div>
      <div className={styles.actions}><Button variant="secondary" disabled={loading} onClick={reload}>刷新邀请</Button><Button disabled={loading || Boolean(error)} onClick={() => { setStatus(''); setCreating(true); }}>创建邀请</Button></div>
    </header>
    {status && <p role="status" className={styles.status}>{status}</p>}
    {loading ? <LoadingState label="正在加载邀请…" /> : error ? <ErrorState description={error} onRetry={reload} /> : data && <>
      {!data.items.length ? <EmptyState title="暂无邀请" description="创建邀请后，将链接发送给指定成员。" /> : <div className={styles.tableRegion} role="region" aria-label="邀请列表" tabIndex={0}>
        <table className={styles.table} aria-label="邀请列表">
          <thead><tr><th scope="col">角色</th><th scope="col">创建时间</th><th scope="col">有效至</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
          <tbody>{data.items.map(invitation => <tr key={invitation.id}>
            <td><RoleBadges roles={invitation.roles} /></td>
            <td><time dateTime={invitation.createdAt}>{formatDate(invitation.createdAt)}</time></td>
            <td><time dateTime={invitation.expiresAt}>{formatDate(invitation.expiresAt)}</time></td>
            <td>{invitationStatus(invitation)}</td>
            <td>{invitationStatus(invitation) === '待使用' && <Button variant="secondary" size="sm" aria-label={`撤销邀请 ${invitation.id}`} onClick={() => { setStatus(''); setRevoking(invitation); }}>撤销</Button>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <nav className={styles.pagination} aria-label="邀请分页">
        <Button variant="secondary" onClick={() => setPage(value => value - 1)} disabled={page <= 1}>上一页</Button>
        <span>第 {data.page} 页</span>
        <Button variant="secondary" onClick={() => setPage(value => value + 1)} disabled={!data.hasMore}>下一页</Button>
      </nav>
    </>}
    {creating && <CreateInvitationDialog sessionToken={sessionToken}
      onCreated={() => { setPage(1); reload(); }}
      onClose={pending => { setCreating(false); if (pending) setStatus('窗口已关闭；已提交的邀请可能仍会创建。请刷新列表，撤销不再需要的邀请。'); }} />}
    {revoking && <RevokeInvitationDialog invitation={revoking} sessionToken={sessionToken}
      onClose={pending => { setRevoking(null); if (pending) setStatus('窗口已关闭；撤销请求可能仍会完成，请刷新邀请确认结果。'); }}
      onRevoked={() => { setRevoking(null); setStatus('邀请已撤销。'); reload(); }} />}
  </section>;
}

function RevokeInvitationDialog({ invitation, sessionToken, onClose, onRevoked }: {
  invitation: Invitation; sessionToken: string; onClose: (pending: boolean) => void; onRevoked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const start = useRequestScope(sessionToken);
  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    const request = start();
    try {
      const result = await revokeInvitation(invitation.id, request.signal);
      if (request.current()) {
        if (result.success === true) onRevoked();
        else setError('无法确认撤销结果，请关闭窗口并刷新邀请列表。');
      }
    } catch (reason) {
      if (request.current()) setError(managementError(reason));
    } finally {
      inFlight.current = false;
      if (request.current()) setBusy(false);
      request.finish();
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(inFlight.current); }} title="撤销邀请"
    description="撤销后，尚未使用的邀请链接将失效。此操作不会停用已加入的成员。"
    footer={<><Button variant="secondary" onClick={() => onClose(inFlight.current)}>取消</Button><Button variant="danger" loading={busy} onClick={confirm}>确认撤销</Button></>}>
    <div className={styles.form}><RoleBadges roles={invitation.roles} /><p className={styles.help}>有效至 {formatDate(invitation.expiresAt)}</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}</div>
  </Dialog>;
}
