import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import { getUserImageApiKeys, saveUserImageApiKey, type UserImageApiKeyConfig } from '../../api';
import { OverlayPortal } from '../common/OverlayPortal';
import { RequestFeedback, useAdminRequest } from './adminRequests';

type Props = { user: { id: string; username: string }; onClose: () => void };

export function UserImageApiKeysDialog({ user, onClose }: Props) {
  const [configs, setConfigs] = useState<UserImageApiKeyConfig[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const load = useAdminRequest('生图 API Key 配置加载失败');
  const mutation = useAdminRequest('生图 API Key 保存失败');
  const refresh = () => load.run(() => getUserImageApiKeys(user.id), setConfigs);
  useEffect(() => { void refresh(); }, [user.id]);
  const save = async (provider: string, clear = false) => {
    const apiKey = clear ? '' : drafts[provider]?.trim();
    if (apiKey === undefined || (!clear && !apiKey)) { toast.error('请先输入该用户的 API Key'); return; }
    await mutation.run(() => saveUserImageApiKey(user.id, provider, apiKey), () => {
      setDrafts(current => ({ ...current, [provider]: '' }));
      toast.success(clear ? '已移除此分组的用户 Key' : '已保存此用户的生图 Key');
      void refresh();
    });
  };
  return <OverlayPortal><div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`${user.username} 生图 API Key`} onMouseDown={event => { if (event.target === event.currentTarget && !mutation.loading) onClose(); }}>
    <div className="card max-h-[85vh] w-full max-w-xl overflow-y-auto p-5">
      <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">{user.username} · 生图 API Key</h3><button type="button" onClick={onClose} disabled={mutation.loading} className="btn-ghost p-1.5" aria-label="关闭 API Key 配置"><X size={18} /></button></div>
      <p className="mb-4 text-xs leading-6">为用户配置各模型分组的专用 Key。生成请求统一由服务器代为执行，结果保存到平台；专用 Key 不下发给普通用户浏览器。未配置专用 Key 时，使用该供应商的共享 Key。</p>
      <RequestFeedback request={load} label="API Key 配置" onRetry={() => void refresh()} />
      <RequestFeedback request={mutation} label="API Key 保存" />
      <div className="space-y-4">{configs.map(config => <div key={config.provider} className="rounded-lg border border-surface-border p-3">
        <div className="mb-1 flex items-center justify-between gap-2"><span className="text-sm font-semibold">{config.displayName || config.provider}</span><span className={`text-xs ${config.needsReplacement ? 'text-amber-600' : ''}`}>{config.needsReplacement ? '接口地址已切换 · 需要更换 Key' : config.configured ? `已配置 ${config.maskedApiKey}` : '尚未配置'}{!config.isActive && ' · 分组已停用'}</span></div>
        <p className="mb-2 break-all text-xs">{config.baseUrl || '请先配置分组 API 地址'}</p>
        <label><span className="sr-only">{config.displayName || config.provider} API Key</span><input type="password" autoComplete="new-password" maxLength={4096} value={drafts[config.provider] || ''} onChange={event => setDrafts(current => ({ ...current, [config.provider]: event.target.value }))} placeholder={config.configured ? '输入新的 Key 可替换现有配置' : '输入此用户专用的 API Key'} className="input-field h-10 text-sm" /></label>
        <div className="mt-2 flex justify-end gap-2"><button type="button" onClick={() => void save(config.provider, true)} disabled={mutation.loading || !config.configured} className="btn-ghost px-3 py-2 text-xs">移除</button><button type="button" onClick={() => void save(config.provider)} disabled={mutation.loading || !drafts[config.provider]?.trim()} className="btn-primary px-3 py-2 text-xs">保存 Key</button></div>
      </div>)}</div>
      {!load.loading && !load.error && !configs.length && <p className="py-6 text-center text-sm">请先在 API 配置中添加使用 Images 协议的模型分组。</p>}
    </div>
  </div></OverlayPortal>;
}
