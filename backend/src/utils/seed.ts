import bcrypt from 'bcryptjs';
import { prisma } from './prisma';
import { logger } from './logger';
import { environment } from '../config/environment';

const DEFAULT_ADMIN_USERNAME = 'admin';
const DEFAULT_ADMIN_PASSWORD = 'admin123456';

async function migrateLegacyDefaultAdmin() {
  const legacyAdmin = await prisma.admin.findUnique({
    where: { username: DEFAULT_ADMIN_USERNAME },
  });
  if (!legacyAdmin || !(await bcrypt.compare(DEFAULT_ADMIN_PASSWORD, legacyAdmin.password))) {
    return null;
  }

  const migrated = await prisma.admin.update({
    where: { id: legacyAdmin.id },
    data: { isBootstrap: true },
  });
  logger.info(`Legacy default admin marked as bootstrap-managed: ${legacyAdmin.username}`);
  return migrated;
}

async function synchronizeBootstrapAdmin(
  admin: { id: string; username: string; password: string },
  username: string,
  password: string,
): Promise<void> {
  const passwordMatches = await bcrypt.compare(password, admin.password);
  if (admin.username === username && passwordMatches) return;

  const conflictingAdmin = await prisma.admin.findUnique({ where: { username } });
  if (conflictingAdmin && conflictingAdmin.id !== admin.id) {
    throw new Error(`Cannot update bootstrap admin: username ${username} is already in use`);
  }

  const data: {
    username: string;
    isBootstrap: boolean;
    password?: string;
    tokenVersion?: { increment: number };
  } = {
    username,
    isBootstrap: true,
  };
  if (!passwordMatches) {
    data.password = await bcrypt.hash(password, 12);
    data.tokenVersion = { increment: 1 };
  }

  await prisma.admin.update({ where: { id: admin.id }, data });
  logger.info(`Bootstrap admin credentials synchronized: ${username}`);
}

export async function seedAdmin(): Promise<void> {
  const username = process.env.ADMIN_USERNAME || DEFAULT_ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
  let bootstrapAdmin = await prisma.admin.findFirst({ where: { isBootstrap: true } });

  if (!bootstrapAdmin) {
    bootstrapAdmin = await migrateLegacyDefaultAdmin();
  }

  if (bootstrapAdmin) {
    await synchronizeBootstrapAdmin(bootstrapAdmin, username, password);
  } else {
    const existing = await prisma.admin.findUnique({ where: { username }, select: { id: true } });
    if (!existing) {
      const hash = await bcrypt.hash(password, 12);
      await prisma.admin.create({
        data: { username, password: hash, isBootstrap: true },
      });
      logger.info(`Bootstrap admin created: ${username}`);
    }
  }

  const defaults = [
    { key: 'site_name', value: 'AI Drawing Platform' },
    { key: 'site_desc', value: 'Explore AI-powered creativity' },
    { key: 'allow_public', value: 'true' },
    { key: 'max_daily_gen', value: '50' },
    { key: 'max_ai_concurrency', value: '4' },
    { key: 'default_provider', value: '' },
    { key: 'default_model', value: '' },
    { key: 'doubao_api_key', value: '' },
    { key: 'doubao_model', value: 'doubao-pro-32k' },
    { key: 'doubao_vision_model', value: '' },
    { key: 'doubao_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'text_model_api_key', value: '' },
    { key: 'text_model_id', value: 'doubao-pro-32k' },
    { key: 'text_model_ids', value: JSON.stringify(['doubao-pro-32k']) },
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
  ];
  await prisma.$transaction(defaults.map(config => prisma.siteConfig.upsert({
    where: { key: config.key },
    update: {},
    create: config,
  })));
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
