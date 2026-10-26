import bcrypt from 'bcryptjs';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { logger } from './logger';
import { environment } from '../config/environment';
import { synchronizeAdminUser } from '../services/accountCredentials';
import { OVERSEAS_PLATFORMS } from '../services/platformCatalog';

const DEFAULT_ADMIN_USERNAME = 'admin';
const DEFAULT_ADMIN_PASSWORD = 'admin123456';

async function migrateLegacyDefaultAdmin(tx: Prisma.TransactionClient) {
  const legacyAdmin = await tx.admin.findUnique({
    where: { username: DEFAULT_ADMIN_USERNAME },
  });
  if (!legacyAdmin || !(await bcrypt.compare(DEFAULT_ADMIN_PASSWORD, legacyAdmin.password))) {
    return null;
  }

  const migrated = await tx.admin.update({
    where: { id: legacyAdmin.id },
    data: { isBootstrap: true },
  });
  logger.info(`Legacy default admin marked as bootstrap-managed: ${legacyAdmin.username}`);
  return migrated;
}

async function synchronizeBootstrapAdmin(
  tx: Prisma.TransactionClient,
  admin: { id: string; username: string; password: string; tokenVersion: number },
  username: string,
  password: string,
): Promise<void> {
  const passwordMatches = await bcrypt.compare(password, admin.password);
  const credentialsChanged = admin.username !== username || !passwordMatches;

  const conflictingAdmin = await tx.admin.findUnique({ where: { username } });
  if (conflictingAdmin && conflictingAdmin.id !== admin.id) {
    throw new Error(`Cannot update bootstrap admin: username ${username} is already in use`);
  }

  const hash = passwordMatches ? admin.password : await bcrypt.hash(password, 12);
  // Repair installations previously seeded with Admin-only rotation, even when env is unchanged.
  await synchronizeAdminUser(tx, { username, password: hash }, admin.username, credentialsChanged);
  if (credentialsChanged) {
    await tx.admin.update({
      where: { id: admin.id, tokenVersion: admin.tokenVersion },
      data: { username, password: hash, isBootstrap: true, tokenVersion: { increment: 1 } },
    });
    logger.info(`Bootstrap admin credentials synchronized: ${username}`);
  }
}

