import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { allocateDatabaseFixture, DatabaseFixture, migrateDatabaseFixture } from './databaseFixture';
const foundation = '20260906000000_add_asset_foundation';
export type AssetsFixture = DatabaseFixture;
export function allocateAssetsFixture(includeFoundation = true): AssetsFixture {
  return allocateDatabaseFixture({ excludeMigrations: includeFoundation ? [] : [foundation, '20260906233000_generated_asset_limits'] });
}
export function migrateAssetsFixture(fixture: AssetsFixture, addFoundation = false) {
  migrateDatabaseFixture(fixture, addFoundation ? [foundation] : []);
}
export function assetFiles(fixture: AssetsFixture): string[] {
  const root = path.join(fixture.uploads, 'assets');
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort();
}
