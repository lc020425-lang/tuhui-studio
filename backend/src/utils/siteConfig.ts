import { prisma } from './prisma';

/**
 * 从数据库读取单个站点配置值，返回 null 如果不存在。
 * 用于需要实时读取配置的场景（如限流、开关等）。
 */
export async function getSiteConfigValue(key: string): Promise<string | null> {
  const record = await prisma.siteConfig.findUnique({ where: { key } });
  return record?.value ?? null;
}
