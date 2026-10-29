import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { frontendStaticOptions } from '../src/services/frontendStatic';

describe('compiled frontend cache policy', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'frontend-static-'));
    mkdirSync(path.join(root, 'assets'));
    writeFileSync(path.join(root, 'index.html'), '<!doctype html>');
    writeFileSync(path.join(root, 'assets', 'index-4f2a9c.js'), 'export {};');
    writeFileSync(path.join(root, 'favicon.ico'), '');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const serve = (isProduction: boolean) => express().use(express.static(root, frontendStaticOptions(root, isProduction)));

  it('lets browsers keep content-hashed build output for a year', async () => {
    const response = await request(serve(true)).get('/assets/index-4f2a9c.js');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('never caches the HTML shell, so a new deployment is picked up immediately', async () => {
    const response = await request(serve(true)).get('/');
    expect(response.headers['cache-control']).toBe('no-store, no-cache, must-revalidate');
  });

  it('keeps other static files on the one-day policy', async () => {
    const response = await request(serve(true)).get('/favicon.ico');
    expect(response.headers['cache-control']).toBe('public, max-age=86400');
  });

  it('does not mark build output immutable outside production', async () => {
    const response = await request(serve(false)).get('/assets/index-4f2a9c.js');
    expect(response.headers['cache-control']).not.toContain('immutable');
  });
});
