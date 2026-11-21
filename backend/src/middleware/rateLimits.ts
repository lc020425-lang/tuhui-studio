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

export const userRegisterRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: { error: '注册请求过于频繁，请稍后再试' },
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

/**
 * 作图 Agent 对话限流（IP 维度，60 次/小时，站点配置 agent_chat_rate_limit 可覆盖）。
 *
 * 刻意不复用 `generateRateLimit`：那一份是「出图次数」的预算，一轮对话可能完全不出图，
 * 混用会让纯聊天的用户几轮就被挡住。真正的出图预算仍由 `reserveGenerationSlot` 控制。
 * 不自定义 keyGenerator：express-rate-limit@7 对自定义键会做 IPv6 校验并报错。
 */
export const agentChatRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 60 * 60 * 1000,
  max: async () => {
    const val = await getSiteConfigValue('agent_chat_rate_limit');
    const parsed = val ? Number.parseInt(val, 10) : Number.NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 60;
  },
  message: { error: '对话太频繁了，请稍后再试' },
});

export const feedbackRateLimit = rateLimit({
  ...commonOptions,
  windowMs: 60 * 60 * 1000,
  limit: 8,
  message: { error: '反馈太频繁，请稍后再试' },
});