export async function seedAdmin(): Promise<void> {
  const username = process.env.ADMIN_USERNAME || DEFAULT_ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
  await prisma.$transaction(async tx => {
    let bootstrapAdmin = await tx.admin.findFirst({ where: { isBootstrap: true } });
    if (!bootstrapAdmin) bootstrapAdmin = await migrateLegacyDefaultAdmin(tx);

    if (bootstrapAdmin) {
      await synchronizeBootstrapAdmin(tx, bootstrapAdmin, username, password);
    } else {
      const existing = await tx.admin.findUnique({ where: { username }, select: { id: true } });
      if (!existing) {
        if (await tx.user.findUnique({ where: { username }, select: { id: true } })) {
          throw new Error('Cannot create bootstrap admin: username is already in use by a User');
        }
        const hash = await bcrypt.hash(password, 12);
        const admin = await tx.admin.create({ data: { username, password: hash, isBootstrap: true } });
        await synchronizeAdminUser(tx, admin);
        logger.info(`Bootstrap admin created: ${username}`);
      }
    }
  }, { isolationLevel: 'Serializable' });

  const defaults = [
    { key: 'site_name', value: '图绘' },
    { key: 'site_desc', value: '从 SKU 到合规成品图的电商产品图创作工作台' },
    { key: 'allow_public', value: 'true' },
    { key: 'max_daily_gen', value: '50' },
    { key: 'max_ai_concurrency', value: '4' },
    { key: 'default_provider', value: '' },
    { key: 'default_model', value: '' },
    { key: 'doubao_api_key', value: '' },
    { key: 'doubao_model', value: 'doubao-seed-1-6-251015' },
    { key: 'doubao_vision_model', value: '' },
    { key: 'doubao_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'text_model_api_key', value: '' },
    { key: 'text_model_id', value: 'doubao-seed-1-6-251015' },
    { key: 'text_model_ids', value: JSON.stringify(['doubao-seed-1-6-251015']) },
    { key: 'text_model_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'language_model_api_protocol', value: 'openai-messages' },
    { key: 'language_model_api_protocols', value: '{}' },
    { key: 'language_model_default_binding', value: '' },
    { key: 'multimodal_model_api_key', value: '' },
    { key: 'multimodal_model_id', value: '' },
    { key: 'multimodal_model_ids', value: '[]' },
    { key: 'multimodal_model_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'upload_dir', value: '' },
    { key: 'video_upload_dir', value: '' },
    { key: 'announcement_enabled', value: 'false' },
    { key: 'announcement_title', value: '' },
    { key: 'announcement_content', value: '' },
    { key: 'announcement_revision', value: '' },
    { key: 'web_search_provider', value: 'tavily' },
    { key: 'web_search_api_key', value: '' },
  ];
  await prisma.$transaction(defaults.map(config => prisma.siteConfig.upsert({
    where: { key: config.key },
    update: {},
    create: config,
  })));
  await repairBrandPlaceholders();

  const defaultPlatforms = [
    { name: '淘宝', description: '国内电商主图与详情图', sortOrder: 10 },
    { name: '京东', description: '京东商城主图规范', sortOrder: 20 },
    { name: '小红书', description: '种草笔记风格', sortOrder: 30 },
    { name: '抖音', description: '短视频带货主图', sortOrder: 40 },
  ];
  await prisma.$transaction(defaultPlatforms.map(platform => prisma.commercePlatform.upsert({
    where: { name: platform.name },
    update: {},
    create: platform,
  })));
  await ensureOverseasPlatforms();
}

const LEGACY_SITE_NAMES = new Set(['', 'AI Drawing Platform', 'ChatGPT2API', 'AI 绘图', 'AI 绘图平台']);
const LEGACY_SITE_DESCS = new Set(['', 'Explore AI-powered creativity', '智能视觉创作平台']);

async function repairBrandPlaceholders(): Promise<void> {
  const rows = await prisma.siteConfig.findMany({
    where: { key: { in: ['site_name', 'site_desc'] } },
    select: { key: true, value: true },
  });
  const current = new Map(rows.map(row => [row.key, row.value]));
  const updates: Array<{ key: string; value: string }> = [];
  if (LEGACY_SITE_NAMES.has(current.get('site_name') || '')) updates.push({ key: 'site_name', value: '图绘' });
  if (LEGACY_SITE_DESCS.has(current.get('site_desc') || '')) updates.push({ key: 'site_desc', value: '从 SKU 到合规成品图的电商产品图创作工作台' });
  if (updates.length === 0) return;
  await prisma.$transaction(updates.map(item => prisma.siteConfig.update({
    where: { key: item.key },
    data: { value: item.value },
  })));
}

async function ensureOverseasPlatforms(): Promise<void> {
  for (const platform of OVERSEAS_PLATFORMS) {
    const rules = JSON.stringify(platform.rules);
    const existing = await prisma.commercePlatform.findUnique({ where: { name: platform.name }, select: { id: true, rules: true } });
    if (!existing) {
      await prisma.commercePlatform.create({
        data: { name: platform.name, description: platform.description, rules, sortOrder: platform.sortOrder, isActive: true },
      });
      continue;
    }
    if (!existing.rules || existing.rules === '{}' || existing.rules === '') {
      await prisma.commercePlatform.update({ where: { id: existing.id }, data: { rules, description: platform.description } });
    }
  }
}

export async function assertProductionAdminSecurity(): Promise<void> {
  if (!environment.isProduction) return;

  const admins = await prisma.admin.findMany({ select: { username: true, password: true } });
  for (const admin of admins) {
    if (await bcrypt.compare(DEFAULT_ADMIN_PASSWORD, admin.password)) {
      throw new Error(`Admin ${admin.username} still uses the default password`);
    }
  }
}
