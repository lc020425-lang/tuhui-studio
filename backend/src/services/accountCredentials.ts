import type { Prisma } from '@prisma/client';

export const ADMIN_USER_PERMISSIONS = {
  canUseWorkspace: true,
  canUseProductTools: true,
  canUseProductSuite: true,
  canUseGallery: true,
  canUseSharedPresets: true,
} as const;

// Username is the legacy link: only a trusted Admin/seed operation may synchronize it.
// Never copy a User password back into Admin, or implicitly re-enable a disabled User.
export async function synchronizeAdminUser(
  tx: Prisma.TransactionClient,
  admin: { username: string; password: string },
  previousUsername = admin.username,
  revokeTokens = false,
) {
  const linked = await tx.user.findUnique({ where: { username: previousUsername } });
  if (previousUsername !== admin.username) {
    const occupied = await tx.user.findUnique({ where: { username: admin.username } });
    if (occupied) throw new Error('Cannot update bootstrap admin: username is already in use by a User');
  }
  if (!linked) {
    return tx.user.create({ data: { username: admin.username, password: admin.password, imageExecution: 'server', ...ADMIN_USER_PERMISSIONS } });
  }
  const changed = linked.username !== admin.username || linked.password !== admin.password;
  const permissionsChanged = Object.keys(ADMIN_USER_PERMISSIONS)
    .some(key => !linked[key as keyof typeof ADMIN_USER_PERMISSIONS]);
  if (!changed && !permissionsChanged && !revokeTokens) return linked;
  return tx.user.update({
    where: { id: linked.id, tokenVersion: linked.tokenVersion },
    data: {
      username: admin.username,
      password: admin.password,
      ...ADMIN_USER_PERMISSIONS,
      tokenVersion: { increment: 1 },
    },
  });
}
