import { FormEvent, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, ArrowRight, Check, Eye, EyeOff, LoaderCircle, Lock, UserRound } from 'lucide-react';
import toast from 'react-hot-toast';
import { userLogin } from '../api';
import {
  clearRememberedCredentials,
  loadRememberedCredentials,
  saveRememberedCredentials,
} from '../core/auth/rememberCredentials';
import { usePublicSiteConfig } from '../hooks/usePublicSiteConfig';
import { ApplicationEditionBadge } from '../components/common/ApplicationEditionBadge';
import { AnnouncementSheet } from '../components/layout/AnnouncementSheet';
import { announcementSeen, markAnnouncementSeen, readAnnouncement } from '../components/layout/announcement';
import { useAdminStore, useUserStore } from '../store';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import type { UserPermissions } from '../api';
import { featureRegistry } from '../modules';
import { firstAllowedPath } from '../userPermissions';
import { PLATFORM_ENGLISH_NAME, platformName } from '../branding';
import { BrandLogo } from '../components/common/BrandLogo';
import '../styles/login.css';

const STUDIO_CAPABILITIES = [
  { index: '01', label: '商品出图' },
  { index: '02', label: 'AI 助手' },
  { index: '03', label: '蒙版精修' },
  { index: '04', label: '视频创作' },
  { index: '05', label: '资产画廊' },
] as const;

