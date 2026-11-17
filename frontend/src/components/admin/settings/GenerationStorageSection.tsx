import { RefreshCw, Trash2 } from 'lucide-react';
import type {
  StorageInfo,
  WasteImageCleanupResult,
  WasteImagePreview,
} from '../../../api';
import type { ApplicationProfile } from '../../../contexts/ApplicationProfile';
import { SettingsFieldCard } from './SettingsFieldCard';

export function GenerationStorageSection({
  hidden,
  config,
  profile,
  storage,
  wastePreview,
  wasteCleanupResult,
  wasteBusy,
  onUpdate,
  onScanWaste,
  onRunWasteCleanup,
}: {
  hidden: boolean;
  config: Record<string, string>;
  profile: ApplicationProfile | null;
  storage: StorageInfo | null;
  wastePreview: WasteImagePreview | null;
  wasteCleanupResult: WasteImageCleanupResult | null;
  wasteBusy: '' | 'scan' | 'clean';
  onUpdate: (patch: Record<string, string>) => void;
  onScanWaste: () => void;
  onRunWasteCleanup: () => void;
}) {
  const upscaleEnabled = config.image_upscale_enabled !== 'false';

  return (
    <div hidden={hidden} className="grid grid-cols-1 gap-4 xl:grid-cols-[1.15fr_0.85fr]">
      <div className="space-y-4">
        <section className="card space-y-4 rounded-2xl p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">配额与访问限流</h3>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">控制并发执行上限、登录与提交频率</p>
            </div>
            <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              实时生效，无需重启
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            <SettingsFieldCard
              fieldKey="max_daily_gen"
              label="全站每日生成总上限"
              value={config.max_daily_gen ?? ''}
              onChange={value => onUpdate({ max_daily_gen: value })}
              options={{
                type: 'number',
                min: 1,
                max: 10000,
                help: '所有账户当日图片与视频任务合计；个人额度在“账户消耗”中单独设置',
              }}
            />
            <SettingsFieldCard
              fieldKey="max_ai_concurrency"
              label="全程序瞬时并发数"
              value={config.max_ai_concurrency ?? ''}
              onChange={value => onUpdate({ max_ai_concurrency: value })}
              options={{
                type: 'number',
                min: 1,
                max: 100,
                placeholder: '4',
                help: '同时执行的 AI 请求上限，超过后自动排队',
              }}
            />
            <SettingsFieldCard
              fieldKey="login_rate_limit"
              label="登录限流 (15 分钟内最多尝试)"
              value={config.login_rate_limit ?? ''}
              onChange={value => onUpdate({ login_rate_limit: value })}
              options={{
                type: 'number',
                min: 1,
                max: 1000,
                placeholder: '当前生效：' + (config.effective_login_rate_limit || '—'),
                help: '防暴力破解，推荐 3-10',
              }}
            />
            <SettingsFieldCard
              fieldKey="generate_rate_limit"
              label="生成限流 (每小时最多生成)"
              value={config.generate_rate_limit ?? ''}
              onChange={value => onUpdate({ generate_rate_limit: value })}
              options={{
                type: 'number',
                min: 1,
                max: 1000,
                placeholder: '当前生效：' + (config.effective_generate_rate_limit || '—'),
                help: '限制单个访问来源的提交频率，推荐 20-50',
              }}
            />
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section className="card space-y-3.5 rounded-2xl p-5">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">图片存储</h3>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">本地生成图片落盘目录</p>
            </div>
            {storage && (
              <dl className="grid gap-2">
                <div
                  className="rounded-xl border px-3 py-2"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <dt className="text-[11px] text-[var(--fg-subtle)]">当前目录</dt>
                  <dd className="m-0 mt-0.5 break-all font-mono text-xs text-[var(--fg)]">{storage.uploadDir}</dd>
                </div>
                <div
                  className="rounded-xl border px-3 py-2"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <dt className="text-[11px] text-[var(--fg-subtle)]">已存图片</dt>
                  <dd className="m-0 mt-0.5 text-xs font-semibold tabular-nums text-[var(--fg)]">
                    {storage.completedCount} 张
                    <span className="ml-1 font-normal text-[var(--fg-subtle)]">/ 共 {storage.imageCount} 条记录</span>
                  </dd>
                </div>
              </dl>
            )}
            <SettingsFieldCard
              fieldKey="upload_dir"
              label="自定义存储目录"
              value={config.upload_dir ?? ''}
              onChange={value => onUpdate({ upload_dir: value })}
              options={{
                placeholder: '留空使用默认目录',
                help: '新图片使用此目录，已有图片保留在原目录。',
              }}
            />
          </section>

          <section className="card space-y-3.5 rounded-2xl p-5">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">视频存储</h3>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">本地视频目录与任务计数</p>
            </div>
            {storage && (
              <dl className="grid gap-2">
                <div
                  className="rounded-xl border px-3 py-2"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <dt className="text-[11px] text-[var(--fg-subtle)]">当前目录</dt>
                  <dd className="m-0 mt-0.5 break-all font-mono text-xs text-[var(--fg)]">{storage.videoUploadDir}</dd>
                </div>
                <div
                  className="rounded-xl border px-3 py-2"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <dt className="text-[11px] text-[var(--fg-subtle)]">视频记录</dt>
                  <dd className="m-0 mt-0.5 text-xs font-semibold tabular-nums text-[var(--fg)]">
                    已完成 {storage.completedVideoCount} 条
                    <span className="block text-[11px] font-normal text-[var(--fg-subtle)]">
                      本地 {storage.localVideoCount} 条 / 共 {storage.videoCount} 条
                    </span>
                  </dd>
                </div>
              </dl>
            )}
            <SettingsFieldCard
              fieldKey="video_upload_dir"
              label="自定义视频保存目录"
              value={config.video_upload_dir ?? ''}
              onChange={value => onUpdate({ video_upload_dir: value })}
              options={{
                placeholder: '留空使用默认目录',
                help: '新视频使用此目录，已有视频保留在原目录。',
              }}
            />
          </section>
        </div>
      </div>

      <div className="space-y-4">
        <section className="card space-y-3 rounded-2xl p-5">
          <div>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">生成与画质策略</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">画廊公开策略、多模态理解与 Sharp Lanczos3 自动超分</p>
          </div>

          <div className="space-y-2.5">
            <div className="settings-check-item">
              <label className="flex w-full cursor-pointer items-center justify-between gap-3 py-2 text-xs font-medium text-[var(--fg)]">
                <span>允许将新生成图片公开到画廊</span>
                <input
                  type="checkbox"
                  disabled={profile?.edition === 'personal'}
                  checked={profile?.edition !== 'personal' && config.allow_public !== 'false'}
                  onChange={event => onUpdate({ allow_public: String(event.target.checked) })}
                />
              </label>
            </div>
            {profile?.edition === 'personal' && (
              <p className="text-[11px] leading-4 text-[var(--fg-subtle)]">
                个人版的新图片始终不公开。切换模式不会自动改变历史图片的公开状态；原团队版公开设置会保留。
              </p>
            )}

            <div className="settings-check-item">
              <label className="flex w-full cursor-pointer items-center justify-between gap-3 py-2 text-xs font-medium text-[var(--fg)]">
                <span>允许用户在商品出图时使用 AI 需求识别</span>
                <input
                  type="checkbox"
                  checked={config.product_understanding_enabled === 'true'}
                  onChange={event => onUpdate({ product_understanding_enabled: String(event.target.checked) })}
                />
              </label>
            </div>

            <div className="settings-check-item">
              <label className="flex w-full cursor-pointer items-center justify-between gap-3 py-2 text-xs font-medium text-[var(--fg)]">
                <span>图片尺寸不足时自动 Lanczos3 超分</span>
                <input
                  type="checkbox"
                  checked={upscaleEnabled}
                  onChange={event => onUpdate({ image_upscale_enabled: String(event.target.checked) })}
                />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
            <SettingsFieldCard
              fieldKey="image_retention_hours"
              label="图片自动清理 (小时)"
              value={config.image_retention_hours ?? ''}
              onChange={value => onUpdate({ image_retention_hours: value })}
              options={{
                type: 'number',
                min: 0,
                max: 87600,
                placeholder: '720 (0 表示永久)',
              }}
            />
            <SettingsFieldCard
              fieldKey="log_retention_hours"
              label="日志保留时间 (小时)"
              value={config.log_retention_hours ?? ''}
              onChange={value => onUpdate({ log_retention_hours: value })}
              options={{
                type: 'number',
                min: 0,
                max: 87600,
                placeholder: '720',
              }}
            />
          </div>
        </section>

        <section className="card space-y-3 rounded-2xl p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">冗余废片清理</h3>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">
                扫描并清理孤立文件及失败生成残留（受白名单与收藏保护，参考 ChatGPT2API 清理引擎）
              </p>
            </div>
          </div>

          {wastePreview && (
            <div
              className="grid grid-cols-2 gap-2 rounded-xl border p-3 text-xs"
              style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
            >
              <div>
                <span className="text-[11px] text-[var(--fg-subtle)]">可清理候选</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--fg)]">
                  {wastePreview.eligibleCount} 项
                </p>
              </div>
              <div>
                <span className="text-[11px] text-[var(--fg-subtle)]">判定阈值</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--fg)]">
                  &ge; {wastePreview.minAgeMinutes} 分钟
                </p>
              </div>
            </div>
          )}

          {wasteCleanupResult && (
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              最近清理：扫描 {wasteCleanupResult.scanned} 项，已清理 {wasteCleanupResult.discarded} 项，跳过 {wasteCleanupResult.skipped} 项
              {wasteCleanupResult.failed > 0 ? `，失败 ${wasteCleanupResult.failed} 项` : ''}。
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={wasteBusy !== ''}
              onClick={onScanWaste}
              className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"
            >
              <RefreshCw size={12} className={wasteBusy === 'scan' ? 'animate-spin' : ''} />
              <span>{wasteBusy === 'scan' ? '扫描中...' : '扫描冗余图片'}</span>
            </button>
            <button
              type="button"
              disabled={wasteBusy !== '' || !wastePreview || wastePreview.eligibleCount === 0}
              onClick={onRunWasteCleanup}
              className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs text-rose-600 dark:text-rose-400 disabled:opacity-50"
            >
              <Trash2 size={12} />
              <span>{wasteBusy === 'clean' ? '清理中...' : '一键清理废片'}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
