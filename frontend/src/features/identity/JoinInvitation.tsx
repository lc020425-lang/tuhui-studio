import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, ErrorState, Input, LoadingState, StudioUiScope } from '../../components/studio-ui';
import { useAdminStore, useUserStore } from '../../store';
import { acceptInvitation, previewInvitation } from './api';
import { formatDate, responseStatus } from './presentation';
import { RoleBadges } from './roles';
import type { InvitationPreview } from './types';
import { useRequestScope } from './useRequestScope';
import styles from './identity.module.css';

type Phase = 'previewing' | 'ready' | 'invalid' | 'preview-error' | 'closed' | 'uncertain' | 'created';

function initialInvitationToken(): string | null {
  // Pure initializer: StrictMode may evaluate it twice before committing effects.
  // Never accept a role, token query parameter, or redirect destination from this URL.
  const tokens = new URLSearchParams(window.location.hash.slice(1)).getAll('token');
  return tokens.length === 1 && tokens[0].trim() && tokens[0].length <= 4096 ? tokens[0] : null;
}

export function JoinInvitation() {
  const [token, setToken] = useState(initialInvitationToken);
  const [phase, setPhase] = useState<Phase>(token ? 'previewing' : 'invalid');
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [previewError, setPreviewError] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [usernameError, setUsernameError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [confirmationError, setConfirmationError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const start = useRequestScope();
  const pending = useRef<ReturnType<typeof start> | null>(null);
  const checking = useRef<ReturnType<typeof start> | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const alreadySignedIn = useUserStore(state => Boolean(state.token));
  const navigate = useNavigate();

  useLayoutEffect(() => {
    // Keep React Router's history state/key, but remove the entire fragment before
    // the first preview request, paint or subsequent browser navigation.
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, []);

  function clearSecrets() {
    setToken(null); setPassword(''); setConfirmation(''); setPreview(null);
  }
  function invalidate() { clearSecrets(); setPhase('invalid'); }
  function close() {
    pending.current?.cancel(); checking.current?.cancel();
    clearSecrets(); setSubmitError(''); setPhase('closed'); setSubmitting(false);
  }

  useEffect(() => {
    if (!token) return;
    const request = start(); checking.current = request;
    setPhase('previewing'); setPreview(null);
    previewInvitation(token, request.signal).then(result => {
      if (!request.current()) return;
      const expiresAt = Date.parse(result.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) { invalidate(); return; }
      setPreview(result); setPhase('ready');
    }).catch(reason => {
      if (!request.current()) return;
      if (responseStatus(reason) === 400) { invalidate(); return; }
      setPreviewError(responseStatus(reason) === 429 ? '验证请求过于频繁，请稍后重试。' : '暂时无法验证邀请，请检查连接后重试。');
      setPhase('preview-error');
    }).finally(request.finish);
    return request.cancel;
  }, [token, attempt, start]);

  useEffect(() => {
    if (!preview) return;
    const timer = window.setInterval(() => {
      if (Date.parse(preview.expiresAt) <= Date.now() && !inFlight.current) invalidate();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [preview]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || phase !== 'ready' || !token || !preview) return;
    if (Date.parse(preview.expiresAt) <= Date.now()) { invalidate(); return; }
    setUsernameError(''); setPasswordError(''); setConfirmationError(''); setSubmitError('');
    const name = username.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(name)) {
      setUsernameError('用户名需为 3–32 位，以字母或数字开头，可含点、下划线和连字符。'); usernameRef.current?.focus(); return;
    }
    const minimum = preview.roles.includes('admin') ? 12 : 8;
    if (password.length < minimum || new TextEncoder().encode(password).length > 72 || password === 'admin123456') {
      setPasswordError(`密码至少 ${minimum} 个字符、最多 72 个 UTF-8 字节，请勿使用默认密码。`); passwordRef.current?.focus(); return;
    }
    if (confirmation !== password) {
      setConfirmationError('两次输入的密码不一致。'); confirmationRef.current?.focus(); return;
    }
    inFlight.current = true; setSubmitting(true);
    const request = start(); pending.current = request;
    const submittedUser = useUserStore.getState().token;
    const submittedAdmin = useAdminStore.getState().token;
    try {
      const session = await acceptInvitation({ token, username: name, password }, request.signal);
      if (!request.current()) return;
      clearSecrets(); setPhase('created');
      if (useUserStore.getState().token !== submittedUser || useAdminStore.getState().token !== submittedAdmin) return;
      useUserStore.getState().setAuth(session.token, session.username);
      if (session.isAdmin) useAdminStore.getState().setAuth(session.adminToken || session.token, session.username);
      else useAdminStore.getState().logout();
      // Main's authenticated route loads the canonical profile/permissions. No
      // permissions or persistent invitation data are synthesized from preview roles.
      navigate('/', { replace: true });
    } catch (reason) {
      if (!request.current()) return;
      setPassword(''); setConfirmation('');
      const status = responseStatus(reason);
      if (status === 409) {
        setUsernameError('用户名不可用，请更换用户名并重新输入密码。'); usernameRef.current?.focus();
      } else if (status === 400) {
        setSubmitError('注册未完成，请检查用户名和密码要求后重试。');
        setPhase('previewing'); setAttempt(value => value + 1); // Invalid invitation vs field validation: ask the server again.
      } else if (status === 429) {
        setSubmitError('请求过于频繁，请稍后重新输入密码再试。');
      } else {
        clearSecrets(); setPhase('uncertain'); // Never automatically replay a possibly-consumed invitation.
      }
    } finally {
      inFlight.current = false;
      if (request.current()) setSubmitting(false);
      request.finish();
    }
  }

  const minimum = preview?.roles.includes('admin') ? 12 : 8;
  return <StudioUiScope className={styles.join}>
    <main className={styles.joinCard}>
      <header><h1 className={styles.heading}>加入创作团队</h1><p className={styles.help}>通过管理员邀请，设置你自己的账号和密码。</p></header>
      {phase === 'previewing' && <LoadingState label="正在验证邀请…" />}
      {phase === 'invalid' && <ErrorState title="邀请已失效" description="邀请缺失、无效、已过期、已撤销或已使用。请联系管理员获取新邀请；已注册的成员可直接登录。" />}
      {phase === 'preview-error' && <ErrorState title="暂时无法验证邀请" description={previewError} onRetry={() => setAttempt(value => value + 1)} retryLabel="重试验证" />}
      {phase === 'uncertain' && <ErrorState title="无法确认账号创建结果" description="请求中断，但账号可能已经创建。请使用刚设置的账号登录；如已有登录账号，请先退出。如无法登录，请联系管理员确认。不要重复提交同一邀请。" />}
      {phase === 'created' && <p role="status" className={styles.notice}>账号已创建。当前登录状态已变化，请先退出当前账号，再登录新账号。</p>}
      {phase === 'closed' && <p role="status" className={styles.notice}>邀请已关闭，当前页面已清除邀请和密码。已提交的请求可能仍会完成；如已经提交，可尝试登录。</p>}
      {phase === 'ready' && preview && <>
        <section aria-label="受邀角色" className={styles.section}><h2 className={styles.help}>服务端授予的角色</h2><RoleBadges roles={preview.roles} />
          <p className={styles.help}>有效至 <time dateTime={preview.expiresAt}>{formatDate(preview.expiresAt)}</time>。角色不能在此修改。</p></section>
        {alreadySignedIn && <p className={styles.notice}>接受邀请成功后将切换到新账号，不会修改当前账号的角色。</p>}
        <form aria-label="接受邀请" className={styles.form} onSubmit={submit}>
          <Input ref={usernameRef} label="用户名" value={username} onChange={event => { setUsername(event.target.value); setUsernameError(''); }}
            autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={32} required disabled={submitting}
            description="3–32 位字母、数字、点、下划线或连字符，以字母或数字开头。" error={usernameError} />
          <Input ref={passwordRef} label="密码" type="password" value={password} onChange={event => { setPassword(event.target.value); setPasswordError(''); }}
            autoComplete="new-password" minLength={minimum} maxLength={72} required disabled={submitting}
            description={`至少 ${minimum} 个字符、最多 72 个 UTF-8 字节（中文通常占多个字节）。`} error={passwordError} />
          <Input ref={confirmationRef} label="确认密码" type="password" value={confirmation} onChange={event => { setConfirmation(event.target.value); setConfirmationError(''); }}
            autoComplete="new-password" maxLength={72} required disabled={submitting} error={confirmationError} />
          {submitError && <p role="alert" className={styles.error}>{submitError}</p>}
          <Button type="submit" loading={submitting}>创建账号并加入</Button>
        </form>
      </>}
      <div className={styles.actions}>
        {token && <Button variant="secondary" onClick={close}>关闭邀请</Button>}
        <Link className={styles.link} to="/login" onClick={close}>前往登录</Link>
      </div>
    </main>
  </StudioUiScope>;
}
