import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Clock3, RefreshCw, Search, ShieldCheck, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  AccountUsagePage,
  AdminUserGroup,
  ManagedUserDeletionOptions,
  ModelUsageResponse,
  UserPermissions,
  approveManagedUser,
  createAdminUserGroup,
  createManagedUser,
  deleteAdminUserGroup,
  deleteManagedUser,
  getAccountUsage,
  getAdminUserGroups,
  getManagedUserDeletionOptions,
  getModelUsageRankings,
  rejectManagedUser,
  resetManagedUserPassword,
  updateManagedUser,
  updateManagedUserNote,
  updateManagedUserPermissions,
  updateSiteConfig,
} from '../../api';
import { DateRangePicker } from './DateRangePicker';
import { adminError, RequestFeedback, useAdminRequest } from './adminRequests';
import { useAdminStore } from '../../store';
import { useApplicationProfile } from '../../contexts/ApplicationProfile';
import { AccountActionModals } from './accounts/AccountActionModals';
import { AccountManageSection } from './accounts/AccountManageSection';
import { AccountUsageOverviewSection } from './accounts/AccountUsageOverviewSection';
import {
  accountEditOf,
  dateInputValue,
  recentDateRange,
  validQuota,
  type Account,
  type AccountEdit,
  type Cleanup,
  type DeleteOutcome,
  type DeletionUser,
  type PermissionEdit,
  type TransferDialog,
} from './accounts/accountsTypes';

