import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, Eye, EyeOff, Lock, RefreshCw, ShieldCheck, User } from 'lucide-react';
import toast from 'react-hot-toast';
import { login } from '../api';
import { useAdminStore, useThemeStore } from '../store';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';

export function AdminLoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd]   = useState(false);
  const [loading, setLoading]   = useState(false);
  const setAuth  = useAdminStore(s => s.setAuth);
  const isAuthenticated = useAdminStore(s => Boolean(s.token));
  const mode = useThemeStore(state => state.mode);
  const navigate = useNavigate();

  if (isAuthenticated) return <Navigate to="/admin/dashboard" replace />;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) { toast.error('请填写账号和密码'); return; }
    setLoading(true);
    try {
      const data = await login(username, password);
      setAuth(data.token, data.username);
      toast.success('登录成功');
      navigate('/admin/dashboard', { replace: true });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '登录失败';
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-login-shell relative flex min-h-dvh flex-col" data-mode={mode}>
      <header className="admin-login-header flex items-center justify-between border-b px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="admin-login-brand-mark flex h-8 w-8 items-center justify-center rounded-md"><ShieldCheck size={16} /></span>
          <div>
            <p className="text-sm font-semibold">AI 绘图平台</p>
            <p className="text-[10px]">管理控制台</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ThemeModeControl compact />
          <button type="button" onClick={() => navigate('/login')} className="admin-login-back flex items-center gap-2 rounded-md px-2.5 py-2 text-xs">
            <ArrowLeft size={15} /><span className="hidden sm:inline">返回用户端</span>
          </button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-8 sm:py-12">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: 'easeOut' }}
        className="w-full max-w-[400px]"
      >
        <section className="admin-login-panel border p-6 sm:p-8">
          <div className="mb-7">
            <span className="admin-login-icon mb-4 flex h-11 w-11 items-center justify-center rounded-md"><Lock size={19} /></span>
            <h1 className="text-xl font-semibold">登录管理后台</h1>
            <p className="mt-1.5 text-sm">使用管理员账户继续</p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium">管理员账号</span>
              <span className="admin-login-field relative block">
                <User size={16} className="absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  className="input-field h-11 pl-10"
                  placeholder="输入管理员账号"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  autoComplete="username"
                  disabled={loading}
                />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium">密码</span>
              <span className="admin-login-field relative block">
                <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPwd ? 'text' : 'password'}
                  className="input-field h-11 pl-10 pr-11"
                  placeholder="输入密码"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  autoComplete="current-password"
                  disabled={loading}
                />
                <button
                  type="button"
                  onClick={() => setShowPwd(v => !v)}
                  className="admin-password-toggle absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md"
                  aria-label={showPwd ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPwd}
                  disabled={loading}
                >
                  {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </span>
            </label>

            <button
              type="submit"
              disabled={loading}
              className="btn-primary mt-2 flex h-11 w-full items-center justify-center gap-2"
              aria-busy={loading}
            >
              {loading && <RefreshCw size={15} className="animate-spin" />}
              {loading ? '正在登录' : '登录'}
            </button>
          </form>
        </section>
      </motion.div>
      </main>

      <footer className="px-4 pb-5 text-center text-[11px]">仅授权管理员可访问</footer>
    </div>
  );
}
