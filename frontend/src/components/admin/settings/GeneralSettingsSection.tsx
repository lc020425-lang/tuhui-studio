import { Sparkles } from 'lucide-react';
import type { ApplicationProfile } from '../../../contexts/ApplicationProfile';
import { SettingsFieldCard } from './SettingsFieldCard';

export function GeneralSettingsSection({
  hidden,
  config,
  profile,
  onUpdate,
}: {
  hidden: boolean;
  config: Record<string, string>;
  profile: ApplicationProfile | null;
  onUpdate: (patch: Record<string, string>) => void;
}) {
  const announcementLength = (config.announcement_content || '').length;

  return (
    <div hidden={hidden} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <section className="card space-y-4 rounded-2xl p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">基础配置</h3>
                <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">工作台品牌展示名称与对外站点简介</p>
              </div>
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)]">
                <Sparkles size={14} />
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <SettingsFieldCard
                fieldKey="site_name"
                label="站点名称"
                value={config.site_name ?? ''}
                onChange={value => onUpdate({ site_name: value })}
                options={{ placeholder: '例如：图绘' }}
              />
              <SettingsFieldCard
                fieldKey="site_desc"
                label="站点描述"
                value={config.site_desc ?? ''}
                onChange={value => onUpdate({ site_desc: value })}
                options={{ placeholder: '例如：从 SKU 到合规成品图的电商产品图创作工作台' }}
              />
            </div>

            {profile?.edition !== 'personal' && (
              <div className="settings-check-item rounded-xl border border-[var(--line)] bg-[var(--theme-panel-muted)] px-3.5 py-2.5">
                <label className="flex w-full cursor-pointer items-center justify-between gap-3 text-xs font-medium text-[var(--fg)]">
                  <span className="min-w-0">
                    <span className="block font-semibold text-[var(--fg)]">
                      免审核快速注册（自动开通并默认分配 50 张/日额度）
                    </span>
                    <span className="mt-0.5 block text-[11px] font-normal leading-4 text-[var(--fg-subtle)]">
                      勾选并保存后，新用户自主注册无需管理员审批，提交即自动开通并获得每日 50 次生成额度；取消勾选则恢复人工审核。
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    aria-label="免审核快速注册（默认分配 50 张每日额度）"
                    checked={config.register_auto_approve === 'true'}
                    onChange={event => onUpdate({ register_auto_approve: String(event.target.checked) })}
                  />
                </label>
              </div>
            )}
          </section>

          <section className="card space-y-4 rounded-2xl p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">每日公告</h3>
                <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">
                  登录页或进入工作台时自动展示一次。更新标题或内容后会再提示一次，关闭后可在画图队列栏重新查看。
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-end">
              <div className="settings-check-item">
                <label className="flex w-full cursor-pointer items-center justify-between gap-3 py-2 text-xs font-medium text-[var(--fg)]">
                  <span>启用公告</span>
                  <input
                    type="checkbox"
                    checked={config.announcement_enabled === 'true'}
                    onChange={event => onUpdate({ announcement_enabled: String(event.target.checked) })}
                  />
                </label>
              </div>

              <label className="block min-w-0">
                <span className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">公告标题</span>
                <input
                  className="input-field settings-pill-input w-full text-sm"
                  value={config.announcement_title ?? ''}
                  onChange={event => onUpdate({ announcement_title: event.target.value })}
                  maxLength={80}
                  placeholder="例如：平台更新通知"
                />
              </label>
            </div>

            <label className="block">
              <span className="mb-1.5 flex items-center justify-between text-xs font-medium text-[var(--fg-muted)]">
                <span>公告内容</span>
                <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--fg-subtle)]">
                  {announcementLength}/2000
                </span>
              </span>
              <textarea
                className="input-field settings-textarea-pill min-h-[120px] w-full resize-y text-sm leading-6"
                value={config.announcement_content ?? ''}
                onChange={event => onUpdate({ announcement_content: event.target.value })}
                maxLength={2000}
                placeholder="填写需要向所有普通用户展示的公告内容，支持换行。"
              />
            </label>
          </section>
        </div>

        <div className="space-y-4">
          <section className="card space-y-3 rounded-2xl p-5" aria-label="部署运行模式">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">运行模式</h3>
                <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">实例模式与成员使用边界</p>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--fg-muted)]">
                {profile ? '部署只读' : '待读取'}
              </span>
            </div>

            <dl className="grid gap-2">
              <div
                className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
              >
                <dt className="shrink-0 text-[var(--fg-subtle)]">当前版本</dt>
                <dd className="m-0 font-semibold text-[var(--fg)]">{profile?.label || '尚未读取运行模式'}</dd>
              </div>
              {profile?.edition === 'team' && (
                <div
                  className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <dt className="shrink-0 text-[var(--fg-subtle)]">团队名称</dt>
                  <dd className="m-0 font-semibold text-[var(--fg)]">{profile.teamName}</dd>
                </div>
              )}
              <div
                className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
              >
                <dt className="shrink-0 text-[var(--fg-subtle)]">使用范围</dt>
                <dd className="m-0 text-right font-medium text-[var(--fg)]">
                  {profile?.edition === 'personal'
                    ? '站点拥有者个人使用'
                    : profile
                      ? '一个实例、一个团队，由管理员管理成员'
                      : '以服务器配置为准'}
                </dd>
              </div>
            </dl>

            <p className="m-0 text-[11.5px] leading-5 text-[var(--fg-subtle)]">
              运行模式在部署时设置，修改后需重启服务；此处只显示当前状态。个人版保留创作、模型配置、额度和版本更新功能，团队版开放成员协作。
            </p>
            {profile?.legacy && (
              <p className="m-0 text-[11.5px] text-amber-600 dark:text-amber-400">
                当前服务未返回版本模式信息，按已有团队模式兼容显示。
              </p>
            )}
          </section>

          <section className="card space-y-3 rounded-2xl p-5">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">全局附加指令</h3>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">
                对齐 ChatGPT2API 全局系统提示词，作为提示词优化与合规审查的附加约束
              </p>
            </div>
            <textarea
              aria-label="全局系统提示词"
              className="input-field settings-textarea-pill min-h-[140px] w-full resize-y text-xs leading-5"
              value={config.global_system_prompt ?? ''}
              onChange={event => onUpdate({ global_system_prompt: event.target.value })}
              maxLength={2000}
              placeholder="例如：优先保证商品主体完整与光影一致，避免出现违禁文案或侵权标志。"
            />
          </section>
        </div>
      </div>
    </div>
  );
}
