'use strict';
const { verifyDatabase, verifyRedis } = require('./verification-environment.cjs');
if (process.env.AGENT_VERIFY_ISOLATED !== 'true') throw new Error('必须显式确认隔离验收环境');
verifyDatabase(process.env.DATABASE_URL);
verifyRedis(process.env.REDIS_URL);
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { prisma } = require('../../dist/utils/prisma');
const { reserveGenerationSlot, withGenerationQuotaTransaction, localDayBounds } = require('../../dist/services/generationQuota');
const { acquireVideoPollLease, releaseVideoPollLease, videoLeaseWhere, failVideoGeneration } = require('../../dist/services/videoGenerationLifecycle');
const { listTasks, getTask, decodeTaskCursor } = require('../../dist/modules/tasks/task.service');
const { videoRouter } = require('../../dist/routes/video');
const { encryptApiKey } = require('../../dist/utils/apiKeyCrypto');
const { errorHandler } = require('../../dist/middleware/errorHandler');
const results = [];
const servers = new Set();
const listen = async app => {
  const server = http.createServer(app);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  servers.add(server);
  return 'http://127.0.0.1:' + server.address().port;
};
const closeServers = async () => {
  for (const server of servers) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
  servers.clear();
};
const check = async (name, work) => { await work(); results.push({ name, passed: true }); };
const videoData = (userId, extra = {}) => ({ userId, provider: 'fixture', model: 'fixture-video', prompt: '隔离视频', ...extra });
const createApi = async () => {
  const app = express(); app.use(express.json()); app.use('/api/videos', videoRouter); app.use(errorHandler);
  return listen(app);
};
const postVideo = (base, token, body) => fetch(base + '/api/videos', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function replayInNewProcess(body) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, '--video-replay', JSON.stringify(body)], { env: process.env, cwd: process.cwd(), stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`视频重启回读失败 code=${code} signal=${signal}`)));
  });
}
async function replayOnly() {
  const body = JSON.parse(process.argv[3]);
  const token = jwt.sign({ userId: process.env.AGENT_VERIFY_REPLAY_USER, tokenVersion: 0, tokenType: 'user' }, process.env.JWT_SECRET);
  const base = await createApi();
  const response = await postVideo(base, token, body);
  assert.equal(response.status, 202);
  const saved = await response.json();
  assert.equal(saved.acceptanceState, 'unknown_acceptance');
  assert.equal(saved.id, process.env.AGENT_VERIFY_REPLAY_VIDEO);
}
async function main() {
  process.env.GENERATE_RATE_LIMIT = '100';
  const marker = randomUUID();
  const fixtureDate = new Date(2040 + randomBytes(2).readUInt16BE(0) % 4000, randomBytes(1)[0] % 12, 1, 12);
  const dateAt = day => new Date(fixtureDate.getFullYear(), fixtureDate.getMonth(), day, 12);
  const user = await prisma.user.create({ data: { username: 'optimization-' + marker, password: 'non-login-fixture', dailyGenerationQuota: 1 } });
  const other = await prisma.user.create({ data: { username: 'optimization-other-' + marker, password: 'non-login-fixture', dailyGenerationQuota: 100 } });
  const oldLimit = await prisma.siteConfig.findUnique({ where: { key: 'max_daily_gen' } });
  await prisma.siteConfig.upsert({ where: { key: 'max_daily_gen' }, create: { key: 'max_daily_gen', value: '1' }, update: { value: '1' } });
  try {
    await check('最后一额度20并发且首行竞争只允许一笔受理', async () => {
      const now = dateAt(2);
      const day = localDayBounds(now).date;
      const attempts = await Promise.allSettled(Array.from({ length: 20 }, () => withGenerationQuotaTransaction('Isolated quota competition', tx => reserveGenerationSlot(tx, user.id, 'workspace', now))));
      assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
      const rejected = attempts.filter(item => item.status === 'rejected');
      assert.equal(rejected.length, 19);
      for (const item of rejected) assert.equal(item.reason.statusCode, 429, '不能以事务耗尽错误代替正常额度拒绝');
      assert.equal((await prisma.dailyGenerationQuota.findUnique({ where: { date: day } })).count, 1);
      assert.equal((await prisma.userDailyGenerationQuota.findUnique({ where: { userId_date: { userId: user.id, date: day } } })).count, 1);
    });
    await check('具体动作权限在预占事务内复查且不产生配额行', async () => {
      await prisma.user.update({ where: { id: other.id }, data: { canUseWorkspace: false, canUseProductSuite: true } });
      const now = dateAt(3);
      const day = localDayBounds(now).date;
      for (const action of ['workspace', 'agent', 'mask', 'video']) {
        await assert.rejects(withGenerationQuotaTransaction('Isolated revoked permission', tx => reserveGenerationSlot(tx, other.id, action, now)), error => error.statusCode === 403);
      }
      assert.equal(await prisma.dailyGenerationQuota.findUnique({ where: { date: day } }), null);
      await prisma.user.update({ where: { id: other.id }, data: { canUseWorkspace: true } });
    });
    await prisma.siteConfig.update({ where: { key: 'max_daily_gen' }, data: { value: '10000' } });
    await check('跨日重复视频失败只释放原日额度一次', async () => {
      const createdAt = dateAt(4);
      const day = localDayBounds(createdAt).date;
      const video = await withGenerationQuotaTransaction('Isolated refundable video', async tx => {
        await reserveGenerationSlot(tx, other.id, 'video', createdAt);
        return tx.generatedVideo.create({ data: videoData(other.id, { createdAt, acceptanceState: 'accepted', status: 'in_progress' }) });
      });
      await Promise.all([failVideoGeneration(video.id, 'fixture failure', {}, { userId: other.id, definitive: true }), failVideoGeneration(video.id, 'fixture failure', {}, { userId: other.id, definitive: true })]);
      assert.equal((await prisma.dailyGenerationQuota.findUnique({ where: { date: day } })).count, 0);
      assert.equal((await prisma.userDailyGenerationQuota.findUnique({ where: { userId_date: { userId: other.id, date: day } } })).count, 0);
      assert.equal((await prisma.generatedVideo.findUnique({ where: { id: video.id } })).status, 'failed');
    });
    await check('双持有者共享视频租约、到期接管及旧epoch不能覆盖终态', async () => {
      const video = await prisma.generatedVideo.create({ data: videoData(other.id, { status: 'in_progress', acceptanceState: 'accepted' }) });
      const leases = await Promise.all([acquireVideoPollLease(video), acquireVideoPollLease(video)]);
      assert.equal(leases.filter(Boolean).length, 1);
      const stale = leases.find(Boolean);
      await prisma.generatedVideo.update({ where: { id: video.id }, data: { pollLeaseUntil: new Date(Date.now() - 1000) } });
      const current = await acquireVideoPollLease(await prisma.generatedVideo.findUnique({ where: { id: video.id } }));
      assert.ok(current); assert.ok(current.pollEpoch > stale.pollEpoch);
      const completed = await prisma.generatedVideo.updateMany({ where: { id: video.id, ...videoLeaseWhere(current), status: 'in_progress' }, data: { status: 'completed', completedAt: new Date() } });
      assert.equal(completed.count, 1);
      assert.equal(await failVideoGeneration(video.id, 'stale result', {}, { userId: other.id, lease: stale, definitive: true }), null);
      await releaseVideoPollLease(video.id, stale);
      const saved = await prisma.generatedVideo.findUnique({ where: { id: video.id } });
      assert.equal(saved.status, 'completed'); assert.equal(saved.pollOwner, current.pollOwner);
      await releaseVideoPollLease(video.id, current);
    });
    await check('本人任务跨类型稳定分页、状态过滤及跨用户404', async () => {
      const createdAt = dateAt(5);
      for (let index = 0; index < 7; index++) await prisma.generatedImage.create({ data: { userId: user.id, provider: 'fixture', model: 'fixture', imageUrl: '/uploads/isolated-' + marker + '-' + index + '.png', prompt: 'fixture ' + index, status: 'completed', lifecycle: 'kept', createdAt } });
      const foreign = await prisma.generatedVideo.create({ data: videoData(other.id, { createdAt }) });
      const own = await prisma.generatedVideo.create({ data: videoData(user.id, { createdAt, status: 'completed' }) });
      const query = { limit: 3, workspace: true, suite: true };
      const ids = []; let cursor;
      do {
        const page = await listTasks(user.id, { ...query, cursor });
        ids.push(...page.items.map(item => item.kind + ':' + item.id));
        assert.ok(page.items.every(item => !JSON.stringify(item).includes(foreign.id)));
        assert.doesNotMatch(JSON.stringify(page.items), /accessToken|Authorization|apiKey/);
        cursor = decodeTaskCursor(page.nextCursor || undefined);
        if (page.hasMore) assert.ok(cursor);
      } while (cursor);
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(ids.length, 8); assert.ok(ids.includes('video:' + own.id));
      await assert.rejects(getTask(user.id, 'video', foreign.id, query), error => error.statusCode === 404);
      const completed = await listTasks(user.id, { ...query, status: 'completed', limit: 20 });
      assert.equal(completed.items.length, 8);
      assert.ok(completed.items.every(item => item.status === 'completed'));
    });
    await check('视频远端受理后保存故障、重启同键不重发且异参409', async () => {
      let creates = 0;
      const upstream = await listen(async (req, res) => {
        if (req.method === 'POST') {
          for await (const _chunk of req) { /* 消费本地 fixture 请求体。 */ }
          creates++;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'remote-' + marker, status: 'queued' }));
        } else { res.writeHead(404); res.end(); }
      });
      const provider = 'custom-' + randomUUID();
      const fixtureKey = randomBytes(32).toString('hex');
      await prisma.apiConfig.create({ data: { provider, displayName: 'isolated video optimization', apiProtocol: 'agnes-video', apiKey: encryptApiKey(fixtureKey, provider), baseUrl: upstream + '/v1', models: JSON.stringify(['fixture-video']), capabilities: JSON.stringify({ 'fixture-video': { textToVideo: true } }), isActive: true } });
      const token = jwt.sign({ userId: other.id, tokenVersion: other.tokenVersion, tokenType: 'user' }, process.env.JWT_SECRET);
      const body = { provider, model: 'fixture-video', mode: 'text', prompt: 'fixture acceptance', width: 1152, height: 768, numFrames: 121, frameRate: 24, requestKey: randomUUID() };
      const original = prisma.generatedVideo.updateMany;
      prisma.generatedVideo.updateMany = function (args) {
        if (args.data.acceptanceState === 'accepted') throw new Error('隔离故障注入：受理ID落库失败');
        return original.call(this, args);
      };
      let record;
      try {
        const base = await createApi();
        const response = await postVideo(base, token, body);
        assert.equal(response.status, 202);
        record = await response.json(); assert.equal(record.acceptanceState, 'unknown_acceptance');
        assert.equal(creates, 1);
        const conflict = await postVideo(base, token, { ...body, prompt: 'different' });
        assert.equal(conflict.status, 409);
      } finally { prisma.generatedVideo.updateMany = original; }
      process.env.AGENT_VERIFY_REPLAY_USER = other.id;
      process.env.AGENT_VERIFY_REPLAY_VIDEO = record.id;
      await replayInNewProcess(body);
      assert.equal(creates, 1);
      const before = await prisma.userDailyGenerationQuota.findMany({ where: { userId: other.id } });
      assert.equal(await failVideoGeneration(record.id, 'uncertain'), null);
      assert.deepEqual(await prisma.userDailyGenerationQuota.findMany({ where: { userId: other.id } }), before);
      assert.equal((await prisma.generatedVideo.findUnique({ where: { id: record.id } })).acceptanceState, 'unknown_acceptance');
    });
    assert.ok(results.length >= 6);
    const report = { postgresql: true, upstream: 'local fixture only', passed: results.length, failed: 0, results };
    if (process.env.AGENT_VERIFY_REPORT) await fs.writeFile(path.join(path.dirname(process.env.AGENT_VERIFY_REPORT), 'optimization-postgres.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally {
    if (oldLimit) await prisma.siteConfig.update({ where: { key: 'max_daily_gen' }, data: { value: oldLimit.value } });
    else await prisma.siteConfig.delete({ where: { key: 'max_daily_gen' } });
  }
}
(process.argv[2] === '--video-replay' ? replayOnly() : main()).catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await closeServers(); await prisma.$disconnect(); });
