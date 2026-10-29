'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2]);
const moduleDirectory = process.env.PLAYWRIGHT_MODULE_DIR;
if (!moduleDirectory) throw new Error('必须显式提供现有 Playwright 路径，不自动安装');
const { chromium } = require(moduleDirectory);
const expectedParent = path.resolve(__dirname, '../../.verify-full-20261029');
if (path.dirname(root) !== expectedParent || !path.basename(root).startsWith('frontend-dist-')) throw new Error('仅服务本次新验证构建目录');
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const profile = { id: 'browser-fixture-user', username: 'browser-fixture', tokenVersion: 0, permissions, dailyGenerationQuota: 50, quota: { used: 1, limit: 50, remaining: 49, site: { used: 1, limit: 100, remaining: 99 } } };
const task = { id: '11111111-1111-4111-8111-111111111111', kind: 'video', status: 'queued', rawStatus: 'queued', phase: 'unknown_acceptance', phaseStartedAt: null, createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z', revision: 1, attempt: 1, errorCode: null, partial: false, sourceRef: { page: '/video' }, safeParams: { prompt: '隔离浏览器待核对任务', model: 'fixture-video', mode: 'text', width: 1152, height: 768 }, cancel: { allowed: false, reason: '供应商受理待核对，禁止重提或退款' }, childTaskIds: [] };
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
let browser;
const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const target = path.resolve(root, path.extname(pathname) ? '.' + pathname : 'index.html');
    if (!target.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    res.setHeader('Content-Type', mime[path.extname(target)] || 'application/octet-stream');
    res.end(await fs.readFile(target));
  } catch { res.writeHead(404).end(); }
});
async function main() {
  await fs.access(path.join(root, 'index.html'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.notEqual(server.address().port, 3001);
  browser = await chromium.launch({ headless: true });
  const results = [];
  for (const width of [320, 390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const unexpected = [];
    const writes = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.addInitScript(() => {
      localStorage.setItem('ai-draw-user', JSON.stringify({ state: { token: 'browser-fixture-token', username: 'browser-fixture', userId: 'browser-fixture-user' }, version: 2 }));
      sessionStorage.setItem('ai-draw-hello-seen:browser-fixture', '1');
    });
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) { unexpected.push(url.origin); await route.abort(); return; }
      if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }
      if (request.method() !== 'GET') writes.push(request.method() + ' ' + url.pathname);
      let body = {};
      if (url.pathname === '/api/user-auth/me') body = profile;
      else if (url.pathname === '/api/config/public') body = { application: { edition: 'team', label: '团队版', teamName: '隔离验证' }, site_name: '图绘隔离验证' };
      else if (url.pathname === '/api/health') body = { version: '1.0.0' };
      else if (url.pathname === '/api/runtime-status') body = { active: 0, limit: 4, queued: 0, images: { active: 0, queued: 0, limit: 4 }, limitScope: 'local-process-only' };
      else if (url.pathname === '/api/tasks') body = { items: [task], hasMore: false, nextCursor: null };
      else if (url.pathname === '/api/tasks/video/' + task.id) body = task;
      else if (url.pathname === '/api/config/providers/image') body = [{ provider: 'fixture', models: ['fixture-image'], capabilities: { 'fixture-image': { textToImage: true } }, aspectRatios: { 'fixture-image': ['1:1'] } }];
      else if (url.pathname === '/api/config/providers/video') body = [{ provider: 'fixture', models: ['fixture-video'], capabilities: { 'fixture-video': { textToVideo: true } } }];
      else if (url.pathname === '/api/videos' || url.pathname.includes('/sessions') || url.pathname.includes('/history')) body = [];
      else if (url.pathname === '/api/skills') body = { skills: [] };
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(origin + '/workspace');
    await page.getByRole('textbox', { name: '绘图提示词' }).waitFor();
    const normal = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    assert.ok(normal.scrollWidth <= width, '工作台不得横向溢出');
    await page.getByRole('button', { name: '我的任务', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '我的任务' });
    await dialog.waitFor();
    await dialog.getByText('隔离浏览器待核对任务').waitFor();
    await dialog.getByText('受理未知 · 待核对').waitFor();
    assert.equal(await dialog.getByRole('button', { name: /停止文本|取消|重试|重新生成/ }).count(), 0);
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= width + 1, '任务抽屉不得超出视口');
    assert.ok(bounds.y >= -1 && bounds.y + bounds.height <= 901, '任务抽屉高度不得超出视口');
    await page.screenshot({ path: path.join(root, `qa-task-drawer-${width}.png`), fullPage: true });
    await dialog.getByRole('combobox', { name: '任务状态' }).selectOption('queued');
    await dialog.getByRole('button', { name: '刷新我的任务' }).click();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('button', { name: '我的任务', exact: true }).evaluate(element => document.activeElement === element), true);
    await page.getByRole('button', { name: '我的任务', exact: true }).click();
    await dialog.getByRole('button', { name: '回到原位置' }).click();
    await page.waitForURL('**/video');
    await page.screenshot({ path: path.join(root, `qa-browser-${width}.png`), fullPage: true });
    assert.deepEqual(unexpected, [], '不允许外部请求');
    assert.deepEqual(writes, [], '任务找回与跳转不能提交付费请求');
    assert.deepEqual(errors, [], '不允许浏览器脚本异常');
    results.push({ width, workbenchNoOverflow: true, taskDrawerWithinViewport: true, unknownAcceptanceNoRetry: true, keyboardFocusRestored: true, sourceNavigation: true, writes: writes.length, externalRequests: unexpected.length });
    await context.close();
  }
  await fs.writeFile(path.join(root, 'qa-browser-results.json'), JSON.stringify({ fixture: true, productionAccess: false, results }, null, 2));
  console.log(JSON.stringify({ passed: results.length, results, artifacts: root }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await browser?.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); });
