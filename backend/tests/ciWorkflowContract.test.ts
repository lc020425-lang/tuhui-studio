import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const pinnedAction = /^[^@\s]+@[0-9a-f]{40}$/;

function workflow(file: string) {
  return readFileSync(path.join(root, '.github/workflows', file), 'utf8');
}

type WorkflowStep = {
  name?: string;
  run?: string;
  uses?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  'continue-on-error'?: boolean;
};

type WorkflowJob = {
  steps: WorkflowStep[];
  needs?: string[];
  uses?: string;
  env?: Record<string, string>;
  permissions?: Record<string, string>;
  services?: Record<string, { image: string; ports?: string[] }>;
};

function workflowJobs(file: string) {
  const document = parseDocument(workflow(file));
  expect(document.errors).toEqual([]);
  return (document.toJS() as { jobs: Record<string, WorkflowJob> }).jobs;
}

describe('CI workflow contract', () => {
  it.each(['quality.yml', 'docker-image.yml'])('pins every action to an immutable commit in %s', file => {
    const actions = [...workflow(file).matchAll(/uses:\s+(\S+)/g)].map(match => match[1]);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) { if (action === './.github/workflows/quality.yml') continue; expect(action).toMatch(pinnedAction); }
  });

  it.each(['quality.yml'])('runs the backend release checks in %s', file => {
    const backend = workflowJobs(file).backend;
    const runs = backend.steps.map(step => step.run).filter(Boolean);
    expect(runs).toContain('npm ci');
    expect(runs).toContain('npx prisma generate');
    expect(runs).toContain('npx prisma migrate deploy');
    expect(runs).toContain('npm run build');
    expect(runs).toContain('npm test');
    expect(backend.services?.postgres.image).toBe('postgres:16-alpine');
  });

  it.each(['quality.yml'])('runs the frontend release checks in %s', file => {
    const frontend = workflowJobs(file).frontend;
    const runs = frontend.steps.map(step => step.run).filter(Boolean);
    expect(runs).toContain('npm ci');
    expect(runs).toContain('npm run build');
    expect(runs).toContain('npm test');
  });

  it('为质量门禁增加隔离 Redis、双库迁移、lint 和运行时集成且不删旧步骤', () => {
    const jobs = workflowJobs('quality.yml');
    for (const side of ['backend', 'frontend']) {
      expect(jobs[side].steps.some((step: { run?: string }) => step.run === 'npm run lint')).toBe(true);
    }
    expect(jobs.backend.services?.redis.image).toBe('redis:7-alpine');
    expect(jobs.backend.services?.postgres.ports).toEqual(['5432/tcp']);
    expect(jobs.backend.services?.redis.ports).toEqual(['6379/tcp']);
    expect(jobs.backend.env?.AGENT_VERIFY_ISOLATED).toBe('true');
    expect(jobs.backend.env?.DATABASE_URL).toBeUndefined();
    expect(jobs.backend.env?.REDIS_URL).toBeUndefined();
    const endpoints = jobs.backend.steps.find(step => step.name === 'Configure isolated service endpoints')!;
    expect(endpoints.env?.VERIFY_DATABASE_URL).toContain("job.services.postgres.ports['5432']");
    expect(endpoints.env?.VERIFY_DATABASE_URL).toContain('/tuhui_agent_verify_full');
    expect(endpoints.env?.VERIFY_REDIS_URL).toContain("job.services.redis.ports['6379']");
    expect(endpoints.run).toContain('GITHUB_ENV');
    expect(jobs.backend.steps.indexOf(endpoints)).toBeLessThan(jobs.backend.steps.findIndex(step => step.run === 'npx prisma migrate deploy'));
    const runs = jobs.backend.steps.map(step => step.run).filter(Boolean);
    expect(runs).toContain('node tests/integration/verify-migrations.cjs fresh');
    expect(runs).toContain('node tests/integration/verify-migrations.cjs upgrade');
    expect(runs).toContain('node tests/integration/run-isolated.cjs');
    expect(runs).toContain('npm run test:foundation');
    expect(jobs['updater-smoke'].steps.some(step => String(step.run).includes('updater/smoke_docker.py'))).toBe(true);
    for (const job of [jobs.backend, jobs.frontend]) {
      for (const step of job.steps) expect(step['continue-on-error']).not.toBe(true);
    }
  });

  it.each(['quality.yml'])('keeps secret scanning and private-repository static analysis enabled in %s', file => {
    const steps = workflowJobs(file).security.steps;
    const scan = steps.find(step => step.name === 'Scan committed secrets')!;
    expect(scan.uses).toMatch(/^gitleaks\/gitleaks-action@[0-9a-f]{40}$/);
    expect(scan.env?.GITLEAKS_CONFIG).toBe('.gitleaks.toml');
    expect(scan['continue-on-error']).not.toBe(true);
    const staticScan = steps.find(step => step.name === 'Scan source security')!;
    expect(staticScan.run).toBe('python security/run_semgrep.py');
    expect(staticScan.if).toContain('!cancelled()');
    expect(staticScan['continue-on-error']).not.toBe(true);
    expect(steps.some(step => String(step.uses || '').startsWith('github/codeql-action/'))).toBe(false);
    expect(steps.some(step => step.run === 'python security/run_semgrep.py --self-test')).toBe(true);
    expect(steps.some(step => step.run === "python -m unittest discover -s security -p 'test_*.py'")).toBe(true);
    const updater = steps.find(step => step.name === 'Test independent updater boundaries')!;
    expect(updater.run).toBe("python -m unittest discover -s updater -p 'test_*.py'");
    expect(updater.if).toBe("${{ !cancelled() && steps.security-python.outcome == 'success' }}");
    expect(updater['continue-on-error']).not.toBe(true);
    const report = steps.find(step => step.name === 'Save static security reports')!;
    expect(report.if).toBe('${{ always() }}');
    expect(report.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(report.with?.path).toBe('security-reports/');
    expect(report.with?.['retention-days']).toBe(7);
    expect(report.with?.['if-no-files-found']).toBe('error');

    const config = readFileSync(path.join(root, '.gitleaks.toml'), 'utf8');
    expect(config).toContain('useDefault = true');
    expect(config).not.toMatch(/disabledRules\s*=|commits\s*=|stopwords\s*=/);
    for (const section of config.split('[[rules.allowlists]]').slice(1)) {
      expect(section).toContain('condition = "AND"');
      expect(section).toContain('regexes =');
      expect(section).toContain('paths =');
    }
  });

  it.each(['quality.yml'])('grants scanner metadata reads without PR comment writes in %s', file => {
    const document = parseDocument(workflow(file)).toJS() as {
      permissions: Record<string, string>;
      on: Record<string, unknown>;
      jobs: Record<string, WorkflowJob>;
    };
    const job = document.jobs.security;
    const scan = job.steps.find(step => step.name === 'Scan committed secrets')!;
    // Job permissions replace workflow permissions. Gitleaks reads PR commits
    // before scanning, even when comments are disabled.
    expect(document.permissions).toEqual({ contents: 'read' });
    expect(job.permissions?.contents).toBe('read');
    expect(job.permissions?.actions).toBeUndefined();
    expect(job.permissions?.['security-events']).toBeUndefined();
    if (Object.hasOwn(document.on, 'pull_request')) {
      expect(job.permissions?.['pull-requests']).toBe('read');
    } else {
      expect(job.permissions?.['pull-requests']).toBeUndefined();
    }
    // Comments are optional; do not require PR/issue write access to scan.
    expect(scan.env?.GITLEAKS_ENABLE_COMMENTS).toBe('false');
    expect(job.permissions?.issues).toBeUndefined();
  });

  it('pins the CE engine and rule archive, retaining strict scan failure gates', () => {
    const lock = JSON.parse(readFileSync(path.join(root, 'security/semgrep-lock.json'), 'utf8'));
    expect(lock.rules_commit).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.archive_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lock.archive_url).toBe(`https://codeload.github.com/semgrep/semgrep-rules/tar.gz/${lock.rules_commit}`);
    expect(lock.config_files).toBeGreaterThan(400);
    expect(lock.rules).toBeGreaterThan(400);
    const guide = readFileSync(path.join(root, 'docs/SECURITY_CHECKS.md'), 'utf8');
    expect(guide).toContain(lock.rules_commit);
    expect(guide).toContain(lock.archive_sha256);
    expect(guide).toContain(lock.engine_version);
    expect(readFileSync(path.join(root, 'security/requirements.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe(`semgrep==${lock.engine_version}\n`);
    const runner = readFileSync(path.join(root, 'security/run_semgrep.py'), 'utf8');
    for (const flag of ['--oss-only', '--strict', '--error', '--disable-nosem', '--metrics=off', '--disable-version-check']) expect(runner).toContain(flag);
    expect(runner).not.toContain('upload-sarif');
    const ignore = readFileSync(path.join(root, '.semgrepignore'), 'utf8');
    expect(ignore).not.toMatch(/^\s*(?:tests|vendor|frontend|backend)(?:\/|\s*$)/m);
  });

  it('gates the release image behind quality and security and signs immutable digests', () => {
    const jobs = workflowJobs('docker-image.yml');
    expect(jobs.build.needs).toEqual(['quality','meta']);
    expect(jobs.quality.uses).toBe('./.github/workflows/quality.yml');
    expect(parseDocument(workflow('quality.yml')).toJS().on).toHaveProperty('workflow_call');
    const source = workflow('docker-image.yml');
    expect(source).toContain('anchore/sbom-action@e22c389904149dbc22b58101806040fa8d37a610');
    expect(source).toContain('cosign sign --yes');
    expect(source).toContain('cosign attest --yes');
    expect(source).toContain("awk '/^Digest:/ && digest == \"\" { digest = $2 } END { print digest }'");
    expect(source).not.toContain("awk '/^Digest:/ { print $2; exit }'");
    expect(source).not.toContain('branches: ["main"]');
  });

  it('keeps automated dependency PRs within supported major versions', () => {
    const document = parseDocument(readFileSync(path.join(root, '.github/dependabot.yml'), 'utf8'));
    expect(document.errors).toEqual([]);
    type DependabotUpdate = {
      'package-ecosystem': string;
      directory?: string;
      groups?: Record<string, { 'update-types': string[] }>;
      ignore: Array<{ 'dependency-name': string; 'update-types': string[] }>;
    };
    const updates = (document.toJS() as { updates: DependabotUpdate[] }).updates;
    const backend = updates.find(item => item['package-ecosystem'] === 'npm' && item.directory === '/backend')!;
    const frontend = updates.find(item => item['package-ecosystem'] === 'npm' && item.directory === '/frontend')!;
    const actions = updates.find(item => item['package-ecosystem'] === 'github-actions')!;
    const docker = updates.filter(item => item['package-ecosystem'] === 'docker');

    expect(backend.groups?.['backend-dependencies']['update-types']).toEqual(['minor', 'patch']);
    expect(frontend.groups?.['frontend-dependencies']['update-types']).toEqual(['minor', 'patch']);
    expect(actions.ignore.map(item => item['dependency-name'])).toEqual(['*']);
    expect(docker).toHaveLength(1);
    expect(docker[0].ignore[0]['dependency-name']).toBe('node');
    for (const item of [backend, frontend, actions, ...docker]) {
      expect(item.ignore[0]['update-types']).toEqual(['version-update:semver-major']);
    }
  });

  it('declares one Node.js runtime for workflows and the container image', () => {
    expect(readFileSync(path.join(root, 'Dockerfile'), 'utf8')).toContain('ARG NODE_IMAGE=node:22-bookworm-slim');
    for (const file of ['quality.yml', 'docker-image.yml']) {
      const source = workflow(file);
      expect(source).toContain('node-version: 22');
      if(file === 'quality.yml') {expect(source).toContain('cache-dependency-path: backend/package-lock.json');expect(source).toContain('cache-dependency-path: frontend/package-lock.json');}
    }
  });
});
