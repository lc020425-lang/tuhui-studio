'use strict';
// Offline documentation checks only: no dotenv, dependency installs or URL fetches.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const REQUIRED_DOCUMENTS = Object.freeze([
  'README.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
  '.github/WORKFLOWS.md', '.github/SECURITY.md', '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/ISSUE_TEMPLATE/bug_report.md', '.github/ISSUE_TEMPLATE/feature_request.md',
  'backend/README.md', 'frontend/README.md', 'deploy/README.md', 'docker/README.md',
  'release/README.md', 'scripts/README.md', 'docs/README.md',
  'docs/project-structure.md', 'docs/architecture.md', 'docs/api-map.md',
  'docs/development.md', 'docs/configuration.md', 'docs/testing.md',
  'docs/models.md', 'docs/features.md', 'docs/troubleshooting.md', 'docs/security.md',
  'docs/history/README.md', 'docs/history/readme-2026-09-08.md',
  'docs/release/README.md', 'docs/refactor/README.md', 'docs/plans/README.md',
]);
const blank = text => text.replace(/[^\r\n]/g, ' ');
const isPrivate = name => name.toLowerCase().split('/').some(part => ['.git', '.local', '.worktrees', 'node_modules', 'secrets', '.ssh'].includes(part)
  || (part.startsWith('.env') && part !== '.env.example'));
function safeEntry(root, name) {
  if (!name || isPrivate(name) || path.posix.isAbsolute(name) || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.replace(/\\/g, '/').split('/');
  if (parts.includes('..')) return false;
  let current = root;
  try {
    for (const part of parts.filter(Boolean)) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) || (stat.isFile() && stat.nlink !== 1)) return false;
    }
    return true;
  } catch { return false; }
}
function checkDocuments(root, { documentPaths, repositoryPaths }) {
  root = fs.realpathSync(root);
  const publicFiles = new Set(repositoryPaths.filter(name => !isPrivate(name)));
  const errors = [];
  const add = (file, line, code) => errors.push({ file, line, code });
  let documentsChecked = 0;
  for (const file of [...new Set(documentPaths)].sort()) {
    if (!safeEntry(root, file) || !publicFiles.has(file)) { add(file, 1, 'UNSAFE_DOCUMENT'); continue; }
    const filename = path.join(root, file);
    if (!fs.statSync(filename).isFile() || fs.statSync(filename).size > 1024 * 1024) { add(file, 1, 'INVALID_DOCUMENT_SIZE'); continue; }
    // Read-only normalization: Git/Windows snapshots may use CRLF; never rewrite documents or migrations.
    const source = fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    documentsChecked++;
    let fence = null;
    let inComment = false;
    const lines = source.split('\n').map((line, index) => {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
        return blank(line);
      }
      if (!inComment && marker) { fence = { char: marker[1][0], length: marker[1].length, line: index + 1 }; return blank(line); }
      const ordinary = line.replace(/(`+)[^`]*?\1/g, blank);
      let result = '', offset = 0;
      while (offset < ordinary.length) {
        if (inComment) {
          const end = ordinary.indexOf('-->', offset);
          if (end < 0) { result += blank(ordinary.slice(offset)); break; }
          result += blank(ordinary.slice(offset, end + 3)); offset = end + 3; inComment = false;
        } else {
          const start = ordinary.indexOf('<!--', offset);
          if (start < 0) { result += ordinary.slice(offset); break; }
          result += ordinary.slice(offset, start); offset = start; inComment = true;
        }
      }
      return result;
    });
    if (fence) add(file, fence.line, 'UNCLOSED_FENCE');
    const text = lines.join('\n').replace(/<!--[\s\S]*?-->/g, blank).replace(/(`+)[\s\S]*?\1/g, blank);
    const lineAt = index => text.slice(0, index).split('\n').length;
    function validate(target, index) {
      const line = lineAt(index);
      if (target.startsWith('#')) return; // Heading fragments are outside this path-only checker.
      if (/^https?:/i.test(target)) {
        try {
          const url = new URL(target);
          if (url.username || url.password || [...url.searchParams.keys()].some(key => /token|password|secret|api[-_]?key/i.test(key))) add(file, line, 'CREDENTIAL_LINK');
        } catch { add(file, line, 'INVALID_LINK'); }
        return;
      }
      if (/^mailto:/i.test(target)) return;
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/') || target.includes('\\')) { add(file, line, 'ABSOLUTE_LINK'); return; }
      let decoded;
      try { decoded = decodeURIComponent(target.split(/[?#]/, 1)[0]); } catch { add(file, line, 'INVALID_LINK'); return; }
      if (!decoded || decoded.includes('\\') || decoded.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) { add(file, line, 'INVALID_LINK'); return; }
      const destination = path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded)).replace(/\/$/, '');
      if (destination === '..' || destination.startsWith('../')) { add(file, line, 'OUTSIDE_REPOSITORY'); return; }
      if (isPrivate(destination)) { add(file, line, 'PRIVATE_LINK'); return; }
      const inInventory = publicFiles.has(destination) || [...publicFiles].some(name => destination === '.' || name.startsWith(destination + '/'));
      if (!inInventory || !safeEntry(root, destination === '.' ? './' : destination)) add(file, line, 'MISSING_OR_UNSAFE_TARGET');
    }
    const inline = /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
    for (const match of text.matchAll(inline)) validate(match[1] || match[2], match.index);
    const definitions = new Set();
    const normalize = value => value.trim().replace(/\s+/g, ' ').toLowerCase();
    for (const match of text.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|([^\s]+))/gm)) {
      definitions.add(normalize(match[1])); validate(match[2] || match[3], match.index);
    }
    for (const match of text.matchAll(/!?\[([^\]\n]+)\][ \t]*\[([^\]\n]*)\]/g)) {
      if (!definitions.has(normalize(match[2] || match[1]))) add(file, lineAt(match.index), 'MISSING_REFERENCE');
    }
  }
  return { documentsChecked, errors };
}
// GitHub prefers .github/README over the root README; keep workflow notes under a different name.
function homepageReadmeConflicts(repositoryPaths) {
  return [...new Set(repositoryPaths.filter(name => /^\.github\/readme(?:\.[^/]+)?$/i.test(name)))].sort();
}
function checkRepository(root) {
  root = fs.realpathSync(root);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_.*|CONFIG_VALUE_.*)$/.test(key)) delete env[key];
  const repositoryPaths = execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    env, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
  }).split('\0').filter(Boolean);
  const documentPaths = repositoryPaths.filter(name => /\.md$/i.test(name) && !isPrivate(name));
  const result = checkDocuments(root, { documentPaths, repositoryPaths });
  for (const file of REQUIRED_DOCUMENTS) if (!documentPaths.includes(file)) result.errors.push({ file, line: 1, code: 'REQUIRED_DOCUMENT_MISSING' });
  for (const file of homepageReadmeConflicts(repositoryPaths)) result.errors.push({ file, line: 1, code: 'HOMEPAGE_README_SHADOWED' });
  return result;
}
if (require.main === module) {
  try {
    const result = checkRepository(path.resolve(__dirname, '../..'));
    for (const error of result.errors) console.error(`${error.file}:${error.line} ${error.code}`);
    console.log(`Checked ${result.documentsChecked} Markdown files; ${result.errors.length} errors (offline local targets only).`);
    if (result.errors.length) process.exitCode = 1;
  } catch { console.error('Documentation check could not complete; no file contents or credentials were printed.'); process.exitCode = 1; }
}
module.exports = { REQUIRED_DOCUMENTS, checkDocuments, checkRepository, homepageReadmeConflicts };
