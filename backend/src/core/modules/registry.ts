import express, { type Express, type RequestHandler, type Router } from 'express';

export interface BackendModule {
  readonly id: string;
  readonly mounts: readonly {
    readonly path: string;
    readonly createRouter: () => Router;
    readonly security: 'router-owned';
  }[];
  readonly bodyPolicies?: readonly {
    readonly path: string;
    readonly session: 'user' | 'admin';
    readonly jsonLimit: '4mb' | '8mb' | '16mb' | '24mb' | '32mb' | '40mb' | '44mb';
  }[];
}

export interface RegistryOptions {
  readonly reservedPaths: readonly string[];
  /** Reviewed overlaps only; order is still declaration order, never alphabetical. */
  readonly allowedNestedMounts?: readonly { parent: string; child: string }[];
}

const within = (path: string, parent: string) => path === parent || path.startsWith(parent + '/');
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);
const validSegment = (seg: string) => /^[a-z0-9-]+$/.test(seg);
const validPath = (path: string) => path.startsWith('/api/') && path.slice(5).split('/').every(validSegment);
const limits = new Set(['4mb', '8mb', '16mb', '24mb', '32mb', '40mb', '44mb']);

/** Only ordinary API mounts and authenticated JSON pre-parsing belong here.
 * Recovery, maintenance, attachments, media and terminal handlers stay in createApp.
 * No router is created or mounted until the complete declaration set is validated.
 */
export function createBackendModuleRegistry(declarations: readonly BackendModule[], options: RegistryOptions) {
  const ids = new Set<string>();
  const mountPaths: string[] = [];
  const bodyPaths: string[] = [];
  const reserved = (path: string) => options.reservedPaths.some(item => within(path, item));
  for (const module of declarations) {
    const fail = (reason: string): never => { throw new Error(`Invalid backend module ${module.id}: ${reason}`); };
    if (!/^[a-z][a-z0-9-]*$/.test(module.id) || ids.has(module.id)) fail('invalid or duplicate id');
    if (!module.mounts.length) fail('at least one mount is required');
    for (const mount of module.mounts) {
      if (!validPath(mount.path) || reserved(mount.path)) fail('invalid or reserved mount path');
      if (mount.security !== 'router-owned' || typeof mount.createRouter !== 'function') fail('router factory and security policy are required');
      for (const previous of mountPaths) {
        if (previous === mount.path) fail('duplicate mount path');
        if (overlaps(previous, mount.path)) {
          const parent = within(mount.path, previous) ? previous : mount.path;
          const child = parent === previous ? mount.path : previous;
          if (!options.allowedNestedMounts?.some(pair => pair.parent === parent && pair.child === child)) {
            fail(`unreviewed prefix overlap: ${parent} and ${child}`);
          }
        }
      }
      mountPaths.push(mount.path);
    }
    for (const policy of module.bodyPolicies ?? []) {
      if (!validPath(policy.path) || reserved(policy.path)) fail('invalid or reserved body policy path');
      if (!module.mounts.some(mount => within(policy.path, mount.path))) fail('body policy must belong to a module mount');
      if (!['user', 'admin'].includes(policy.session) || !limits.has(policy.jsonLimit)) fail('invalid body authentication or size limit');
      if (bodyPaths.some(path => overlaps(path, policy.path))) fail('overlapping body policies');
      bodyPaths.push(policy.path);
    }
    ids.add(module.id);
  }
  const modules = Object.freeze(declarations.map(module => Object.freeze({
    id: module.id,
    mounts: Object.freeze(module.mounts.map(mount => Object.freeze({ ...mount }))),
    bodyPolicies: Object.freeze((module.bodyPolicies ?? []).map(policy => Object.freeze({ ...policy }))),
  })));
  return Object.freeze({
    modules,
    installBodyPolicies(app: Express, guards: { user: RequestHandler; admin: RequestHandler }): void {
      for (const module of modules) for (const policy of module.bodyPolicies) {
        // Authentication MUST execute before decoding a potentially large request.
        app.use(policy.path, guards[policy.session], express.json({ limit: policy.jsonLimit, strict: true }));
      }
    },
    mountRoutes(app: Express): void {
      for (const module of modules) for (const mount of module.mounts) {
        app.use(mount.path, mount.createRouter());
      }
    },
  });
}
