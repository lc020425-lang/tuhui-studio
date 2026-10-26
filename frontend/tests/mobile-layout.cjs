// Run against a temporary Vite build; all API calls and credentials are fixtures.
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_DIR ? path.join(process.env.PLAYWRIGHT_MODULE_DIR, 'playwright') : 'playwright');
const root = path.resolve(process.argv[2]);
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const profile = { id: 'mobile-fixture', username: 'designer', displayName: '设计', createdAt: '2026-10-19', dailyGenerationQuota: 50, permissions, quota: { used: 1, limit: 50, remaining: 49, site: { used: 1, limit: 50, remaining: 49 } } };
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const target = path.resolve(root, path.extname(pathname) ? '.' + pathname : 'index.html');
    if (!target.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    const data = await fs.readFile(target); res.setHeader('Content-Type', mime[path.extname(target)] || 'application/octet-stream'); res.end(data);
  } catch { res.writeHead(404).end(); }
});
let browser;
async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true });
  const measurements = [];
  for (const width of [320, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
    await context.addInitScript(() => localStorage.setItem('ai-draw-user', JSON.stringify({ state: { token: 'fixture-token', username: 'designer', userId: 'mobile-fixture' }, version: 2 })));
    await context.addInitScript(() => localStorage.setItem('ai-draw-admin', JSON.stringify({ state: { token: 'fixture-admin', username: 'designer' }, version: 0 })));
    const page = await context.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.route('**/api/**', route => {
      const pathname = new URL(route.request().url()).pathname;
      let body = {};
      if (pathname === '/api/user-auth/me') body = profile;
      else if (pathname === '/api/config/providers/image') body = [{ provider: 'fixture', label: '测试渠道', models: ['image'], capabilities: { image: { textToImage: true, imageToImage: true, strength: false } }, aspectRatios: { image: ['1:1', '3:4'] } }];
      else if (pathname === '/api/admin/dashboard') body = { range: { start: '2026-10-12', end: '2026-10-25', days: 14 }, todayImages: 0, rangeSummary: { total: 0, imageSuccess: 0, kept: 0, failed: 0, pending: 0, keepRate: 0 }, providers: [], recentImages: [] };
      else if (pathname === '/api/admin/usage/model-trends') body = { range: { start: '2026-10-12', end: '2026-10-25', days: 14 }, models: [], points: [] };
      else if (pathname === '/api/skills') body = { skills: [] };
      else if (pathname === '/api/runtime-status') body = { active: 0, limit: 4, queued: 0, images: { active: 0, queued: 0 } };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(origin + '/workspace');
    await page.getByRole('textbox', { name: '绘图提示词' }).waitFor();
    await page.getByRole('combobox', { name: '画面比例' }).selectOption('custom');
    await page.getByLabel('自定义比例宽').waitFor();
    await page.getByRole('textbox', { name: '绘图提示词' }).focus();
    measurements.push(await page.evaluate(() => {
      const controls = [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), textarea, select')].filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0);
      return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, fields: controls.length, minimumFontSize: Math.min(...controls.map(element => parseFloat(getComputedStyle(element).fontSize))) };
    }));
    await page.getByRole('button', { name: '商品创作', exact: true }).click();
    await page.locator('.product-studio').waitFor();
    const product = await page.evaluate(() => {
      const fields = document.querySelector('.product-form-scroll');
      const form = document.querySelector('.product-form').getBoundingClientRect();
      const results = document.querySelector('.product-results').getBoundingClientRect();
      return { width: innerWidth, contentHeight: fields.clientHeight, contentScrollHeight: fields.scrollHeight, formBottom: form.bottom, resultsTop: results.top };
    });
    assert.ok(product.contentHeight >= product.contentScrollHeight - 1, 'product form must grow with its fields on mobile');
    assert.ok(product.resultsTop >= product.formBottom - 1, 'product results must follow the form without covering input fields');
    measurements[measurements.length - 1].product = product;
    await page.goto(origin + '/admin/dashboard');
    await page.locator('.operations-range-picker input').first().click();
    await page.waitForFunction(() => {
      const popup = document.querySelector('.ant-picker-dropdown');
      if (!popup) return false;
      const box = popup.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    }, undefined, { timeout: 5000 });
    const picker = await page.locator('.ant-picker-dropdown').evaluate(element => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, calendars: element.querySelectorAll('.ant-picker-panel').length };
    });
    assert.equal(picker.calendars, 2, 'both range calendars remain available in the scrollable popup');
    measurements[measurements.length - 1].picker = picker;
    await context.close();
  }
  console.log(JSON.stringify(measurements));
  for (const result of measurements) { assert.ok(result.fields >= 5); assert.ok(result.minimumFontSize >= 16, 'mobile form font size must be at least 16px'); assert.ok(result.scrollWidth <= result.width, 'mobile page must not overflow horizontally'); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });
