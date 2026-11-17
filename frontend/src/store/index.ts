/** Compatibility only: core auth does not depend on business state. */
export { useAdminStore, useUserStore } from '../core/auth/session';
export { getUserScopedStorageKey } from '../core/storage/accountStorage';
export * from '../theme/store';
export * from '../modules/workspace/state';
