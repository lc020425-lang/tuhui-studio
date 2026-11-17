import { Cpu, HardDrive, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import type {
  CleanupScope,
  StorageInfo,
  WasteImageCleanupResult,
  WasteImagePreview,
} from '../../../api';
import type { ApplicationProfile } from '../../../contexts/ApplicationProfile';
import { SettingsFieldCard } from './SettingsFieldCard';

function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

const RETENTION_PRESETS: Array<{ label: string; value: string; hint: string }> = [
  { label: '24 小时', value: '24', hint: '高频测试环境' },
  { label: '3 天', value: '72', hint: '紧凑磁盘模式' },
  { label: '7 天 (推荐)', value: '168', hint: '对齐画廊 7 天展示' },
  { label: '30 天', value: '720', hint: '长周期留档' },
  { label: '永不自动清理', value: '0', hint: '仅手动清理' },
];

const CLEANUP_SCOPES: Array<{ id: CleanupScope; label: string; desc: string }> = [
  { id: 'all_unkept', label: '全部未保留草稿 (>5分钟)', desc: '立即释放所有未收藏/未入作品集的草稿生图' },
  { id: '24h', label: '24 小时前未保留图', desc: '保留近一天草稿，清理更早的未保留图片' },
  { id: 'policy', label: '按自动保留周期清理', desc: '按上方设定小时数清理过期图片与历史失败日志' },
];

export function GenerationStorageSection({
  hidden,
  config,
  profile,
  storage,
  cleanupScope,
  wastePreview,
  wasteCleanupResult,
  wasteBusy,
  onUpdate,
  onChangeCleanupScope,
  onScanWaste,
  onRunWasteCleanup,
  onTrimMemory,
}: {
  hidden: boolean;
  config: Record<string, string>;
  profile: ApplicationProfile | null;
  storage: StorageInfo | null;
  cleanupScope: CleanupScope;
  wastePreview: WasteImagePreview | null;
  wasteCleanupResult: WasteImageCleanupResult | null;
  wasteBusy: '' | 'scan' | 'clean' | 'trim';
  onUpdate: (patch: Record<string, string>) => void;
  onChangeCleanupScope: (scope: CleanupScope) => void;
  onScanWaste: (scope?: CleanupScope) => void;
  onRunWasteCleanup: () => void;
  onTrimMemory: () => void;
}) {
  const upscaleEnabled = config.image_upscale_enabled !== 'false';
  const configuredRetention = (config.image_retention_hours ?? '').trim();
  const effectiveRetentionHours = configuredRetention === '' ? 168 : Number(configuredRetention);
  const autoCleanupEnabled = Number.isFinite(effectiveRetentionHours) ? effectiveRetentionHours > 0 : true;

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
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">图片存储</h3>
                <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">本地生成图片落盘目录与占用</p>
              </div>
              {storage?.imageDiskBytes !== undefined && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--fg)]">
                  <HardDrive size={11} />
                  {formatBytes(storage.imageDiskBytes)}
                </span>
              )}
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
                  <dt className="text-[11px] text-[var(--fg-subtle)]">已存图片与保留保护</dt>
                  <dd className="m-0 mt-0.5 text-xs font-semibold tabular-nums text-[var(--fg)]">
                    {storage.completedCount} 张
                    <span className="ml-1 font-normal text-[var(--fg-subtle)]">/ 共 {storage.imageCount} 条记录</span>
                    {(storage.keptCount !== undefined || storage.unkeptActiveCount !== undefined) && (
                      <span className="mt-0.5 block text-[11px] font-normal text-[var(--fg-subtle)]">
                        已保护保留 {storage.keptCount ?? 0} 张 · 未保留草稿 {storage.unkeptActiveCount ?? 0} 张
                      </span>
                    )}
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
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">视频存储</h3>
                <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">本地视频目录与任务计数</p>
              </div>
              {storage?.videoDiskBytes !== undefined && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--fg)]">
                  <HardDrive size={11} />
                  {formatBytes(storage.videoDiskBytes)}
                </span>
              )}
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
            <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">生成与自动清理策略</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">画廊公开策略、多模态理解、自动超分与后台定时清理</p>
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
                placeholder: '默认 168 (7天，0 表示不自动清理)',
                help: '后台每 30 分钟自动清理超时未保留图片；「本人保留」与作品集永久受保护',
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
                placeholder: '默认 720 (30天，0 表示永久)',
                help: '自动清理超期的历史失败/已回收日志记录，不影响当日额度统计',
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5" role="group" aria-label="图片自动清理快捷时长">
            <span className="mr-1 text-[11px] text-[var(--fg-subtle)]">快捷设定：</span>
            {RETENTION_PRESETS.map(preset => {
              const active = (configuredRetention || '168') === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  title={preset.hint}
                  aria-pressed={active}
                  onClick={() => onUpdate({ image_retention_hours: preset.value })}
                  className={
                    'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                    (active
                      ? 'border-[var(--accent-line)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--line)] bg-[var(--bg-inset)] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:text-[var(--fg)]')
                  }
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </section>

        <section className="card space-y-3.5 rounded-2xl p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">冗余图片与内存清理</h3>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">
                支持后台定时自动回收与手动分级清理；已「本人保留」与作品集图片始终受白名单保护
              </p>
            </div>
            <span
              className={
                'shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ' +
                (autoCleanupEnabled
                  ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                  : 'border-amber-500/30 bg-amber-500/12 text-amber-600 dark:text-amber-400')
              }
            >
              {autoCleanupEnabled ? `自动巡检已开启 (${effectiveRetentionHours}h)` : '仅手动清理'}
            </span>
          </div>

          {storage?.processMemory && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs"
              style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
            >
              <div className="flex items-center gap-2">
                <Cpu size={14} className="text-[var(--accent-text)]" />
                <div>
                  <span className="font-medium text-[var(--fg)]">
                    服务进程内存：{formatBytes(storage.processMemory.rssBytes)}
                  </span>
                  <span className="ml-2 text-[11px] text-[var(--fg-subtle)]">
                    JS 堆 {formatBytes(storage.processMemory.heapUsedBytes)} · Sharp 原生缓存已设为即时释放
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled={wasteBusy !== ''}
                onClick={onTrimMemory}
                className="btn-ghost inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px]"
              >
                <Sparkles size={11} />
                <span>{wasteBusy === 'trim' ? '释放中…' : '释放缓存内存'}</span>
              </button>
            </div>
          )}

          {storage?.retention?.lastRunAt && (
            <p className="m-0 text-[11px] text-[var(--fg-subtle)]">
              最近一次{storage.retention.lastTrigger === 'auto' ? '自动巡检' : '手动清理'}：
              {new Date(storage.retention.lastRunAt).toLocaleString('zh-CN')} · 清理图片 {storage.retention.lastDiscardedImages} 张
              {storage.retention.lastFreedBytes > 0 ? `（释放 ${formatBytes(storage.retention.lastFreedBytes)}）` : ''}
            </p>
          )}

          <div className="grid grid-cols-1 gap-1.5" role="radiogroup" aria-label="手动清理范围">
            {CLEANUP_SCOPES.map(item => {
              const selected = cleanupScope === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    onChangeCleanupScope(item.id);
                    onScanWaste(item.id);
                  }}
                  className={
                    'flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ' +
                    (selected
                      ? 'border-[var(--accent-line)] bg-[var(--accent-soft)] text-[var(--fg)]'
                      : 'border-[var(--line)] bg-[var(--bg-inset)] text-[var(--fg-muted)] hover:border-[var(--line-strong)]')
                  }
                >
                  <span className="font-medium">{item.label}</span>
                  <span className="text-[11px] text-[var(--fg-subtle)]">{item.desc}</span>
                </button>
              );
            })}
          </div>

          {wastePreview && (
            <div
              className="grid grid-cols-3 gap-2 rounded-xl border p-3 text-xs"
              style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
            >
              <div>
                <span className="text-[11px] text-[var(--fg-subtle)]">可清理图片</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--fg)]">
                  {wastePreview.eligibleCount} 张
                </p>
              </div>
              <div>
                <span className="text-[11px] text-[var(--fg-subtle)]">预计释放磁盘</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--fg)]">
                  {formatBytes(wastePreview.estimatedBytes)}
                </p>
              </div>
              <div>
                <span className="text-[11px] text-[var(--fg-subtle)]">判定阈值</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--fg)]">
                  {wastePreview.minAgeMinutes >= 60
                    ? `≥ ${Math.round(wastePreview.minAgeMinutes / 60)} 小时`
                    : `≥ ${wastePreview.minAgeMinutes} 分钟`}
                </p>
              </div>
            </div>
          )}

          {wasteCleanupResult && (
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              最近清理：扫描 {wasteCleanupResult.scanned} 项，已清理 {wasteCleanupResult.discarded} 张图片
              {wasteCleanupResult.freedBytes ? `（释放 ${formatBytes(wasteCleanupResult.freedBytes)}）` : ''}
              {wasteCleanupResult.prunableLogsDeleted ? `，清理过期日志 ${wasteCleanupResult.prunableLogsDeleted} 条` : ''}
              {wasteCleanupResult.failed > 0 ? `，失败 ${wasteCleanupResult.failed} 项` : ''}。
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={wasteBusy !== ''}
              onClick={() => onScanWaste(cleanupScope)}
              className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"
            >
              <RefreshCw size={12} className={wasteBusy === 'scan' ? 'animate-spin' : ''} />
              <span>{wasteBusy === 'scan' ? '扫描中...' : '扫描冗余图片'}</span>
            </button>
            <button
              type="button"
              disabled={wasteBusy !== '' || !wastePreview || (wastePreview.eligibleCount === 0 && !wastePreview.prunableLogCount)}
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
