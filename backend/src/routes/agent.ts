import { Router } from 'express';
import { body, param } from 'express-validator';
import { asyncHandler } from '../utils/asyncHandler';
import { handleValidationErrors } from '../middleware/validation';
import { requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { isSupportedVisionImageDataUri } from '../services/visionPrompt';
import { createAgentTask, getAgentTask } from '../services/agentOrchestrator';
import { authMiddleware } from '../middleware/auth';
import { fetch as undiciFetch } from 'undici';
import { prisma } from '../utils/prisma';
import {
  ECOMMERCE_SKILLS_CONFIG_KEY,
  EcommerceSkill,
  getEcommerceSkills,
  loadConfiguredEcommerceSkills,
  normalizeEcommerceSkill,
} from '../services/visionPrompt';

export const agentRouter = Router();

const agentTaskRouter = Router();
agentTaskRouter.use(userAuthMiddleware, requireUserPermission('canUseProductSuite'));

const adminAgentRouter = Router();
adminAgentRouter.use(authMiddleware);

agentRouter.use('/ecommerce', agentTaskRouter);
agentRouter.use('/admin', adminAgentRouter);

agentTaskRouter.post(
  '/',
  body('product').isString().trim().isLength({ min: 1, max: 200 }),
  body('productImage').isString().custom(isSupportedVisionImageDataUri),
  body('productImages').isArray({ min: 1, max: 5 }),
  body('productImages.*').isString().custom(isSupportedVisionImageDataUri),
  body('referenceImages').isArray({ min: 0, max: 4 }),
  body('referenceImages.*').isString().custom(isSupportedVisionImageDataUri),
  body('platform').isIn(['taobao', 'jd', 'douyin', 'xiaohongshu', 'pinduoduo', 'amazon', 'shopify', 'ebay', 'etsy', 'tiktok', 'shopee']),
  body('requirement').optional().isString().trim().isLength({ max: 1000 }),
  body('skillId').isString().matches(/^[a-z0-9][a-z0-9_-]{2,63}$/),
  body('provider').isString().trim().isLength({ min: 1, max: 128 }),
  body('model').isString().trim().isLength({ min: 1, max: 128 }),
  body('count').isInt({ min: 2, max: 14 }).toInt(),
  body('mainCount').isInt({ min: 1, max: 5 }).toInt(),
  body('detailCount').isInt({ min: 1, max: 9 }).toInt(),
  body().custom(value => {
    if (Number(value?.mainCount) + Number(value?.detailCount) !== Number(value?.count)) {
      throw new Error('mainCount + detailCount must equal count');
    }
    return true;
  }),
  body('width').isIn([1024, 1792]).toInt(),
  body('height').isIn([1024, 1792]).toInt(),
  body('strength').optional().isFloat({ min: 0.01, max: 1 }).toFloat(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const task = await createAgentTask({
      userId: req.userId!,
      product: req.body.product,
      productImage: req.body.productImage,
      productImages: req.body.productImages,
      referenceImages: req.body.referenceImages,
      platform: req.body.platform,
      requirement: req.body.requirement,
      skillId: req.body.skillId,
      provider: req.body.provider,
      model: req.body.model,
      count: req.body.count,
      mainCount: req.body.mainCount,
      detailCount: req.body.detailCount,
      width: req.body.width,
      height: req.body.height,
      strength: req.body.strength,
    });
    res.status(202).json(task);
  }),
);

agentTaskRouter.get(
  '/:id',
  param('id').isUUID(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const task = getAgentTask(req.params.id, req.userId!);
    if (!task) {
      res.status(404).json({ error: 'Agent task not found or server was restarted' });
      return;
    }
    res.json(task);
  }),
);

async function saveEcommerceSkills(skills: EcommerceSkill[]): Promise<EcommerceSkill[]> {
  await prisma.siteConfig.upsert({
    where: { key: ECOMMERCE_SKILLS_CONFIG_KEY },
    update: { value: JSON.stringify(skills) },
    create: { key: ECOMMERCE_SKILLS_CONFIG_KEY, value: JSON.stringify(skills) },
  });
  return loadConfiguredEcommerceSkills();
}

