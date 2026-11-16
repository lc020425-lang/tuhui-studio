import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle, ExternalLink, Globe2, HardDrive, MessageSquare, Save, Settings2, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { AdminFeedback, StorageInfo, deleteAdminFeedback, getAdminFeedback, getSiteConfig, getStorageInfo, updateSiteConfig } from '../../api';
import { AdminPasswordForm } from './AdminPasswordForm';
import { OutboundProxySection } from './OutboundProxySection';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { useApplicationProfile } from '../../contexts/ApplicationProfile';

function announcementRevision(enabled: string, title: string, content: string) {
  const input = `${enabled}\u0000${title.trim()}\u0000${content.trim()}`;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) { hash ^= input.charCodeAt(index); hash = Math.imul(hash, 16777619); }
  return `v1-${(hash >>> 0).toString(16)}`;
}
const ALLOWED = ['site_name', 'site_desc', 'allow_public', 'max_daily_gen', 'upload_dir', 'video_upload_dir',
  'login_rate_limit', 'generate_rate_limit', 'max_ai_concurrency', 'imgbb_api_key', 'clear_imgbb_api_key',
  'web_search_provider', 'web_search_api_key', 'clear_web_search_api_key', 'web_search_base_url',
  'announcement_enabled', 'announcement_title', 'announcement_content', 'announcement_revision',
  'product_understanding_enabled'];

const SETTINGS_SECTIONS = [
  { id: 'general', label: '基础与公告', icon: Settings2 },
  { id: 'generation', label: '生成与存储', icon: HardDrive },
  { id: 'network', label: '网络与接口', icon: Globe2 },
  { id: 'feedback', label: '用户反馈', icon: MessageSquare },
  { id: 'security', label: '账户安全', icon: ShieldCheck },
] as const;
type SettingsSection = typeof SETTINGS_SECTIONS[number]['id'];

