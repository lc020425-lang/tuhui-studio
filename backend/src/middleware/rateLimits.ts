import rateLimit from 'express-rate-limit';
import { environment } from '../config/environment';
import { getSiteConfigValue } from '../utils/siteConfig';

const commonOptions = {
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
};

// 登录限流：从站点配置读取，后台可改，默认 15 分钟 5 次
export const loginRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 15 * 60 * 1000,
  max: async () => {
    const val = await getSiteConfigValue('login_rate_limit');
    return val ? Number.parseInt(val, 10) : environment.loginRateLimit;
  },
  skipSuccessfulRequests: true,
  message: { error: 'Too many login attempts; try again later' },
});

export const userLoginRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  message: { error: 'Too many sign-in attempts; try again later' },
});

// 生成限流：从站点配置读取，默认 1 小时 20 次（匹配并发 8 + 留余量）
export const generateRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 60 * 60 * 1000,
  max: async () => {
    const val = await getSiteConfigValue('generate_rate_limit');
    return val ? Number.parseInt(val, 10) : environment.generateRateLimit;
  },
  message: { error: 'Generation rate limit exceeded; try again later' },
});

export const videoImageUploadRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 60 * 60 * 1000,
  limit: 60,
  message: { error: 'Image upload rate limit exceeded; try again later' },
});
