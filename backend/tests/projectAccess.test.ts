import { describe, expect, it } from 'vitest';
import {
  assertProjectAccess, assertSchemeAccess, assertRevision,
  canReadProject, canReadScheme, projectReadFilter, schemeReadFilter,
} from '../src/services/projectAccess';

const owner = { userId: 'owner' };
const other = { userId: 'other' };
const admin = { adminId: 'administrator' };
const project = { ownerId: 'owner', visibility: 'internal', archivedAt: null };
const privateProject = { ...project, visibility: 'private' };
const scheme = { ownerId: 'other', visibility: 'inherit', archivedAt: null, project };

describe('project and scheme authorization', () => {
  it('never exposes even internal projects to anonymous users', () => {
    expect(canReadProject({}, project)).toBe(false);
    expect(canReadScheme({}, scheme)).toBe(false);
    expect(() => projectReadFilter({})).toThrow('sign in');
    expect(() => schemeReadFilter({})).toThrow('sign in');
  });
  it('allows internal reads but owner-only writes for ordinary members', () => {
    expect(canReadProject(other, project)).toBe(true);
    expect(() => assertProjectAccess(other, project, true)).toThrow('owner');
    expect(() => assertProjectAccess(owner, project, true)).not.toThrow();
  });
  it('conceals private projects from unrelated members', () => {
    expect(canReadProject(other, privateProject)).toBe(false);
    expect(() => assertProjectAccess(other, privateProject)).toThrow('not found');
    expect(() => assertProjectAccess(owner, privateProject)).not.toThrow();
  });
  it('allows administrators to read and edit private records', () => {
    expect(() => assertProjectAccess(admin, privateProject, true)).not.toThrow();
    expect(() => assertSchemeAccess(admin, { ...scheme, visibility: 'private' }, true)).not.toThrow();
    expect(projectReadFilter(admin)).toEqual({});
    expect(schemeReadFilter(admin)).toEqual({});
  });
  it('does not disclose private schemes to shared project owners', () => {
    const value = { ...scheme, visibility: 'private' };
    expect(canReadScheme(owner, value)).toBe(false);
    expect(canReadScheme(other, value)).toBe(true);
  });
  it('requires parent visibility for non-owner shared scheme access', () => {
    const value = { ...scheme, project: privateProject, visibility: 'internal' };
    expect(canReadScheme({ userId: 'stranger' }, value)).toBe(false);
    expect(canReadScheme(owner, value)).toBe(true);
    expect(() => assertSchemeAccess(owner, value, true)).toThrow('owner');
  });
  it.each(['private', 'inherit', 'internal'])('requires parent access even for a %s scheme owner', visibility => {
    const value = { ...scheme, visibility, project: privateProject };
    expect(canReadScheme(other, value)).toBe(false);
    expect(() => assertSchemeAccess(other, value)).toThrow('not found');
    expect(() => assertSchemeAccess(other, value, true)).toThrow('not found');
    expect(canReadScheme(admin, value)).toBe(true);
  });
  it('rejects unknown visibility values rather than treating them as shared', () => {
    expect(canReadProject(other, { ...project, visibility: 'invalid' })).toBe(false);
    expect(canReadScheme(owner, { ...scheme, visibility: 'invalid' })).toBe(false);
  });
  it('keeps archived resources readable but requires explicit restoration to edit', () => {
    const archived = { ...project, archivedAt: new Date() };
    expect(() => assertProjectAccess(admin, archived)).not.toThrow();
    expect(() => assertProjectAccess(admin, archived, true)).toThrow('Restore');
    expect(() => assertSchemeAccess(other, { ...scheme, project: archived }, true)).toThrow('Restore');
  });
  it('builds permission predicates before database pagination', () => {
    expect(projectReadFilter(owner)).toEqual({ OR: [{ ownerId: 'owner' }, { visibility: 'internal' }] });
    expect(schemeReadFilter(owner)).toEqual({ AND: [
      { project: { is: projectReadFilter(owner) } },
      { OR: [{ ownerId: 'owner' }, { visibility: { in: ['inherit', 'internal'] } }] },
    ] });
  });
  it.each([undefined, null, '1', 0, -1, 1.5, NaN])('rejects invalid revision %s', revision => {
    expect(() => assertRevision(revision, 1)).toThrow('revision');
  });
  it('rejects stale edits and accepts the current revision', () => {
    expect(() => assertRevision(1, 2)).toThrow('changed');
    expect(assertRevision(2, 2)).toBe(2);
  });
});
