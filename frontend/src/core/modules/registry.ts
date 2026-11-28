import type { ComponentType, ElementType } from 'react';
import type { UserPermissions } from '../auth/contracts';

export type AccessPolicy =
  | { readonly session: 'public' | 'admin' | 'user-and-admin' }
  | { readonly session: 'user'; readonly permission?: keyof UserPermissions };

export interface FeatureManifest {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly titleInShell?: boolean;
  readonly access: AccessPolicy;
  readonly layout: 'application' | 'admin' | 'standalone';
  readonly load: () => Promise<{ default: ComponentType }>;
  readonly nav?: {
    readonly icon: ElementType;
    readonly group: 'core' | 'tools' | 'utility';
    readonly order: number;
    readonly mobileOrder?: number;
    readonly visibleWhen?: 'canvas-enabled';
    readonly personalLabel?: string;
  };
  readonly defaultOrder?: number;
}

export interface NavigationContext {
  permissions: UserPermissions | null;
  personal?: boolean;
  canvasEnabled?: boolean;
  isAdmin?: boolean;
}

const permissions = new Set<keyof UserPermissions>([
  'canUseWorkspace', 'canUseProductTools', 'canUseProductSuite', 'canUseGallery', 'canUseSharedPresets',
]);
const layouts = { public: 'standalone', user: 'application', admin: 'admin', 'user-and-admin': 'application' } as const;
const validOrder = (value: number) => Number.isFinite(value) && value >= 0;
const validPath = (path: string) => path.startsWith('/') && path.length > 1 && path.slice(1).split('/').every(seg => /^[a-z0-9-]+$/.test(seg));

/** Compile trusted declarations once. Selecting navigation never loads a page or reads a store. */
export function createModuleRegistry(
  declarations: readonly FeatureManifest[],
  options: { noAccessPath: string; reservedPaths?: readonly string[] },
) {
  const noAccessPath = options.noAccessPath;
  const ids = new Set<string>();
  const paths = new Set(options.reservedPaths ?? []);
  const defaults = new Set<number>();
  for (const entry of declarations) {
    const fail = (reason: string): never => { throw new Error('Invalid feature ' + entry.id + ': ' + reason); };
    if (!/^[a-z][a-z0-9-]*$/.test(entry.id) || ids.has(entry.id)) fail('invalid or duplicate id');
    if (!validPath(entry.path) || paths.has(entry.path)) fail('invalid or duplicate path');
    if (!entry.title.trim() || typeof entry.load !== 'function') fail('title and page loader are required');
    if (!Object.hasOwn(layouts, entry.access.session) || layouts[entry.access.session] !== entry.layout) fail('session and layout disagree');
    if (entry.layout === 'admin' && !entry.path.startsWith('/admin/')) fail('admin pages must be below /admin');
    if (entry.layout !== 'admin' && entry.path.startsWith('/admin/')) fail('non-admin pages cannot claim the admin namespace');
    if ('permission' in entry.access && (entry.access.session !== 'user' || !permissions.has(entry.access.permission!))) fail('unknown permission');
    if (entry.nav) {
      if (entry.layout !== 'application' || !['core', 'tools', 'utility'].includes(entry.nav.group)) fail('invalid navigation group');
      if (!entry.nav.icon || !validOrder(entry.nav.order) || (entry.nav.mobileOrder !== undefined && !validOrder(entry.nav.mobileOrder))) fail('invalid navigation order or icon');
      if (entry.nav.visibleWhen !== undefined && entry.nav.visibleWhen !== 'canvas-enabled') fail('unknown navigation visibility');
    }
    if (entry.defaultOrder !== undefined) {
      if (entry.access.session !== 'user' || entry.nav?.visibleWhen || !validOrder(entry.defaultOrder) || defaults.has(entry.defaultOrder)) fail('invalid or duplicate default order');
      defaults.add(entry.defaultOrder);
    }
    ids.add(entry.id);
    paths.add(entry.path);
  }
  const noAccess = declarations.find(entry => entry.path === noAccessPath);
  if (!noAccess || noAccess.access.session !== 'user' || noAccess.access.permission || noAccess.defaultOrder !== undefined) {
    throw new Error('The no-access page must be an unrestricted user page, not a default target');
  }
  const entries = Object.freeze(declarations.map(entry => Object.freeze({
    ...entry, access: Object.freeze({ ...entry.access }),
    ...(entry.nav ? { nav: Object.freeze({ ...entry.nav }) } : {}),
  })));
  const defaultEntries = entries.filter(entry => entry.defaultOrder !== undefined)
    .sort((a, b) => a.defaultOrder! - b.defaultOrder!);
  if (!defaultEntries.some(entry => entry.access.session === 'user' && !entry.access.permission)) {
    throw new Error('An unrestricted default target is required');
  }
  const permitted = (entry: FeatureManifest, context: NavigationContext) => {
    if (entry.access.session === 'admin' || entry.access.session === 'user-and-admin') return Boolean(context.isAdmin);
    return entry.access.session !== 'user' || !entry.access.permission || Boolean(context.permissions?.[entry.access.permission]);
  };
  const label = (entry: FeatureManifest, personal?: boolean) => personal && entry.nav?.personalLabel ? entry.nav.personalLabel : entry.title;

  return Object.freeze({
    entries,
    defaultPath(userPermissions: UserPermissions | null): string {
      if (!userPermissions) return noAccessPath;
      return defaultEntries.find(entry => permitted(entry, { permissions: userPermissions }))!.path;
    },
    title(path: string, fallback: string, personal = false): string {
      const entry = entries.find(item => item.path === path);
      return entry && entry.titleInShell !== false ? label(entry, personal) : fallback;
    },
    canAccessPath(
      path: string,
      context: NavigationContext,
      options?: { allowPendingPermissions?: boolean },
    ): boolean {
      const entry = entries.find(item => item.path === path && item.layout === 'application');
      if (!entry) return false;
      if (entry.nav?.visibleWhen === 'canvas-enabled' && !context.canvasEnabled) return false;
      if (entry.access.session === 'user-and-admin') return Boolean(context.isAdmin);
      if (entry.access.session !== 'user') return false;
      if (!entry.access.permission) return true;
      if (context.permissions === null && options?.allowPendingPermissions) return true;
      return Boolean(context.permissions?.[entry.access.permission]);
    },
    navigation(context: NavigationContext, mobile = false) {
      return entries.filter(entry => entry.nav && permitted(entry, context)
        && (!entry.nav.visibleWhen || context.canvasEnabled)
        && (!mobile || entry.nav.mobileOrder !== undefined))
        .sort((a, b) => mobile ? a.nav!.mobileOrder! - b.nav!.mobileOrder! : a.nav!.order - b.nav!.order)
        .map(entry => ({ to: entry.path, label: label(entry, context.personal), icon: entry.nav!.icon, group: entry.nav!.group }));
    },
  });
}
