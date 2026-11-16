import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Image, Key, Pencil, Plus, RefreshCw, Save, Search, Server, Trash2, TrendingUp, Users, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { AccountUsagePage, AdminUserGroup, ManagedUserDeletionOptions, ModelUsageResponse, UserPermissions, createAdminUserGroup, createManagedUser, deleteAdminUserGroup, deleteManagedUser, getAccountUsage, getPendingAccountCleanups, getAdminUserGroups, getManagedUserDeletionOptions, getModelUsageRankings, resetManagedUserPassword, updateManagedUser, updateManagedUserNote, updateManagedUserPermissions } from '../../api';
import { OverlayPortal } from '../common/OverlayPortal';
import { DateRangePicker } from './DateRangePicker';
import { providerName } from './providerName';
import { adminError, RequestFeedback, useAdminRequest } from './adminRequests';
import { useAdminStore } from '../../store';
import { useApplicationProfile } from '../../contexts/ApplicationProfile';
import { useDialogFocus } from '../../hooks/useDialogFocus';

type Account = AccountUsagePage['items'][number];
type DateRange = { start: string; end: string };
type AccountEdit = { dailyGenerationQuota: string; isActive: boolean };
const accountEditOf = (item: Account): AccountEdit => ({
  dailyGenerationQuota: String(item.dailyGenerationQuota),
  isActive: item.isActive,
});
type PermissionEdit = Partial<UserPermissions>;
type Cleanup = { id: string; username: string; message: string; retryable: boolean };
type DeletionUser = Pick<Account, 'id' | 'username'>;
type TransferDialog = { user: DeletionUser; references: ManagedUserDeletionOptions['references'] };
type DeleteOutcome =
  | { kind: 'transfer'; references: ManagedUserDeletionOptions['references'] }
  | { kind: 'deleted'; result: Awaited<ReturnType<typeof deleteManagedUser>> | null; cleanup: Cleanup | null };
const dateInputValue = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
const recentDateRange = (days: number): DateRange => {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  return { start: dateInputValue(start), end: dateInputValue(end) };
};

function StatCard({ label, value, icon: Icon, color }: { label: string; value: number; icon: React.ElementType; color: string }) {
  return <motion.div className="admin-stat-card card p-5">
    <div className="mb-3 flex items-center justify-between"><p className="admin-stat-label text-sm">{label}</p><div className={`admin-stat-icon flex h-9 w-9 items-center justify-center rounded-md ${color}`}><Icon size={18} className="text-white" /></div></div>
    <p className="admin-stat-value text-3xl font-bold">{value}</p>
  </motion.div>;
}

