import { motion } from 'framer-motion';
import { Image, RefreshCw, TrendingUp, Users, XCircle } from 'lucide-react';
import type { AccountUsagePage, ModelUsageResponse } from '../../../api';
import { providerName } from '../providerName';
import { RequestFeedback, type AdminRequestState } from '../adminRequests';
import type { DateRange } from './accountsTypes';

function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  toneClass,
}: {
  label: string;
  value: number;
  hint?: string;
  icon: React.ElementType;
  toneClass: string;
}) {
  return (
    <motion.div className="accounts-kpi-card">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-[var(--fg-subtle)]">{label}</span>
        <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${toneClass}`}>
          <Icon size={16} aria-hidden="true" />
        </span>
      </div>
      <p className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-[var(--fg)] sm:text-[26px]">
        {value}
      </p>
      {hint && <p className="mt-1 text-[11.5px] text-[var(--fg-subtle)]">{hint}</p>}
    </motion.div>
  );
}

export function AccountUsageOverviewSection({
  accountUsage,
  appliedDateRange,
  accountsRequest,
  modelUsage,
  selectedModelKey,
  modelsRequest,
  onSelectModelKey,
  onReloadModelUsage,
}: {
  accountUsage: AccountUsagePage;
  appliedDateRange: DateRange;
  accountsRequest: AdminRequestState;
  modelUsage: ModelUsageResponse | null;
  selectedModelKey: string;
  modelsRequest: AdminRequestState;
  onSelectModelKey: (key: string) => void;
  onReloadModelUsage: () => void;
}) {
  const todayUsageSum = accountUsage.items.reduce((sum, item) => sum + item.usage.today, 0);
  const rangeTotalSum = accountUsage.items.reduce((sum, item) => sum + item.usage.total, 0);
  const rangeFailedSum = accountUsage.items.reduce((sum, item) => sum + item.usage.failed, 0);

  return (
    <>
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <StatCard
          label="账户总数"
          value={accountUsage.total}
          hint="实例成员"
          icon={Users}
          toneClass="bg-blue-500/12 text-blue-600 dark:text-blue-400"
        />
        <StatCard
          label="本页今日额度占用"
          value={todayUsageSum}
          hint="当日累计"
          icon={TrendingUp}
          toneClass="bg-violet-500/12 text-violet-600 dark:text-violet-400"
        />
        <StatCard
          label="本页区间消耗"
          value={rangeTotalSum}
          hint={`${appliedDateRange.start.slice(5)} ~ ${appliedDateRange.end.slice(5)}`}
          icon={Image}
          toneClass="bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
        />
        <StatCard
          label="本页区间失败"
          value={rangeFailedSum}
          hint="需关注任务"
          icon={XCircle}
          toneClass={
            rangeFailedSum > 0
              ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
              : 'bg-[var(--bg-subtle)] text-[var(--fg-subtle)]'
          }
        />
      </div>

      <section className="card admin-model-ranking overflow-hidden rounded-2xl">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-[var(--fg)]">模型消耗排行</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">按供应商与模型统计，查看各用户的生成次数与结果。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="input-field settings-pill-input h-9 min-w-[13rem] text-xs"
              aria-label="筛选模型"
              value={selectedModelKey}
              onChange={event => onSelectModelKey(event.target.value)}
              disabled={!modelUsage}
            >
              <option value="">全部供应商与模型</option>
              {modelUsage?.models.map(model => (
                <option key={model.provider + '::' + model.model} value={model.provider + '::' + model.model}>
                  {providerName(model.provider, model.providerLabel)} / {model.model}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onReloadModelUsage}
              className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs"
              disabled={modelsRequest.loading}
            >
              <RefreshCw size={12} className={modelsRequest.loading ? 'animate-spin' : ''} />
              <span>{modelsRequest.loading ? '加载中...' : '刷新'}</span>
            </button>
          </div>
        </header>

        <RequestFeedback request={modelsRequest} label="模型排行" onRetry={onReloadModelUsage} />

        {modelUsage && (
          <div className="overflow-x-auto">
            <table className="accounts-table min-w-[760px]">
              <thead>
                <tr>
                  {['供应商', '模型', '生成次数', '使用用户（次数 / 成功 / 失败）'].map(text => (
                    <th key={text}>{text}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {modelUsage.rankings
                  .filter(row => !selectedModelKey || row.provider + '::' + row.model === selectedModelKey)
                  .slice(0, 8)
                  .map(row => (
                    <tr key={row.provider + '::' + row.model}>
                      <td>
                        <span className="font-semibold text-[var(--fg)]" title={row.provider}>
                          {providerName(row.provider, row.providerLabel)}
                        </span>
                      </td>
                      <td>
                        <span
                          className="inline-flex rounded-lg border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2.5 py-0.5 font-mono text-xs text-[var(--fg)]"
                          title={row.model}
                        >
                          {row.model}
                        </span>
                      </td>
                      <td>
                        <span className="font-mono text-sm font-semibold tabular-nums text-[var(--fg)]">
                          {row.total}
                        </span>
                      </td>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.users.slice(0, 6).map((user, index) => (
                            <span
                              key={user.userId || index}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2.5 py-1 text-xs"
                            >
                              <strong className="font-medium text-[var(--fg)]">{user.username || '未记录用户'}</strong>
                              <span className="font-mono text-[var(--fg-muted)]">× {user.count}</span>
                              <span className="font-mono text-emerald-600 dark:text-emerald-400">成功 {user.completed}</span>
                              <span className={`font-mono ${user.failed > 0 ? 'text-rose-500 dark:text-rose-400' : 'text-[var(--fg-subtle)]'}`}>
                                失败 {user.failed}
                              </span>
                            </span>
                          ))}
                          {!row.users.length && <span className="text-xs text-[var(--fg-subtle)]">暂无数据</span>}
                        </div>
                      </td>
                    </tr>
                  ))}
                {!modelUsage.rankings.length && (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-xs text-[var(--fg-subtle)]">
                      暂无模型使用记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card overflow-hidden rounded-2xl">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--fg)]">账户消耗明细</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">按账户维度核对当日额度占用与区间成功 / 失败分布。</p>
          </div>
          <span className="rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--fg-muted)]">
            共 {accountUsage.total} 个账户
          </span>
        </header>
        <div className="overflow-x-auto">
          <table className="accounts-table min-w-[760px]">
            <thead>
              <tr>
                {['账户', '今日额度', '区间消耗', '区间成功', '区间失败', '区间模型使用'].map(text => (
                  <th key={text}>{text}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {accountUsage.items.map(item => (
                <tr key={item.id}>
                  <td>
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-text)]">
                        {item.username.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="font-medium text-[var(--fg)]">{item.username}</span>
                    </div>
                  </td>
                  <td className="font-mono text-xs font-semibold tabular-nums text-[var(--fg)]">{item.usage.today}</td>
                  <td className="font-mono text-xs font-semibold tabular-nums text-[var(--fg)]">{item.usage.total}</td>
                  <td>
                    <span className="inline-flex rounded-full bg-emerald-500/12 px-2 py-0.5 font-mono text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {item.usage.completed}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 font-mono text-xs font-medium ${
                        item.usage.failed > 0
                          ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                          : 'bg-[var(--bg-subtle)] text-[var(--fg-subtle)]'
                      }`}
                    >
                      {item.usage.failed}
                    </span>
                  </td>
                  <td
                    className="text-xs"
                    title={item.usage.models?.map(model => (model.providerLabel || model.provider) + '/' + model.model + '×' + model.count).join('、')}
                  >
                    {item.usage.models?.length ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.usage.models.slice(0, 3).map((model, index) => (
                          <span
                            key={index}
                            className="inline-flex items-center rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]"
                          >
                            {model.providerLabel || model.provider}/{model.model}×{model.count}
                          </span>
                        ))}
                        {item.usage.models.length > 3 && (
                          <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--fg-muted)]">
                            +{item.usage.models.length - 3}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-[var(--fg-subtle)]">—</span>
                    )}
                  </td>
                </tr>
              ))}
              {!accountUsage.items.length && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-xs text-[var(--fg-subtle)]">
                    {accountsRequest.loading ? '账户消耗加载中...' : '暂无消费记录'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
