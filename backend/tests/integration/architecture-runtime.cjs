'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const sharp = require('sharp');
const { verifyDatabase, verifyRedis } = require('./verification-environment.cjs');
if (process.env.AGENT_VERIFY_ISOLATED !== 'true') throw Error('Dedicated fixture required');
verifyDatabase(process.env.DATABASE_URL);
verifyRedis(process.env.REDIS_URL);
const { prisma } = require('../../dist/utils/prisma');
const {
  stageReference,
  attachReferences,
  loadTaskReferences,
  pruneStagedReferences,
} = require('../../dist/services/workspaceReferences');
const {
  getAgentSession,
  changedAgentMessages,
  agentSessionVersions,
} = require('../../dist/services/agent/session-service');
const { executeMediaCleanup } = require('../../dist/services/mediaRetention');
const { imageArtifacts } = require('../../dist/services/imageArtifacts');
const { LocalImageStorage } = require('../../dist/services/imageStorage');
async function verify() {
  const owner = await prisma.user.create({
    data: { username: 'arch-' + randomUUID(), password: 'fixture-only' },
  });
  const other = await prisma.user.create({
    data: { username: 'arch-' + randomUUID(), password: 'fixture-only' },
  });
  const image = await prisma.generatedImage.create({
    data: {
      userId: owner.id,
      prompt: 'fixture',
      provider: 'fixture',
      model: 'fixture',
      status: 'pending',
      imageUrl: '',
    },
  });
  try {
    const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: 'white' } })
      .png()
      .toBuffer();
    const uri = 'data:image/png;base64,' + bytes.toString('base64');
    const [a, b, foreign] = await Promise.all([
      stageReference(owner.id, uri),
      stageReference(owner.id, uri),
      stageReference(other.id, uri),
    ]);
    assert.equal(a.id, b.id);
    assert.notEqual(a.id, foreign.id);
    await assert.rejects(
      prisma.$transaction((tx) => attachReferences(tx, image.id, owner.id, [foreign.id])),
      { statusCode: 404 },
    );
    await prisma.$transaction((tx) => attachReferences(tx, image.id, owner.id, [a.id, a.id]));
    assert.deepEqual(await loadTaskReferences(image.id, owner.id, [a.id, a.id]), [uri, uri]);
    await assert.rejects(loadTaskReferences(image.id, other.id, [a.id]), { statusCode: 404 });
    await prisma.workspaceReference.updateMany({
      where: { id: { in: [a.id, foreign.id] } },
      data: { expiresAt: new Date('2000-01-01') },
    });
    await pruneStagedReferences(new Date('2001-01-01'));
    assert(await prisma.workspaceReference.findUnique({ where: { id: a.id } }));
    assert.equal(await prisma.workspaceReference.findUnique({ where: { id: foreign.id } }), null);
    const storage = new LocalImageStorage(process.env.UPLOAD_DIR);
    const stored = await storage.save(image.id, { imageUrl: uri, duration: 1 });
    const refUrl = await storage.saveStudyReference(image.id, uri);
    assert(refUrl);
    await prisma.generatedImage.update({
      where: { id: image.id },
      data: {
        ...stored,
        status: 'completed',
        createdAt: new Date('1999-01-01'),
        storageDir: process.env.UPLOAD_DIR,
      },
    });
    await pruneStagedReferences(new Date('2001-01-01'));
    assert.equal(await prisma.workspaceReference.findUnique({ where: { id: a.id } }), null);
    await executeMediaCleanup({ scope: '24h', trigger: 'manual' }, Date.parse('2001-01-01'));
    for (const url of imageArtifacts({ id: image.id, ...stored }))
      await assert.rejects(fs.stat(path.join(process.env.UPLOAD_DIR, url.substring('/uploads/'.length))), {
        code: 'ENOENT',
      });
    const session = await prisma.agentChatSession.create({ data: { userId: owner.id } });
    await prisma.agentChatMessage.createMany({
      data: Array.from({ length: 75 }, (_, position) => ({
        sessionId: session.id,
        position,
        role: position % 2 ? 'assistant' : 'user',
        status: 'completed',
        content: String(position),
        revision: 1,
      })),
    });
    const tail = await getAgentSession(owner.id, session.id);
    assert.equal(tail.session.messageCount, 75);
    assert.equal(tail.olderCursor, 25);
    assert.equal(tail.messages[0].position, 25);
    const first = await getAgentSession(owner.id, session.id, tail.olderCursor);
    assert.equal(first.messages.length, 25);
    assert.equal(first.olderCursor, null);
    const target = tail.messages.at(-2);
    const seen = new Map([[target.id, target.revision]]);
    assert.deepEqual(await changedAgentMessages(owner.id, session.id, [target.id], seen), []);
    await prisma.agentChatMessage.update({
      where: { id: target.id },
      data: { revision: { increment: 1 }, content: 'updated' },
    });
    const delta = await changedAgentMessages(owner.id, session.id, [target.id], seen);
    assert.equal(delta.at(-1).content, 'updated');
    assert.equal(delta.length, 2);
    assert.equal((await agentSessionVersions(owner.id, session.id)).messages.length, 50);
    await assert.rejects(agentSessionVersions(other.id, session.id), { statusCode: 404 });
    console.log(
      'PASS: private reference deduplication, ownership, live pins, expiry, physical media removal, message paging and revisions',
    );
  } finally {
    await prisma.generatedImage.deleteMany({ where: { id: image.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
  }
}
verify()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