export function SettingsTab() {
  const profile = useApplicationProfile();
  const [section, setSection] = useState<SettingsSection>('general');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [feedback, setFeedback] = useState<AdminFeedback[]>([]);
  const request = useAdminRequest('站点设置加载失败');
  const storageRequest = useAdminRequest('存储信息加载失败');
  const feedbackRequest = useAdminRequest('用户反馈加载失败');
  const saving = useAdminRequest('保存站点设置失败');
  const load = () => request.run(getSiteConfig, setConfig);
  const loadStorage = () => storageRequest.run(getStorageInfo, setStorage);
  const loadFeedback = () => feedbackRequest.run(getAdminFeedback, result => setFeedback(result.items));
  useEffect(() => {
    void load();
    void loadStorage();
    void loadFeedback();
  }, []);
  const update = (patch: Record<string, string>) => setConfig(current => ({ ...current, ...patch }));
  const save = () => {
    const payload = Object.fromEntries(ALLOWED.filter(key => config[key] !== undefined).map(key => [key, config[key]]));
    if (payload.announcement_enabled === 'true') {
      if (!payload.announcement_title?.trim()) { toast.error('启用公告时请填写标题'); return; }
      if (!payload.announcement_content?.trim()) { toast.error('启用公告时请填写内容'); return; }
    }
    payload._revision = config._revision || '';
    payload.announcement_revision = announcementRevision(payload.announcement_enabled || 'false', payload.announcement_title || '', payload.announcement_content || '');
    void saving.run(() => updateSiteConfig(payload), () => { toast.success('配置已保存'); void load(); void loadStorage(); });
  };
  const field = (key: string, label: string, options: { type?: string; min?: number; max?: number; placeholder?: string; help?: string } = {}) => (
    <div key={key} className="settings-form-row">
      <div className="settings-field-label"><label htmlFor={'admin-setting-' + key}>{label}</label>
        {options.help && <p id={'admin-setting-' + key + '-help'}>{options.help}</p>}
      </div>
      <input id={'admin-setting-' + key} className="input-field" type={options.type}
        min={options.min} max={options.max} placeholder={options.placeholder}
        aria-describedby={options.help ? 'admin-setting-' + key + '-help' : undefined}
        value={config[key] ?? ''} onChange={event => update({ [key]: event.target.value })} />
    </div>
  );
  return <motion.div initial={false} className="admin-settings-view">
    <div className="admin-page-heading"><div><h2>站点设置</h2><p>按用途管理平台配置，切换分区会保留尚未保存的内容。</p></div></div>
    <div className="settings-layout">
      <nav className="settings-navigation" aria-label="设置分类">
        {SETTINGS_SECTIONS.map(item => <button key={item.id} type="button" onClick={() => setSection(item.id)} aria-pressed={section === item.id} className={section === item.id ? 'active' : ''}>
          <item.icon size={17} strokeWidth={1.75} aria-hidden="true" /><span>{item.label}</span>{item.id === 'feedback' && feedback.length > 0 && <small>{feedback.length}</small>}
        </button>)}
      </nav>
      <div className="settings-main">
        <RequestFeedback request={request} label="站点设置" onRetry={() => void load()} />
        <RequestFeedback request={storageRequest} label="存储信息" onRetry={() => void loadStorage()} />
        <div hidden={section !== 'network'} className="settings-network-proxy"><OutboundProxySection /></div>
        <fieldset hidden={section === 'feedback' || section === 'security'} disabled={request.loading || !!request.error || saving.loading} className="settings-form">
          <div hidden={section !== 'general'} className="settings-panel">
            <section className="settings-section" aria-label="部署运行模式"><h3>运行模式</h3>
              <dl className="application-edition-details"><dt>当前版本</dt><dd>{profile?.label || '尚未读取运行模式'}</dd>
                {profile?.edition === 'team' && <><dt>团队名称</dt><dd>{profile.teamName}</dd></>}
                <dt>使用范围</dt><dd>{profile?.edition === 'personal' ? '站点拥有者个人使用' : profile ? '一个实例、一个团队，由管理员管理成员' : '以服务器配置为准'}</dd>
              </dl>
              <p className="text-xs">运行模式在部署时设置，修改后需重启服务；此处只显示当前状态。个人版保留创作、模型配置、额度和版本更新功能，团队版开放成员协作。</p>
              {profile?.legacy && <p className="text-xs">当前服务未返回版本模式信息，按已有团队模式兼容显示。</p>}
            </section>
            <section className="settings-section"><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">站点信息</h3>
        {field('site_name', '站点名称')}{field('site_desc', '站点描述')}

      </section>
            <section className="settings-section"><div className="flex flex-wrap items-start justify-between gap-4"><div><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">每日公告</h3><p className="mt-1 text-xs">登录页或进入工作台时自动展示一次。更新标题或内容后会再提示一次，关闭后可在画图队列栏重新查看。</p></div><label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={config.announcement_enabled === 'true'} onChange={event => update({ announcement_enabled: String(event.target.checked) })} />启用公告</label></div>
        <label className="block"><span className="mb-1.5 block text-xs">公告标题</span><input className="input-field text-sm" value={config.announcement_title ?? ''} onChange={event => update({ announcement_title: event.target.value })} maxLength={80} placeholder="例如：平台更新通知" /></label>
        <label className="block"><span className="mb-1.5 flex items-center justify-between text-xs"><span>公告内容</span><span>{(config.announcement_content || '').length}/2000</span></span><textarea className="input-field min-h-40 resize-y text-sm leading-6" value={config.announcement_content ?? ''} onChange={event => update({ announcement_content: event.target.value })} maxLength={2000} placeholder="填写需要向所有普通用户展示的公告内容，支持换行。" /></label><p className="text-xs">公告随页面“保存所有设置”一起保存。停用后不再自动弹出，但标题和内容会保留，队列栏仍可再看。</p>
      </section>
          </div>
          <div hidden={section !== 'generation'} className="settings-panel">
            <section className="settings-section"><h3>生成规则</h3>
              {field('max_daily_gen', '全站每日生成总上限', { type: 'number', min: 1, max: 10000, help: '所有账户当日图片与视频任务合计；个人额度在“账户消耗”中单独设置' })}
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-surface-border p-3 text-sm"><span>允许将新生成图片公开到画廊</span><input type="checkbox" disabled={profile?.edition === 'personal'} checked={profile?.edition !== 'personal' && config.allow_public !== 'false'} onChange={event => update({ allow_public: String(event.target.checked) })} /></label>
              {profile?.edition === 'personal' && <p className="text-xs">个人版的新图片始终不公开。切换模式不会自动改变历史图片的公开状态；原团队版公开设置会保留。</p>}
            </section>
            <section className="settings-section"><h3>图片存储</h3>
              {storage && <dl className="settings-storage-summary"><div><dt>当前目录</dt><dd><code>{storage.uploadDir}</code></dd></div><div><dt>已存图片</dt><dd>{storage.completedCount} 张<span> / 共 {storage.imageCount} 条记录</span></dd></div></dl>}
              {field('upload_dir', '自定义存储目录', { placeholder: '留空使用默认目录', help: '新图片使用此目录，已有图片保留在原目录。' })}
            </section>
            <section className="settings-section"><h3>视频存储</h3>
              {storage && <dl className="settings-storage-summary"><div><dt>当前目录</dt><dd><code>{storage.videoUploadDir}</code></dd></div><div><dt>视频记录</dt><dd>已完成 {storage.completedVideoCount} 条<span> / 本地 {storage.localVideoCount} 条 / 共 {storage.videoCount} 条</span></dd></div></dl>}
              {field('video_upload_dir', '自定义视频保存目录', { placeholder: '留空使用默认目录', help: '新视频使用此目录，已有视频保留在原目录。' })}
            </section>
            <section className="settings-section"><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">访问限流<span className="ml-2 text-xs font-normal">实时生效，无需重启</span></h3><div className="settings-field-list">
        {field('max_ai_concurrency', '全程序瞬时并发数', { type: 'number', min: 1, max: 100, placeholder: '4', help: '同时执行的 AI 请求上限，超过后自动排队' })}
        {field('login_rate_limit', '登录限流 (15 分钟内最多尝试)', { type: 'number', min: 1, max: 1000, placeholder: '当前生效：' + (config.effective_login_rate_limit || '—'), help: '防暴力破解，推荐 3-10' })}
        {field('generate_rate_limit', '生成限流 (每小时最多生成)', { type: 'number', min: 1, max: 1000, placeholder: '当前生效：' + (config.effective_generate_rate_limit || '—'), help: '限制单个访问来源的提交频率，推荐 20-50' })}
      </div></section>
            <section className="settings-section"><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">商品 AI 需求识别</h3>
              <p className="mt-1 text-xs">开启后，商品出图页会出现「AI 需求识别」勾选项：先用多模态模型看图并理解需求，再按优化后的提示词生图。需要先在模型配置中配好多模态通道，否则该勾选项不会显示。</p>
              <label className="mt-3 flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-surface-border p-3 text-sm"><span>允许用户在商品出图时使用 AI 需求识别</span><input type="checkbox" checked={config.product_understanding_enabled === 'true'} onChange={event => update({ product_understanding_enabled: String(event.target.checked) })} /></label>
            </section>
          </div>
          <div hidden={section !== 'network'} className="settings-panel">
            <section className="settings-section"><div className="flex items-center justify-between gap-3"><h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">视频参考图图床</h3><span className="flex items-center gap-1.5 text-xs">{config.imgbb_api_key_configured === 'true' ? <CheckCircle size={13} /> : <XCircle size={13} />}{config.imgbb_api_key_configured === 'true' ? '已配置' : '未配置'}</span></div>
        <label className="block"><span className="mb-1.5 block text-xs">ImgBB API Key</span><input className="input-field font-mono text-sm" type="password" autoComplete="new-password" placeholder={config.imgbb_api_key_configured === 'true' ? '留空保持现有密钥' : '输入 ImgBB API Key'} value={config.imgbb_api_key ?? ''} onChange={event => update({ imgbb_api_key: event.target.value, clear_imgbb_api_key: 'false' })} /></label>
        {config.imgbb_api_key_configured === 'true' && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={config.clear_imgbb_api_key === 'true'} onChange={event => update({ clear_imgbb_api_key: String(event.target.checked), imgbb_api_key: '' })} />清除已保存的 ImgBB 密钥</label>}
        <a href="https://api.imgbb.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--theme-primary)] hover:underline"><ExternalLink size={12} />获取 ImgBB API Key</a>
      </section>
            <section className="settings-section">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">联网搜索（品类实拍）</h3>
          <span className="flex items-center gap-1.5 text-xs">{config.web_search_api_key_configured === 'true' ? <CheckCircle size={13} /> : <XCircle size={13} />}{config.web_search_api_key_configured === 'true' ? '已配置' : '未配置'}</span>
        </div>
        <p className="text-xs">用户勾选后，按平台和品类检索商品实拍。规划和出图只借鉴光线、背景和构图，不临摹别人的商品。密钥只保存在管理后台，不写进环境变量。</p>
        <label className="block"><span className="mb-1.5 block text-xs">搜索提供商</span>
          <select className="input-field text-sm" value={config.web_search_provider || 'tavily'} onChange={event => update({ web_search_provider: event.target.value })}>
            <option value="tavily">Tavily</option>
            <option value="brave">Brave Search</option>
            <option value="searxng">SearXNG（自托管）</option>
          </select>
        </label>
        {config.web_search_provider === 'searxng' && <label className="block"><span className="mb-1.5 block text-xs">SearXNG 地址</span><input className="input-field font-mono text-sm" placeholder="https://search.example.com" value={config.web_search_base_url ?? ''} onChange={event => update({ web_search_base_url: event.target.value })} /></label>}
        <label className="block"><span className="mb-1.5 block text-xs">{config.web_search_provider === 'searxng' ? 'SearXNG 可选访问令牌' : '搜索 API Key'}</span>
          <input className="input-field font-mono text-sm" type="password" autoComplete="new-password" placeholder={config.web_search_api_key_configured === 'true' ? '留空保持现有密钥' : '输入 Tavily 或 Brave API Key'} value={config.web_search_api_key ?? ''} onChange={event => update({ web_search_api_key: event.target.value, clear_web_search_api_key: 'false' })} />
        </label>
        {config.web_search_api_key_configured === 'true' && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={config.clear_web_search_api_key === 'true'} onChange={event => update({ clear_web_search_api_key: String(event.target.checked), web_search_api_key: '' })} />清除已保存的搜索密钥</label>}
        <div className="flex flex-wrap gap-3">
          <a href="https://www.tavily.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--theme-primary)] hover:underline"><ExternalLink size={12} />获取 Tavily API Key</a>
          <a href="https://api.search.brave.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--theme-primary)] hover:underline"><ExternalLink size={12} />获取 Brave API Key</a>
        </div>
      </section>
          </div>
          <footer className="settings-savebar"><span>保存各分区的站点配置</span><button type="button" onClick={save} className="btn-primary"><Save size={16} />{saving.loading ? '正在保存…' : '保存所有设置'}</button></footer>
          <RequestFeedback request={saving} label="站点保存" onRetry={save} />
        </fieldset>
        <div hidden={section !== 'feedback'}><section className="settings-panel settings-feedback">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--theme-primary)]">用户反馈</h3>
        <RequestFeedback request={feedbackRequest} label="用户反馈" onRetry={() => void loadFeedback()} />
        {!feedbackRequest.loading && !feedbackRequest.error && !feedback.length && <div className="settings-empty"><MessageSquare size={28} strokeWidth={1.5} /><p>暂无反馈</p><span>工作台提交的反馈会显示在这里。</span></div>}
        {feedback.map(item => (
          <article key={item.id} className="flex items-start justify-between gap-3 rounded-lg border border-surface-border p-3 text-sm">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--theme-text-muted)]">{item.username} · {new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })}</div>
              <p className="mt-1 whitespace-pre-wrap break-words">{item.content}</p>
            </div>
            <button type="button" className="app-icon-button shrink-0" aria-label={`删除 ${item.username} 的反馈`} onClick={() => { void deleteAdminFeedback(item.id).then(() => setFeedback(current => current.filter(row => row.id !== item.id))).catch(() => toast.error('删除反馈失败')); }}><Trash2 size={14} /></button>
          </article>
        ))}
      </section></div>
        <div hidden={section !== 'security'} className="settings-security"><AdminPasswordForm /></div>
      </div>
    </div>
  </motion.div>;
}
