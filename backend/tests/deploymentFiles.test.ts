import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

describe('release deployment files', () => {
  it('passes the same edition to the API, migration service and worker without changing existing team installations', () => {
    const base = parse(readFileSync(path.join(root, 'compose.yaml'), 'utf8'), { merge: true });
    for (const service of ['app', 'worker', 'migrate']) {
      expect(base.services[service].environment.APP_EDITION).toBe('${APP_EDITION:-team}');
      expect(base.services[service].environment.TEAM_NAME).toBe('${TEAM_NAME:-}');
      expect(base.services[service].environment.REGISTER_EMAIL_DOMAIN).toBe('${REGISTER_EMAIL_DOMAIN:-}');
      expect(base.services[service].environment.ADMIN_USERNAME).toBe('${ADMIN_USERNAME:-admin}');
    }
    for (const template of ['.env.example', 'backend/.env.example', 'deployment/runtime.env.example']) {
      const config = dotenv.parse(readFileSync(path.join(root, template)));
      expect(config.APP_EDITION).toBe('team');
      expect(config.TEAM_NAME).toBe('');
      expect(config.REGISTER_EMAIL_DOMAIN).toBe('');
    }
    const historical = parse(readFileSync(path.join(root, 'deployment/compose.yaml'), 'utf8'), { merge: true });
    for (const service of ['app', 'worker', 'migrate']) expect(historical.services[service].env_file).toBe('runtime.env');
  });
  it('passes release metadata build arguments through every application image build', () => {
    const base = parse(readFileSync(path.join(root, 'compose.yaml'), 'utf8'), { merge: true });
    for (const service of ['app', 'worker', 'migrate']) {
      expect(base.services[service].build.args.APP_VERSION).toBe('${APP_VERSION:-}');
      expect(base.services[service].build.args.APP_REVISION).toBe('${APP_REVISION:-unknown}');
      expect(base.services[service].build.args.APP_BUILD_TIME).toBe('${APP_BUILD_TIME:-}');
      expect(base.services[service].build.args.APP_BUILD_TYPE).toBe('${APP_BUILD_TYPE:-source}');
    }
  });

  it('uses one explicit business timezone for the API and worker daily quotas', () => {
    const base = parse(readFileSync(path.join(root, 'compose.yaml'), 'utf8'), { merge: true });
    expect(base.services.app.environment.TZ).toBe('${APP_TIMEZONE:-Asia/Shanghai}');
    expect(base.services.worker.environment.TZ).toBe(base.services.app.environment.TZ);
    expect(dotenv.parse(readFileSync(path.join(root, '.env.example'))).APP_TIMEZONE).toBe('Asia/Shanghai');
  });
  it.each(['.env.example', 'backend/.env.example', 'docs/DOCKER_DEPLOY.md'])('ships required file %s', file => {
    expect(existsSync(path.join(root, file))).toBe(true);
  });
  it('ships a production template with explicit, empty required secrets', () => {
    const file = path.join(root, '.env.example');
    expect(existsSync(file)).toBe(true);
    const config = dotenv.parse(readFileSync(file));
    for (const name of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) {
      expect(config[name]).toBe('');
    }
  });
  it('keeps templates eligible for Git while excluding real environment files', () => {
    const rules = readFileSync(path.join(root, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(rules).toContain('.env');
    expect(rules).toContain('.env.*');
    expect(rules).toContain('!.env.example');
  });
  it('supports loopback-only publication and gives the application time to drain', () => {
    const compose = readFileSync(path.join(root, 'compose.yaml'), 'utf8');
    expect(compose).toContain('${APP_BIND_HOST:-127.0.0.1}');
    const grace = /stop_grace_period:\s*(\d+)s/.exec(compose);
    expect(Number(grace?.[1])).toBeGreaterThanOrEqual(80);
  });
  it('keeps the managed start/stop flow migration-safe and maintenance-safe', () => {
    const start = readFileSync(path.join(root, 'scripts/start.sh'), 'utf8');
    const stop = readFileSync(path.join(root, 'scripts/stop.sh'), 'utf8');
    const maintenance = readFileSync(path.join(root, 'scripts/maintenance.cjs'), 'utf8');

    expect(start).toContain('node_modules/.bin/prisma');
    expect(start).toContain('migrate deploy');
    expect(start).toContain('maintenance.lock is still present');
    expect(stop).toContain('maintenance.cjs" off --offline');
    expect(maintenance).toContain("process.argv.includes('--offline')");
    expect(maintenance).toContain('managedProcessRunning');
  });
});

describe('optional chatgpt2api network', () => {
  it('keeps the base deployment independent from external networks', () => {
    const base = parse(readFileSync(path.join(root, 'compose.yaml'), 'utf8')) as {
      networks?: Record<string, { external?: boolean }>;
      services: Record<string, { networks?: string[] }>;
    };
    expect(Object.values(base.networks || {}).some(network => network.external)).toBe(false);
    for (const service of ['app', 'worker']) expect(base.services[service].networks).not.toContain('chatgpt2api');
  });
  it('limits the optional override to network attachments', () => {
    const override = parse(readFileSync(path.join(root, 'compose.chatgpt2api.yaml'), 'utf8'));
    expect(Object.keys(override).sort()).toEqual(['networks', 'services']);
    expect(Object.keys(override.services).sort()).toEqual(['app', 'worker']);
    for (const service of ['app', 'worker']) {
      expect(Object.keys(override.services[service])).toEqual(['networks']);
      expect(override.services[service].networks).toContain('chatgpt2api');
    }
    expect(override.networks.chatgpt2api).toEqual({ name: 'chatgpt2api_default', external: true });
  });
});
