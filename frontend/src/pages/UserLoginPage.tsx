import { FormEvent, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, ArrowRight, Check, Clock3, Eye, EyeOff, LoaderCircle, Lock, Mail, UserRound } from 'lucide-react';
import toast from 'react-hot-toast';
import { userLogin, userRegister } from '../api';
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

const EMAIL_PREFIX_PATTERN = /^[a-z0-9](?:[a-z0-9_.-]{0,46}[a-z0-9])?$/;
const EMAIL_DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isValidEmailDomainWithAt(domainWithAt: string): boolean {
  if (!domainWithAt.startsWith('@') || domainWithAt.length < 4 || domainWithAt.length > 254) return false;
  const labels = domainWithAt.slice(1).split('.');
  return labels.length >= 2 && labels.every(label => EMAIL_DOMAIN_LABEL_PATTERN.test(label));
}

function normalizeRegisterDomain(raw?: string): string {
  const trimmed = (raw || '').trim().toLowerCase();
  if (!trimmed) return '';
  const withAt = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
  return isValidEmailDomainWithAt(withAt) ? withAt : '';
}

function stripRegisterDomain(value: string, domain: string): string {
  if (!domain) return value;
  const trimmed = value.trim();
  return trimmed.toLowerCase().endsWith(domain)
    ? trimmed.slice(0, -domain.length)
    : value;
}

