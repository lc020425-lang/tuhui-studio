import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Key, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { changeAdminPassword } from '../../api';
import { clearRememberedCredentialsForUser } from '../../core/auth/rememberCredentials';
import { useAdminStore, useUserStore } from '../../store';
import { RequestFeedback, useAdminRequest } from './adminRequests';

export function AdminPasswordForm() {
  const { username, logout } = useAdminStore();
  const logoutUser = useUserStore(state => state.logout);
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const request = useAdminRequest('管理员密码修改失败');
  const save = () => {
    if (Array.from(newPassword).length < 12) { toast.error('管理员新密码至少需要 12 位'); return; }
    if (new TextEncoder().encode(newPassword).length > 72) { toast.error('管理员新密码不能超过 72 个 UTF-8 字节'); return; }
    if (newPassword !== confirmation) { toast.error('两次输入的新密码不一致'); return; }
    if (newPassword === currentPassword) { toast.error('新密码不能与当前密码相同'); return; }
    void request.run(() => changeAdminPassword(currentPassword, newPassword), () => {
      clearRememberedCredentialsForUser(username);
      setCurrentPassword(''); setNewPassword(''); setConfirmation('');
      toast.success('管理员密码已更新，请重新登录'); logout(); logoutUser(); navigate('/login', { replace: true });
    });
  };
  return <form onSubmit={event => { event.preventDefault(); save(); }} className="card space-y-5 rounded-2xl p-5 sm:p-6">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h3 className="text-base font-semibold text-[var(--fg)]">账户安全</h3>
        <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">更新后台管理员登录密码，修改成功后将重新验证身份</p>
      </div>
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--fg-muted)]">
        <Key size={12} />
        当前管理员：{username}
      </span>
    </div>
    <div className="grid gap-4 md:grid-cols-3"><label className="block"><span className="mb-1.5 block text-xs font-medium text-[var(--fg)]">当前密码</span><input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} maxLength={72} autoComplete="current-password" required disabled={request.loading} className="input-field h-10 w-full text-sm" /></label><label className="block"><span className="mb-1.5 block text-xs font-medium text-[var(--fg)]">新密码</span><input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} minLength={12} maxLength={72} autoComplete="new-password" required disabled={request.loading} className="input-field h-10 w-full text-sm" /></label><label className="block"><span className="mb-1.5 block text-xs font-medium text-[var(--fg)]">确认新密码</span><input type="password" value={confirmation} onChange={event => setConfirmation(event.target.value)} minLength={12} maxLength={72} autoComplete="new-password" required disabled={request.loading} className="input-field h-10 w-full text-sm" /></label></div>
    <RequestFeedback request={request} label="管理员密码" />
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4">
      <span className="text-xs text-[var(--fg-subtle)]">建议长度至少 12 位（不超过 72 个 UTF-8 字节）</span>
      <button type="submit" disabled={request.loading} className="btn-primary flex min-h-9 items-center gap-2 rounded-full px-4 text-xs">{request.loading ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}修改管理员密码</button>
    </div>
  </form>;
}
