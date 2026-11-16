import { FormEvent, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Eye, EyeOff, LoaderCircle, Lock, ShieldCheck, UserRound, Wand2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { userLogin } from '../api';
import { usePublicSiteConfig } from '../hooks/usePublicSiteConfig';
import { ApplicationEditionBadge } from '../components/common/ApplicationEditionBadge';
import { AnnouncementSheet } from '../components/layout/AnnouncementSheet';
import { announcementSeen, markAnnouncementSeen, readAnnouncement } from '../components/layout/announcement';
import { useAdminStore, useUserStore } from '../store';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import type { UserPermissions } from '../api';
import { firstAllowedPath } from '../userPermissions';
import { platformName } from '../branding';
import { BrandLogo } from '../components/common/BrandLogo';

const REDIRECT_PERMISSIONS: Record<string, keyof UserPermissions> = {
  '/gallery': 'canUseGallery',
};

function safeLoginRedirect(requested: string | null, isAdmin: boolean, permissions: UserPermissions | null): string {
  // When permissions are not loaded yet, the authenticated index route delegates to UserRoute.
  const fallback = permissions ? firstAllowedPath(permissions) : '/';
  if (!requested || !requested.startsWith('/') || requested.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(requested)) return fallback;
  try {
    const rawPath = requested.split(/[?#]/, 1)[0];
    // Do not let URL/router decoding turn a permitted-looking path into a login/admin loop.
    const decoded = decodeURIComponent(rawPath);
    if (/[\\%\u0000-\u0020\u007f]/.test(decoded) || decoded.startsWith('//') || /%2f/i.test(rawPath)) return fallback;
    const url = new URL(requested, 'https://internal.invalid');
    if (url.origin !== 'https://internal.invalid') return fallback;
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '').toLowerCase() || '/';
    if (path === '/login' || path.startsWith('/login/') || path === '/admin/login' || path.startsWith('/admin/login/')) return fallback;
    if (/^\/(?:admin(?:\/|$)|admin-embedded(?:\/|$)|platform-admin(?:\/|$))/.test(path)) {
      if (!isAdmin) return '/no-access';
      if (!['/admin', '/admin/dashboard', '/admin-embedded', '/platform-admin'].includes(path)) return fallback;
      return url.pathname + url.search + url.hash;
    }
    if (path === '/image-compress' || path === '/product-suite') return '/image-compress' + url.search + url.hash;
    if (path === '/' || path === '/no-access') return url.pathname + url.search + url.hash;
    const permission: keyof UserPermissions | undefined = /^\/(?:workspace|agent|mask-edit|video)$/.test(path)
      ? 'canUseWorkspace'
      : REDIRECT_PERMISSIONS[path];
    if (!permission || (permissions && !permissions[permission])) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

export function UserLoginPage() {
  const site = usePublicSiteConfig();
  const [searchParams, setSearchParams] = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rememberAccount, setRememberAccount] = useState(false);
  const [helloUser, setHelloUser] = useState('');
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const loginAttempt = useRef(0);
  const token = useUserStore(state => state.token);
  const pendingRedirect = Boolean(token && token === pendingToken);
  const permissions = useUserStore(state => state.permissions);
  const adminToken = useAdminStore(state => state.token);
  const setAuth = useUserStore(state => state.setAuth);
  const setAdminAuth = useAdminStore(state => state.setAuth);
  const clearAdminAuth = useAdminStore(state => state.logout);
  const navigate = useNavigate();
  const announcement = readAnnouncement(site.config);
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const requestedRedirect = searchParams.get('redirect');
  const sessionExpired = searchParams.get('reason') === 'session_expired';
  const isAdminEntry = Boolean(requestedRedirect && /^\/admin(?:\/|$)/i.test(requestedRedirect));
  const redirect = safeLoginRedirect(requestedRedirect, Boolean(adminToken), permissions);

  useEffect(() => {
    try {
      const savedUsername = localStorage.getItem('ai-draw-remembered-username');
      if (savedUsername) {
        setUsername(savedUsername);
        setRememberAccount(true);
      }
    } catch { /* Browser storage can be disabled. */ }
  }, []);

  useEffect(() => {
    if (sessionExpired) setError('登录状态已失效，请重新登录');
  }, [sessionExpired]);

  const selectEntryMode = (targetAdmin: boolean) => {
    const next = new URLSearchParams(searchParams);
    next.delete('reason');
    if (targetAdmin) {
      next.set('redirect', '/admin/dashboard');
    } else {
      next.delete('redirect');
    }
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    if (announcement && !announcementSeen(announcement.revision)) setAnnouncementOpen(true);
  }, [announcement?.revision]);

  const closeAnnouncement = () => {
    if (announcement) markAnnouncementSeen(announcement.revision);
    setAnnouncementOpen(false);
  };

  useEffect(() => () => { loginAttempt.current += 1; }, []);

  if (token && !pendingRedirect) return <Navigate to={redirect} replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (loading || pendingRedirect) return;
    const attempt = ++loginAttempt.current;
    const expectedUserToken = useUserStore.getState().token;
    const expectedAdminToken = useAdminStore.getState().token;
    const isCurrent = () => attempt === loginAttempt.current
      && useUserStore.getState().token === expectedUserToken
      && useAdminStore.getState().token === expectedAdminToken;
    setError('');
    setLoading(true);
    try {
      const session = await userLogin(username.trim(), password);
      if (!isCurrent()) return;
      setLoading(false);
      setHelloUser(session.username);
      setPendingToken(session.token);
      try {
        if (rememberAccount) localStorage.setItem('ai-draw-remembered-username', username.trim());
        else localStorage.removeItem('ai-draw-remembered-username');
      } catch { /* Remembering the account is optional. */ }
      setAuth(session.token, session.username);
      if (session.isAdmin && session.adminToken) {
        setAdminAuth(session.adminToken, session.username);
      } else {
        clearAdminAuth();
      }
      toast.success(session.isAdmin ? '管理员登录成功' : '登录成功');
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '';
      setError(/status code|Network Error|timeout of/i.test(message) ? '登录服务暂时不可用，请稍后重试' : message || '登录失败');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  return (
    <div className="user-login-shell">
      <header className="login-header">
        <div className="login-brand"><BrandLogo size={32} /><span>{platformName(site.config.site_name)}</span></div>
        <div className="login-header-actions">
          <button
            type="button"
            className={`login-admin-entry${isAdminEntry ? ' active' : ''}`}
            onClick={() => selectEntryMode(!isAdminEntry)}
            aria-pressed={isAdminEntry}
          >
            {isAdminEntry ? <><Wand2 size={14} />返回创作入口</> : <><ShieldCheck size={14} />管理员入口</>}
          </button>
          <ThemeModeControl />
        </div>
      </header>
      <motion.main
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        className="login-card"
      >
        <div className="login-intro">
          <ApplicationEditionBadge profile={site.profile} loading={site.loading} error={site.error} onRetry={() => void site.reload()} />
          <div className="login-mark">
            {isAdminEntry ? <ShieldCheck size={22} /> : <Wand2 size={22} />}
          </div>
          <h1 className="login-title">欢迎回来</h1>
          <p className="login-description">
            {site.profile?.edition === 'personal' ? '使用站点拥有者账户登录个人创作工作台' : isAdminEntry ? '登录管理员账户进入后台管理系统' : '登录账户继续进入视觉创作工作台'}
          </p>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[var(--theme-text-soft)]">用户名</span>
            <span className="relative block">
              <UserRound size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--theme-text-faint)]" />
              <input
                value={username}
                disabled={loading || pendingRedirect}
                onChange={event => setUsername(event.target.value)}
                className="input-field pl-10"
                name="username"
                autoFocus
                minLength={1}
                maxLength={64}
                autoComplete="username"
                required
              />
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[var(--theme-text-soft)]">密码</span>
            <span className="relative block">
              <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--theme-text-faint)]" />
              <input
                type={showPassword ? 'text' : 'password'}
                disabled={loading || pendingRedirect}
                value={password}
                onChange={event => setPassword(event.target.value)}
                className="input-field pl-10 pr-12"
                name="password"
                minLength={1}
                maxLength={72}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(value => !value)}
                className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-[var(--theme-text-faint)] transition-colors hover:text-[var(--theme-text)]"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                title={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
          </label>

          <div className="login-options">
            <label className="login-remember">
              <input
                type="checkbox"
                checked={rememberAccount}
                disabled={loading || pendingRedirect}
                onChange={event => setRememberAccount(event.target.checked)}
              />
              <span>记住账号</span>
            </label>
            <span className="login-password-note">密码由浏览器密码管理器保管</span>
          </div>

          {error && (
            <p
              role="alert"
              className="login-error rounded-[10px] border px-3 py-2 text-xs leading-5"
              style={{
                color: 'var(--status-danger)',
                borderColor: 'color-mix(in srgb, var(--status-danger) 35%, transparent)',
                background: 'color-mix(in srgb, var(--status-danger) 8%, transparent)',
              }}
            >
              {error}
            </p>
          )}

          <button type="submit" disabled={loading || pendingRedirect || !username.trim() || !password} className="btn-primary login-submit-button">
            {loading ? <><LoaderCircle size={16} className="animate-spin" />正在验证</> : <>继续进入<ArrowRight size={15} /></>}
          </button>
        </form>
      </motion.main>
      <footer className="login-footer">{platformName(site.config.site_name)} · {new Date().getFullYear()}</footer>
      {announcementOpen && announcement && (
        <AnnouncementSheet title={announcement.title} content={announcement.content} onClose={closeAnnouncement} />
      )}
      <AnimatePresence>
        {pendingRedirect && <AppleHelloOverlay userName={helloUser || username} onComplete={() => {
          if (useUserStore.getState().token !== pendingToken) return;
          try { sessionStorage.setItem(`ai-draw-hello-seen:${helloUser || username}`, '1'); } catch { /* Optional animation preference. */ }
          setPendingToken(null);
          navigate(redirect, { replace: true });
        }} />}
      </AnimatePresence>
    </div>
  );
}
