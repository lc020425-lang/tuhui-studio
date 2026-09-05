import { FormEvent, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Eye, EyeOff, LoaderCircle, Lock, UserRound, Wand2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { userLogin } from '../api';
import { useAdminStore, useUserStore } from '../store';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';

export function UserLoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [helloUser, setHelloUser] = useState('');
  const [pendingRedirect, setPendingRedirect] = useState(false);
  const token = useUserStore(state => state.token);
  const setAuth = useUserStore(state => state.setAuth);
  const setAdminAuth = useAdminStore(state => state.setAuth);
  const clearAdminAuth = useAdminStore(state => state.logout);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedRedirect = searchParams.get('redirect') || '/workspace';
  const redirect = requestedRedirect.startsWith('/') && !requestedRedirect.startsWith('//')
    ? requestedRedirect
    : '/workspace';

  if (token && !pendingRedirect) return <Navigate to={redirect} replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    try {
      const session = await userLogin(username.trim(), password);
      setAuth(session.token, session.username);
      if (session.isAdmin && session.adminToken) {
        setAdminAuth(session.adminToken, session.username);
      } else {
        clearAdminAuth();
      }
      toast.success(session.isAdmin ? '管理员登录成功' : '登录成功');
      setHelloUser(session.username);
      setPendingRedirect(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="user-login-shell relative flex min-h-dvh items-center justify-center overflow-hidden bg-surface px-4 py-10">
      <div className="login-ambient login-ambient-one" aria-hidden="true" />
      <div className="login-ambient login-ambient-two" aria-hidden="true" />
      <header className="absolute inset-x-0 top-0 z-20 flex items-center justify-between px-5 py-4 sm:px-8">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-[var(--text-primary)]"><span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--border-regular)] bg-[var(--bg-panel)]"><Wand2 size={16} /></span>AI Drawing Platform</div>
        <div className="flex items-center gap-3"><span className="hidden items-center gap-2 text-xs text-[var(--text-tertiary)] sm:flex"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />服务运行正常</span><ThemeModeControl /></div>
      </header>
      <motion.main
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        className="login-glass-card relative z-10 w-full max-w-[400px] rounded-[28px] border p-7 sm:p-8"
      >
        <div className="mb-7 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-regular)] bg-[var(--accent-soft)] text-[var(--accent-primary)]"><Wand2 size={22} /></div>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">欢迎回来</h1>
          <p className="mt-1.5 text-xs text-[var(--text-tertiary)]">登录账户继续进入视觉创作工作台</p>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-warm-tan">用户名</span>
            <span className="relative block">
              <UserRound size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-warm-tan" />
              <input
                value={username}
                onChange={event => setUsername(event.target.value)}
                className="input-field pl-10"
                minLength={3}
                maxLength={32}
                pattern="[A-Za-z0-9][A-Za-z0-9_.-]*"
                autoComplete="username"
                required
              />
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-warm-tan">密码</span>
            <span className="relative block">
              <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-warm-tan" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={event => setPassword(event.target.value)}
                className="input-field pl-10 pr-10"
                minLength={1}
                maxLength={72}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(value => !value)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-warm-tan transition-colors hover:text-warm-ivory"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                title={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
          </label>

          <button type="submit" disabled={loading} className="login-submit-button mt-2 flex w-full items-center justify-center gap-2 py-3 disabled:cursor-not-allowed disabled:opacity-60">
            {loading ? <><LoaderCircle size={16} className="animate-spin" />正在验证</> : <>继续进入<ArrowRight size={15} /></>}
          </button>
        </form>
      </motion.main>
      <footer className="absolute bottom-5 z-10 text-[11px] text-[var(--text-quaternary)]">AI Drawing Platform · 2026</footer>
      <AnimatePresence>
        {pendingRedirect && <AppleHelloOverlay userName={helloUser || username} onComplete={() => { sessionStorage.setItem(`ai-draw-hello-seen:${helloUser || username}`, '1'); setPendingRedirect(false); navigate(redirect, { replace: true }); }} />}
      </AnimatePresence>
    </div>
  );
}
