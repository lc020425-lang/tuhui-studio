import { useEffect, useState } from 'react';
import { Eye, EyeOff, Globe, RefreshCw, Save, Wifi } from 'lucide-react';
import toast from 'react-hot-toast';
import { OutboundProxyConfig, clearOutboundProxy, getOutboundProxy, testOutboundProxy, updateOutboundProxy } from '../../api';
import { RequestFeedback, useAdminRequest } from './adminRequests';

export function OutboundProxySection() {
  const [proxy, setProxy] = useState<OutboundProxyConfig>({ url: '', username: '', enabled: false, passwordConfigured: false });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const request = useAdminRequest('全局出站代理加载失败');
  const mutation = useAdminRequest('代理操作失败');
  const [retry, setRetry] = useState<(() => void) | undefined>();
  const load = () => request.run(getOutboundProxy, result => { setProxy(result); setPassword(''); });
  useEffect(() => { void load(); }, []);
  const connection = () => ({ url: proxy.url, username: proxy.username, password: password || undefined });
  const save = () => {
    setRetry(() => save);
    void mutation.run(() => updateOutboundProxy({ ...connection(), enabled: proxy.enabled && Boolean(proxy.url.trim()) }), result => {
      request.invalidate(); setProxy(result); setPassword(''); toast.success(result.enabled ? '全局出站代理已启用' : '全局出站代理已保存（直连）');
    });
  };
  const test = () => {
    setRetry(() => test);
    void mutation.run(async () => { const result = await testOutboundProxy(connection()); if (!result.ok) throw new Error(result.error || '代理测试失败'); return result; }, result => toast.success(result.egressIp ? `代理可用，出口 IP ${result.egressIp}` : '代理测试成功'));
  };
  const clear = () => {
    if (!window.confirm('清除全局出站代理并恢复直连？')) return;
    setRetry(() => clear);
    void mutation.run(clearOutboundProxy, result => { request.invalidate(); setProxy(result); setPassword(''); toast.success('已清除全局出站代理'); });
  };
  return <section className="card space-y-4 p-6">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">全局出站代理</h3><p className="mt-1 text-xs">配置访问外部 API 时使用的代理。开启后绘图、对话、Sub2API、视频和图床请求会走此代理；本机地址仍直连。供应商自己的代理优先于全局代理。留空表示直连。</p></div><Globe size={18} /></div>
    <RequestFeedback request={request} label="全局出站代理" onRetry={() => void load()} />
    <fieldset disabled={request.loading || !!request.error || mutation.loading} className="space-y-4">
      <div className="flex items-center justify-between gap-3 rounded-lg border border-surface-border/60 px-3 py-2 text-xs"><span>{proxy.enabled && proxy.url ? '已启用' : proxy.url ? '已保存，当前直连' : '直连'}</span><label className="flex items-center gap-2"><input type="checkbox" checked={proxy.enabled} onChange={event => setProxy(current => ({ ...current, enabled: event.target.checked }))} />启用代理</label></div>
      <label className="block"><span className="mb-1.5 block text-xs">代理 URL</span><input className="input-field font-mono text-sm" value={proxy.url} onChange={event => setProxy(current => ({ ...current, url: event.target.value }))} placeholder="socks5h://host:port 或 http://host:port" autoComplete="off" /></label>
      <div className="grid gap-4 md:grid-cols-2"><label><span className="mb-1.5 block text-xs">用户名</span><input className="input-field text-sm" value={proxy.username} onChange={event => setProxy(current => ({ ...current, username: event.target.value }))} placeholder="可空" autoComplete="off" /></label><label><span className="mb-1.5 block text-xs">密码</span><div className="relative"><input className="input-field pr-10 text-sm" type={showPassword ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} placeholder={proxy.passwordConfigured ? '留空保持现有密码' : '可空'} autoComplete="new-password" /><button type="button" onClick={() => setShowPassword(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></label></div>
      <div className="flex flex-wrap gap-2"><button type="button" onClick={test} className="admin-secondary-action flex items-center gap-2 rounded-md border px-4 py-2 text-sm"><Wifi size={14} />测试连通</button><button type="button" onClick={save} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm">{mutation.loading ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}保存</button><button type="button" onClick={clear} className="btn-ghost px-4 py-2 text-sm">清除</button></div>
    </fieldset>
    <RequestFeedback request={mutation} label="代理操作" onRetry={retry} />
  </section>;
}