function safeLoginRedirect(
  requested: string | null,
  isAdmin: boolean,
  permissions: UserPermissions | null,
  canvasEnabled = false,
): string {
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
    if (path === '/product-suite') return '/image-compress' + url.search + url.hash;
    if (path === '/') return url.pathname + url.search + url.hash;
    if (!featureRegistry.canAccessPath(path, { permissions, isAdmin, canvasEnabled }, { allowPendingPermissions: permissions === null })) {
      return fallback;
    }
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

export function UserLoginPage() {
  const site = usePublicSiteConfig();
  const [initialRemembered] = useState(() => loadRememberedCredentials());
  const [username, setUsername] = useState(() => initialRemembered?.username ?? '');
  const [password, setPassword] = useState(() => initialRemembered?.password ?? '');
  const [rememberPassword, setRememberPassword] = useState(() => Boolean(initialRemembered));
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [helloUser, setHelloUser] = useState('');
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [dismissedAnnouncementRevision, setDismissedAnnouncementRevision] = useState('');
  const loginAttempt = useRef(0);
  const token = useUserStore(state => state.token);
  const pendingRedirect = Boolean(token && token === pendingToken);
  const permissions = useUserStore(state => state.permissions);
  const adminToken = useAdminStore(state => state.token);
  const setAuth = useUserStore(state => state.setAuth);
  const setAdminAuth = useAdminStore(state => state.setAuth);
  const clearAdminAuth = useAdminStore(state => state.logout);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const announcement = readAnnouncement(site.config);
  const announcementOpen = Boolean(
    announcement
    && dismissedAnnouncementRevision !== announcement.revision
    && !announcementSeen(announcement.revision),
  );
  const requestedRedirect = searchParams.get('redirect');
  const canvasEnabled = site.config.infinite_canvas_enabled === 'true';
  const redirect = safeLoginRedirect(requestedRedirect, Boolean(adminToken), permissions, canvasEnabled);
  const siteName = platformName(site.config.site_name);
  const isPersonal = site.profile?.edition === 'personal';
  const year = new Date().getFullYear();

  const closeAnnouncement = () => {
    if (announcement) {
      markAnnouncementSeen(announcement.revision);
      setDismissedAnnouncementRevision(announcement.revision);
    }
  };

  useEffect(() => () => { loginAttempt.current += 1; }, []);

  if (token && !pendingRedirect) return <Navigate to={redirect} replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (loading || pendingRedirect) return;
    const trimmedUsername = username.trim();
    if (!trimmedUsername || !password) {
      setError('请输入用户名和密码');
      return;
    }
    const attempt = ++loginAttempt.current;
    const expectedUserToken = useUserStore.getState().token;
    const expectedAdminToken = useAdminStore.getState().token;
    const isCurrent = () => attempt === loginAttempt.current
      && useUserStore.getState().token === expectedUserToken
      && useAdminStore.getState().token === expectedAdminToken;
    setError('');
    setLoading(true);
    try {
      const session = await userLogin(trimmedUsername, password);
      if (!isCurrent()) return;
      if (rememberPassword) {
        saveRememberedCredentials(trimmedUsername, password);
      } else {
        clearRememberedCredentials();
      }
      setLoading(false);
      setHelloUser(session.username);
      setPendingToken(session.token);
      setAuth(session.token, session.username);
      if (session.isAdmin && session.adminToken) {
        setAdminAuth(session.adminToken, session.username);
      } else {
        clearAdminAuth();
      }
      toast.success(session.isAdmin ? '管理员登录成功' : '登录成功');
    } catch (err) {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : '';
      setError(/status code|Network Error|timeout of/i.test(message) ? '登录服务暂时不可用，请稍后重试' : message || '登录失败');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  return (
    <div className="user-login-shell">
      <aside className="login-atelier" aria-label="图绘视觉创作平台展示">
        <div className="login-atelier-grid" aria-hidden="true" />
        <div className="login-atelier-glow" aria-hidden="true" />

        <div className="login-atelier-top">
          <div className="login-brand-lockup">
            <span className="login-brand-tile">
              <BrandLogo size={26} />
            </span>
            <span className="login-brand-text">
              <span className="login-brand-name">{siteName}</span>
              <span className="login-brand-divider" aria-hidden="true" />
              <span className="login-brand-en">{PLATFORM_ENGLISH_NAME} STUDIO</span>
            </span>
          </div>
        </div>

        <motion.div
          className="login-atelier-center"
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.52, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="login-editorial-head">
            <span className="login-eyebrow">
              <span className="login-eyebrow-dot" aria-hidden="true" />
              01 / COMMERCE VISUAL STUDIO
            </span>
            <h2 className="login-display-title">
              让每一帧商品光影，
              <br />
              始于精准视觉构图。
            </h2>
            <p className="login-display-lead">
              将商品出图、AI 助手、蒙版局部精修、视频生成与画廊资产管理凝聚在同一方自部署视觉工作台。
            </p>
          </div>

          <div className="login-specimen" aria-hidden="true">
            <div className="login-specimen-hud">
              <span className="login-specimen-hud-left">
                <span>FRAME</span>
                <span>1:1 · 3:4 · 16:9</span>
              </span>
              <span>4K LANCZOS3 · WORKER QUEUE</span>
            </div>

            <div className="login-specimen-canvas">
              <span className="login-reticle-corner tl" />
              <span className="login-reticle-corner tr" />
              <span className="login-reticle-corner bl" />
              <span className="login-reticle-corner br" />

              <svg
                viewBox="0 0 460 176"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="login-specimen-svg"
              >
                <defs>
                  <radialGradient id="tuhuiSoftbox" cx="50%" cy="46%" r="48%">
                    <stop offset="0%" stopColor="#748ffc" stopOpacity="0.34" />
                    <stop offset="52%" stopColor="#5c7cfa" stopOpacity="0.11" />
                    <stop offset="100%" stopColor="#5c7cfa" stopOpacity="0" />
                  </radialGradient>
                  <linearGradient id="tuhuiCardStroke" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.32" />
                    <stop offset="100%" stopColor="#9bb2ff" stopOpacity="0.08" />
                  </linearGradient>
                  <linearGradient id="tuhuiPedestal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#ffffff" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {/* Golden-ratio optical guide lines */}
                <line x1="20" y1="88" x2="440" y2="88" stroke="#ffffff" strokeOpacity="0.1" strokeDasharray="3 5" />
                <line x1="230" y1="12" x2="230" y2="164" stroke="#ffffff" strokeOpacity="0.1" strokeDasharray="3 5" />

                {/* Diffused studio softbox halo */}
                <ellipse cx="230" cy="86" rx="146" ry="74" fill="url(#tuhuiSoftbox)" />

                {/* Back 16:9 widescreen composition frame */}
                <rect x="40" y="34" width="138" height="84" rx="8" fill="#ffffff" fillOpacity="0.036" stroke="#ffffff" strokeOpacity="0.2" />
                <text x="52" y="51" fill="#a8bcff" fillOpacity="0.86" fontSize="8.5" fontFamily="ui-monospace, monospace">16:9 · VIDEO</text>
                <line x1="52" y1="96" x2="128" y2="96" stroke="#ffffff" strokeOpacity="0.26" strokeWidth="1.5" strokeLinecap="round" />
                <line x1="52" y1="104" x2="98" y2="104" stroke="#ffffff" strokeOpacity="0.15" strokeWidth="1.5" strokeLinecap="round" />

                {/* Right 3:4 detail portrait frame */}
                <rect x="304" y="22" width="106" height="130" rx="8" fill="#ffffff" fillOpacity="0.036" stroke="#ffffff" strokeOpacity="0.2" />
                <text x="315" y="39" fill="#a8bcff" fillOpacity="0.86" fontSize="8.5" fontFamily="ui-monospace, monospace">3:4 · DETAIL</text>
                <circle cx="357" cy="88" r="25" stroke="#ffffff" strokeOpacity="0.24" strokeDasharray="2 3" />
                <circle cx="357" cy="88" r="10.5" fill="#748ffc" fillOpacity="0.28" stroke="#a8bcff" strokeOpacity="0.72" />

                {/* Center hero 1:1 product studio frame */}
                <rect x="164" y="16" width="132" height="142" rx="10" fill="#151926" fillOpacity="0.94" stroke="url(#tuhuiCardStroke)" strokeWidth="1.25" />
                <text x="177" y="33" fill="#e5eaf5" fillOpacity="0.88" fontSize="8.5" fontFamily="ui-monospace, monospace">1:1 · HERO SHOT</text>
                {/* Minimalist studio product cylinder & soft rim */}
                <ellipse cx="230" cy="128" rx="36" ry="8.5" fill="#5c7cfa" fillOpacity="0.26" />
                <rect x="205" y="62" width="50" height="62" rx="12" fill="url(#tuhuiPedestal)" stroke="#ffffff" strokeOpacity="0.4" />
                <path d="M214 62V55C214 51.686 216.686 49 220 49H240C243.314 49 246 51.686 246 55V62" stroke="#a8bcff" strokeOpacity="0.82" strokeWidth="1.5" />
                <line x1="215" y1="84" x2="245" y2="84" stroke="#ffffff" strokeOpacity="0.28" />
                <circle cx="230" cy="97" r="3.8" fill="#8ca3ff" />
                {/* Focal crosshair */}
                <circle cx="230" cy="89" r="39" stroke="#a8bcff" strokeOpacity="0.3" strokeWidth="1" />
              </svg>
            </div>

            <div className="login-specimen-strip">
              {STUDIO_CAPABILITIES.map(item => (
                <div key={item.index} className="login-specimen-cell">
                  <span className="login-specimen-index">{item.index}</span>
                  <span className="login-specimen-label">{item.label}</span>
                </div>
              ))}
            </div>
          </div>
        </motion.div>

        <div className="login-atelier-bottom">
          <span>{siteName} · {year}</span>
          <span className="login-atelier-spec">
            {isPersonal ? 'PERSONAL STUDIO EDITION' : 'TEAM STUDIO EDITION'}
          </span>
        </div>
      </aside>

      <main className="login-plane">
        <header className="login-plane-top">
          <div className="login-mobile-brand">
            <BrandLogo size={26} />
            <span>{siteName}</span>
          </div>
          <ThemeModeControl />
        </header>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          className="login-plane-body"
        >
          <div className="login-edition-slot">
            <ApplicationEditionBadge
              profile={site.profile}
              loading={site.loading}
              error={site.error}
              onRetry={() => void site.reload()}
            />
          </div>

          <div className="login-form-header">
            <h1 className="login-form-title">登录创作工作台</h1>
            <p className="login-form-subtitle">
              {isPersonal
                ? '使用站点拥有者账户登录个人创作工作台'
                : '输入账户凭据，继续你的电商视觉创作任务'}
            </p>
          </div>

          <form onSubmit={submit} className="login-form">
            <label className="login-field">
              <span className="login-field-label">用户名</span>
              <span className="login-input-wrap">
                <UserRound size={16} className="login-input-icon" aria-hidden="true" />
                <input
                  value={username}
                  disabled={loading || pendingRedirect}
                  onChange={event => setUsername(event.target.value)}
                  className="login-input"
                  placeholder="请输入账户名"
                  autoFocus
                  minLength={1}
                  maxLength={64}
                  autoComplete="username"
                  required
                />
              </span>
            </label>

            <label className="login-field">
              <span className="login-field-label">密码</span>
              <span className="login-input-wrap">
                <Lock size={16} className="login-input-icon" aria-hidden="true" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  disabled={loading || pendingRedirect}
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                  className="login-input has-trailing"
                  placeholder="请输入登录密码"
                  minLength={1}
                  maxLength={72}
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(value => !value)}
                  className="login-eye-btn"
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  title={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </span>
            </label>

            <div className="login-options-row">
              <label className="login-remember">
                <input
                  type="checkbox"
                  checked={rememberPassword}
                  disabled={loading || pendingRedirect}
                  onChange={event => {
                    const next = event.target.checked;
                    setRememberPassword(next);
                    if (!next) {
                      clearRememberedCredentials();
                    }
                  }}
                  className="login-remember-input"
                />
                <span className="login-remember-box" aria-hidden="true">
                  <Check size={11} strokeWidth={3} />
                </span>
                <span className="login-remember-text">记住密码</span>
              </label>
              <span className="login-session-note">每次新开网页需验证进入</span>
            </div>

            {error && (
              <p role="alert" className="login-error-alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{error}</span>
              </p>
            )}

            <button
              type="submit"
              disabled={loading || pendingRedirect}
              className="login-submit-cta"
            >
              {loading ? (
                <>
                  <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                  <span>正在验证</span>
                </>
              ) : (
                <>
                  <span>继续进入</span>
                  <ArrowRight size={15} className="login-submit-arrow" aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          <p className="login-plane-hint">
            {isPersonal
              ? '当前实例处于个人版模式，仅允许站点拥有者账号登录。'
              : '账户由站点管理员统一开通与分配权限，如需重置密码请联系管理员。'}
          </p>
        </motion.div>

        <footer className="login-plane-footer">{siteName} · {year}</footer>
      </main>

      {announcementOpen && announcement && (
        <AnnouncementSheet title={announcement.title} content={announcement.content} onClose={closeAnnouncement} />
      )}
      <AnimatePresence>
        {pendingRedirect && <AppleHelloOverlay userName={helloUser || username} onComplete={() => {
          if (useUserStore.getState().token !== pendingToken) return;
          sessionStorage.setItem(`ai-draw-hello-seen:${helloUser || username}`, '1');
          setPendingToken(null);
          navigate(redirect, { replace: true });
        }} />}
      </AnimatePresence>
    </div>
  );
}
