import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Key, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { changeAdminPassword } from '../../api';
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
      setCurrentPassword(''); setNewPassword(''); setConfirmation('');
      toast.success('管理员密码已更新，请重新登录'); logout(); logoutUser(); navigate('/login', { replace: true });
    });
  };
  return <form onSubmit={event => { event.preventDefault(); save(); }} className="card space-y-4 p-6">
    <div className="flex items-start justify-between gap-3"><div><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">账户安全</h3><p className="mt-1 text-xs">当前管理员：{username}</p></div><Key size={18} /></div>
    <div className="grid gap-4 md:grid-cols-3"><label><span className="mb-1.5 block text-xs">当前密码</span><input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} maxLength={72} autoComplete="current-password" required disabled={request.loading} className="input-field h-10 text-sm" /></label><label><span className="mb-1.5 block text-xs">新密码</span><input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} minLength={12} maxLength={72} autoComplete="new-password" required disabled={request.loading} className="input-field h-10 text-sm" /></label><label><span className="mb-1.5 block text-xs">确认新密码</span><input type="password" value={confirmation} onChange={event => setConfirmation(event.target.value)} minLength={12} maxLength={72} autoComplete="new-password" required disabled={request.loading} className="input-field h-10 text-sm" /></label></div>
    <RequestFeedback request={request} label="管理员密码" />
    <div className="flex justify-end border-t border-surface-border/60 pt-4"><button type="submit" disabled={request.loading} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm">{request.loading ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}修改管理员密码</button></div>
  </form>;
}