export function AccountsTab({ active }: { active: boolean }) {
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
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    void getPendingAccountCleanups().then(result => {
      if (!disposed) setPendingCleanup(current => ({...current,...Object.fromEntries(result.items.map(item => [item.id,item]))}));
    }).catch(() => { if (!disposed) toast.error('待清理任务加载失败，请重新进入账户管理重试'); });
    return () => { disposed = true; };
  }, [active]);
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
  const accountsRequest = useAdminRequest('账户消耗加载失败');
  const modelsRequest = useAdminRequest('模型使用数据加载失败');
  const mutation = useAdminRequest('账户操作失败');
  const transferOptionsRequest = useAdminRequest('接收用户加载失败');
  const [mutationRetry, setMutationRetry] = useState<(() => void) | undefined>();
  const lastAccountQuery = useRef({ page: 1, search: '', range: appliedDateRange });
  const latestAccounts = useRef(accountUsage);
  useLayoutEffect(() => { latestAccounts.current = accountUsage; }, [accountUsage]);

  const acceptAccounts = (page: AccountUsagePage) => {
    const items = page.items.filter(item => !deletedIds.current.has(item.id));
    setAccountUsage({ ...page, items, total: Math.max(0, page.total - (page.items.length - items.length)) });
    setAccountEdits(current => {
      const next = { ...current };
      for (const item of items) if (!dirtyAccountIds.current.has(item.id) || !current[item.id]) next[item.id] = accountEditOf(item);
      return next;
    });
  };
  const loadAccountUsage = (page = 1, search = accountSearch, range = appliedDateRange) => {
    lastAccountQuery.current = { page, search, range };
    return accountsRequest.run(
      () => getAccountUsage({ page, limit: 20, search: search.trim() || undefined, ...range }), acceptAccounts,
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
  const loadModelUsage = (modelKey = selectedModelKey, range = appliedDateRange) => modelsRequest.run(
    () => getModelUsageRankings({ model: modelKey || undefined, limit: 100, ...range }), setModelUsage,
  );
  useEffect(() => {
    if (active) { void loadAccountUsage(); void loadModelUsage(); void getAdminUserGroups().then(setGroups).catch(() => setGroups([])); }
  }, [active]);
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
  const validQuota = (value: string) => /^\d+$/.test(value.trim()) && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 100_000;
  const createGroup = async () => {
    const name = newGroupName.trim();
    if (!name) return;
    await mutation.run(() => createAdminUserGroup(name), group => {
      setGroups(current => [...current, group].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')));
      setNewGroupName('');
      toast.success('分组已创建');
    });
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
      const data = (error as { response?: { data?: { pendingCleanup?: Array<{id:string;username:string}>; deletedUsers?:number } } }).response?.data;
      if (Array.isArray(data?.pendingCleanup)) {
        setPendingCleanup(current => ({ ...current, ...Object.fromEntries(data.pendingCleanup!.map(user => [user.id, {
          ...user, message: '账号已删除，媒体清理待重试', retryable: true,
        }])) }));
      }
      if (data?.deletedUsers || data?.pendingCleanup?.length) { setGroupDeletion(null); refreshAccounts(); }
      toast.error(adminError(error));
    } finally {
      setGroupDeletionPending(false);
    }
  };
  const assignGroup = async (id: string, groupId: string) => {
    await mutation.run(() => updateManagedUser(id, { groupId: groupId || null }), () => refreshAccounts());
  };
  const createUser = async () => {
    if (personal) { toast.error('个人版不开放新增成员，请在部署时切换为团队版'); return; }
    if (!validQuota(newUserQuota)) { toast.error('每日额度必须是 0 到 100000 之间的整数'); return; }
    setMutationRetry(() => () => void createUser());
    await mutation.run(() => createManagedUser({ username: newUserUsername.trim(), password: newUserPassword, dailyGenerationQuota: Number(newUserQuota), isActive: true }), () => {
      setNewUserUsername(''); setNewUserPassword(''); setNewUserQuota('50');
      refreshAccounts(1); toast.success('用户已新增');
    });
  };
  const saveUser = async (id: string) => {
    if (deletedIds.current.has(id)) return;
    const edit = accountEdits[id];
    if (!edit || !validQuota(edit.dailyGenerationQuota)) { toast.error('每日额度必须是 0 到 100000 之间的整数'); return; }
    const item = latestAccounts.current.items.find(account => account.id === id);
    const changedStatus = item && item.isActive !== edit.isActive;
    if (personal && changedStatus && (edit.isActive || item.username === adminUsername)) {
      toast.error('个人版仅允许站点拥有者使用，不能启用其他成员或停用拥有者'); return;
    }
    setMutationRetry(() => () => void saveUser(id));
    await mutation.run(() => updateManagedUser(id, {
      dailyGenerationQuota: Number(edit.dailyGenerationQuota),
      ...(changedStatus ? { isActive: edit.isActive } : {}),
    }), () => {
      dirtyAccountIds.current.delete(id); refreshAccounts(); toast.success('用户配置已保存');
    });
  };
  const updateAccountPermission = (item: Account, key: keyof UserPermissions, value: boolean) => {
    setPermissionEdits(current => {
      const edit = { ...current[item.id] };
      if (value === item.permissions[key]) delete edit[key]; else edit[key] = value;
      return { ...current, [item.id]: edit };
    });
  };
  const saveUserPermissions = async (id: string) => {
    if (deletedIds.current.has(id)) return;
    const edit = permissionEdits[id];
    if (!edit || !Object.keys(edit).length) return;
    setMutationRetry(() => () => void saveUserPermissions(id));
    await mutation.run(() => updateManagedUserPermissions(id, edit), () => {
      setPermissionEdits(current => { const next = { ...current }; delete next[id]; return next; });
      refreshAccounts();
      toast.success('用户权限已保存');
    });
  };
  const removeFromActive = (id: string) => {
    deletedIds.current.add(id); dirtyAccountIds.current.delete(id);
    setAccountUsage(current => ({ ...current, items: current.items.filter(item => item.id !== id), total: Math.max(0, current.total - Number(current.items.some(item => item.id === id))) }));
    setAccountEdits(current => { const next = { ...current }; delete next[id]; return next; });
    setPermissionEdits(current => { const next = { ...current }; delete next[id]; return next; });
    if (passwordUser?.id === id) setPasswordUser(null);
    if (noteUser?.id === id) setNoteUser(null);
  };
  const loadTransferOptions = (item: DeletionUser, search = transferSearch) => {
    setTransferOptions(null);
    setTransferToUserId('');
    return transferOptionsRequest.run(
      () => search.trim() ? getManagedUserDeletionOptions(item.id, search.trim()) : getManagedUserDeletionOptions(item.id),
      options => {
        setTransferOptions(options);
        setTransferDialog(current => current?.user.id === item.id ? { ...current, references: options.references } : current);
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
  const deleteDialogRef = useDialogFocus<HTMLDivElement>(active && Boolean(deleteConfirmation), closeDeleteConfirmation);
  const requestDeleteUser = (item: DeletionUser) => {
    if (mutation.loading || deleteInFlight.current) return;
    if (personal && item.username === adminUsername) { toast.error('个人版不能删除拥有者账号'); return; }
    mutation.invalidate();
    setMutationRetry(undefined);
    setDeleteConfirmation(item);
  };
  const deleteUser = async (item: DeletionUser, cleanupOnly = false, transferTarget?: string) => {
    if (deleteInFlight.current) return;
    if (personal && item.username === adminUsername) { toast.error('个人版不能删除拥有者账号'); return; }
    deleteInFlight.current = true;
    setMutationRetry(() => () => void deleteUser(item, cleanupOnly, transferTarget));
    try {
    await mutation.run(async (): Promise<DeleteOutcome> => {
      try {
        const result = transferTarget ? await deleteManagedUser(item.id, transferTarget) : await deleteManagedUser(item.id);
        return { kind: 'deleted', result, cleanup: null };
      }
      catch (error) {
        const data = (error as { response?: { data?: { code?: string; references?: ManagedUserDeletionOptions['references']; userDeleted?: boolean; cleanupPending?: boolean; retryable?: boolean } } })?.response?.data;
        if (!cleanupOnly && !transferTarget && data?.code === 'ACCOUNT_TRANSFER_REQUIRED') {
          return { kind: 'transfer', references: data.references || { projects: 0, schemes: 0 } };
        }
        if (!data?.userDeleted) throw error;
        return { kind: 'deleted', result: null, cleanup: data.cleanupPending ? { ...item, message: adminError(error), retryable: data.retryable === true } : null };
      }
    }, outcome => {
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
      setPendingCleanup(current => { const next = { ...current }; if (cleanup) next[item.id] = cleanup; else delete next[item.id]; return next; });
      if (!cleanup) toast.success(cleanupOnly ? `${item.username} 的遗留清理已完成` : `已删除 ${item.username}，保留 ${result?.retainedImages ?? 0} 条历史记录`);
      const current = latestAccounts.current;
      refreshAccounts(current.items.length === 1 ? Math.max(1, current.page - 1) : lastAccountQuery.current.page);
    });
    } finally { deleteInFlight.current = false; }
  };
  const resetUserPassword = async () => {
    if (!passwordUser || deletedIds.current.has(passwordUser.id)) return;
    if (Array.from(resetPassword).length < 8) { toast.error('用户新密码至少需要 8 位'); return; }
    if (new TextEncoder().encode(resetPassword).length > 72) { toast.error('用户新密码不能超过 72 个 UTF-8 字节'); return; }
    if (resetPassword !== resetPasswordConfirm) { toast.error('两次输入的新密码不一致'); return; }
    setMutationRetry(() => () => void resetUserPassword());
    await mutation.run(() => resetManagedUserPassword(passwordUser.id, resetPassword), () => {
      setPasswordUser(null); setResetPassword(''); setResetPasswordConfirm(''); toast.success(`${passwordUser.username} 的密码已重置`);
    });
  };

  const closeNote = () => {
    if (mutation.loading) return;
    if (noteUser && noteDraft !== (noteUser.adminNote || '') && !window.confirm('备注尚未保存，确定放弃修改？')) return;
    setNoteUser(null);
    setNoteDraft('');
    mutation.invalidate();
    setMutationRetry(undefined);
  };
  const noteDialogRef = useDialogFocus<HTMLFormElement>(active && Boolean(noteUser), closeNote);
  const saveNote = async () => {
    if (!noteUser || deletedIds.current.has(noteUser.id)) return;
    if (Array.from(noteDraft.trim()).length > 500) { toast.error('备注最多 500 字'); return; }
    const id = noteUser.id;
    setMutationRetry(undefined);
    await mutation.run(() => updateManagedUserNote(id, noteDraft.trim()), result => {
      if (deletedIds.current.has(id)) return;
      // Invalidate in-flight account reads before patching the saved private note.
      accountsRequest.invalidate();
      setAccountUsage(current => ({ ...current, items: current.items.map(item => item.id === id ? { ...item, adminNote: result.adminNote } : item) }));
      setNoteUser(null);
      setNoteDraft('');
      toast.success(result.adminNote ? '管理员备注已保存' : '管理员备注已清空');
    });
  };

  return <motion.div initial={false} className="space-y-5">
    <div className="admin-page-heading">
      <div><h2>账户管理</h2><p>分别查看今日消耗，以及用户资料、分组和权限。</p></div>
      <form className="flex w-full max-w-sm items-center gap-2 sm:w-auto" onSubmit={event => { event.preventDefault(); void loadAccountUsage(); }}>
        <label className="relative min-w-0 flex-1"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" /><input value={accountSearch} onChange={event => setAccountSearch(event.target.value)} className="input-field h-10 pl-9 text-sm" maxLength={64} placeholder="搜索用户名" aria-label="搜索用户名" /></label>
        <button type="submit" className="btn-primary h-10 px-4 text-sm">查询</button>
      </form>
    </div>
    <div className="inline-flex gap-1 rounded-lg border border-surface-border bg-[var(--bg-subtle)] p-1" role="tablist" aria-label="账户管理分页">
      <button type="button" role="tab" aria-selected={accountView === 'today'} className={'rounded-md border px-4 py-2 text-sm' + (accountView === 'today' ? ' border-[var(--accent-text)] bg-white font-semibold' : ' border-transparent')} onClick={() => { const today = recentDateRange(1); setAccountView('today'); setDateRange(today); setAppliedDateRange(today); void loadAccountUsage(1, accountSearch, today); void loadModelUsage(selectedModelKey, today); }}>今日消耗</button>
      <button type="button" role="tab" aria-selected={accountView === 'manage'} className={'rounded-md border px-4 py-2 text-sm' + (accountView === 'manage' ? ' border-[var(--accent-text)] bg-white font-semibold' : ' border-transparent')} onClick={() => setAccountView('manage')}>用户数据与权限</button>
    </div>
    <div className="application-edition-note">
      {!profile ? <><strong>运行模式尚未确认。</strong> 暂时保留现有账户管理视图，具体操作以服务器权限校验为准。</>
        : personal ? <><strong>当前为个人版。</strong> 仅站点拥有者可以使用；历史账户和作品继续保留，可查看记录、调整额度或清理账户。新增成员和启用其他账户需要先切换为团队版。</>
        : <><strong>一个实例对应一个团队。</strong> 管理员配置模型并管理成员、功能权限与个人额度；共享素材和创作规则面向本实例。</>}
    </div>
    {accountView === 'today' && <>
    <div className="operations-filter" style={{ marginBottom: 4 }}>
      <div className="operations-filter-unified">
        <div className="operations-filter-presets">
          {[{ label: '今天', days: 1 }, { label: '7 天', days: 7 }, { label: '14 天', days: 14 }, { label: '30 天', days: 30 }, { label: '90 天', days: 90 }].map(item => {
            const range = recentDateRange(item.days);
            const selected = appliedDateRange.start === range.start && appliedDateRange.end === range.end;
            return <button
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
            </button>;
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
    </>}
    <RequestFeedback request={accountsRequest} label="账户管理" onRetry={retryAccounts} />
    {!transferDialog && !deleteConfirmation && <RequestFeedback request={mutation} label="账户操作" onRetry={mutationRetry} />}
    {Object.values(pendingCleanup).map(item => <div role="alert" key={item.id} className="card flex flex-wrap items-center gap-3 border border-amber-500/40 p-4 text-sm text-amber-500">
      <span>{item.username}：账号已删除，遗留资源清理待完成。{item.message}</span>
      {item.retryable ? <button type="button" disabled={mutation.loading} onClick={() => void deleteUser(item, true)} className="btn-ghost px-3 py-2" aria-label={`重试清理 ${item.username}`}>重试清理</button> : <span>请联系运维完成清理</span>}
    </div>)}
    {accountView === 'today' && <>
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <StatCard label="账户总数" value={accountUsage.total} icon={Users} color="bg-blue-600" />
      <StatCard label="本页今日额度占用" value={accountUsage.items.reduce((sum, item) => sum + item.usage.today, 0)} icon={TrendingUp} color="bg-violet-600" />
      <StatCard label="本页区间消耗" value={accountUsage.items.reduce((sum, item) => sum + item.usage.total, 0)} icon={Image} color="bg-emerald-700" />
      <StatCard label="本页区间失败" value={accountUsage.items.reduce((sum, item) => sum + item.usage.failed, 0)} icon={XCircle} color="bg-red-700" />
    </div>
    <section className="card admin-model-ranking">
      <header className="admin-section-heading">
        <div><h3>模型消耗排行</h3><p>按供应商与模型统计，查看各用户的生成次数与结果。</p></div>
        <div className="admin-ranking-actions">
          <select className="input-field" aria-label="筛选模型" value={selectedModelKey} onChange={event => { setSelectedModelKey(event.target.value); void loadModelUsage(event.target.value); }} disabled={!modelUsage}>
            <option value="">全部供应商与模型</option>
            {modelUsage?.models.map(model => <option key={model.provider + '::' + model.model} value={model.provider + '::' + model.model}>{providerName(model.provider, model.providerLabel)} / {model.model}</option>)}
          </select>
          <button type="button" onClick={() => void loadModelUsage()} className="btn-ghost" disabled={modelsRequest.loading}>{modelsRequest.loading ? '加载中...' : '刷新'}</button>
        </div>
      </header>
      <RequestFeedback request={modelsRequest} label="模型排行" onRetry={() => void loadModelUsage()} />
      {modelUsage && <div className="overflow-x-auto"><table className="admin-ranking-table w-full text-sm">
        <thead><tr>{['供应商', '模型', '生成次数', '使用用户（次数 / 成功 / 失败）'].map(text => <th key={text}>{text}</th>)}</tr></thead>
        <tbody>{modelUsage.rankings.filter(row => !selectedModelKey || row.provider + '::' + row.model === selectedModelKey).slice(0, 8).map(row => <tr key={row.provider + '::' + row.model}>
          <td><span className="admin-provider-name" title={row.provider}>{providerName(row.provider, row.providerLabel)}</span></td>
          <td><span className="admin-model-name" title={row.model}>{row.model}</span></td>
          <td className="admin-ranking-count">{row.total}</td>
          <td><div className="admin-ranking-users">{row.users.slice(0, 6).map((user, index) => <span key={user.userId || index}><strong>{user.username || '未记录用户'}</strong><span>× {user.count}</span><span className="text-emerald-600">成功 {user.completed}</span><span className="text-red-500">失败 {user.failed}</span></span>)}{!row.users.length && '暂无数据'}</div></td>
        </tr>)}</tbody>
        {!modelUsage.rankings.length && <tbody><tr><td colSpan={4} className="text-center">暂无模型使用记录</td></tr></tbody>}
      </table></div>}
    </section>
    <div className="card overflow-hidden"><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{['账户', '今日额度', '区间消耗', '区间成功', '区间失败', '区间模型使用'].map(text => <th key={text} className="px-4 py-3 text-left">{text}</th>)}</tr></thead><tbody>
      {accountUsage.items.map(item => <tr key={item.id}><td className="px-4 py-3">{item.username}</td><td className="px-4 py-3">{item.usage.today}</td><td className="px-4 py-3">{item.usage.total}</td><td className="px-4 py-3 text-emerald-600">{item.usage.completed}</td><td className="px-4 py-3 text-red-500">{item.usage.failed}</td><td className="px-4 py-3 text-xs" title={item.usage.models?.map(model => (model.providerLabel || model.provider) + '/' + model.model + '×' + model.count).join('、')}>{item.usage.models?.length ? <>{item.usage.models.slice(0, 3).map((model, index) => <span key={index} className="mr-2 inline-block">{model.providerLabel || model.provider}/{model.model}×{model.count}</span>)}{item.usage.models.length > 3 && <span>+{item.usage.models.length - 3}</span>}</> : '—'}</td></tr>)}
    </tbody></table></div></div>
    </>}
    {accountView === 'manage' && <>
    <section className="card flex flex-wrap items-center gap-2 p-3" aria-label="用户分组">
      <strong className="text-sm">用户分组</strong>
      <button type="button" className={'admin-segment' + (!groupFilter ? ' active' : '')} onClick={() => setGroupFilter('')}>全部</button>
      {groups.map(group => <span key={group.id} className="inline-flex items-center gap-1"><button type="button" className={'admin-segment' + (groupFilter === group.id ? ' active' : '')} onClick={() => setGroupFilter(group.id)}>{group.name}</button><button type="button" className="btn-ghost p-1 text-red-500" aria-label={`删除分组 ${group.name}`} disabled={groupDeletionPending} onClick={() => void requestRemoveGroup(group)}><Trash2 size={13} /></button></span>)}
      <form className="ml-auto flex gap-2" onSubmit={event => { event.preventDefault(); void createGroup(); }}>
        <input className="input-field h-9 text-sm" value={newGroupName} maxLength={40} placeholder="新分组名称" aria-label="新分组名称" onChange={event => setNewGroupName(event.target.value)} />
        <button className="btn-primary h-9 px-3 text-sm" type="submit">创建分组</button>
      </form>
    </section>
    <p className="admin-execution-note"><Server size={16} aria-hidden="true" />全部账号统一使用管理员配置的模型通道，由服务器生成并保存结果，无需个人生图 Key。</p>
    <form onSubmit={event => { event.preventDefault(); void createUser(); }} className="card grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_130px_auto] sm:items-end" aria-label="新增成员">
      <label><span className="mb-1.5 block text-xs">新增用户名</span><input disabled={personal} value={newUserUsername} onChange={event => setNewUserUsername(event.target.value)} className="input-field h-10 text-sm" minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" autoComplete="off" required /></label>
      <label><span className="mb-1.5 block text-xs">初始密码</span><input disabled={personal} type="password" value={newUserPassword} onChange={event => setNewUserPassword(event.target.value)} className="input-field h-10 text-sm" minLength={8} maxLength={72} autoComplete="new-password" required /></label>
      <label><span className="mb-1.5 block text-xs">每日额度</span><input disabled={personal} type="number" value={newUserQuota} onChange={event => setNewUserQuota(event.target.value)} className="input-field h-10 text-sm" min={0} max={100000} required /></label>
      <button type="submit" disabled={mutation.loading || personal} className="btn-primary flex h-10 items-center justify-center gap-1.5 px-4 text-sm"><Plus size={14} />新增用户</button>
    </form>
      <div className="card overflow-hidden"><div className="overflow-x-auto"><table className="w-full min-w-[980px] text-sm"><thead><tr className="border-b border-surface-border">{['账户', '状态', '每日额度', '功能权限', '操作'].map(text => <th key={text} className="px-4 py-3 text-left">{text}</th>)}</tr></thead><tbody>
      {accountUsage.items.filter(item => !groupFilter || item.group?.id === groupFilter).map(item => <tr key={item.id} className="border-b border-surface-border/30">
        <td className="px-4 py-3"><div className="flex items-center gap-2"><span>{item.username}</span><select className="input-field h-8 w-28 text-xs" aria-label={`${item.username} 的用户分组`} value={item.group?.id || ''} onChange={event => void assignGroup(item.id, event.target.value)}><option value="">未分组</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select><button type="button" disabled={mutation.loading} onClick={() => { setPasswordUser(item); setResetPassword(''); setResetPasswordConfirm(''); }} className="btn-ghost p-1.5" aria-label={`重置 ${item.username} 的密码`}><Key size={14} /></button></div><p className="text-[11px]">注册于 {new Date(item.createdAt).toLocaleDateString()}</p><p className="mt-2 max-w-56 whitespace-pre-wrap break-words text-xs text-[var(--theme-text-muted)]">{item.adminNote || '未添加管理员备注'}</p><button type="button" className="btn-ghost mt-1 inline-flex items-center gap-1 px-0 py-1 text-xs" disabled={mutation.loading} aria-label={`编辑 ${item.username} 的管理员备注`} onClick={() => { mutation.invalidate(); setMutationRetry(undefined); setNoteUser(item); setNoteDraft(item.adminNote || ''); }}><Pencil size={12} />{item.adminNote ? '编辑备注' : '添加备注'}<span className="opacity-60">· 仅管理员可见</span></button></td>
        <td className="px-4 py-3"><label className="inline-flex items-center gap-2 text-xs"><input type="checkbox" disabled={mutation.loading || (personal && (!adminUsername || item.username === adminUsername || !item.isActive))} checked={accountEdits[item.id]?.isActive ?? item.isActive} onChange={event => updateAccountEdit(item, { isActive: event.target.checked })} aria-label={`${item.username} 账户启用状态`} />{personal && item.username !== adminUsername ? '个人版不可登录' : (accountEdits[item.id]?.isActive ?? item.isActive) ? '正常' : '停用'}</label></td>
        <td className="px-4 py-3"><input type="number" min={0} max={100000} disabled={mutation.loading} value={accountEdits[item.id]?.dailyGenerationQuota ?? String(item.dailyGenerationQuota)} onChange={event => updateAccountEdit(item, { dailyGenerationQuota: event.target.value })} className="input-field h-8 w-24 px-2 py-1 text-sm" aria-label={`${item.username} 每日额度`} /></td>
        <td className="px-4 py-3">
          <div className="flex flex-wrap gap-2">
            {([['canUseWorkspace', '工作台'], ['canUseGallery', '画廊'], ['canUseSharedPresets', '管理员预设']] as const).map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  disabled={mutation.loading}
                  checked={permissionEdits[item.id]?.[key] ?? item.permissions[key]}
                  onChange={event => updateAccountPermission(item, key, event.target.checked)}
                  aria-label={`${item.username} ${label}权限`}
                />
                {label}
              </label>
            ))}
          </div>
          {(permissionEdits[item.id] && (Object.keys(permissionEdits[item.id]) as Array<keyof UserPermissions>).some(key => permissionEdits[item.id]?.[key] !== item.permissions[key])) && (
            <button type="button" className="btn-ghost mt-2 px-2 py-1 text-xs" onClick={() => void saveUserPermissions(item.id)} disabled={mutation.loading}>保存权限</button>
          )}
        </td>
        <td className="px-4 py-3"><div className="flex items-center gap-1.5"><button type="button" disabled={mutation.loading} onClick={() => void saveUser(item.id)} className="btn-ghost p-1.5" aria-label={`保存 ${item.username} 的配置`}><Save size={15} /></button><button type="button" disabled={mutation.loading || (personal && item.username === adminUsername)} onClick={() => requestDeleteUser(item)} className="p-1.5 text-red-400" aria-label={`删除用户 ${item.username}`} title={personal && item.username === adminUsername ? '个人版不能删除拥有者账号' : undefined}><Trash2 size={15} /></button></div></td>
      </tr>)}
      {!accountUsage.items.length && <tr><td colSpan={5} className="px-4 py-14 text-center">{accountsRequest.loading ? '账户加载中...' : '暂无匹配账户'}</td></tr>}
    </tbody></table></div>
      <div className="flex items-center justify-between border-t border-surface-border px-4 py-3 text-xs"><span>共 {accountUsage.total} 个账户，第 {accountUsage.page} / {accountUsage.totalPages} 页</span><div className="flex items-center gap-2"><button type="button" onClick={() => void loadAccountUsage(accountUsage.page - 1)} disabled={accountsRequest.loading || accountUsage.page <= 1} className="btn-ghost p-1.5" aria-label="上一页"><ChevronLeft size={16} /></button><button type="button" onClick={() => void loadAccountUsage(accountUsage.page + 1)} disabled={accountsRequest.loading || accountUsage.page >= accountUsage.totalPages} className="btn-ghost p-1.5" aria-label="下一页"><ChevronRight size={16} /></button></div></div>
    </div>
    </>}
    {groupDeletion && <OverlayPortal><div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="presentation"><div role="alertdialog" aria-modal="true" aria-labelledby="delete-group-title" className="admin-modal w-full max-w-lg space-y-4 rounded-lg border p-5 shadow-2xl"><h3 id="delete-group-title" className="text-lg font-semibold">删除分组 {groupDeletion.name}</h3><p className="text-sm">该分组内仍有用户。取消不会做任何修改；解放分组只移除分组关系；删除分组会同时删除组内用户。</p><footer className="flex flex-wrap justify-end gap-2"><button type="button" className="btn-ghost px-4 py-2" disabled={groupDeletionPending} onClick={() => setGroupDeletion(null)}>取消</button><button type="button" className="btn-secondary px-4 py-2" disabled={groupDeletionPending} onClick={() => void confirmRemoveGroup('release')}>解放分组</button><button type="button" className="btn-danger px-4 py-2" disabled={groupDeletionPending} onClick={() => void confirmRemoveGroup('delete-users')}>删除分组</button></footer></div></div></OverlayPortal>}
    {active && deleteConfirmation && <OverlayPortal><div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" onMouseDown={event => { if (event.target === event.currentTarget) closeDeleteConfirmation(); }}>
      <div ref={deleteDialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="delete-user-title" aria-describedby="delete-user-consequences" className="admin-modal w-full max-w-lg space-y-4 rounded-lg border p-5 shadow-2xl">
        <header className="flex items-center justify-between"><h3 id="delete-user-title" className="text-lg font-semibold">删除用户 {deleteConfirmation.username}</h3><button type="button" disabled={mutation.loading} onClick={closeDeleteConfirmation} aria-label="关闭删除确认"><XCircle size={17} /></button></header>
        <div id="delete-user-consequences" className="space-y-2 text-sm"><p>确定删除账号「<strong>{deleteConfirmation.username}</strong>」吗？此操作不可撤销。</p><ul className="list-disc space-y-1 pl-5 text-[var(--theme-text-muted)]"><li>账号将无法继续登录，用户备注、视频与会话记录将删除。</li><li>已有图片与图片生成记录保留。</li><li>如果有关联项目或创作方案，将先要求选择接收用户完成移交。</li></ul></div>
        <RequestFeedback request={mutation} label="删除用户" />
        <footer className="flex justify-end gap-2"><button type="button" disabled={mutation.loading} onClick={closeDeleteConfirmation} className="btn-ghost px-4 py-2">取消</button><button type="button" disabled={mutation.loading} onClick={() => void deleteUser(deleteConfirmation)} className="btn-danger inline-flex items-center gap-2 px-4 py-2">{mutation.loading && <RefreshCw size={14} className="animate-spin" />}{mutation.loading ? '删除中…' : '确认删除'}</button></footer>
      </div>
    </div></OverlayPortal>}
    {active && transferDialog && <OverlayPortal><div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="移交并删除用户" onMouseDown={event => { if (event.target === event.currentTarget) closeTransferDialog(); }}>
      <motion.div className="admin-modal w-full max-w-md space-y-4 rounded-lg border p-5 shadow-2xl">
        <header className="flex items-center justify-between"><h3 className="text-lg font-semibold">移交并删除 {transferDialog.user.username}</h3><button type="button" disabled={mutation.loading} onClick={closeTransferDialog} aria-label="关闭用户移交"><XCircle size={17} /></button></header>
        <p className="text-sm">该账号关联 {transferDialog.references.projects} 个项目、{transferDialog.references.schemes} 个创作方案。请选择接收用户，移交其拥有或创建的项目与方案后再删除账号，历史图片会保留。</p>
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void loadTransferOptions(transferDialog.user); }}>
          <input className="input-field h-10 min-w-0 flex-1 text-sm" value={transferSearch} onChange={event => { setTransferSearch(event.target.value); setTransferToUserId(''); }} maxLength={64} disabled={mutation.loading} placeholder="搜索接收用户名" aria-label="搜索接收用户" />
          <button type="submit" className="btn-ghost px-3 py-2 text-sm" disabled={mutation.loading}>搜索</button>
        </form>
        <RequestFeedback request={transferOptionsRequest} label="接收用户" onRetry={() => void loadTransferOptions(transferDialog.user)} />
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (!transferOptionsRequest.loading && transferOptions?.candidates.some(candidate => candidate.id === transferToUserId)) void deleteUser(transferDialog.user, false, transferToUserId);
        }}>
          <label className="block text-sm">接收用户<select className="input-field mt-2 h-10 w-full text-sm" value={transferToUserId} onChange={event => setTransferToUserId(event.target.value)} disabled={mutation.loading || transferOptionsRequest.loading || !transferOptions} required>
            <option value="">请选择接收用户</option>
            {transferOptions?.candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.username}</option>)}
          </select></label>
          {transferOptions && !transferOptions.candidates.length && <p className="text-sm text-amber-500">{personal ? '暂无匹配的活跃接收用户。请搜索站点拥有者；如需新增接收成员，请先切换为团队版。' : '暂无匹配的活跃接收用户，请调整搜索条件，或新增、启用其他账号后刷新候选。'}</p>}
          {transferOptions?.hasMore && <p className="text-xs">当前仅显示前 50 个候选，请搜索用户名缩小范围。</p>}
          <RequestFeedback request={mutation} label="移交删除" />
          <footer className="flex justify-end gap-2"><button type="button" disabled={mutation.loading} onClick={closeTransferDialog} className="btn-ghost px-4 py-2">取消</button><button type="submit" disabled={mutation.loading || transferOptionsRequest.loading || !transferToUserId || !transferOptions?.candidates.some(candidate => candidate.id === transferToUserId)} className="btn-primary flex items-center gap-2 px-4 py-2">{mutation.loading && <RefreshCw size={14} className="animate-spin" />}移交并删除</button></footer>
        </form>
      </motion.div>
    </div></OverlayPortal>}
    {active && noteUser && <OverlayPortal><div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" onMouseDown={event => { if (event.target === event.currentTarget) closeNote(); }}>
      <motion.form ref={noteDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="编辑管理员备注" onSubmit={event => { event.preventDefault(); void saveNote(); }} className="admin-modal w-full max-w-lg space-y-4 rounded-lg border p-5 shadow-2xl">
        <header className="flex items-center justify-between"><h3 className="text-lg font-semibold">{noteUser.username} · 管理员备注</h3><button type="button" disabled={mutation.loading} onClick={closeNote} aria-label="关闭管理员备注"><XCircle size={17} /></button></header>
        <p id="admin-note-privacy" className="text-sm text-[var(--theme-text-muted)]">仅管理员可见，不会展示在用户个人资料、画廊或工作台中。</p>
        <label className="block text-sm"><span>账号备注</span><textarea className="input-field mt-2 min-h-32 w-full resize-y text-sm" value={noteDraft} onChange={event => setNoteDraft(event.target.value)} maxLength={500} disabled={mutation.loading} aria-describedby="admin-note-privacy admin-note-count" placeholder="例如：所属团队、内部称呼或管理说明" /></label>
        <p id="admin-note-count" className="text-right text-xs text-[var(--theme-text-muted)]">{Array.from(noteDraft).length} / 500</p>
        <RequestFeedback request={mutation} label="管理员备注" />
        <footer className="flex flex-wrap items-center justify-between gap-2"><button type="button" className="btn-ghost px-3 py-2 text-sm" disabled={mutation.loading || !noteDraft} onClick={() => setNoteDraft('')}>清空备注</button><div className="flex gap-2"><button type="button" className="btn-ghost px-4 py-2" disabled={mutation.loading} onClick={closeNote}>取消</button><button type="submit" className="btn-primary inline-flex items-center gap-2 px-4 py-2" disabled={mutation.loading || noteDraft.trim() === (noteUser.adminNote || '')}>{mutation.loading && <RefreshCw size={14} className="animate-spin" />}{mutation.loading ? '保存中…' : '保存备注'}</button></div></footer>
      </motion.form>
    </div></OverlayPortal>}
    {active && passwordUser && <OverlayPortal><div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="重置用户密码" onMouseDown={event => { if (event.target === event.currentTarget && !mutation.loading) setPasswordUser(null); }}>
      <motion.form onSubmit={event => { event.preventDefault(); void resetUserPassword(); }} className="admin-modal w-full max-w-md space-y-4 rounded-lg border p-5 shadow-2xl"><header className="flex items-center justify-between"><h3 className="text-lg font-semibold">重置 {passwordUser.username} 的密码</h3><button type="button" disabled={mutation.loading} onClick={() => setPasswordUser(null)} aria-label="关闭密码重置"><XCircle size={17} /></button></header>
        <label className="block">新密码<input type="password" value={resetPassword} onChange={event => setResetPassword(event.target.value)} minLength={8} maxLength={72} autoComplete="new-password" required disabled={mutation.loading} className="input-field h-10 text-sm" /></label>
        <label className="block">确认新密码<input type="password" value={resetPasswordConfirm} onChange={event => setResetPasswordConfirm(event.target.value)} minLength={8} maxLength={72} autoComplete="new-password" required disabled={mutation.loading} className="input-field h-10 text-sm" /></label>
        <p className="text-xs">密码重置后，该用户已有登录会话将失效。</p><RequestFeedback request={mutation} label="密码重置" />
        <footer className="flex justify-end gap-2"><button type="button" disabled={mutation.loading} onClick={() => setPasswordUser(null)} className="btn-ghost px-4 py-2">取消</button><button type="submit" disabled={mutation.loading} className="btn-primary flex items-center gap-2 px-4 py-2">{mutation.loading && <RefreshCw size={14} className="animate-spin" />}重置密码</button></footer>
      </motion.form>
    </div></OverlayPortal>}
  </motion.div>;
}