export function AccountsTab({
  active,
  registerAutoApprove: registerAutoApproveProp = false,
  onSiteSaved,
  onPendingApprovalsCountChange,
}: {
  active: boolean;
  registerAutoApprove?: boolean;
  onSiteSaved?: () => void;
  onPendingApprovalsCountChange?: (count: number) => void;
}) {
  const profile = useApplicationProfile();
  const personal = profile?.edition === 'personal';
  const adminUsername = useAdminStore(state => state.username);
  const [dateRange, setDateRange] = useState(() => recentDateRange(30));
  const [appliedDateRange, setAppliedDateRange] = useState(dateRange);
  const [accountUsage, setAccountUsage] = useState<AccountUsagePage>({ items: [], total: 0, page: 1, totalPages: 1 });
  const [accountSearch, setAccountSearch] = useState('');
  const [groups, setGroups] = useState<AdminUserGroup[]>([]);
  const [accountView, setAccountView] = useState<'today' | 'manage'>('today');
  const [groupFilter, setGroupFilter] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [groupDeletion, setGroupDeletion] = useState<AdminUserGroup | null>(null);
  const [groupDeletionPending, setGroupDeletionPending] = useState(false);
  const [modelUsage, setModelUsage] = useState<ModelUsageResponse | null>(null);
  const [selectedModelKey, setSelectedModelKey] = useState('');
  const [accountEdits, setAccountEdits] = useState<Record<string, AccountEdit>>({});
  const [permissionEdits, setPermissionEdits] = useState<Record<string, PermissionEdit>>({});
  const dirtyAccountIds = useRef(new Set<string>());
  // Tombstones survive tab switches and exclude even an already in-flight stale list response.
  const deletedIds = useRef(new Set<string>());
  const [pendingCleanup, setPendingCleanup] = useState<Record<string, Cleanup>>({});
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeletionUser | null>(null);
  const deleteInFlight = useRef(false);
  const [transferDialog, setTransferDialog] = useState<TransferDialog | null>(null);
  const [transferOptions, setTransferOptions] = useState<ManagedUserDeletionOptions | null>(null);
  const [transferSearch, setTransferSearch] = useState('');
  const [transferToUserId, setTransferToUserId] = useState('');
  const [newUserUsername, setNewUserUsername] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserQuota, setNewUserQuota] = useState('50');
  const [noteUser, setNoteUser] = useState<Account | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [passwordUser, setPasswordUser] = useState<Account | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [approvalQuotas, setApprovalQuotas] = useState<Record<string, string>>({});
  const [registerAutoApproveOverride, setRegisterAutoApproveOverride] = useState<{ base: boolean; value: boolean } | null>(null);
  const [registerPolicySaving, setRegisterPolicySaving] = useState(false);
  const registerAutoApprove = registerAutoApproveOverride && registerAutoApproveOverride.base === registerAutoApproveProp
    ? registerAutoApproveOverride.value
    : registerAutoApproveProp;

  const accountsRequest = useAdminRequest('账户消耗加载失败');
  const modelsRequest = useAdminRequest('模型使用数据加载失败');
  const mutation = useAdminRequest('账户操作失败');
  const transferOptionsRequest = useAdminRequest('接收用户加载失败');
  const [mutationRetry, setMutationRetry] = useState<(() => void) | undefined>();
  const lastAccountQuery = useRef({ page: 1, search: '', range: appliedDateRange });
  const latestAccounts = useRef(accountUsage);
  useLayoutEffect(() => {
    latestAccounts.current = accountUsage;
  }, [accountUsage]);

  const acceptAccounts = (page: AccountUsagePage) => {
    const items = page.items.filter(item => !deletedIds.current.has(item.id));
    const pendingApprovals = page.pendingApprovals?.filter(item => !deletedIds.current.has(item.id));
    onPendingApprovalsCountChange?.(
      pendingApprovals ? pendingApprovals.length : items.filter(item => item.approvalStatus === 'pending').length,
    );
    setAccountUsage({
      ...page,
      items,
      ...(pendingApprovals !== undefined ? { pendingApprovals } : {}),
      total: Math.max(0, page.total - (page.items.length - items.length)),
    });
    setAccountEdits(current => {
      const next = { ...current };
      for (const item of items) {
        if (!dirtyAccountIds.current.has(item.id) || !current[item.id]) next[item.id] = accountEditOf(item);
      }
      return next;
    });
  };

  const loadAccountUsage = (page = 1, search = accountSearch, range = appliedDateRange) => {
    lastAccountQuery.current = { page, search, range };
    return accountsRequest.run(
      () => getAccountUsage({ page, limit: 20, search: search.trim() || undefined, ...range }),
      acceptAccounts,
    );
  };

  const retryAccounts = () => {
    const { page, search, range } = lastAccountQuery.current;
    void loadAccountUsage(page, search, range);
  };

  const refreshAccounts = (page = lastAccountQuery.current.page) => {
    const { search, range } = lastAccountQuery.current;
    void loadAccountUsage(page, search, range);
  };

  const loadModelUsage = (modelKey = selectedModelKey, range = appliedDateRange) =>
    modelsRequest.run(
      () => getModelUsageRankings({ model: modelKey || undefined, limit: 100, ...range }),
      setModelUsage,
    );

  useEffect(() => {
    if (active) {
      void loadAccountUsage();
      void loadModelUsage();
      void getAdminUserGroups()
        .then(setGroups)
        .catch(() => setGroups([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const toggleRegisterAutoApprove = async (nextEnabled: boolean) => {
    if (personal || registerPolicySaving) return;
    setRegisterPolicySaving(true);
    try {
      await updateSiteConfig({ register_auto_approve: String(nextEnabled) });
      setRegisterAutoApproveOverride({ base: registerAutoApproveProp, value: nextEnabled });
      onSiteSaved?.();
      toast.success(
        nextEnabled
          ? '已开启免审核快速注册（新用户自动获得每日 50 张额度）'
          : '已恢复人工审核模式（新用户需管理员审核并分配额度）',
      );
    } catch (error) {
      toast.error(adminError(error));
    } finally {
      setRegisterPolicySaving(false);
    }
  };

  const updateAccountEdit = (item: Account, patch: Partial<AccountEdit>) => {
    dirtyAccountIds.current.add(item.id);
    setAccountEdits(current => ({
      ...current,
      [item.id]: {
        ...(current[item.id] || accountEditOf(item)),
        ...patch,
      },
    }));
  };

  const createGroup = async () => {
    const name = newGroupName.trim();
    if (!name) return;
    await mutation.run(
      () => createAdminUserGroup(name),
      group => {
        setGroups(current => [...current, group].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')));
        setNewGroupName('');
        toast.success('分组已创建');
      },
    );
  };

  const requestRemoveGroup = async (group: AdminUserGroup) => {
    if (groupDeletionPending) return;
    setGroupDeletionPending(true);
    try {
      await deleteAdminUserGroup(group.id);
      setGroups(current => current.filter(item => item.id !== group.id));
      if (groupFilter === group.id) setGroupFilter('');
      setGroupDeletion(null);
      refreshAccounts();
      toast.success('分组已删除');
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 409) setGroupDeletion(group);
      else toast.error(adminError(error));
    } finally {
      setGroupDeletionPending(false);
    }
  };

  const confirmRemoveGroup = async (mode: 'release' | 'delete-users') => {
    const group = groupDeletion;
    if (!group || groupDeletionPending) return;
    setGroupDeletionPending(true);
    try {
      await deleteAdminUserGroup(group.id, mode);
      setGroups(current => current.filter(item => item.id !== group.id));
      if (groupFilter === group.id) setGroupFilter('');
      setGroupDeletion(null);
      refreshAccounts();
      toast.success(mode === 'delete-users' ? '分组及组内用户已删除' : '分组已删除，用户已保留');
    } catch (error) {
      toast.error(adminError(error));
    } finally {
      setGroupDeletionPending(false);
    }
  };

  const assignGroup = async (id: string, groupId: string) => {
    await mutation.run(
      () => updateManagedUser(id, { groupId: groupId || null }),
      () => refreshAccounts(),
    );
  };

  const createUser = async () => {
    if (personal) {
      toast.error('个人版不开放新增成员，请在部署时切换为团队版');
      return;
    }
    if (!validQuota(newUserQuota)) {
      toast.error('每日额度必须是 0 到 100000 之间的整数');
      return;
    }
    setMutationRetry(() => () => void createUser());
    await mutation.run(
      () =>
        createManagedUser({
          username: newUserUsername.trim(),
          password: newUserPassword,
          dailyGenerationQuota: Number(newUserQuota),
          isActive: true,
        }),
      () => {
        setNewUserUsername('');
        setNewUserPassword('');
        setNewUserQuota('50');
        refreshAccounts(1);
        toast.success('用户已新增');
      },
    );
  };

  const saveUser = async (id: string) => {
    if (deletedIds.current.has(id)) return;
    const edit = accountEdits[id];
    if (!edit || !validQuota(edit.dailyGenerationQuota)) {
      toast.error('每日额度必须是 0 到 100000 之间的整数');
      return;
    }
    const item = latestAccounts.current.items.find(account => account.id === id);
    const changedStatus = item && item.isActive !== edit.isActive;
    if (personal && changedStatus && (edit.isActive || item.username === adminUsername)) {
      toast.error('个人版仅允许站点拥有者使用，不能启用其他成员或停用拥有者');
      return;
    }
    setMutationRetry(() => () => void saveUser(id));
    await mutation.run(
      () =>
        updateManagedUser(id, {
          dailyGenerationQuota: Number(edit.dailyGenerationQuota),
          ...(changedStatus ? { isActive: edit.isActive } : {}),
        }),
      () => {
        dirtyAccountIds.current.delete(id);
        refreshAccounts();
        toast.success('用户配置已保存');
      },
    );
  };

  const approveUser = async (id: string, username: string) => {
    if (personal) {
      toast.error('个人版不开放审核通过其他成员');
      return;
    }
    const rawQuota = (approvalQuotas[id] ?? '50').trim();
    const quota = Number(rawQuota);
    if (!/^\d+$/.test(rawQuota) || !Number.isInteger(quota) || quota < 1 || quota > 100_000) {
      toast.error('请为该用户分配 1 到 100000 之间的每日额度后再同意申请');
      return;
    }
    setMutationRetry(() => () => void approveUser(id, username));
    await mutation.run(
      () => approveManagedUser(id, quota),
      () => {
        dirtyAccountIds.current.delete(id);
        refreshAccounts();
        toast.success(`已同意 ${username} 的申请并分配每日 ${quota} 次额度`);
      },
    );
  };

  const rejectUser = async (id: string, username: string) => {
    setMutationRetry(() => () => void rejectUser(id, username));
    await mutation.run(
      () => rejectManagedUser(id),
      () => {
        dirtyAccountIds.current.delete(id);
        refreshAccounts();
        toast.success(`已拒绝 ${username} 的注册申请`);
      },
    );
  };

  const pendingApprovals =
    accountUsage.pendingApprovals ?? accountUsage.items.filter(item => item.approvalStatus === 'pending');

  const updateAccountPermission = (item: Account, key: keyof UserPermissions, value: boolean) => {
    setPermissionEdits(current => {
      const edit = { ...current[item.id] };
      if (value === item.permissions[key]) delete edit[key];
      else edit[key] = value;
      return { ...current, [item.id]: edit };
    });
  };

  const saveUserPermissions = async (id: string) => {
    if (deletedIds.current.has(id)) return;
    const edit = permissionEdits[id];
    if (!edit || !Object.keys(edit).length) return;
    setMutationRetry(() => () => void saveUserPermissions(id));
    await mutation.run(
      () => updateManagedUserPermissions(id, edit),
      () => {
        setPermissionEdits(current => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        refreshAccounts();
        toast.success('用户权限已保存');
      },
    );
  };

  const removeFromActive = (id: string) => {
    deletedIds.current.add(id);
    dirtyAccountIds.current.delete(id);
    setAccountUsage(current => ({
      ...current,
      items: current.items.filter(item => item.id !== id),
      ...(current.pendingApprovals !== undefined
        ? { pendingApprovals: current.pendingApprovals.filter(item => item.id !== id) }
        : {}),
      total: Math.max(0, current.total - Number(current.items.some(item => item.id === id))),
    }));
    setAccountEdits(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setPermissionEdits(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    if (passwordUser?.id === id) setPasswordUser(null);
    if (noteUser?.id === id) setNoteUser(null);
  };

  const loadTransferOptions = (item: DeletionUser, search = transferSearch) => {
    setTransferOptions(null);
    setTransferToUserId('');
    return transferOptionsRequest.run(
      () => (search.trim() ? getManagedUserDeletionOptions(item.id, search.trim()) : getManagedUserDeletionOptions(item.id)),
      options => {
        setTransferOptions(options);
        setTransferDialog(current => (current?.user.id === item.id ? { ...current, references: options.references } : current));
      },
    );
  };

  const closeTransferDialog = () => {
    if (mutation.loading) return;
    transferOptionsRequest.invalidate();
    mutation.invalidate();
    setMutationRetry(undefined);
    setTransferDialog(null);
    setTransferOptions(null);
    setTransferToUserId('');
    setTransferSearch('');
  };

  const closeDeleteConfirmation = () => {
    if (mutation.loading || deleteInFlight.current) return;
    setDeleteConfirmation(null);
    mutation.invalidate();
    setMutationRetry(undefined);
  };

  const requestDeleteUser = (item: DeletionUser) => {
    if (mutation.loading || deleteInFlight.current) return;
    if (personal && item.username === adminUsername) {
      toast.error('个人版不能删除拥有者账号');
      return;
    }
    mutation.invalidate();
    setMutationRetry(undefined);
    setDeleteConfirmation(item);
  };

  const deleteUser = async (item: DeletionUser, cleanupOnly = false, transferTarget?: string) => {
    if (deleteInFlight.current) return;
    if (personal && item.username === adminUsername) {
      toast.error('个人版不能删除拥有者账号');
      return;
    }
    deleteInFlight.current = true;
    setMutationRetry(() => () => void deleteUser(item, cleanupOnly, transferTarget));
    try {
      await mutation.run(
        async (): Promise<DeleteOutcome> => {
          try {
            const result = transferTarget
              ? await deleteManagedUser(item.id, transferTarget)
              : await deleteManagedUser(item.id);
            return { kind: 'deleted', result, cleanup: null };
          } catch (error) {
            const data = (error as {
              response?: {
                data?: {
                  code?: string;
                  references?: ManagedUserDeletionOptions['references'];
                  userDeleted?: boolean;
                  cleanupPending?: boolean;
                  retryable?: boolean;
                };
              };
            })?.response?.data;
            if (!cleanupOnly && !transferTarget && data?.code === 'ACCOUNT_TRANSFER_REQUIRED') {
              return { kind: 'transfer', references: data.references || { projects: 0, schemes: 0 } };
            }
            if (!data?.userDeleted) throw error;
            return {
              kind: 'deleted',
              result: null,
              cleanup: data.cleanupPending
                ? { ...item, message: adminError(error), retryable: data.retryable === true }
                : null,
            };
          }
        },
        outcome => {
          if (outcome.kind === 'transfer') {
            setDeleteConfirmation(null);
            setTransferDialog({ user: item, references: outcome.references });
            setTransferSearch('');
            void loadTransferOptions(item, '');
            return;
          }
          const { result, cleanup } = outcome;
          setDeleteConfirmation(null);
          setTransferDialog(null);
          setTransferOptions(null);
          setTransferToUserId('');
          transferOptionsRequest.invalidate();
          removeFromActive(item.id);
          setPendingCleanup(current => {
            const next = { ...current };
            if (cleanup) next[item.id] = cleanup;
            else delete next[item.id];
            return next;
          });
          if (!cleanup) {
            toast.success(
              cleanupOnly
                ? `${item.username} 的遗留清理已完成`
                : `已删除 ${item.username}，保留 ${result?.retainedImages ?? 0} 条历史记录`,
            );
          }
          const current = latestAccounts.current;
          refreshAccounts(current.items.length === 1 ? Math.max(1, current.page - 1) : lastAccountQuery.current.page);
        },
      );
    } finally {
      deleteInFlight.current = false;
    }
  };

  const resetUserPassword = async () => {
    if (!passwordUser || deletedIds.current.has(passwordUser.id)) return;
    if (Array.from(resetPassword).length < 8) {
      toast.error('用户新密码至少需要 8 位');
      return;
    }
    if (new TextEncoder().encode(resetPassword).length > 72) {
      toast.error('用户新密码不能超过 72 个 UTF-8 字节');
      return;
    }
    if (resetPassword !== resetPasswordConfirm) {
      toast.error('两次输入的新密码不一致');
      return;
    }
    setMutationRetry(() => () => void resetUserPassword());
    await mutation.run(
      () => resetManagedUserPassword(passwordUser.id, resetPassword),
      () => {
        setPasswordUser(null);
        setResetPassword('');
        setResetPasswordConfirm('');
        toast.success(`${passwordUser.username} 的密码已重置`);
      },
    );
  };

  const closeNote = () => {
    if (mutation.loading) return;
    if (noteUser && noteDraft !== (noteUser.adminNote || '') && !window.confirm('备注尚未保存，确定放弃修改？')) return;
    setNoteUser(null);
    setNoteDraft('');
    mutation.invalidate();
    setMutationRetry(undefined);
  };

  const saveNote = async () => {
    if (!noteUser || deletedIds.current.has(noteUser.id)) return;
    if (Array.from(noteDraft.trim()).length > 500) {
      toast.error('备注最多 500 字');
      return;
    }
    const id = noteUser.id;
    setMutationRetry(undefined);
    await mutation.run(
      () => updateManagedUserNote(id, noteDraft.trim()),
      result => {
        if (deletedIds.current.has(id)) return;
        accountsRequest.invalidate();
        setAccountUsage(current => ({
          ...current,
          items: current.items.map(item => (item.id === id ? { ...item, adminNote: result.adminNote } : item)),
        }));
        setNoteUser(null);
        setNoteDraft('');
        toast.success(result.adminNote ? '管理员备注已保存' : '管理员备注已清空');
      },
    );
  };

  return (
    <motion.div initial={false} className="accounts-page space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">账户管理</h2>
          <p className="mt-1 text-xs text-[var(--fg-subtle)]">分别查看今日消耗，以及用户资料、分组和权限。</p>
        </div>
        <form
          className="flex w-full flex-wrap items-center gap-2 sm:w-auto"
          onSubmit={event => {
            event.preventDefault();
            void loadAccountUsage();
          }}
        >
          <label className="relative min-w-[200px] flex-1 sm:w-60 sm:flex-none">
            <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--fg-subtle)]" />
            <input
              value={accountSearch}
              onChange={event => setAccountSearch(event.target.value)}
              className="input-field settings-pill-input settings-pill-surface h-9 w-full pl-9 pr-4 text-xs"
              maxLength={64}
              placeholder="搜索用户名"
              aria-label="搜索用户名"
            />
          </label>
          <button type="submit" className="btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold">
            查询
          </button>
          <button
            type="button"
            disabled={accountsRequest.loading}
            onClick={() => {
              refreshAccounts();
              if (accountView === 'today') void loadModelUsage();
            }}
            className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs"
            aria-label="刷新账户列表"
            title="刷新当前列表"
          >
            <RefreshCw size={13} className={accountsRequest.loading ? 'animate-spin' : ''} />
            <span>刷新列表</span>
          </button>
        </form>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="accounts-segmented-tabs" role="tablist" aria-label="账户管理分页">
          <button
            type="button"
            role="tab"
            aria-selected={accountView === 'today'}
            onClick={() => {
              const today = recentDateRange(1);
              setAccountView('today');
              setDateRange(today);
              setAppliedDateRange(today);
              void loadAccountUsage(1, accountSearch, today);
              void loadModelUsage(selectedModelKey, today);
            }}
          >
            今日消耗
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={accountView === 'manage'}
            onClick={() => setAccountView('manage')}
          >
            用户数据与权限
          </button>
        </div>

        {accountView === 'today' && (
          <div className="operations-filter" style={{ margin: 0 }}>
            <div className="operations-filter-unified">
              <div className="operations-filter-presets">
                {[
                  { label: '今天', days: 1 },
                  { label: '7 天', days: 7 },
                  { label: '14 天', days: 14 },
                  { label: '30 天', days: 30 },
                  { label: '90 天', days: 90 },
                ].map(item => {
                  const range = recentDateRange(item.days);
                  const selected = appliedDateRange.start === range.start && appliedDateRange.end === range.end;
                  return (
                    <button
                      key={item.days}
                      type="button"
                      aria-pressed={selected}
                      className={'admin-segment' + (selected ? ' active' : '')}
                      onClick={() => {
                        setDateRange(range);
                        setAppliedDateRange(range);
                        void loadAccountUsage(1, accountSearch, range);
                        void loadModelUsage(selectedModelKey, range);
                      }}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="operations-filter-divider" aria-hidden="true" />
              <DateRangePicker
                value={dateRange}
                max={dateInputValue(new Date())}
                onChange={setDateRange}
                onApply={range => {
                  setAppliedDateRange(range);
                  void loadAccountUsage(1, accountSearch, range);
                  void loadModelUsage(selectedModelKey, range);
                }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="application-edition-note flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-xs">
        <ShieldCheck size={14} className="shrink-0 text-[var(--accent-text)]" aria-hidden="true" />
        <span className="min-w-0">
          {!profile ? (
            <>
              <strong>运行模式尚未确认。</strong> 暂时保留现有账户管理视图，具体操作以服务器权限校验为准。
            </>
          ) : personal ? (
            <>
              <strong>当前为个人版。</strong> 仅站点拥有者可以使用；历史账户和作品继续保留，可查看记录、调整额度或清理账户。新增成员和启用其他账户需要先切换为团队版。
            </>
          ) : (
            <>
              <strong>一个实例对应一个团队。</strong> 管理员配置模型并管理成员、功能权限与个人额度；共享素材和创作规则面向本实例。
            </>
          )}
        </span>
      </div>

      <RequestFeedback request={accountsRequest} label="账户管理" onRetry={retryAccounts} />
      {!transferDialog && !deleteConfirmation && (
        <RequestFeedback request={mutation} label="账户操作" onRetry={mutationRetry} />
      )}

      {!personal && (
        <section
          aria-label="自助注册策略"
          className="card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--line)] px-4 py-3 text-xs"
        >
          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
              checked={registerAutoApprove}
              disabled={registerPolicySaving}
              aria-label="免审核快速注册（默认分配 50 张每日额度）"
              onChange={event => void toggleRegisterAutoApprove(event.target.checked)}
            />
            <span className="min-w-0">
              <strong className="block text-[13px] font-semibold text-[var(--fg)]">
                免审核快速注册（自动开通并分配每日 50 张额度）
              </strong>
              <span className="mt-0.5 block text-[11.5px] leading-5 text-[var(--fg-subtle)]">
                勾选后，新用户提交注册无需管理员审批，立即激活账号并默认获得 50 次/日生成额度；取消勾选则恢复人工审核。
              </span>
            </span>
          </label>
          <span
            className={
              'shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium '
              + (registerAutoApprove
                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : 'bg-[var(--bg-subtle)] text-[var(--fg-muted)]')
            }
          >
            {registerPolicySaving ? '保存中…' : registerAutoApprove ? '已开启 · 50张/日' : '当前需人工审核'}
          </span>
        </section>
      )}

      {!personal && pendingApprovals.length > 0 && (
        <section
          aria-label="待审核注册申请"
          className="card space-y-3 rounded-2xl border border-amber-500/35 bg-amber-500/[0.04] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock3 size={16} className="text-amber-500" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[var(--fg)]">
                待审核注册申请（{pendingApprovals.length}）
              </h3>
            </div>
            <span className="text-xs text-[var(--fg-muted)]">
              新注册邮箱账号需管理员同意并分配每日额度（至少 1 次）后方可登录使用
            </span>
          </div>

          <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--bg-panel)]">
            {pendingApprovals.map(applicant => {
              const quotaDraft = approvalQuotas[applicant.id] ?? '50';
              return (
                <div
                  key={applicant.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-[var(--fg)]">
                        {applicant.username}
                      </span>
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                        待审核 · 待分配额度
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">
                      申请时间：{new Date(applicant.createdAt).toLocaleString()}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-[var(--fg-muted)]">
                      <span>分配每日额度</span>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        disabled={mutation.loading}
                        value={quotaDraft}
                        onChange={event =>
                          setApprovalQuotas(current => ({ ...current, [applicant.id]: event.target.value }))
                        }
                        aria-label={`为 ${applicant.username} 分配每日额度`}
                        className="input-field settings-pill-input h-8 w-24 text-center font-mono text-xs font-semibold"
                        style={{ height: 32, minHeight: 32 }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={mutation.loading}
                      onClick={() => void approveUser(applicant.id, applicant.username)}
                      className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold"
                    >
                      <CheckCircle2 size={13.5} aria-hidden="true" />
                      <span>同意并分配额度</span>
                    </button>
                    <button
                      type="button"
                      disabled={mutation.loading}
                      onClick={() => void rejectUser(applicant.id, applicant.username)}
                      className="btn-ghost inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs text-rose-500 hover:bg-rose-500/10"
                    >
                      <XCircle size={13.5} aria-hidden="true" />
                      <span>拒绝</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {Object.values(pendingCleanup).map(item => (
        <div
          role="alert"
          key={item.id}
          className="card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 px-4 py-3 text-xs text-amber-600 dark:text-amber-400"
        >
          <span>
            {item.username}：账号已删除，遗留资源清理待完成。{item.message}
          </span>
          {item.retryable ? (
            <button
              type="button"
              disabled={mutation.loading}
              onClick={() => void deleteUser(item, true)}
              className="btn-ghost h-8 rounded-full px-3.5 text-xs"
              aria-label={`重试清理 ${item.username}`}
            >
              重试清理
            </button>
          ) : (
            <span>请联系运维完成清理</span>
          )}
        </div>
      ))}

      {accountView === 'today' && (
        <AccountUsageOverviewSection
          accountUsage={accountUsage}
          appliedDateRange={appliedDateRange}
          accountsRequest={accountsRequest}
          modelUsage={modelUsage}
          selectedModelKey={selectedModelKey}
          modelsRequest={modelsRequest}
          onSelectModelKey={key => {
            setSelectedModelKey(key);
            void loadModelUsage(key);
          }}
          onReloadModelUsage={() => void loadModelUsage()}
        />
      )}

      {accountView === 'manage' && (
        <AccountManageSection
          personal={personal}
          adminUsername={adminUsername}
          accountUsage={accountUsage}
          groups={groups}
          groupFilter={groupFilter}
          newGroupName={newGroupName}
          groupDeletionPending={groupDeletionPending}
          newUserUsername={newUserUsername}
          newUserPassword={newUserPassword}
          newUserQuota={newUserQuota}
          accountEdits={accountEdits}
          permissionEdits={permissionEdits}
          accountsRequest={accountsRequest}
          mutation={mutation}
          onSetGroupFilter={setGroupFilter}
          onSetNewGroupName={setNewGroupName}
          onCreateGroup={() => void createGroup()}
          onRequestRemoveGroup={group => void requestRemoveGroup(group)}
          onSetNewUserUsername={setNewUserUsername}
          onSetNewUserPassword={setNewUserPassword}
          onSetNewUserQuota={setNewUserQuota}
          onCreateUser={() => void createUser()}
          onAssignGroup={(id, groupId) => void assignGroup(id, groupId)}
          onOpenPasswordReset={item => {
            setPasswordUser(item);
            setResetPassword('');
            setResetPasswordConfirm('');
          }}
          onOpenNoteEditor={item => {
            mutation.invalidate();
            setMutationRetry(undefined);
            setNoteUser(item);
            setNoteDraft(item.adminNote || '');
          }}
          onUpdateAccountEdit={updateAccountEdit}
          onUpdateAccountPermission={updateAccountPermission}
          onSaveUserPermissions={id => void saveUserPermissions(id)}
          onSaveUser={id => void saveUser(id)}
          onRequestDeleteUser={requestDeleteUser}
          onChangePage={page => void loadAccountUsage(page)}
        />
      )}

      <AccountActionModals
        active={active}
        personal={personal}
        groupDeletion={groupDeletion}
        groupDeletionPending={groupDeletionPending}
        deleteConfirmation={deleteConfirmation}
        transferDialog={transferDialog}
        transferOptions={transferOptions}
        transferSearch={transferSearch}
        transferToUserId={transferToUserId}
        noteUser={noteUser}
        noteDraft={noteDraft}
        passwordUser={passwordUser}
        resetPassword={resetPassword}
        resetPasswordConfirm={resetPasswordConfirm}
        mutation={mutation}
        transferOptionsRequest={transferOptionsRequest}
        onCancelGroupDeletion={() => setGroupDeletion(null)}
        onConfirmRemoveGroup={mode => void confirmRemoveGroup(mode)}
        onCloseDeleteConfirmation={closeDeleteConfirmation}
        onDeleteUser={(user, cleanupOnly, target) => void deleteUser(user, cleanupOnly, target)}
        onCloseTransferDialog={closeTransferDialog}
        onSetTransferSearch={setTransferSearch}
        onSetTransferToUserId={setTransferToUserId}
        onLoadTransferOptions={user => void loadTransferOptions(user)}
        onCloseNote={closeNote}
        onSetNoteDraft={setNoteDraft}
        onSaveNote={() => void saveNote()}
        onClosePasswordReset={() => setPasswordUser(null)}
        onSetResetPassword={setResetPassword}
        onSetResetPasswordConfirm={setResetPasswordConfirm}
        onResetUserPassword={() => void resetUserPassword()}
      />
    </motion.div>
  );
}
