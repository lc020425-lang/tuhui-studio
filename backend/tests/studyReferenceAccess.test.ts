import express from 'express';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canReadGeneratedImage } from '../src/services/imageAccess';
import { findStudyReferenceImage } from '../src/services/studyReferenceAccess';

const victimId = '5fd96b51-9f06-40c5-bd23-ac743f3260bc';
const publicId = 'f5bfcb4a-403c-40fd-ab59-091750e9209c';
const referenceUrl = `/uploads/study-references/${victimId}.webp`;
const publicReferenceUrl = `/uploads/study-references/${publicId}.webp`;
const encodedReferenceUrl = referenceUrl.replace('5fd96b51', '%35fd96b51');
const fixtureBytes = Buffer.from('study-reference-fixture');

interface FixtureImage {
  id: string;
  lifecycle: string;
  storageDir: string;
  isPublic: boolean;
  accessToken: string;
  jobPayload: string;
}

let rows: FixtureImage[];
let root: string;
let app: express.Express;
const findFirst = vi.fn();
const repository = { findFirst } as unknown as Parameters<typeof findStudyReferenceImage>[1];

beforeEach(async () => {
  vi.stubEnv('APP_EDITION', 'team');
  root = await mkdtemp(path.join(tmpdir(), 'tuhui-study-reference-fixture-'));
  await mkdir(path.join(root, 'study-references'));
  await Promise.all([victimId, publicId].map(id => writeFile(path.join(root, 'study-references', `${id}.webp`), fixtureBytes)));
  rows = [
    {
      id: '259549bd-c0a6-44f4-b379-91f9337e7fce', lifecycle: 'active', storageDir: root,
      isPublic: true, accessToken: 'attacker-token',
      jobPayload: JSON.stringify({ prompt: `请使用 ${referenceUrl}`, sourceImage: referenceUrl }),
    },
    {
      id: '0efb5964-e434-474a-a956-3e173cd0c43c', lifecycle: 'active', storageDir: root,
      isPublic: true, accessToken: 'attacker-token',
      jobPayload: JSON.stringify({ prompt: `请使用 ${encodedReferenceUrl}`, sourceImage: encodedReferenceUrl }),
    },
    {
      id: victimId, lifecycle: 'kept', storageDir: root, isPublic: false, accessToken: 'victim-token',
      jobPayload: JSON.stringify({ study: { referenceUrl } }),
    },
    {
      id: publicId, lifecycle: 'active', storageDir: root, isPublic: true, accessToken: 'public-token',
      jobPayload: JSON.stringify({ study: { referenceUrl: publicReferenceUrl } }),
    },
  ];
  findFirst.mockReset();
  findFirst.mockImplementation(async ({ where }: { where: { id: string; lifecycle: { not: string } } }) => (
    rows.find(row => row.id === where.id && row.lifecycle !== where.lifecycle.not) || null
  ));

  // 不导入生产 app（及 dotenv/config）；夹具只使用真实授权 helper、原鉴权和临时静态文件。
  app = express();
  app.use('/uploads', async (req, res, next) => {
    try {
      const image = await findStudyReferenceImage(`/uploads${req.path}`, repository);
      const token = typeof req.query.access_token === 'string' ? req.query.access_token : '';
      if (!image || !canReadGeneratedImage(image, token)) {
        res.sendStatus(404);
        return;
      }
      express.static(image.storageDir)(req, res, next);
    } catch (error) {
      next(error);
    }
  });
  app.use((_req, res) => { res.sendStatus(404); });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function victim(): FixtureImage {
  return rows.find(row => row.id === victimId)!;
}

function expectExactVictimLookup(): void {
  expect(findFirst).toHaveBeenCalledExactlyOnceWith({
    where: { id: victimId, lifecycle: { not: 'discarded' } },
    select: { storageDir: true, isPublic: true, accessToken: true, jobPayload: true },
  });
}

describe('学习参考图按资源归属精确授权', () => {
  it.each(['', '?access_token=attacker-token', '?access_token=incorrect'])('私有资源拒绝未授权请求 %s', async query => {
    await request(app).get(`${referenceUrl}${query}`).expect(404);
    expectExactVictimLookup();
  });

  it('仅资源所属记录的正确令牌可以读取文件', async () => {
    const response = await request(app).get(`${referenceUrl}?access_token=victim-token`).expect(200);
    expect(response.body).toEqual(fixtureBytes);
    expect(response.headers['content-type']).toContain('image/webp');
    expectExactVictimLookup();
  });

  it.each([referenceUrl, encodedReferenceUrl, `${referenceUrl}.png`])('攻击者公开记录中的提示词或来源 %s 不得作为归属证据', async attackUrl => {
    rows = [
      { ...rows[0], jobPayload: JSON.stringify({ prompt: attackUrl, sourceImage: attackUrl, study: { prompt: attackUrl, referenceUrl: attackUrl } }) },
      victim(),
    ];
    await request(app).get(`${referenceUrl}?access_token=attacker-token`).expect(404);
    expectExactVictimLookup();
  });

  it('目标记录不存在时即使其他公开记录含精确参考地址也拒绝', async () => {
    rows = rows.filter(row => row.id !== victimId);
    rows[0].jobPayload = JSON.stringify({ study: { referenceUrl }, prompt: referenceUrl });
    await request(app).get(referenceUrl).expect(404);
    expectExactVictimLookup();
  });

  it('团队模式兼容真实公开学习参考图', async () => {
    const response = await request(app).get(publicReferenceUrl).expect(200);
    expect(response.body).toEqual(fixtureBytes);
    expect(findFirst.mock.calls[0][0].where.id).toBe(publicId);
  });

  it('个人模式继续要求公开资源的原访问令牌', async () => {
    vi.stubEnv('APP_EDITION', 'personal');
    await request(app).get(publicReferenceUrl).expect(404);
    await request(app).get(`${publicReferenceUrl}?access_token=attacker-token`).expect(404);
    const response = await request(app).get(`${publicReferenceUrl}?access_token=public-token`).expect(200);
    expect(response.body).toEqual(fixtureBytes);
  });

  it('不接受重复 access_token 参数代替原字符串令牌', async () => {
    await request(app).get(`${referenceUrl}?access_token=victim-token&access_token=attacker-token`).expect(404);
  });

  it('discarded 记录即使令牌正确也不可访问', async () => {
    victim().lifecycle = 'discarded';
    await request(app).get(`${referenceUrl}?access_token=victim-token`).expect(404);
    expectExactVictimLookup();
  });

  it.each([
    '{', '', 'null', '[]', '"payload"', '1', 'true', '{}',
    JSON.stringify({ prompt: referenceUrl }),
    JSON.stringify({ sourceImage: referenceUrl }),
    JSON.stringify({ study: null }),
    JSON.stringify({ study: { prompt: referenceUrl } }),
    JSON.stringify({ study: { referenceUrl: publicReferenceUrl } }),
    JSON.stringify({ study: { referenceUrl: encodedReferenceUrl } }),
    JSON.stringify({ study: { referenceUrl: `${referenceUrl}?access_token=victim-token` } }),
    JSON.stringify({ study: { referenceUrl: [referenceUrl] } }),
    JSON.stringify({ study: { referenceUrl: null } }),
  ])('无效或不精确的学习元数据失败关闭 %s', async payload => {
    victim().jobPayload = payload;
    await request(app).get(`${referenceUrl}?access_token=victim-token`).expect(404);
    expectExactVictimLookup();
  });
});

const nonCanonicalUrls = [
  encodedReferenceUrl,
  referenceUrl.replace('study-references', 'study%2dreferences'),
  referenceUrl.replace('/study-references/', '/study-references%2f'),
  referenceUrl.replace('.webp', '%2ewebp'),
  referenceUrl.replace('.webp', '.WEBP'),
  referenceUrl.replace(victimId, victimId.toUpperCase()),
  referenceUrl.replace(victimId, victimId.replace(/-/g, '')),
  referenceUrl.replace(victimId, 'not-a-uuid'),
  `${referenceUrl}/extra`,
  `${referenceUrl}/`,
  `${referenceUrl}.png`,
  `${referenceUrl}.webp`,
  `${referenceUrl}%3faccess_token=victim-token`,
  `${referenceUrl}%23suffix`,
  `${referenceUrl}%00`,
  referenceUrl.replace('/study-references/', '/study-references//'),
  referenceUrl.replace('/study-references/', '/study-references/nested/'),
];

describe('学习参考图规范路径边界', () => {
  it.each(nonCanonicalUrls)('HTTP 拒绝路径变体并且不访问仓储 %s', async url => {
    await request(app).get(url).expect(404);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ...nonCanonicalUrls,
    `${referenceUrl}?access_token=victim-token`,
    `${referenceUrl}#suffix`,
    `${referenceUrl}\n`,
    `${referenceUrl}\r`,
    ` ${referenceUrl}`,
    `/uploads//study-references/${victimId}.webp`,
    referenceUrl.replace('/study-references/', '/study-references/../study-references/'),
    referenceUrl.replace('/study-references/', '/study-references\\'),
  ])('helper 拒绝完整非规范 URL 或文件名 %s', async url => {
    expect(await findStudyReferenceImage(url, repository)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });
});
