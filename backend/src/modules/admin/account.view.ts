import { USER_PERMISSION_SELECT, UserPermissions, userPermissionsFromRecord } from '../../middleware/auth';

export const MANAGED_USER_SELECT = {
  id: true,
  username: true,
  isActive: true,
  dailyGenerationQuota: true,
  imageExecution: true,
  createdAt: true,
  adminNote: { select: { note: true } },
  group: { select: { id: true, name: true } },
  ...USER_PERMISSION_SELECT,
} as const;

export type ManagedUserRecord = {
  id: string;
  username: string;
  isActive: boolean;
  dailyGenerationQuota: number;
  imageExecution?: string | null;
  adminNote?: { note: string } | null;
  group?: { id: string; name: string } | null;
  createdAt: Date;
} & UserPermissions;

export function serializeManagedUser(user: ManagedUserRecord) {
  return {
    id: user.id,
    username: user.username,
    isActive: user.isActive,
    dailyGenerationQuota: user.dailyGenerationQuota,
    imageExecution: 'server',
    adminNote: user.adminNote?.note || '',
    group: user.group || null,
    createdAt: user.createdAt,
    permissions: userPermissionsFromRecord(user),
  };
}
