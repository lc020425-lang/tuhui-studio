import { CheckCircle, ExternalLink, XCircle } from 'lucide-react';

export function NetworkServicesSection({
  hidden,
  config,
  onUpdate,
}: {
  hidden: boolean;
  config: Record<string, string>;
  onUpdate: (patch: Record<string, string>) => void;
}) {
  const imgbbConfigured = config.imgbb_api_key_configured === 'true';
  const searchConfigured = config.web_search_api_key_configured === 'true';
  const infiniteCanvasEnabled = config.infinite_canvas_enabled === 'true';
  const modelLibraryEnabled = config.model_library_enabled !== 'false';
  const resolvedCanvasUrl = /^https?:\/\/\S+$/i.test((config.infinite_canvas_url || '').trim())
    ? config.infinite_canvas_url.trim()
    : 'https://canvas.best';

  return (
    <div hidden={hidden} className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-2">
      <section className="card flex flex-col justify-between gap-4 rounded-2xl p-5">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--fg)]">外部服务与参考图床</h3>
              <p className="mt-0.5 text-xs leading-5 text-[var(--fg-subtle)]">
                启用创作区「无限画布」模块，或配置视频参考图 ImgBB 图床凭据
              </p>
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                imgbbConfigured
                  ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                  : 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]'
              }`}
            >
              {imgbbConfigured ? <CheckCircle size={12} /> : <XCircle size={12} />}
              {imgbbConfigured ? '图床已配置' : '图床未配置'}
            </span>
          </div>

          <div className="space-y-2.5 rounded-xl border border-[var(--line)] bg-[var(--theme-panel-muted)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--fg)]">
                <input
                  type="checkbox"
                  checked={infiniteCanvasEnabled}
                  onChange={event => onUpdate({ infinite_canvas_enabled: String(event.target.checked) })}
                />
                <span>启用无限画布模块</span>
              </label>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  infiniteCanvasEnabled
                    ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                    : 'border-[var(--line)] bg-[var(--bg-panel)] text-[var(--fg-subtle)]'
                }`}
              >
                {infiniteCanvasEnabled ? '创作区已添加' : '未启用'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="无限画布地址"
                className="input-field settings-pill-input min-w-0 flex-1 text-sm"
                placeholder="https://canvas.best（留空默认）"
                value={config.infinite_canvas_url ?? ''}
                onChange={event => onUpdate({ infinite_canvas_url: event.target.value })}
              />
              {infiniteCanvasEnabled && (
                <a
                  href={resolvedCanvasUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-ghost inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-panel)] px-3 text-xs font-medium"
                >
                  <ExternalLink size={12} />
                  <span>打开预览</span>
                </a>
              )}
            </div>
            <p className="text-[11px] leading-4 text-[var(--fg-subtle)]">
              勾选并保存后，创作主页左侧「创作」区会添加「无限画布」模块；地址留空时默认使用 https://canvas.best。
            </p>
          </div>

          <div className="space-y-2.5 rounded-xl border border-[var(--line)] bg-[var(--theme-panel-muted)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--fg)]">
                <input
                  type="checkbox"
                  checked={modelLibraryEnabled}
                  onChange={event => onUpdate({ model_library_enabled: String(event.target.checked) })}
                />
                <span>启用模特设计外部参考图库（ai-pose-gallery-zh）</span>
              </label>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  modelLibraryEnabled
                    ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                    : 'border-[var(--line)] bg-[var(--bg-panel)] text-[var(--fg-subtle)]'
                }`}
              >
                {modelLibraryEnabled ? '双轨模式已启用' : '仅用团队自有库'}
              </span>
            </div>
            <input
              aria-label="模特参考图库源地址"
              className="input-field settings-pill-input w-full text-sm"
              placeholder="https://ai-pose-gallery.anhao.app（留空默认）"
              value={config.model_library_source_url ?? ''}
              onChange={event => onUpdate({ model_library_source_url: event.target.value })}
            />
            <p className="text-[11px] leading-4 text-[var(--fg-subtle)]">
              若宿主机已挂载本地目录 /data/pose-gallery（或环境变量 MODEL_LIBRARY_DIR），将自动优先离线读取本地图库；关闭后模特设计页仅展示团队自有上传素材。
            </p>
          </div>

          <div className="space-y-2.5 border-t border-[var(--line)] pt-3.5">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">视频参考图图床 · ImgBB API Key</span>
              <input
                className="input-field settings-pill-input w-full font-mono text-sm"
                type="password"
                autoComplete="new-password"
                placeholder={imgbbConfigured ? '留空保持现有密钥' : '输入 ImgBB API Key'}
                value={config.imgbb_api_key ?? ''}
                onChange={event => onUpdate({ imgbb_api_key: event.target.value, clear_imgbb_api_key: 'false' })}
              />
            </label>

            {imgbbConfigured && (
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-3 py-1 text-xs text-[var(--fg-muted)]">
                <input
                  type="checkbox"
                  checked={config.clear_imgbb_api_key === 'true'}
                  onChange={event => onUpdate({ clear_imgbb_api_key: String(event.target.checked), imgbb_api_key: '' })}
                />
                <span>清除已保存的 ImgBB 密钥</span>
              </label>
            )}
          </div>
        </div>

        <div className="border-t border-[var(--line)] pt-3">
          <a
            href="https://api.imgbb.com/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-text)] hover:underline"
          >
            <ExternalLink size={12} />
            获取 ImgBB API Key
          </a>
        </div>
      </section>

      <section className="card flex flex-col justify-between gap-4 rounded-2xl p-5">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--fg)]">联网搜索（品类实拍）</h3>
              <p className="mt-0.5 text-xs leading-5 text-[var(--fg-subtle)]">
                用户勾选后按平台与品类检索实拍光线与构图参考；密钥仅在管理后台加密存储。
              </p>
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                searchConfigured
                  ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                  : 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]'
              }`}
            >
              {searchConfigured ? <CheckCircle size={12} /> : <XCircle size={12} />}
              {searchConfigured ? '已配置' : '未配置'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[152px_minmax(0,1fr)] sm:items-end">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">搜索提供商</span>
              <select
                className="input-field settings-pill-input w-full text-sm"
                value={config.web_search_provider || 'tavily'}
                onChange={event => onUpdate({ web_search_provider: event.target.value })}
              >
                <option value="tavily">Tavily</option>
                <option value="brave">Brave Search</option>
                <option value="searxng">SearXNG（自托管）</option>
              </select>
            </label>

            <label className="block min-w-0">
              <span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">
                {config.web_search_provider === 'searxng' ? 'SearXNG 访问令牌（可选）' : '搜索 API Key'}
              </span>
              <input
                className="input-field settings-pill-input w-full font-mono text-sm"
                type="password"
                autoComplete="new-password"
                placeholder={searchConfigured ? '留空保持现有密钥' : '输入 Tavily 或 Brave API Key'}
                value={config.web_search_api_key ?? ''}
                onChange={event =>
                  onUpdate({ web_search_api_key: event.target.value, clear_web_search_api_key: 'false' })
                }
              />
            </label>

            {config.web_search_provider === 'searxng' && (
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">SearXNG 地址</span>
                <input
                  className="input-field settings-pill-input w-full font-mono text-sm"
                  placeholder="https://search.example.com"
                  value={config.web_search_base_url ?? ''}
                  onChange={event => onUpdate({ web_search_base_url: event.target.value })}
                />
              </label>
            )}
          </div>

          {searchConfigured && (
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-3 py-1 text-xs text-[var(--fg-muted)]">
              <input
                type="checkbox"
                checked={config.clear_web_search_api_key === 'true'}
                onChange={event =>
                  onUpdate({ clear_web_search_api_key: String(event.target.checked), web_search_api_key: '' })
                }
              />
              <span>清除已保存的搜索密钥</span>
            </label>
          )}
        </div>

        <div className="flex flex-wrap gap-4 border-t border-[var(--line)] pt-3">
          <a
            href="https://www.tavily.com/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-text)] hover:underline"
          >
            <ExternalLink size={12} />
            获取 Tavily API Key
          </a>
          <a
            href="https://api.search.brave.com/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-text)] hover:underline"
          >
            <ExternalLink size={12} />
            获取 Brave API Key
          </a>
        </div>
      </section>
    </div>
  );
}
