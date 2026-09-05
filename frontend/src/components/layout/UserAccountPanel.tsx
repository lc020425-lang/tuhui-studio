import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Gauge, KeyRound, LockKeyhole, LogOut, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { changeUserPassword, CurrentUserProfile, getCurrentUser } from '../../api';
import { useAdminStore, useUserStore } from '../../store';
import { useNavigate } from 'react-router-dom';

const PROFILE_REFRESH_MS = 8_000;

export function UserAccountPanel({ compact = false }: { compact?: boolean }) {
  const [profile, setProfile] = useState<CurrentUserProfile | null>(null);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const profileRequestVersion = useRef(0);
  const token = useUserStore(state => state.token);
  const username = useUserStore(state => state.username);
  const applyProfile = useUserStore(state => state.applyProfile);
  const logout = useUserStore(state => state.logout);
  const adminToken = useAdminStore(state => state.token);
  const logoutAdmin = useAdminStore(state => state.logout);
  const navigate = useNavigate();

  const loadProfile = useCallback(async () => {
    if (!token) return;
    const version = ++profileRequestVersion.current;
    const expectedToken = token;
    try {
      const nextProfile = await getCurrentUser();
      if (version !== profileRequestVersion.current) return;
      if (!applyProfile(expectedToken, nextProfile)) return;
      setProfile(nextProfile);
    } catch {
      // The shared API interceptor handles invalid sessions; a transient request
      // failure should leave the latest known allowance visible.
    }
  }, [applyProfile, token]);

  useEffect(() => {
    profileRequestVersion.current += 1;
    setProfile(null);
    if (!token) return;
    void loadProfile();
    const interval = window.setInterval(() => void loadProfile(), PROFILE_REFRESH_MS);
    return () => {
      profileRequestVersion.current += 1;
      window.clearInterval(interval);
    };
  }, [loadProfile, token]);

  const closePasswordDialog = () => {
    if (savingPassword) return;
    setPasswordDialogOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const submitPasswordChange = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error('两次输入的新密码不一致');
      return;
    }
    if (newPassword === currentPassword) {
      toast.error('新密码不能与当前密码相同');
      return;
    }

    const expectedToken = token;
    if (!expectedToken) return;
    setSavingPassword(true);
    try {
      await changeUserPassword(currentPassword, newPassword);
      if (useUserStore.getState().token !== expectedToken) return;
      toast.success('密码已更新，请使用新密码重新登录');
      logout();
      logoutAdmin();
      navigate('/login', { replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '密码更新失败');
    } finally {
      setSavingPassword(false);
    }
  };

  const used = profile?.quota.used ?? 0;
  const limit = profile?.quota.limit ?? profile?.dailyGenerationQuota ?? 0;
  const remaining = profile?.quota.remaining ?? Math.max(0, limit - used);
  const consumedPercent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;

  return (
    <>
      <section className={`${compact ? 'account-header-quota' : 'mt-3 border-t border-surface-border/50 px-5 pt-3'}`} aria-label="账户额度">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--theme-text-muted)' }}>
            <Gauge size={15} style={{ color: 'var(--theme-primary-soft)' }} />今日额度
          </span>
          <span className="tabular-nums font-medium" style={{ color: 'var(--theme-text-soft)' }}>{used}/{limit}</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden" style={{ borderRadius: 4, background: 'color-mix(in srgb, var(--theme-border) 66%, transparent)' }}>
          <div
            className="h-full transition-[width] duration-300"
            style={{ width: `${consumedPercent}%`, background: consumedPercent >= 90 ? '#d97777' : 'var(--theme-primary)' }}
          />
        </div>
        <p className="mt-1.5 text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>今日还可生成 {remaining} 次</p>
      </section>

      <div className={`${compact ? 'account-header-actions' : 'mt-3 flex items-center gap-2 border-t border-surface-border/50 px-5 pt-3 md:mt-4'}`}>
        <span className="min-w-0 flex-1 truncate text-xs" style={{ color: 'var(--theme-text-soft)' }} title={username || ''}>{username}</span>
        {!adminToken && (
          <button
            type="button"
            onClick={() => setPasswordDialogOpen(true)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-white/5"
            style={{ color: 'var(--theme-text-muted)' }}
            aria-label="修改密码"
            title="修改密码"
          >
            <KeyRound size={15} />
          </button>
        )}
        <button
          type="button"
          onClick={() => { logout(); logoutAdmin(); navigate('/login', { replace: true }); }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-white/5"
          style={{ color: 'var(--theme-text-muted)' }}
          aria-label="退出用户账户"
          title="退出登录"
        >
          <LogOut size={15} />
        </button>
      </div>

      {passwordDialogOpen && createPortal(
        <div
          className="theme-portal fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onMouseDown={closePasswordDialog}
          role="dialog"
          aria-modal="true"
          aria-label="修改账户密码"
        >
          <form
            onSubmit={event => void submitPasswordChange(event)}
            onMouseDown={event => event.stopPropagation()}
            className="w-full max-w-md border p-5 shadow-2xl"
            style={{ borderRadius: 8, borderColor: 'var(--theme-border)', background: 'var(--theme-panel-strong)' }}
          >
            <header className="mb-5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <LockKeyhole size={18} style={{ color: 'var(--theme-primary-soft)' }} />
                <h2 className="text-base font-semibold" style={{ color: 'var(--theme-text)' }}>修改密码</h2>
              </div>
              <button type="button" onClick={closePasswordDialog} disabled={savingPassword} className="btn-ghost p-1.5" aria-label="关闭" title="关闭">
                <X size={16} />
              </button>
            </header>

            <div className="space-y-3">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>当前密码</span>
                <input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} className="input-field h-10 text-sm" autoComplete="current-password" maxLength={72} required />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>新密码</span>
                <input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} className="input-field h-10 text-sm" autoComplete="new-password" minLength={8} maxLength={72} required />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>确认新密码</span>
                <input type="password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} className="input-field h-10 text-sm" autoComplete="new-password" minLength={8} maxLength={72} required />
              </label>
            </div>

            <div className="mt-5 flex justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--theme-border)' }}>
              <button type="button" onClick={closePasswordDialog} disabled={savingPassword} className="btn-ghost px-3 py-2 text-sm">取消</button>
              <button type="submit" disabled={savingPassword} className="btn-primary flex min-w-24 items-center justify-center gap-2 px-4 py-2 text-sm">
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
