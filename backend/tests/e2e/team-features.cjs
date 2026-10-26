// End-to-end driver against a locally running backend (see e2e.env.sh).
const ORIGIN = process.env.TEAM_TEST_ORIGIN;
if (!ORIGIN || !['127.0.0.1', 'localhost'].includes(new URL(ORIGIN).hostname)) throw new Error('An isolated loopback test server is required');
const BASE = ORIGIN + '/api';
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const prisma = new PrismaClient();
const results = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function call(method, path, token, body) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}

function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const capabilities = models => Object.fromEntries(models.map(model => [model, { textToImage: true, imageToImage: true, strength: false }]));

async function main() {
  const login = await call('POST', '/user-auth/login', null, { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
  check('unified login returns user and admin tokens', login.status === 200 && login.data.token && login.data.adminToken, String(login.status));
  const userToken = login.data.token;
  const adminToken = login.data.adminToken;

  // Channels: a broken one (401) created first so it gets priority 1, then a healthy one.
  const bad = await call('POST', '/config/admin/custom', adminToken, {
    displayName: '坏渠道（401）', apiKey: 'bad-key', isActive: true, models: ['gpt-image-2'], capabilities: capabilities(['gpt-image-2']),
    baseUrl: process.env.TEAM_TEST_BAD_UPSTREAM + '/v1', apiProtocol: 'openai-images',
  });
  check('create broken image channel', bad.status === 201, JSON.stringify(bad.data).slice(0, 120));
  const good = await call('POST', '/config/admin/custom', adminToken, {
    displayName: '好渠道', apiKey: 'good-key', isActive: true, models: ['gpt-image-2', 'seedream-4'], capabilities: capabilities(['gpt-image-2', 'seedream-4']),
    baseUrl: process.env.TEAM_TEST_UPSTREAM + '/v1', apiProtocol: 'openai-images',
  });
  check('create healthy image channel', good.status === 201, JSON.stringify(good.data).slice(0, 120));
  const language = await call('POST', '/config/admin/custom', adminToken, {
    displayName: '文本渠道', apiKey: 'lang-key', isActive: true, models: ['mock-chat'],
    capabilities: { 'mock-chat': { textToImage: false, imageToImage: false, strength: false, text: true, multimodal: true } },
    baseUrl: process.env.TEAM_TEST_UPSTREAM + '/v1', apiProtocol: 'openai-messages',
  });
  check('create language channel', language.status === 201, JSON.stringify(language.data).slice(0, 120));

  const retiredRouting = await call('GET', '/config/admin/routing', adminToken);
  check('model routing settings have been retired', retiredRouting.status === 404);
  const catalog = await call('GET', '/config/providers/image', userToken);
  check('catalog exposes suppliers directly', catalog.status === 200 && catalog.data.every(item => item.provider !== 'logical') && catalog.data.some(item => item.provider === good.data.provider));
  const language2 = await call('GET', '/prompt/language-models', userToken);
  check('language catalog uses supplier selections', language2.status === 200 && !String(language2.data.defaultModel || '').startsWith('logical::'));
  const rejectedAlias = await call('POST', '/generate', userToken, { prompt: '白底保温杯', provider: 'logical', model: 'gpt-image-2', aspectRatio: '1:1' });
  check('new logical generation requests are rejected', rejectedAlias.status === 400);
  const generation = await call('POST', '/generate', userToken, { prompt: '白底保温杯', provider: good.data.provider, model: 'gpt-image-2', aspectRatio: '1:1', idempotencyKey: 'e2e-status-lookup' });
  check('submit generation directly to the chosen supplier', generation.status === 200 && generation.data.id);
  let status;
  for (let index = 0; index < 40; index += 1) {
    await sleep(1000);
    status = await call('GET', `/generate/status/${generation.data.id}`, userToken);
    if (['completed', 'failed'].includes(status.data.status)) break;
  }
  check('direct supplier generation completes', status?.data.status === 'completed', String(status?.data.status));
  const storedGeneration = await prisma.generatedImage.findUnique({ where: { id: generation.data.id } });
  check('record keeps the channel that actually ran', storedGeneration?.provider === good.data.provider);

  // Skills
  const skills = await call('GET', '/admin/skills', adminToken);
  check('built-in skills are seeded', skills.status === 200 && skills.data.skills.length >= 8, `${skills.data.skills?.length} skills`);
  const created = await call('POST', '/admin/skills', adminToken, {
    id: 'e2e-white-bg', name: '测试白底', description: '测试', instructions: '商品居中，纯白背景，柔和布光', promptSuffix: '纯白背景，商品居中', workspaces: ['workspace'],
  });
  check('create custom skill', created.status === 201, JSON.stringify(created.data).slice(0, 120));
  const userSkills = await call('GET', '/skills?workspace=workspace', userToken);
  check('workspace skill list includes enabled skills', userSkills.data.skills?.some(skill => skill.id === 'e2e-white-bg'), userSkills.data.skills?.map(skill => skill.id).join(','));
  const deleteBuiltin = await call('DELETE', '/admin/skills/product-hero', adminToken);
  check('built-in skills cannot be deleted', deleteBuiltin.status === 400, String(deleteBuiltin.status));
  const suite = await call('GET', '/prompt/ecommerce-skills', userToken);
  check('suite skills now come from the library', suite.data.skills?.length === 4, suite.data.skills?.map(skill => skill.id).join(','));

  // Retired execution endpoints must not be reachable, even to an authenticated user.
  for (const [method, path] of [['GET','/agent/options'],['POST','/agent/messages'],['GET','/agent/conversations'],['POST','/agent/ecommerce']]) {
    const retired = await call(method, path, userToken, method === 'POST' ? {} : undefined);
    check('retired Agent endpoint returns 404: ' + path, retired.status === 404, String(retired.status));
  }
  const assistant = await call('GET', '/open-webui/status', userToken);
  check('retired assistant route returns 404', assistant.status === 404);
  const limited = await prisma.user.create({ data: { username: 'e2e-limited', password: await bcrypt.hash('local-fixture-password', 4), dailyGenerationQuota: 1 } });
  const limitedLogin = await call('POST', '/user-auth/login', null, { username: limited.username, password: 'local-fixture-password' });
  const forbiddenAdmin = await call('GET', '/admin/skills', limitedLogin.data.token);
  check('ordinary user cannot manage team skills', forbiddenAdmin.status === 401 || forbiddenAdmin.status === 403);

  const disabled = await call('PATCH', '/admin/skills/e2e-white-bg', adminToken, { enabled: false });
  const availableSkills = await call('GET', '/skills?workspace=workspace', userToken);
  check('disabled skills disappear from user selection', disabled.status === 200 && !availableSkills.data.skills.some(s => s.id === 'e2e-white-bg'));
  const exportSkill = await call('GET', '/admin/skills/e2e-white-bg/download', adminToken);
  const imported = await call('POST', '/admin/skills/import', adminToken, { skills: [{ ...exportSkill.data, id: 'e2e-imported', name: '导入的团队规则' }] });
  check('skills export and import round trip', exportSkill.status === 200 && imported.status === 200 && imported.data.skills.some(s => s.id === 'e2e-imported'));
  const channelsOnly = await call('GET', '/config/providers/image', userToken);
  check('channel catalog preserves the original provider workflow', channelsOnly.data.length >= 2 && channelsOnly.data.every(item => item.provider !== 'logical'));

  // Query fixtures live only in this driver's disposable team_test database; no model calls.
  const queryTime = new Date(Date.now() + 60_000);
  const ownerId = storedGeneration.userId;
  const usageModel = 'e2e-usage-model';
  await prisma.generatedImage.createMany({ data: [
    { id: 'e2e-log-y', provider: good.data.provider, model: usageModel, userId: ownerId, prompt: 'query fixture', imageUrl: '', status: 'completed', createdAt: queryTime },
    { id: 'e2e-log-x', provider: good.data.provider, model: usageModel, userId: ownerId, prompt: 'query fixture', imageUrl: '', status: 'failed', createdAt: new Date(queryTime.getTime() - 1000) },
    { id: 'e2e-log-w', provider: good.data.provider, model: 'e2e-other-model', userId: null, prompt: 'query fixture', imageUrl: '', status: 'completed', createdAt: new Date(queryTime.getTime() - 2000) },
  ] });
  await prisma.generatedVideo.create({ data: { id: 'e2e-log-z', provider: good.data.provider, model: usageModel, userId: limited.id, prompt: 'query fixture', status: 'completed', createdAt: queryTime } });
  const firstLogs = await call('GET', '/admin/logs?page=1&limit=2', adminToken);
  const nextLogs = await call('GET', '/admin/logs?page=2&limit=2', adminToken);
  const lastLogs = await call('GET', '/admin/logs?page=100000&limit=2', adminToken);
  check('log UNION orders tied timestamps across image and video tables', firstLogs.status === 200 && firstLogs.data.items?.map(item => item.kind + ':' + item.id).join(',') === 'video:e2e-log-z,image:e2e-log-y');
  check('log pagination retrieves the next combined page', nextLogs.status === 200 && nextLogs.data.items?.map(item => item.id).join(',') === 'e2e-log-x,e2e-log-w');
  const logTotal = await prisma.generatedImage.count() + await prisma.generatedVideo.count();
  check('deep log pages stay empty and retain combined totals', lastLogs.status === 200 && lastLogs.data.items.length === 0 && lastLogs.data.total === logTotal);
  const queryDate = [queryTime.getFullYear(), String(queryTime.getMonth() + 1).padStart(2, '0'), String(queryTime.getDate()).padStart(2, '0')].join('-');
  const rangeQuery = 'start=' + queryDate + '&end=' + queryDate;
  const allUsage = await call('GET', '/admin/usage/models?' + rangeQuery, adminToken);
  const usageRank = allUsage.data.rankings?.find(item => item.model === usageModel);
  check('model aggregation combines media, users and statuses in PostgreSQL', allUsage.status === 200 && usageRank?.total === 3 && usageRank.users.length === 2 && usageRank.users[0].count === 2 && usageRank.users[0].completed === 1 && usageRank.users[0].failed === 1);
  const filteredUsage = await call('GET', '/admin/usage/models?' + rangeQuery + '&limit=1&model=' + encodeURIComponent(good.data.provider + '::' + usageModel), adminToken);
  check('filtered model aggregation keeps full selector choices and total before user limit', filteredUsage.status === 200 && filteredUsage.data.rankings?.length === 1 && filteredUsage.data.rankings[0].total === 3 && filteredUsage.data.rankings[0].users.length === 1 && filteredUsage.data.models.some(item => item.model === 'e2e-other-model'));

  const failed = results.filter(result => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
