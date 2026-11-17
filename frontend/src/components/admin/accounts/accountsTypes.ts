import type {
  AccountUsagePage,
  ManagedUserDeletionOptions,
  UserPermissions,
  deleteManagedUser,
} from '../../../api';

export type Account = AccountUsagePage['items'][number];
export type DateRange = { start: string; end: string };
export type AccountEdit = { dailyGenerationQuota: string; isActive: boolean };
export type PermissionEdit = Partial<UserPermissions>;
export type Cleanup = { id: string; username: string; message: string; retryable: boolean };
export type DeletionUser = Pick<Account, 'id' | 'username'>;
export type TransferDialog = { user: DeletionUser; references: ManagedUserDeletionOptions['references'] };
export type DeleteOutcome =
  | { kind: 'transfer'; references: ManagedUserDeletionOptions['references'] }
  | { kind: 'deleted'; result: Awaited<ReturnType<typeof deleteManagedUser>> | null; cleanup: Cleanup | null };

export const accountEditOf = (item: Account): AccountEdit => ({
  dailyGenerationQuota: String(item.dailyGenerationQuota),
  isActive: item.isActive,
});

export const dateInputValue = (date: Date): string =>
  [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');

export const recentDateRange = (days: number): DateRange => {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  return { start: dateInputValue(start), end: dateInputValue(end) };
};

export const validQuota = (value: string): boolean =>
  /^\d+$/.test(value.trim()) && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 100_000;