function isValidStandardEmail(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized.length < 5 || normalized.length > 64) return false;
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0 || atIndex !== normalized.lastIndexOf('@')) return false;
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex);
  return EMAIL_PREFIX_PATTERN.test(local) && !local.includes('..') && isValidEmailDomainWithAt(domain);
}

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
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState(() => initialRemembered?.username ?? '');
  const [password, setPassword] = useState('');
  const [rememberUsername, setRememberUsername] = useState(() => Boolean(initialRemembered));
  const [showPassword, setShowPassword] = useState(false);
  const [regPrefix, setRegPrefix] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [showRegConfirmPassword, setShowRegConfirmPassword] = useState(false);
  const [pendingApprovalAccount, setPendingApprovalAccount] = useState('');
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
  const registerEmailDomain = normalizeRegisterDomain(site.config.register_email_domain);
  const registerAutoApprove = site.config.register_auto_approve === 'true';
  const isPersonal = site.profile?.edition === 'personal';
  const effectiveMode = isPersonal ? 'login' : authMode;
  const normalizedPreviewPrefix = stripRegisterDomain(regPrefix, registerEmailDomain).trim().toLowerCase();
  const passwordMismatchLive = regConfirmPassword.length > 0 && regPassword !== regConfirmPassword;
  const year = new Date().getFullYear();

  const switchAuthMode = (next: 'login' | 'register') => {
    if (loading || pendingRedirect) return;
    setAuthMode(next);
    setError('');
  };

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
      if (rememberUsername) {
        saveRememberedCredentials(trimmedUsername);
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

  const submitRegister = async (event: FormEvent) => {
    event.preventDefault();
    if (loading || pendingRedirect || isPersonal) return;
    let registerAccountInput = '';
    if (registerEmailDomain) {
      const normalizedPrefix = stripRegisterDomain(regPrefix, registerEmailDomain).trim().toLowerCase();
      if (!normalizedPrefix) {
        setError('请输入自定义邮箱前缀');
        return;
      }
      if (!EMAIL_PREFIX_PATTERN.test(normalizedPrefix) || normalizedPrefix.includes('..')) {
        setError('邮箱前缀仅支持 1-48 位字母、数字、点(.)、下划线(_)和短横线(-)，且需以字母或数字开头和结尾');
        return;
      }
      registerAccountInput = normalizedPrefix;
    } else {
      const normalizedEmail = regPrefix.trim().toLowerCase();
      if (!normalizedEmail) {
        setError('请输入邮箱地址');
        return;
      }
      if (!isValidStandardEmail(normalizedEmail)) {
        setError('请输入有效的邮箱地址（如 name@example.com，最长 64 位）');
        return;
      }
      registerAccountInput = normalizedEmail;
    }
    if (regPassword.length < 6) {
      setError('密码长度至少为 6 位');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('两次输入的密码不一致');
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
      const result = await userRegister(registerAccountInput, regPassword, regConfirmPassword);
      if (!isCurrent()) return;
      setLoading(false);
      setRegPrefix('');
      setRegPassword('');
      setRegConfirmPassword('');
      if (!result.pendingApproval && result.token) {
        setPendingApprovalAccount('');
        setHelloUser(result.username);
        setPendingToken(result.token);
        setAuth(result.token, result.username);
        clearAdminAuth();
        toast.success(`注册成功，已自动开通并分配每日 ${result.dailyGenerationQuota ?? 50} 次额度`);
        return;
      }
      if (!result.pendingApproval) {
        setPendingApprovalAccount('');
        setUsername(result.username);
        setPassword('');
        setAuthMode('login');
        toast.success(result.message || '注册成功，请直接登录');
        return;
      }
      setPendingApprovalAccount(result.username);
      setUsername(result.username);
      setPassword('');
      setAuthMode('login');
      toast.success('注册申请已提交，请等待管理员审核');
    } catch (err) {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : '';
      setError(/status code|Network Error|timeout of/i.test(message) ? '注册服务暂时不可用，请稍后重试' : message || '注册失败');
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
            <h1 className="login-form-title">
              {effectiveMode === 'register'
                ? registerAutoApprove ? '快速注册创作工作台账号' : '申请创作工作台账号'
                : '登录创作工作台'}
            </h1>
            <p className="login-form-subtitle">
              {isPersonal
                ? '使用站点拥有者账户登录个人创作工作台'
                : effectiveMode === 'register'
                  ? registerAutoApprove
                    ? registerEmailDomain
                      ? `填写邮箱前缀与密码即可快速注册，免审核自动开通并赠送每日 50 次额度`
                      : '填写邮箱地址与密码即可快速注册，免审核自动开通并赠送每日 50 次额度'
                    : registerEmailDomain
                      ? '填写邮箱前缀与密码提交申请，管理员同意并分配额度后即可使用'
                      : '填写邮箱地址与密码提交申请，管理员同意并分配额度后即可使用'
                  : '输入账户凭据，继续你的电商视觉创作任务'}
            </p>
          </div>

          {!isPersonal && (
            <div className="login-mode-switch" role="tablist" aria-label="登录与注册切换">
              <button
                type="button"
                role="tab"
                aria-selected={effectiveMode === 'login'}
                className={`login-mode-tab${effectiveMode === 'login' ? ' is-active' : ''}`}
                disabled={loading || pendingRedirect}
                onClick={() => switchAuthMode('login')}
              >
                账号登录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveMode === 'register'}
                className={`login-mode-tab${effectiveMode === 'register' ? ' is-active' : ''}`}
                disabled={loading || pendingRedirect}
                onClick={() => switchAuthMode('register')}
              >
                注册账号
              </button>
            </div>
          )}

          {effectiveMode === 'login' ? (
            <form onSubmit={submit} className="login-form">
              {pendingApprovalAccount && (
                <div role="status" className="login-pending-alert">
                  <Clock3 size={16} aria-hidden="true" />
                  <div className="login-pending-alert-body">
                    <strong>注册申请已提交，等待管理员审核</strong>
                    <span>
                      账号 <code>{pendingApprovalAccount}</code> 需管理员同意并分配每日额度后方可登录使用。
                    </span>
                  </div>
                </div>
              )}

              <label className="login-field">
                <span className="login-field-label">用户名</span>
                <span className="login-input-wrap">
                  <UserRound size={16} className="login-input-icon" aria-hidden="true" />
                  <input
                    value={username}
                    disabled={loading || pendingRedirect}
                    onChange={event => setUsername(event.target.value)}
                    className="login-input"
                    placeholder={registerEmailDomain ? `请输入账户名或 ${registerEmailDomain} 邮箱` : '请输入用户名或邮箱账号'}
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
                    checked={rememberUsername}
                    disabled={loading || pendingRedirect}
                    onChange={event => {
                      const next = event.target.checked;
                      setRememberUsername(next);
                      if (!next) {
                        clearRememberedCredentials();
                      }
                    }}
                    className="login-remember-input"
                  />
                  <span className="login-remember-box" aria-hidden="true">
                    <Check size={11} strokeWidth={3} />
                  </span>
                  <span className="login-remember-text">记住账号</span>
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
          ) : (
            <form onSubmit={submitRegister} className="login-form">
              <div className="login-field">
                <div className="login-field-label-row">
                  <label htmlFor="register-email-prefix" className="login-field-label">邮箱账号</label>
                  {registerEmailDomain && normalizedPreviewPrefix && (
                    <span className="login-email-preview" title={`${normalizedPreviewPrefix}${registerEmailDomain}`}>
                      {normalizedPreviewPrefix}{registerEmailDomain}
                    </span>
                  )}
                </div>
                {registerEmailDomain ? (
                  <div className="login-email-group">
                    <Mail size={16} className="login-input-icon" aria-hidden="true" />
                    <input
                      id="register-email-prefix"
                      value={regPrefix}
                      disabled={loading || pendingRedirect}
                      onChange={event => {
                        setRegPrefix(stripRegisterDomain(event.target.value, registerEmailDomain));
                        if (error) setError('');
                      }}
                      className="login-input login-email-prefix-input"
                      placeholder="自定义前缀，如 zhangsan"
                      autoFocus
                      minLength={1}
                      maxLength={48}
                      autoComplete="username"
                      spellCheck={false}
                      autoCapitalize="none"
                      required
                    />
                    <span className="login-email-suffix" aria-label={`固定邮箱后缀 ${registerEmailDomain}`}>
                      {registerEmailDomain}
                    </span>
                  </div>
                ) : (
                  <span className="login-input-wrap">
                    <Mail size={16} className="login-input-icon" aria-hidden="true" />
                    <input
                      id="register-email-prefix"
                      type="email"
                      value={regPrefix}
                      disabled={loading || pendingRedirect}
                      onChange={event => {
                        setRegPrefix(event.target.value);
                        if (error) setError('');
                      }}
                      className="login-input"
                      placeholder="请输入邮箱地址，如 name@example.com"
                      autoFocus
                      minLength={5}
                      maxLength={64}
                      autoComplete="email"
                      spellCheck={false}
                      autoCapitalize="none"
                      required
                    />
                  </span>
                )}
              </div>

              <div className="login-field">
                <label htmlFor="register-password" className="login-field-label">设置密码</label>
                <span className="login-input-wrap">
                  <Lock size={16} className="login-input-icon" aria-hidden="true" />
                  <input
                    id="register-password"
                    type={showRegPassword ? 'text' : 'password'}
                    disabled={loading || pendingRedirect}
                    value={regPassword}
                    onChange={event => {
                      setRegPassword(event.target.value);
                      if (error) setError('');
                    }}
                    className="login-input has-trailing"
                    placeholder="请设置登录密码（至少 6 位）"
                    minLength={6}
                    maxLength={72}
                    autoComplete="new-password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegPassword(value => !value)}
                    className="login-eye-btn"
                    aria-label={showRegPassword ? '隐藏设置密码' : '显示设置密码'}
                    title={showRegPassword ? '隐藏密码' : '显示密码'}
                  >
                    {showRegPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </span>
              </div>

              <div className="login-field">
                <label htmlFor="register-confirm-password" className="login-field-label">确认密码</label>
                <span className="login-input-wrap">
                  <Lock size={16} className="login-input-icon" aria-hidden="true" />
                  <input
                    id="register-confirm-password"
                    type={showRegConfirmPassword ? 'text' : 'password'}
                    disabled={loading || pendingRedirect}
                    value={regConfirmPassword}
                    onChange={event => {
                      setRegConfirmPassword(event.target.value);
                      if (error) setError('');
                    }}
                    className={`login-input has-trailing${passwordMismatchLive ? ' is-invalid' : ''}`}
                    placeholder="请再次输入登录密码"
                    minLength={6}
                    maxLength={72}
                    autoComplete="new-password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegConfirmPassword(value => !value)}
                    className="login-eye-btn"
                    aria-label={showRegConfirmPassword ? '隐藏确认密码' : '显示确认密码'}
                    title={showRegConfirmPassword ? '隐藏确认密码' : '显示确认密码'}
                  >
                    {showRegConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </span>
                {passwordMismatchLive && (
                  <span className="login-field-inline-hint">两次输入的密码不一致</span>
                )}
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
                    <span>{registerAutoApprove ? '正在注册并开通' : '正在提交申请'}</span>
                  </>
                ) : (
                  <>
                    <span>{registerAutoApprove ? '立即注册并登录' : '提交注册申请'}</span>
                    <ArrowRight size={15} className="login-submit-arrow" aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          )}

          {isPersonal ? (
            <p className="login-plane-hint">
              当前实例处于个人版模式，仅允许站点拥有者账号登录。
            </p>
          ) : (
            <div className="login-plane-hint">
              <div className="login-switch-row">
                <span>{effectiveMode === 'register' ? '已有工作台账号？' : '还没有工作台账号？'}</span>
                <button
                  type="button"
                  className="login-switch-link"
                  disabled={loading || pendingRedirect}
                  onClick={() => switchAuthMode(effectiveMode === 'register' ? 'login' : 'register')}
                >
                  {effectiveMode === 'register' ? '返回登录' : '立即注册'}
                </button>
              </div>
              <p className="login-plane-subhint">
                {effectiveMode === 'register'
                  ? registerAutoApprove
                    ? '当前已开启快速注册：提交后免审核自动开通账号，并默认分配每日 50 次生成额度。'
                    : registerEmailDomain
                      ? `提交「前缀${registerEmailDomain}」账号申请后，需管理员同意并分配额度后方可使用。`
                      : '提交邮箱账号申请后，需管理员同意并分配额度后方可使用。'
                  : registerAutoApprove
                    ? '支持自助快速注册（免审核，默认 50 次/日额度）；重置密码请联系管理员。'
                    : '新注册账号需经管理员审核同意并分配额度后使用；重置密码请联系管理员。'}
              </p>
            </div>
          )}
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
