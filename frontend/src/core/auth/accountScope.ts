/** Feature-owned memory/persistence is activated only after a profile is validated. */
export interface AccountResource {
  activate(userId: string): void;
  deactivate(): void;
}

/**
 * Synchronous lifecycle seam: core auth does not import business stores.
 * A lazily loaded resource catches up to the validated owner, never to a merely
 * persisted userId. Deactivation happens before a new account can be exposed.
 */
export function createAccountScope() {
  const resources = new Map<string, AccountResource>();
  let owner: string | null = null;

  function deactivateAccountScope(): void {
    owner = null;
    const errors: unknown[] = [];
    for (const resource of resources.values()) {
      try { resource.deactivate(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Account resource cleanup failed');
  }

  function activateAccountScope(userId: string): void {
    if (!userId.trim()) throw new Error('Account scope requires a user id');
    if (owner === userId) return;
    deactivateAccountScope();
    owner = userId;
    try {
      for (const resource of resources.values()) resource.activate(userId);
    } catch (error) {
      try { deactivateAccountScope(); } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Account resource activation and cleanup failed');
      }
      throw error;
    }
  }

  function registerAccountResource(id: string, resource: AccountResource): () => void {
    if (!id.trim() || resources.has(id)) throw new Error(`Duplicate or empty account resource: ${id}`);
    resources.set(id, resource);
    if (owner !== null) {
      try { resource.activate(owner); } catch (error) {
        resources.delete(id);
        try { resource.deactivate(); } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Account resource registration and cleanup failed');
        }
        throw error;
      }
    }
    return () => {
      if (resources.get(id) !== resource) return;
      resources.delete(id);
      resource.deactivate();
    };
  }

  return { registerAccountResource, activateAccountScope, deactivateAccountScope };
}

export const { registerAccountResource, activateAccountScope, deactivateAccountScope } = createAccountScope();
