import { USER_PERMISSION_SELECT, UserPermissions, userPermissionsFromRecord } from '../../middleware/auth';

export const MANAGED_USER_SELECT = {
  id: true,
  username: true,
  approvalStatus: true,
  isActive: true,
  dailyGenerationQuota: true,
  imageExecution: true,
  createdAt: true,
  adminNote: { select: { note: true } },
  group: { select: { id: true, name: true } },
  ...USER_PERMISSION_SELECT,
} as const;

export type UserApprovalStatus = 'pending' | 'approved' | 'rejected';

export type ManagedUserRecord = {
  id: string;
  username: string;
  approvalStatus?: string | null;
  isActive: boolean;
  dailyGenerationQuota: number;
  imageExecution?: string | null;
  adminNote?: { note: string } | null;
  group?: { id: string; name: string } | null;
  createdAt: Date;
} & UserPermissions;

export function serializeManagedUser(user: ManagedUserRecord) {
  const approvalStatus: UserApprovalStatus = user.approvalStatus === 'pending' || user.approvalStatus === 'rejected'
    ? user.approvalStatus
    : 'approved';
  return {
    id: user.id,
    username: user.username,
    approvalStatus,
    isActive: user.isActive,
    dailyGenerationQuota: user.dailyGenerationQuota,
    imageExecution: 'server',
    adminNote: user.adminNote?.note || '',
    group: user.group || null,
    createdAt: user.createdAt,
    permissions: userPermissionsFromRecord(user),
  };
}
