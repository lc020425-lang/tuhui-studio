import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Gauge, KeyRound, LockKeyhole, LogOut, ShieldCheck, User, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { changeUserPassword, CurrentUserProfile, getCurrentUser, updateUserProfile, UserProfileUpdate } from '../../api';
import { clearRememberedCredentialsForUser } from '../../core/auth/rememberCredentials';
import { useAdminStore, useUserStore } from '../../store';
import { useNavigate } from 'react-router-dom';
import { useDialogFocus } from '../../hooks/useDialogFocus';

export function UserAccountPanel({ compact = false }: { compact?: boolean }) {
  const [profile, setProfile] = useState<CurrentUserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [saveProfileError, setSaveProfileError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [menuPosition, setMenuPosition] = useState({ top: 8, right: 8, maxHeight: 380, width: 256 });
  const sessionVersion = useRef(0);
  const profileRequestVersion = useRef(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const token = useUserStore(state => state.token);
  const username = useUserStore(state => state.username);
  const userId = useUserStore(state => state.userId);
  const applyProfile = useUserStore(state => state.applyProfile);
  const logout = useUserStore(state => state.logout);
  const adminToken = useAdminStore(state => state.token);
  const logoutAdmin = useAdminStore(state => state.logout);
  const navigate = useNavigate();
  const isAdmin = Boolean(adminToken);
  const avatarLetter = (username || '?').slice(0, 1).toUpperCase();

  const loadProfile = useCallback(async () => {
    if (!token || useUserStore.getState().token !== token) return;
    const version = ++profileRequestVersion.current;
    const session = sessionVersion.current;
    const expectedToken = token;
    const isCurrent = () => version === profileRequestVersion.current
      && session === sessionVersion.current && useUserStore.getState().token === expectedToken;
    setProfileLoading(true);
    setProfileError('');
    setProfile(null);
    setDisplayName('');
    setEmail('');
    try {
      const nextProfile = await getCurrentUser();
      if (!isCurrent()) return;
      if (!applyProfile(expectedToken, nextProfile)) return;
      setProfile(nextProfile);
      setDisplayName(nextProfile.displayName || '');
      setEmail(nextProfile.email || '');
    } catch (error) {
      if (isCurrent()) setProfileError(error instanceof Error ? error.message : '个人资料加载失败，请重试');
    } finally {
      if (isCurrent()) setProfileLoading(false);
    }
  }, [applyProfile, token]);

  const [prevToken, setPrevToken] = useState(token);
  if (token !== prevToken) {
    setPrevToken(token);
    setProfile(null);
    setProfileLoading(false);
    setProfileError('');
    setDisplayName('');
    setEmail('');
    setSaveProfileError('');
    setSavingProfile(false);
    setMenuOpen(false);
    setProfileDialogOpen(false);
    setPasswordDialogOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setSavingPassword(false);
    setPasswordError('');
  }

  useEffect(() => {
    sessionVersion.current += 1;
    profileRequestVersion.current += 1;
    // Both responsive panels mount. Reads happen only on visible menu/profile actions, never a hidden timer.
    return () => {
      sessionVersion.current += 1;
      profileRequestVersion.current += 1;
    };
  }, [token]);

  const closeProfileDialog = () => {
    if (savingProfile) return;
    setProfileDialogOpen(false);
    triggerRef.current?.focus();
  };

  const closePasswordDialog = () => {
    if (savingPassword) return;
    setPasswordDialogOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
    triggerRef.current?.focus();
  };

  const menuContentRef = useDialogFocus<HTMLDivElement>(menuOpen, () => setMenuOpen(false));
  const profileDialogRef = useDialogFocus<HTMLFormElement>(profileDialogOpen, closeProfileDialog);
  const passwordDialogRef = useDialogFocus<HTMLFormElement>(passwordDialogOpen, closePasswordDialog);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !menuContentRef.current?.contains(target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [menuOpen, menuContentRef]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const positionMenu = () => {
      const rect = menuRef.current?.getBoundingClientRect();
      const availableHeight = Math.max(0, window.innerHeight - 16);
      const height = Math.min(menuContentRef.current?.scrollHeight || 380, availableHeight);
      const top = Math.max(8, Math.min((rect?.bottom || 54) + 6, window.innerHeight - height - 8));
      const width = Math.max(0, Math.min(256, window.innerWidth - 16));
      const right = Math.max(8, Math.min(window.innerWidth - (rect?.right || window.innerWidth - 8), window.innerWidth - width - 8));
      setMenuPosition({ top, right, width, maxHeight: Math.max(0, window.innerHeight - top - 8) });
    };
    positionMenu();
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);
    return () => {
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
    };
  }, [menuOpen, menuContentRef, profile, profileLoading, profileError]);

  const profileChanges: UserProfileUpdate = {};
  if (profile && (displayName.trim() || null) !== (profile.displayName || null)) profileChanges.displayName = displayName.trim() || null;
  if (profile && (email.trim() || null) !== (profile.email || null)) profileChanges.email = email.trim() || null;
  const profileChanged = Object.keys(profileChanges).length > 0;

  const submitProfileChange = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingProfile || profileLoading || !profile || !profileChanged || !token || useUserStore.getState().token !== token) return;
    const expectedToken = token;
    const session = sessionVersion.current;
    const isCurrent = () => session === sessionVersion.current && useUserStore.getState().token === expectedToken;
    profileRequestVersion.current += 1;
    setSavingProfile(true);
    setSaveProfileError('');
    try {
      const updated = await updateUserProfile(profileChanges);
      if (!isCurrent()) return;
      const nextProfile = { ...profile, ...updated };
      if (!applyProfile(expectedToken, nextProfile)) return;
      setProfile(nextProfile);
      setDisplayName(updated.displayName || '');
      setEmail(updated.email || '');
      toast.success('个人资料已更新');
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '个人资料保存失败，请重试';
      setSaveProfileError(message);
      toast.error(message);
    } finally {
      if (isCurrent()) setSavingProfile(false);
    }
  };

  const submitPasswordChange = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingPassword) return;
    setPasswordError('');
    const validationError = newPassword !== confirmPassword ? '两次输入的新密码不一致'
      : newPassword === currentPassword ? '新密码不能与当前密码相同' : '';
    if (validationError) { setPasswordError(validationError); toast.error(validationError); return; }
    const expectedToken = token;
    const expectedAdminToken = adminToken;
    const session = sessionVersion.current;
    const isCurrent = () => session === sessionVersion.current && useUserStore.getState().token === expectedToken;
    if (!expectedToken || !isCurrent()) return;
    setSavingPassword(true);
    try {
      await changeUserPassword(currentPassword, newPassword);
      if (!isCurrent()) return;
      clearRememberedCredentialsForUser(username);
      toast.success('密码已更新，请使用新密码重新登录');
      logout();
      if (useAdminStore.getState().token === expectedAdminToken) logoutAdmin();
      navigate('/login', { replace: true });
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '密码更新失败';
      setPasswordError(message);
      toast.error(message);
    } finally {
      if (isCurrent()) setSavingPassword(false);
    }
  };

  const handleLogout = () => {
    setMenuOpen(false);
    logout(); logoutAdmin();
    navigate('/login', { replace: true });
  };

  const goToAdmin = () => {
    setMenuOpen(false);
    navigate('/admin/dashboard');
  };

  const openProfile = () => {
    triggerRef.current?.focus();
    setMenuOpen(false);
    setSaveProfileError('');
    setProfileDialogOpen(true);
    void loadProfile();
  };
  const openPassword = () => {
    triggerRef.current?.focus();
    setMenuOpen(false);
    setProfileDialogOpen(false);
    setPasswordError('');
    setPasswordDialogOpen(true);
  };

  const used = profile?.quota.used;
  const limit = profile?.quota.limit ?? profile?.dailyGenerationQuota;
  const remaining = profile?.quota.remaining;
  const consumedPercent = limit && used !== undefined ? Math.min(100, Math.round((used / limit) * 100)) : 0;

  return (
    <>
      <div ref={menuRef} className="relative">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => { if (!menuOpen) void loadProfile(); setMenuOpen(v => !v); }}
          className="app-account-trigger"
          aria-label="账户菜单"
          aria-expanded={menuOpen}
          aria-haspopup="menu"
        >
          <span className="app-avatar" style={{ background: 'var(--accent-solid)', color: 'var(--accent-fg)' }}>
            {avatarLetter}
          </span>
          {compact && (
            <ChevronDown size={14} className="hidden shrink-0 transition-transform sm:block" style={{ transform: menuOpen ? 'rotate(180deg)' : '' }} />
          )}
        </button>

        {menuOpen && createPortal(
          <div
            ref={menuContentRef}
            role="menu"
            aria-label="账户菜单"
            tabIndex={-1}
            className="user-avatar-menu menu fixed z-[75] !p-0"
            style={{ ...menuPosition, overflowY: 'auto', overscrollBehavior: 'contain' }}
          >
            <div className="account-menu-head">
              <div className="flex items-center gap-2.5">
                <span className="app-avatar h-9 w-9 text-sm" style={{ background: 'var(--accent-solid)', color: 'var(--accent-fg)' }}>{avatarLetter}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[var(--fg)]">{profile?.displayName || username || '用户'}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-[11.5px] text-[var(--fg-subtle)]">
                    {isAdmin ? <><ShieldCheck size={11} /> 管理员</> : <><User size={11} /> 普通用户</>}
                  </p>
                </div>
              </div>
              <div className="mt-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1 text-[var(--fg-muted)]"><Gauge size={12} />今日额度</span>
                  <span className="tabular font-medium text-[var(--fg)]">{profile ? `${used} / ${limit}` : '— / —'}</span>
                </div>
                {profile && <><div className="progress mt-2"><span style={{ width: `${consumedPercent}%`, background: consumedPercent >= 90 ? 'var(--status-danger)' : undefined }} /></div>
                <p className="mt-1.5 text-[11px] text-[var(--fg-subtle)]">今日还可生成 {remaining} 次</p></>}
                {profileLoading && <p role="status" className="mt-2 animate-pulse text-xs text-[var(--fg-subtle)]">正在读取额度…</p>}
                {profileError && <div className="mt-2 text-xs text-[var(--status-danger)]"><p role="alert">额度暂不可用：{profileError}</p><button type="button" role="menuitem" className="btn-ghost btn-sm mt-1.5" onClick={() => void loadProfile()}>重新加载</button></div>}
              </div>
            </div>

            <div className="p-1.5">
              <button type="button" role="menuitem" onClick={openProfile} className="menu-item">
                <User size={15} />个人资料
              </button>
              <button type="button" role="menuitem" onClick={openPassword} className="menu-item">
                <KeyRound size={15} />修改密码
              </button>
              {isAdmin && (
                <>
                  <div className="menu-separator" />
                  <button type="button" role="menuitem" onClick={goToAdmin} className="menu-item">
                    <ShieldCheck size={15} />管理员后台
                  </button>
                </>
              )}
              <div className="menu-separator" />
              <button type="button" role="menuitem" onClick={handleLogout} className="menu-item is-danger">
                <LogOut size={15} />退出登录
              </button>
            </div>
          </div>,
          document.body,
        )}
      </div>

      {profileDialogOpen && createPortal(
        <div
          className="theme-portal dialog-overlay is-sheet"
          onMouseDown={closeProfileDialog}
          role="dialog"
          aria-modal="true"
          aria-label="个人资料"
        >
          <form
            ref={profileDialogRef}
            tabIndex={-1}
            onSubmit={event => void submitProfileChange(event)}
            aria-busy={profileLoading || savingProfile}
            onMouseDown={e => e.stopPropagation()}
            className="dialog w-full max-w-md"
          >
            <header className="dialog-header">
              <div className="flex min-w-0 items-center gap-3">
                <span className="app-avatar h-10 w-10 text-sm" style={{ background: 'var(--accent-solid)', color: 'var(--accent-fg)' }}>{avatarLetter}</span>
                <div className="min-w-0">
                  <h2 className="dialog-title">个人资料</h2>
                  <p className="dialog-subtitle">{isAdmin ? '管理员账户' : '普通用户'}</p>
                </div>
              </div>
              <button type="button" onClick={closeProfileDialog} disabled={savingProfile} className="icon-btn" aria-label="关闭"><X size={17} /></button>
            </header>

            <div className="dialog-body space-y-4 p-5">
              {profileLoading && <div role="status" aria-label="正在加载个人资料" className="animate-pulse text-xs text-[var(--fg-subtle)]">正在加载个人资料…</div>}
              {profileError && <div className="alert alert-danger flex-col"><p role="alert">{profileError}</p><button type="button" onClick={() => void loadProfile()} className="btn-ghost btn-sm">重新加载</button></div>}
              <div className="grid gap-3">
                <label className="field">
                  <span className="field-label">显示名称</span>
                  <input type="text" value={displayName} onChange={event => { setDisplayName(event.target.value); setSaveProfileError(''); }} disabled={!profile || profileLoading || savingProfile} maxLength={40} autoComplete="nickname" className={`input-field ${profileLoading ? 'skeleton' : ''}`} />
                </label>
                <label className="field">
                  <span className="field-label">邮箱</span>
                  <input type="email" value={email} onChange={event => { setEmail(event.target.value); setSaveProfileError(''); }} disabled={!profile || profileLoading || savingProfile} maxLength={120} autoComplete="email" className={`input-field ${profileLoading ? 'skeleton' : ''}`} />
                </label>
                <p className="field-hint">留空并保存可清除显示名称或邮箱；用户名不可修改。</p>
                {saveProfileError && <p role="alert" className="field-error">{saveProfileError}</p>}
              </div>

              <dl className="account-facts">
                <div><dt>用户名</dt><dd>{username || '-'}</dd></div>
                <div><dt>用户 ID</dt><dd className="tabular">{userId || '-'}</dd></div>
                <div><dt>每日生成额度</dt><dd className="tabular">{limit ?? '—'}</dd></div>
                <div><dt>今日已用</dt><dd className="tabular" style={{ color: consumedPercent >= 90 ? 'var(--status-danger)' : undefined }}>{used === undefined ? '—' : `${used}（${consumedPercent}%）`}</dd></div>
                {profile?.createdAt && <div><dt>注册时间</dt><dd>{new Date(profile.createdAt).toLocaleDateString('zh-CN')}</dd></div>}
              </dl>
            </div>

            <div className="dialog-footer">
              <button type="button" onClick={closeProfileDialog} disabled={savingProfile} className="btn-quiet mr-auto">关闭</button>
              <button type="button" onClick={() => void loadProfile()} disabled={savingProfile || profileLoading || profileChanged} className="btn-ghost">刷新资料</button>
              <button type="button" onClick={openPassword} disabled={savingProfile} className="btn-ghost">
                <KeyRound size={14} />修改密码
              </button>
              <button type="submit" disabled={savingProfile || profileLoading || !profile || !profileChanged} className="btn-primary">{savingProfile ? '保存中' : saveProfileError ? '重试保存' : '保存资料'}</button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {passwordDialogOpen && createPortal(
        <div
          className="theme-portal dialog-overlay is-sheet"
          onMouseDown={closePasswordDialog}
          role="dialog"
          aria-modal="true"
          aria-label="修改账户密码"
        >
          <form
            ref={passwordDialogRef}
            tabIndex={-1}
            aria-busy={savingPassword}
            onSubmit={event => void submitPasswordChange(event)}
            onMouseDown={event => event.stopPropagation()}
            className="dialog w-full max-w-md"
          >
            <header className="dialog-header">
              <div className="flex items-center gap-2.5">
                <LockKeyhole size={18} className="text-[var(--fg-muted)]" />
                <h2 className="dialog-title">修改密码</h2>
              </div>
              <button type="button" onClick={closePasswordDialog} disabled={savingPassword} className="icon-btn" aria-label="关闭"><X size={17} /></button>
            </header>
            <div className="dialog-body grid gap-3 p-5">
              <label className="field">
                <span className="field-label">当前密码</span>
                <input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} disabled={savingPassword} className="input-field" autoComplete="current-password" maxLength={72} required />
              </label>
              <label className="field">
                <span className="field-label">新密码</span>
                <input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} disabled={savingPassword} className="input-field" autoComplete="new-password" minLength={isAdmin ? 12 : 8} maxLength={72} required />
              </label>
              <label className="field">
                <span className="field-label">确认新密码</span>
                <input type="password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} disabled={savingPassword} className="input-field" autoComplete="new-password" minLength={isAdmin ? 12 : 8} maxLength={72} required />
              </label>
              <p className="field-hint">{isAdmin ? '管理员密码至少 12 位' : '密码至少 8 位'}，更新后需要重新登录。</p>
              {passwordError && <p role="alert" className="field-error">{passwordError}</p>}
            </div>
            <div className="dialog-footer">
              <button type="button" onClick={closePasswordDialog} disabled={savingPassword} className="btn-ghost">取消</button>
              <button type="submit" disabled={savingPassword} className="btn-primary min-w-24">
                <KeyRound size={14} />{savingPassword ? '保存中' : '更新密码'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}
    </>
  );
}
