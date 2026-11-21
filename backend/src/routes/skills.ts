import { Router, Response } from 'express';
import { body, param, query } from 'express-validator';
import { asyncHandler } from '../utils/asyncHandler';
import { handleValidationErrors } from '../middleware/validation';
import { authMiddleware, AuthRequest, requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { HttpError } from '../utils/httpError';
import { getGlobalOutboundProxyUrl, outboundFetch } from '../services/aiProviders/proxyFetch';
import { fetchSafeRemoteBytes } from '../utils/safeRemoteUrl';
import { previewGitHubSkill } from '../services/skillImport';
import {
  BUILTIN_AGENT_SKILLS,
  createAgentSkill,
  deleteAgentSkill,
  exportableSkill,
  getAgentSkill,
  importAgentSkills,
  isBuiltinSkillId,
  listAgentSkills,
  normalizeAgentSkillInput,
  parseSkillFile,
  reorderAgentSkills,
  resetBuiltinSkill,
  setAgentSkillEnabled,
  SKILL_ID_PATTERN,
  SKILL_WORKSPACES,
  skillSummary,
  updateAgentSkill,
  type SkillWorkspace,
} from '../services/agentSkills';

export const skillsRouter = Router();
export const adminSkillsRouter = Router();
skillsRouter.use(userAuthMiddleware, requireUserPermission('canUseWorkspace'));
adminSkillsRouter.use(authMiddleware);

const skillIdParam = param('id').isString().matches(SKILL_ID_PATTERN).withMessage('invalid skill id');

async function adminSkillsView() {
  const skills = await listAgentSkills();
  return {
    skills: skills.map(skill => ({ ...skill, workspaces: skill.workspaces.filter(workspace => workspace !== 'agent' && workspace !== 'canvas') })),
    builtinIds: BUILTIN_AGENT_SKILLS.map(skill => skill.id),
    workspaces: SKILL_WORKSPACES.filter(workspace => workspace !== 'agent' && workspace !== 'canvas'),
  };
}

function sendJsonDownload(res: Response, filename: string, value: unknown): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(`${JSON.stringify(value, null, 2)}\n`);
}

adminSkillsRouter.get('/', asyncHandler<AuthRequest>(async (_req, res) => {
  res.json(await adminSkillsView());
}));

adminSkillsRouter.get('/download', asyncHandler<AuthRequest>(async (_req, res) => {
  const skills = await listAgentSkills();
  sendJsonDownload(res, 'agent-skills.json', { version: 2, skills: skills.map(exportableSkill) });
}));

adminSkillsRouter.get('/:id/download', skillIdParam, handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  const skill = await getAgentSkill(req.params.id);
  if (!skill) throw new HttpError(404, 'Skill 不存在');
  sendJsonDownload(res, `${skill.id}.json`, exportableSkill(skill));
}));

adminSkillsRouter.post('/', body().isObject(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  const skill = normalizeAgentSkillInput(req.body, { source: 'custom' });
  await createAgentSkill(skill.source === 'builtin' ? { ...skill, source: 'custom' } : skill);
  res.status(201).json(await adminSkillsView());
}));

adminSkillsRouter.put(
  '/order',
  body('ids').isArray({ min: 1, max: 500 }),
  body('ids.*').isString().matches(SKILL_ID_PATTERN),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res) => {
    await reorderAgentSkills(req.body.ids as string[]);
    res.json(await adminSkillsView());
  }),
);

adminSkillsRouter.put('/:id', skillIdParam, body().isObject(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  const existing = await getAgentSkill(req.params.id);
  if (!existing) throw new HttpError(404, 'Skill 不存在');
  const skill = normalizeAgentSkillInput({ ...req.body, id: req.params.id }, existing);
  await updateAgentSkill(req.params.id, skill);
  res.json(await adminSkillsView());
}));

adminSkillsRouter.patch(
  '/:id',
  skillIdParam,
  body('enabled').isBoolean().toBoolean(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res) => {
    await setAgentSkillEnabled(req.params.id, req.body.enabled === true);
    res.json(await adminSkillsView());
  }),
);

adminSkillsRouter.delete('/:id', skillIdParam, handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  if (isBuiltinSkillId(req.params.id)) throw new HttpError(400, '内置 Skill 不能删除，可以停用或修改');
  await deleteAgentSkill(req.params.id);
  res.json(await adminSkillsView());
}));

adminSkillsRouter.post('/:id/reset', skillIdParam, handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  await resetBuiltinSkill(req.params.id);
  res.json(await adminSkillsView());
}));

function importedSkills(value: unknown, source: 'json') {
  const items = parseSkillFile(value);
  if (!items.length || items.length > 200) throw new HttpError(400, 'Skill 文件需要包含 1 到 200 个 Skill');
  const skills = items.map((item, index) => {
    try {
      return normalizeAgentSkillInput(item, { source });
    } catch (error) {
      throw new HttpError(400, `第 ${index + 1} 个 Skill 无效：${error instanceof Error ? error.message : String(error)}`);
    }
  });
  if (new Set(skills.map(skill => skill.id)).size !== skills.length) throw new HttpError(400, 'Skill ID 不能重复');
  return skills;
}

adminSkillsRouter.post('/import', body().isObject(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  const skills = importedSkills(req.body.skills ?? req.body, 'json');
  const imported = await importAgentSkills(skills);
  res.json({ imported, ...(await adminSkillsView()) });
}));

adminSkillsRouter.post(
  '/import-url',
  body('url').isURL({ protocols: ['https', 'http'], require_protocol: true }),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res) => {
    let response: globalThis.Response;
    let bytes: Buffer;
    try {
      ({ response, bytes } = await fetchSafeRemoteBytes(req.body.url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
        maxRedirects: 3,
        maxBytes: 4_000_000,
        tooLargeMessage: 'Skill 文件过大',
        unsafeUrlMessage: '不允许从内网或受限地址导入 Skill',
        skipDnsLookup: Boolean(getGlobalOutboundProxyUrl()),
        fetcher: (url, init) => outboundFetch(url, init),
      }));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, 'Skill 地址无法访问');
    }
    if (!response.ok) throw new HttpError(502, `Skill 地址返回 HTTP ${response.status}`);
    const text = bytes.toString('utf8');
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new HttpError(400, 'Skill 地址返回的不是 JSON'); }
    // Remote JSON is untrusted input: normalized before it can reach persisted configuration.
    const imported = await importAgentSkills(importedSkills(parsed, 'json'));
    res.json({ imported, ...(await adminSkillsView()) });
  }),
);

adminSkillsRouter.post(
  '/github/preview',
  body('url').isString().trim().isLength({ min: 10, max: 1000 }),
  body('path').optional().isString().trim().isLength({ min: 1, max: 500 }),
  body('refine').optional().isBoolean().toBoolean(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res) => {
    res.json(await previewGitHubSkill({ url: req.body.url, path: req.body.path, refine: req.body.refine === true }));
  }),
);


skillsRouter.get(
  '/',
  query('workspace').optional().isIn(SKILL_WORKSPACES.filter(workspace => workspace !== 'agent' && workspace !== 'canvas')),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const workspace = (typeof req.query.workspace === 'string' ? req.query.workspace : 'workspace') as SkillWorkspace;
    const skills = await listAgentSkills({ workspace, enabledOnly: true });
    res.json({ skills: skills.map(skillSummary) });
  }),
);

