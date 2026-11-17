import { describe, expect, it, vi } from 'vitest';
import { createAccountScope } from '../src/core/auth/accountScope';

const resource = () => ({ activate: vi.fn<(userId: string) => void>(), deactivate: vi.fn<() => void>() });

describe('account resource lifecycle', () => {
  it('activates late features only for a validated owner and makes registration disposal idempotent', () => {
    const scope = createAccountScope();
    const first = resource();
    scope.registerAccountResource('first', first);
    expect(first.activate).not.toHaveBeenCalled();
    scope.activateAccountScope('alice');
    const late = resource();
    const dispose = scope.registerAccountResource('late', late);
    expect(late.activate).toHaveBeenCalledExactlyOnceWith('alice');
    scope.activateAccountScope('alice');
    expect(first.activate).toHaveBeenCalledTimes(1);
    dispose();
    dispose();
    expect(late.deactivate).toHaveBeenCalledTimes(1);
    scope.activateAccountScope('bob');
    expect(late.activate).toHaveBeenCalledTimes(1);
  });

  it('clears every feature before any feature sees the next owner', () => {
    const scope = createAccountScope();
    const events: string[] = [];
    for (const id of ['workspace', 'video']) scope.registerAccountResource(id, {
      activate: owner => events.push(`${id}:${owner}`),
      deactivate: () => events.push(`${id}:clear`),
    });
    scope.activateAccountScope('alice');
    events.length = 0;
    scope.activateAccountScope('bob');
    expect(events).toEqual(['workspace:clear', 'video:clear', 'workspace:bob', 'video:bob']);
    scope.deactivateAccountScope();
    const late = resource();
    scope.registerAccountResource('late', late);
    expect(late.activate).not.toHaveBeenCalled();
  });

  it('rejects duplicate/blank ids without replacing a registered feature', () => {
    const scope = createAccountScope();
    const existing = resource();
    scope.registerAccountResource('workspace', existing);
    expect(() => scope.registerAccountResource('workspace', resource())).toThrow('Duplicate');
    expect(() => scope.registerAccountResource(' ', resource())).toThrow('empty');
    expect(() => scope.activateAccountScope(' ')).toThrow('user id');
    scope.activateAccountScope('alice');
    expect(existing.activate).toHaveBeenCalledExactlyOnceWith('alice');
  });

  it('attempts all cleanup even if one feature fails, without granting a new owner', () => {
    const scope = createAccountScope();
    const broken = resource();
    const healthy = resource();
    scope.registerAccountResource('broken', broken);
    scope.registerAccountResource('healthy', healthy);
    scope.activateAccountScope('alice');
    healthy.deactivate.mockClear();
    broken.deactivate.mockImplementation(() => { throw new Error('cleanup failed'); });
    expect(() => scope.activateAccountScope('bob')).toThrow('Account resource cleanup failed');
    expect(healthy.deactivate).toHaveBeenCalledOnce();
    expect(healthy.activate).not.toHaveBeenCalledWith('bob');
    const late = resource();
    scope.registerAccountResource('late', late);
    expect(late.activate).not.toHaveBeenCalled();
  });

  it('rolls back all feature activation after an activation failure', () => {
    const scope = createAccountScope();
    const healthy = resource();
    const broken = resource();
    scope.registerAccountResource('healthy', healthy);
    scope.registerAccountResource('broken', broken);
    broken.activate.mockImplementation(() => { throw new Error('hydrate failed'); });
    expect(() => scope.activateAccountScope('alice')).toThrow('hydrate failed');
    expect(healthy.deactivate).toHaveBeenCalledTimes(2);
    const late = resource();
    scope.registerAccountResource('late', late);
    expect(late.activate).not.toHaveBeenCalled();
  });

  it('removes a failed late registration so it can be retried safely', () => {
    const scope = createAccountScope();
    scope.activateAccountScope('alice');
    const broken = resource();
    broken.activate.mockImplementation(() => { throw new Error('hydrate failed'); });
    expect(() => scope.registerAccountResource('late', broken)).toThrow('hydrate failed');
    expect(broken.deactivate).toHaveBeenCalledOnce();
    const replacement = resource();
    scope.registerAccountResource('late', replacement);
    expect(replacement.activate).toHaveBeenCalledExactlyOnceWith('alice');
  });
});
