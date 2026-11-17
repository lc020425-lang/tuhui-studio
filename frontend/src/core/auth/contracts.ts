/** Shared identity contract; no store, transport or page dependencies. */
export interface UserPermissions {
  canUseWorkspace: boolean;
  canUseProductTools: boolean;
  canUseProductSuite: boolean;
  canUseGallery: boolean;
  canUseSharedPresets: boolean;
}

export interface CurrentUserProfile {
  id: string;
  username: string;
  displayName?: string | null;
  email?: string | null;
  dailyGenerationQuota: number;
  createdAt: string;
  permissions: UserPermissions;
  quota: {
    used: number;
    limit: number;
    remaining: number;
    site?: { used: number; limit: number; remaining: number };
  };
}
