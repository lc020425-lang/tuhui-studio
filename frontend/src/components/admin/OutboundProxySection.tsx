import { useCallback, useEffect, useState } from 'react';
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
  const { run: runLoad } = request;
  const load = useCallback(() => runLoad(getOutboundProxy, result => { setProxy(result); setPassword(''); }), [runLoad]);
  useEffect(() => { void load(); }, [load]);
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
  return <section className="card space-y-3.5 rounded-2xl p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-sm font-semibold text-[var(--fg)]">全局出站代理</h3>
        <p className="mt-0.5 text-xs leading-5 text-[var(--fg-subtle)]">开启后绘图、对话、视频与图床请求将通过此代理；供应商独立代理优先，本机地址直连，留空则直连。</p>
      </div>
      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${proxy.enabled && proxy.url ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400' : 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]'}`}>
        <Globe size={12} />
        {proxy.enabled && proxy.url ? '已启用' : proxy.url ? '已保存，当前直连' : '直连'}
      </span>
    </div>
    <RequestFeedback request={request} label="全局出站代理" onRetry={() => void load()} />
    <fieldset disabled={request.loading || !!request.error || mutation.loading} className="space-y-3.5">
      <div className="grid gap-3.5 lg:grid-cols-[1.45fr_1fr_1fr]">
        <label className="block"><span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">代理 URL</span><input className="input-field settings-pill-input w-full font-mono text-sm" value={proxy.url} onChange={event => setProxy(current => ({ ...current, url: event.target.value }))} placeholder="socks5h://host:port 或 http://host:port" autoComplete="off" /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">用户名</span><input className="input-field settings-pill-input w-full text-sm" value={proxy.username} onChange={event => setProxy(current => ({ ...current, username: event.target.value }))} placeholder="可空" autoComplete="off" /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">密码</span><div className="relative"><input className="input-field settings-pill-input pr-9 w-full text-sm" type={showPassword ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} placeholder={proxy.passwordConfigured ? '留空保持现有密码' : '可空'} autoComplete="new-password" /><button type="button" onClick={() => setShowPassword(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fg-subtle)] hover:text-[var(--fg)]" aria-label={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-3">
        <label className="settings-check-item inline-flex h-8 min-h-0 cursor-pointer items-center gap-2 rounded-full px-3 text-xs font-medium text-[var(--fg)]"><input type="checkbox" checked={proxy.enabled} onChange={event => setProxy(current => ({ ...current, enabled: event.target.checked }))} /><span>启用代理</span></label>
        <div className="flex flex-wrap items-center gap-2"><button type="button" onClick={test} className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--line)] px-3.5 text-xs"><Wifi size={13} />测试连通</button><button type="button" onClick={save} className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-xs">{mutation.loading ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}保存</button><button type="button" onClick={clear} className="btn-ghost h-8 rounded-full px-3.5 text-xs">清除</button></div>
      </div>
    </fieldset>
    <RequestFeedback request={mutation} label="代理操作" onRetry={retry} />
  </section>;
}