function normalizedSkillList(value: unknown): EcommerceSkill[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) {
    throw new Error('Skill 列表必须包含 1 到 50 个项目');
  }
  const skills = value.map(normalizeEcommerceSkill);
  if (skills.some(skill => !skill)) throw new Error('Skill 文件包含无效字段');
  const normalized = skills as EcommerceSkill[];
  if (new Set(normalized.map(skill => skill.id)).size !== normalized.length) {
    throw new Error('Skill ID 不能重复');
  }
  return normalized;
}

function skillDownloadName(id?: string): string {
  return `${id || 'ecommerce-skills'}.json`;
}

adminAgentRouter.get('/skills', asyncHandler(async (_req, res) => {
  res.json({ skills: await loadConfiguredEcommerceSkills(), defaults: getEcommerceSkills() });
}));

adminAgentRouter.get('/skills/download', asyncHandler(async (_req, res) => {
  const skills = await loadConfiguredEcommerceSkills();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${skillDownloadName()}"`);
  res.send(`${JSON.stringify({ skills }, null, 2)}\n`);
}));

adminAgentRouter.get(
  '/skills/:id/download',
  param('id').matches(/^[a-z0-9][a-z0-9_-]{2,63}$/),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const skill = (await loadConfiguredEcommerceSkills()).find(item => item.id === req.params.id);
    if (!skill) {
      res.status(404).json({ error: 'Skill 不存在' });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${skillDownloadName(skill.id)}"`);
    res.send(`${JSON.stringify(skill, null, 2)}\n`);
  }),
);

adminAgentRouter.put('/skills',
  body('skills').isArray({ min: 1, max: 50 }),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const skills = normalizedSkillList(req.body.skills);
    res.json({ success: true, skills: await saveEcommerceSkills(skills) });
  }),
);

adminAgentRouter.put(
  '/skills/:id',
  param('id').matches(/^[a-z0-9][a-z0-9_-]{2,63}$/),
  body('skill').isObject(),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const skill = normalizeEcommerceSkill(req.body.skill);
    if (!skill) throw new Error('Skill JSON 格式无效');
    if (skill.id !== req.params.id) throw new Error('编辑时不能修改 Skill ID');
    const skills = await loadConfiguredEcommerceSkills();
    const index = skills.findIndex(item => item.id === req.params.id);
    if (index < 0) {
      res.status(404).json({ error: 'Skill 不存在' });
      return;
    }
    skills[index] = skill;
    res.json({ success: true, skills: await saveEcommerceSkills(skills) });
  }),
);

adminAgentRouter.delete('/skills/:id', asyncHandler(async (req, res) => {
  const skills = (await loadConfiguredEcommerceSkills()).filter(skill => skill.id !== req.params.id);
  if (skills.length === 0) throw new Error('至少保留一个 Skill');
  await prisma.siteConfig.upsert({
    where: { key: ECOMMERCE_SKILLS_CONFIG_KEY },
    update: { value: JSON.stringify(skills) },
    create: { key: ECOMMERCE_SKILLS_CONFIG_KEY, value: JSON.stringify(skills) },
  });
  res.json({ success: true, skills });
}));

adminAgentRouter.post('/skills/import-url', body('url').isURL({ protocols: ['http', 'https'], require_protocol: true }), handleValidationErrors, asyncHandler(async (req, res) => {
  const response = await undiciFetch(req.body.url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`Skill URL returned HTTP ${response.status}`);
  const imported: unknown = await response.json();
  const importedRecord = imported && typeof imported === 'object' && !Array.isArray(imported)
    ? imported as Record<string, unknown>
    : null;
  const incoming = Array.isArray(imported) ? imported : Array.isArray(importedRecord?.skills) ? importedRecord.skills : [];
  const current = await loadConfiguredEcommerceSkills();
  const merged = [...current, ...incoming];
  await prisma.siteConfig.upsert({ where: { key: ECOMMERCE_SKILLS_CONFIG_KEY }, update: { value: JSON.stringify(merged) }, create: { key: ECOMMERCE_SKILLS_CONFIG_KEY, value: JSON.stringify(merged) } });
  res.json({ success: true, skills: await loadConfiguredEcommerceSkills() });
}));

