import { ChevronLeft, ChevronRight, Key, Pencil, Plus, Save, Server, Trash2 } from 'lucide-react';
import type { AccountUsagePage, AdminUserGroup, UserPermissions } from '../../../api';
import type { AdminRequestState } from '../adminRequests';
import type { Account, AccountEdit, DeletionUser, PermissionEdit } from './accountsTypes';

export function AccountManageSection({
  personal,
  adminUsername,
  accountUsage,
  groups,
  groupFilter,
  newGroupName,
  groupDeletionPending,
  newUserUsername,
  newUserPassword,
  newUserQuota,
  accountEdits,
  permissionEdits,
  accountsRequest,
  mutation,
  onSetGroupFilter,
  onSetNewGroupName,
  onCreateGroup,
  onRequestRemoveGroup,
  onSetNewUserUsername,
  onSetNewUserPassword,
  onSetNewUserQuota,
  onCreateUser,
  onAssignGroup,
  onOpenPasswordReset,
  onOpenNoteEditor,
  onUpdateAccountEdit,
  onUpdateAccountPermission,
  onSaveUserPermissions,
  onSaveUser,
  onRequestDeleteUser,
  onChangePage,
}: {
  personal: boolean;
  adminUsername: string | null;
  accountUsage: AccountUsagePage;
  groups: AdminUserGroup[];
  groupFilter: string;
  newGroupName: string;
  groupDeletionPending: boolean;
  newUserUsername: string;
  newUserPassword: string;
  newUserQuota: string;
  accountEdits: Record<string, AccountEdit>;
  permissionEdits: Record<string, PermissionEdit>;
  accountsRequest: AdminRequestState;
  mutation: AdminRequestState;
  onSetGroupFilter: (id: string) => void;
  onSetNewGroupName: (name: string) => void;
  onCreateGroup: () => void;
  onRequestRemoveGroup: (group: AdminUserGroup) => void;
  onSetNewUserUsername: (value: string) => void;
  onSetNewUserPassword: (value: string) => void;
  onSetNewUserQuota: (value: string) => void;
  onCreateUser: () => void;
  onAssignGroup: (userId: string, groupId: string) => void;
  onOpenPasswordReset: (user: Account) => void;
  onOpenNoteEditor: (user: Account) => void;
  onUpdateAccountEdit: (user: Account, patch: Partial<AccountEdit>) => void;
  onUpdateAccountPermission: (user: Account, key: keyof UserPermissions, value: boolean) => void;
  onSaveUserPermissions: (userId: string) => void;
  onSaveUser: (userId: string) => void;
  onRequestDeleteUser: (user: DeletionUser) => void;
  onChangePage: (page: number) => void;
}) {
  const filteredManageItems = accountUsage.items.filter(item => !groupFilter || item.group?.id === groupFilter);

  return (
    <>
      <section className="card flex flex-wrap items-center gap-2 rounded-2xl p-4" aria-label="用户分组">
        <strong className="mr-1 text-xs font-semibold uppercase tracking-wide text-[var(--fg-subtle)]">用户分组</strong>
        <button
          type="button"
          className={'accounts-group-chip' + (!groupFilter ? ' active' : '')}
          onClick={() => onSetGroupFilter('')}
        >
          全部
        </button>
        {groups.map(group => (
          <span key={group.id} className="inline-flex items-center gap-1">
            <button
              type="button"
              className={'accounts-group-chip' + (groupFilter === group.id ? ' active' : '')}
              onClick={() => onSetGroupFilter(group.id)}
            >
              {group.name}
            </button>
            <button
              type="button"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-rose-500 transition-colors hover:bg-rose-500/10"
              aria-label={`删除分组 ${group.name}`}
              disabled={groupDeletionPending}
              onClick={() => onRequestRemoveGroup(group)}
            >
              <Trash2 size={12} />
            </button>
          </span>
        ))}
        <form
          className="ml-auto flex flex-wrap items-center gap-2"
          onSubmit={event => {
            event.preventDefault();
            onCreateGroup();
          }}
        >
          <input
            className="input-field settings-pill-input h-8 w-44 text-xs"
            value={newGroupName}
            maxLength={40}
            placeholder="新分组名称"
            aria-label="新分组名称"
            onChange={event => onSetNewGroupName(event.target.value)}
          />
          <button className="btn-primary h-8 rounded-full px-3.5 text-xs font-semibold" type="submit">
            创建分组
          </button>
        </form>
      </section>

      <section className="card rounded-2xl p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--fg)]">新增成员</h3>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--fg-subtle)]">
              <Server size={13} aria-hidden="true" />
              <span>全部账号统一使用管理员配置的模型通道，由服务器生成并保存结果，无需个人生图 Key。</span>
            </p>
          </div>
        </div>
        <form
          onSubmit={event => {
            event.preventDefault();
            onCreateUser();
          }}
          className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_130px_auto] sm:items-end"
          aria-label="新增成员"
        >
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-[var(--fg-muted)]">新增用户名</span>
            <input
              disabled={personal}
              value={newUserUsername}
              onChange={event => onSetNewUserUsername(event.target.value)}
              className="input-field settings-pill-input h-9 text-sm"
              minLength={3}
              maxLength={32}
              pattern="[A-Za-z0-9][A-Za-z0-9_.-]*"
              autoComplete="off"
              placeholder="至少 3 位字符"
              required
            />
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-[var(--fg-muted)]">初始密码</span>
            <input
              disabled={personal}
              type="password"
              value={newUserPassword}
              onChange={event => onSetNewUserPassword(event.target.value)}
              className="input-field settings-pill-input h-9 text-sm"
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
              placeholder="至少 8 位密码"
              required
            />
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-[var(--fg-muted)]">每日额度</span>
            <input
              disabled={personal}
              type="number"
              value={newUserQuota}
              onChange={event => onSetNewUserQuota(event.target.value)}
              className="input-field settings-pill-input h-9 text-center font-mono text-sm"
              min={0}
              max={100000}
              required
            />
          </label>
          <button
            type="submit"
            disabled={mutation.loading || personal}
            className="btn-primary flex h-9 items-center justify-center gap-1.5 rounded-full px-5 text-xs font-semibold"
          >
            <Plus size={14} />
            新增用户
          </button>
        </form>
      </section>

      <section className="card overflow-hidden rounded-2xl">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--fg)]">成员资料与权限控制</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">独立调整成员启停状态、每日额度上限与工作台功能权限。</p>
          </div>
          <span className="rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--fg-muted)]">
            当前显示 {filteredManageItems.length} / 共 {accountUsage.total} 个账户
          </span>
        </header>

        <div className="overflow-x-auto">
          <table className="accounts-table min-w-[980px]">
            <thead>
              <tr>
                {['账户', '状态', '每日额度', '功能权限', '操作'].map(text => (
                  <th key={text}>{text}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredManageItems.map(item => {
                const hasPermDiff = Boolean(
                  permissionEdits[item.id] &&
                    (Object.keys(permissionEdits[item.id]) as Array<keyof UserPermissions>).some(
                      key => permissionEdits[item.id]?.[key] !== item.permissions[key],
                    ),
                );
                return (
                  <tr key={item.id}>
                    <td>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-text)]">
                          {item.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="font-semibold text-[var(--fg)]">{item.username}</span>
                        <select
                          className="input-field settings-pill-input h-7 w-28 text-xs"
                          style={{ height: 28, minHeight: 28, paddingInline: 10 }}
                          aria-label={`${item.username} 的用户分组`}
                          value={item.group?.id || ''}
                          onChange={event => onAssignGroup(item.id, event.target.value)}
                        >
                          <option value="">未分组</option>
                          {groups.map(group => (
                            <option key={group.id} value={group.id}>
                              {group.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={mutation.loading}
                          onClick={() => onOpenPasswordReset(item)}
                          className="btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full p-0"
                          aria-label={`重置 ${item.username} 的密码`}
                          title="重置密码"
                        >
                          <Key size={13} />
                        </button>
                      </div>

                      <p className="mt-1.5 text-[11px] text-[var(--fg-subtle)]">
                        注册于 {new Date(item.createdAt).toLocaleDateString()}
                      </p>

                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <p className="max-w-56 whitespace-pre-wrap break-words rounded-xl bg-[var(--theme-panel-muted)] px-2.5 py-1 text-xs text-[var(--theme-text-muted)]">
                          {item.adminNote || '未添加管理员备注'}
                        </p>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                          disabled={mutation.loading}
                          aria-label={`编辑 ${item.username} 的管理员备注`}
                          onClick={() => onOpenNoteEditor(item)}
                        >
                          <Pencil size={11} />
                          {item.adminNote ? '编辑备注' : '添加备注'}
                          <span className="opacity-60">· 仅管理员可见</span>
                        </button>
                      </div>
                    </td>

                    <td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <label
                          className="settings-check-item inline-flex h-8 cursor-pointer items-center gap-2 rounded-full px-3 text-xs"
                          style={{ minHeight: 32 }}
                        >
                          <input
                            type="checkbox"
                            disabled={mutation.loading || (personal && (!adminUsername || item.username === adminUsername || !item.isActive))}
                            checked={accountEdits[item.id]?.isActive ?? item.isActive}
                            onChange={event => onUpdateAccountEdit(item, { isActive: event.target.checked })}
                            aria-label={`${item.username} 账户启用状态`}
                          />
                          <span className="font-medium text-[var(--fg)]">
                            {personal && item.username !== adminUsername
                              ? '个人版不可登录'
                              : (accountEdits[item.id]?.isActive ?? item.isActive)
                                ? '正常'
                                : '停用'}
                          </span>
                        </label>
                        {item.approvalStatus === 'pending' && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                            待审核
                          </span>
                        )}
                        {item.approvalStatus === 'rejected' && (
                          <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                            已拒绝
                          </span>
                        )}
                        {item.approvalStatus !== 'pending' && item.approvalStatus !== 'rejected' && item.dailyGenerationQuota <= 0 && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                            未分配额度
                          </span>
                        )}
                      </div>
                    </td>

                    <td>
                      <input
                        type="number"
                        min={0}
                        max={100000}
                        disabled={mutation.loading}
                        value={accountEdits[item.id]?.dailyGenerationQuota ?? String(item.dailyGenerationQuota)}
                        onChange={event => onUpdateAccountEdit(item, { dailyGenerationQuota: event.target.value })}
                        className="input-field settings-pill-input h-8 w-24 text-center font-mono text-xs font-semibold"
                        style={{ height: 32, minHeight: 32 }}
                        aria-label={`${item.username} 每日额度`}
                      />
                    </td>

                    <td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {([
                          ['canUseWorkspace', '工作台'],
                          ['canUseGallery', '画廊'],
                          ['canUseSharedPresets', '管理员预设'],
                        ] as const).map(([key, label]) => (
                          <label key={key} className="accounts-perm-chip">
                            <input
                              type="checkbox"
                              disabled={mutation.loading}
                              checked={permissionEdits[item.id]?.[key] ?? item.permissions[key]}
                              onChange={event => onUpdateAccountPermission(item, key, event.target.checked)}
                              aria-label={`${item.username} ${label}权限`}
                            />
                            <span>{label}</span>
                          </label>
                        ))}
                        {hasPermDiff && (
                          <button
                            type="button"
                            className="btn-primary h-7 rounded-full px-3 text-[11px] font-semibold"
                            onClick={() => onSaveUserPermissions(item.id)}
                            disabled={mutation.loading}
                          >
                            保存权限
                          </button>
                        )}
                      </div>
                    </td>

                    <td>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={mutation.loading}
                          onClick={() => onSaveUser(item.id)}
                          className="btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full p-0"
                          aria-label={`保存 ${item.username} 的配置`}
                          title="保存额度与状态"
                        >
                          <Save size={14} />
                        </button>
                        <button
                          type="button"
                          disabled={mutation.loading || (personal && item.username === adminUsername)}
                          onClick={() => onRequestDeleteUser(item)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-rose-500 transition-colors hover:bg-rose-500/10"
                          aria-label={`删除用户 ${item.username}`}
                          title={personal && item.username === adminUsername ? '个人版不能删除拥有者账号' : '删除用户'}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!accountUsage.items.length && (
                <tr>
                  <td colSpan={5} className="px-4 py-14 text-center text-xs text-[var(--fg-subtle)]">
                    {accountsRequest.loading ? '账户加载中...' : '暂无匹配账户'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-5 py-3 text-xs text-[var(--fg-muted)]">
          <span>
            共 {accountUsage.total} 个账户，第 {accountUsage.page} / {accountUsage.totalPages} 页
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChangePage(accountUsage.page - 1)}
              disabled={accountsRequest.loading || accountUsage.page <= 1}
              className="btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full p-0"
              aria-label="上一页"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              onClick={() => onChangePage(accountUsage.page + 1)}
              disabled={accountsRequest.loading || accountUsage.page >= accountUsage.totalPages}
              className="btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full p-0"
              aria-label="下一页"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
