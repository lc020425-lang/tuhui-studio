import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Dialog, Input } from '../../components/studio-ui';
import { createInvitation } from './api';
import { formatDate, managementError } from './presentation';
import { RoleBadges, RoleFields } from './roles';
import type { Invitation, Role } from './types';
import { useRequestScope } from './useRequestScope';
import styles from './identity.module.css';

export function CreateInvitationDialog({ sessionToken, onCreated, onClose }: {
  sessionToken: string; onCreated: (invitation: Invitation) => void; onClose: (pending: boolean) => void;
}) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [hours, setHours] = useState('24');
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [roleError, setRoleError] = useState('');
  const [hoursError, setHoursError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const start = useRequestScope(sessionToken);
  const pending = useRef<ReturnType<typeof start> | null>(null);
  const formId = useId();
  const linkRef = useRef<HTMLInputElement>(null);
  const link = oneTimeToken ? `${window.location.origin}/join#token=${encodeURIComponent(oneTimeToken)}` : '';
  useEffect(() => { if (oneTimeToken) linkRef.current?.focus(); }, [oneTimeToken]);

  function close() {
    // Do this before notifying the parent, not in a later effect. Aborted responses
    // and clipboard completions may never repopulate a closed or reopened dialog.
    pending.current?.cancel();
    setOneTimeToken(null); setStatus(''); setError('');
    onClose(inFlight.current && !invitation);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || oneTimeToken) return;
    setRoleError(''); setHoursError(''); setError('');
    const expiresInHours = Number(hours);
    if (!roles.length) { setRoleError('至少选择一个角色。'); return; }
    if (!Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > 168) {
      setHoursError('有效期必须为 1–168 的整数小时。'); return;
    }
    inFlight.current = true; setBusy(true);
    const request = start(); pending.current = request;
    try {
      const result = await createInvitation({ roles, expiresInHours }, request.signal);
      if (!request.current()) return;
      setInvitation(result.invitation); setOneTimeToken(result.token);
      onCreated(result.invitation); // Never send the one-time token to the list or a store.
    } catch (reason) {
      if (request.current()) setError(managementError(reason));
    } finally {
      inFlight.current = false;
      if (request.current()) setBusy(false);
      request.finish();
    }
  }

  async function copy() {
    if (!oneTimeToken || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setStatus('');
    const request = start(); pending.current = request;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(link);
      if (request.current()) setStatus('邀请链接已复制。请仅发送给受邀成员。');
    } catch {
      if (request.current()) setError('无法自动复制，请选择上方邀请链接并手动复制。');
    } finally {
      inFlight.current = false;
      if (request.current()) setBusy(false);
      request.finish();
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }} title="创建邀请"
    description="成员通过一次性链接自行设置用户名和密码。角色由服务端保存。"
    footer={oneTimeToken ? <><Button variant="secondary" onClick={close}>完成并关闭</Button><Button onClick={copy} loading={busy}>复制邀请链接</Button></>
      : <><Button variant="secondary" onClick={close}>取消</Button><Button type="submit" form={formId} loading={busy}>生成邀请链接</Button></>}>
    {oneTimeToken && invitation ? <div className={styles.form}>
      <p className={styles.notice}>链接仅在此窗口显示一次，关闭后无法再次查看。请立即复制并安全发送；丢失时请撤销此邀请，再创建新邀请。</p>
      <RoleBadges roles={invitation.roles} />
      <p className={styles.help}>有效至 <time dateTime={invitation.expiresAt}>{formatDate(invitation.expiresAt)}</time></p>
      <Input ref={linkRef} label="邀请链接" readOnly value={link} autoComplete="off" spellCheck={false} onFocus={event => event.currentTarget.select()} />
    </div> : <form id={formId} aria-label="创建邀请" onSubmit={submit} className={styles.form}>
      <RoleFields label="邀请角色" value={roles} onChange={next => { setRoles(next); setRoleError(''); }} disabled={busy} error={roleError} />
      <Input label="有效期（小时）" type="number" min={1} max={168} step={1} required value={hours}
        onChange={event => { setHours(event.target.value); setHoursError(''); }} disabled={busy} error={hoursError} description="1–168 小时；最多 7 天。" />
      <p className={styles.notice}>邀请只能使用一次，使用前可撤销。管理员拥有全部业务管理权限，包括私有项目、生成记录和个人 Skill。</p>
    </form>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {status && <p role="status" className={styles.status}>{status}</p>}
  </Dialog>;
}
