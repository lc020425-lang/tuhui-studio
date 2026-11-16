import 'dotenv/config';
import { existsSync } from 'fs';
import path from 'path';
import express, { Request, Response } from 'express';
import cors, { CorsOptions } from 'cors';
import compression from 'compression';
import { authRouter } from './routes/auth';
import { generateRouter } from './routes/generate';
import { galleryRouter } from './routes/gallery';
import { adminRouter } from './routes/admin';
import { configRouter } from './routes/config';
import { promptRouter } from './routes/prompt';
import { promptLibraryRouter } from './routes/promptLibrary';
import { networkRouter } from './routes/network';
import { userAuthRouter } from './routes/userAuth';
import { videoRouter } from './routes/video';
import { taskRouter } from './modules/tasks/task.controller';
import { createCommercePlatformsRouter } from './routes/commercePlatforms';
import { createPlatformRepository } from './services/platformRepository';
import { suitePackRouter } from './routes/suitePacks';
import { feedbackRouter } from './routes/feedback';
import { agentRouter } from './routes/agent';
import { companionRouter } from './routes/companion';
import { chatAttachmentsRouter } from './routes/chatAttachments';
import { skillsRouter, adminSkillsRouter } from './routes/skills';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { diagnosticsRouter, adminDiagnosticsRouter } from './routes/diagnostics';
import { connectionObserver } from './services/connectionDiagnostics';
import { environment, getTrustProxySetting } from './config/environment';
import { resolveImageStorageDirectory } from './services/imageStorage';
import { resolveVideoStorageDirectory } from './services/videoStorage';
import { frontendStaticOptions } from './services/frontendStatic';
import { prisma } from './utils/prisma';
import { parseStoredReferences } from './services/imageChatHistory';
import { logger } from './utils/logger';
import { asyncHandler } from './utils/asyncHandler';
import { getHealthStatus, getRuntimeStatus } from './services/runtimeStatus';
import { authMiddleware, requireSessionUnlessLoopback, userAuthMiddleware } from './middleware/auth';
import { isValidVideoAccessToken } from './services/videoAccess';
import { isVideoArchiveOnReviewHold } from './services/videoArchivePolicy';
import { updatesRouter } from './routes/updates';
import { getBuildInfo } from './services/buildInfo';
import { validUpdaterAuthorization } from './services/updateCredentials';
import { getUpdateReadiness } from './services/updateReadiness';
import { verifyMediaToken } from './services/mediaSignature';
import { canReadGeneratedImage } from './services/imageAccess';
import { findStudyReferenceImage } from './services/studyReferenceAccess';
import { isPersonalEdition } from './config/applicationEdition';

function corsOptions(): CorsOptions {
  const allowedOrigins = new Set([
    ...environment.corsOrigins,
    ...(!environment.isProduction ? ['http://localhost:5173', 'http://localhost:3000'] : []),
  ]);

  return {
    credentials: true,
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
  };
}

function createUploadStaticMiddleware(): express.RequestHandler {
  const staticOptions = {
    maxAge: environment.isProduction ? '1d' : 0,
    immutable: false,
    // Stored originals keep provider/browser bytes as-is; never let a browser sniff them as another type.
    setHeaders: (res: Response) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  };

  return async (req, res, next) => {
    const relativePath = req.path.replace(/^\/+/, '');
    const publicUrl = `/uploads/${relativePath}`;
    try {
      const studyReference = publicUrl.startsWith('/uploads/study-references/');
      const image = studyReference
        ? await findStudyReferenceImage(`/uploads${req.path}`, prisma.generatedImage)
        : await prisma.generatedImage.findFirst({
          where: {
            lifecycle: { not: 'discarded' },
            OR: [
              { imageUrl: publicUrl },
              { thumbnailUrl: publicUrl },
            ],
          },
          select: { storageDir: true, isPublic: true, accessToken: true },
        });
      if (image) {
        const accessToken = typeof req.query.access_token === 'string' ? req.query.access_token : '';
        if (!canReadGeneratedImage(image, accessToken)) {
          res.sendStatus(404);
          return;
        }
        const root = await resolveImageStorageDirectory(image.storageDir, [publicUrl]);
        const privateAccess = isPersonalEdition() || !image.isPublic;
        if (privateAccess) res.setHeader('Cache-Control', 'private, no-store');
        express.static(root, { ...staticOptions, ...(privateAccess ? { cacheControl: false, maxAge: 0 } : {}) })(req, res, error => {
          if (error) next(error);
          else res.sendStatus(404);
        });
        return;
      }

      if (publicUrl.startsWith('/uploads/image-chat/')) {
        const turn = await prisma.imageChatTurn.findFirst({
          where: { referenceImages: { contains: publicUrl } },
          select: { referenceImages: true, generation: { select: { storageDir: true } } },
        });
        const token = typeof req.query.access_token === 'string' ? req.query.access_token : '';
        const reference = parseStoredReferences(turn?.referenceImages).find(image => image.url === publicUrl);
        if (reference?.accessToken && verifyMediaToken(`reference:${reference.accessToken}`, token, reference.accessToken)) {
          const root = await resolveImageStorageDirectory(turn?.generation?.storageDir, [publicUrl]);
          res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
          express.static(root, { ...staticOptions, maxAge: 0 })(req, res, error => {
            if (error) next(error);
            else res.sendStatus(404);
          });
          return;
        }
      }

      if (publicUrl.startsWith('/uploads/suite-presets/')) {
        const preset = await prisma.productSuitePreset.findFirst({
          where: { referenceImages: { contains: publicUrl } },
          select: { storageDir: true },
        });
        if (preset) {
          const root = await resolveImageStorageDirectory(preset.storageDir, [publicUrl]);
          express.static(root, staticOptions)(req, res, error => {
            if (error) next(error);
            else res.sendStatus(404);
          });
          return;
        }
      }
      res.sendStatus(404);
    } catch (error) {
      logger.warn(`Unable to resolve image storage directory for ${publicUrl}: ${String(error)}`);
      next(error);
    }
  };
}

function createVideoStaticMiddleware(): express.RequestHandler {
  const staticOptions = {
    maxAge: environment.isProduction ? '1d' : 0,
    immutable: false,
  };

  return async (req, res, next) => {
    const relativePath = req.path.replace(/^\/+/, '');
    const publicUrl = `/videos/${relativePath}`;
    try {
      const video = await prisma.generatedVideo.findFirst({
        where: { videoUrl: publicUrl, status: 'completed', archiveReviewRequired: false },
        select: { id: true, userId: true, storageDir: true },
      });
      if (!video || isVideoArchiveOnReviewHold(video.id) || !isValidVideoAccessToken(video, req.query.access_token)) {
        res.sendStatus(404);
        return;
      }
      const root = await resolveVideoStorageDirectory(video.storageDir, publicUrl);
      res.setHeader('Cache-Control', 'private, no-store');
      express.static(root, { ...staticOptions, cacheControl: false, maxAge: 0 })(req, res, error => {
        if (error) next(error);
        else res.sendStatus(404);
      });
    } catch (error) {
      next(error);
    }
  };
}

import { maintenanceGate, maintenanceStatus } from './services/maintenance';

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', getTrustProxySetting());
  app.use(cors(corsOptions()));
  // Retain deployed connection diagnostics before auth/parser/maintenance.
  app.use(requestLogger);
  app.use(connectionObserver);
  app.use('/api/diagnostics', diagnosticsRouter);
  app.use('/api/admin/connection-diagnostics', adminDiagnosticsRouter);
  if (process.env.FRONTEND_DIST_DIR) {
    app.use('/diagnostics', express.static(path.join(process.env.FRONTEND_DIST_DIR, 'diagnostics'), { index: 'index.html', maxAge: 0, setHeaders: res => res.setHeader('Cache-Control', 'no-store') }));
  }

  // Recovery controls stay authenticated and usable while the shared maintenance hold is active.
  app.use('/api/admin/updates', express.json({ limit: '8kb', strict: true }), updatesRouter);
  app.get('/api/internal/update/status', asyncHandler(async (req, res) => {
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
    if (!loopback || req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined
      || !validUpdaterAuthorization(req.headers.authorization)) {
      res.status(403).json({ error: 'Update service authentication required' }); return;
    }
    res.setHeader('Cache-Control', 'no-store');
    try { res.json(await getUpdateReadiness()); }
    catch { res.status(503).json({ error: 'Cannot establish safe update readiness' }); }
  }));
  app.use(maintenanceGate);
  app.get('/api/maintenance-status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(maintenanceStatus());
  });

  // 生产环境启用响应压缩（gzip/deflate），显著降低带宽与 TTFB
  if (environment.isProduction) {
    app.use(compression({
      level: 6,
      threshold: 1024,
      filter: (req, res) => {
        // 图片/视频二进制和已压缩内容不重复压缩
        if (req.path.startsWith('/uploads') || req.path.startsWith('/videos')) return false;
        const type = res.getHeader('Content-Type') as string | undefined;
        if (type && /(image|video|audio|font|zip|gzip|br|7z)/i.test(type)) return false;
        return true;
      },
    }));
  }

  // /api/generate 的图生图请求含 base64 图片，需要更大的 body 限制。
  // 必须在全局 64kb 限制之前挂载：body-parser 解析成功后设置 req._body=true，
  // 后续 parser 看到此标记会直接 next()，不会重复解析或降级拒绝。
  app.use('/api/generate', userAuthMiddleware, express.json({ limit: '24mb', strict: true }));
  // Local video source images are forwarded to the configured public image host.
  app.use('/api/videos/images', userAuthMiddleware, express.json({ limit: '8mb', strict: true }));
  // The visual prompt helper receives a product image and a reference image.
  // Keep its larger body limit route-specific so other API routes remain small.
  app.use('/api/prompt/img2img', userAuthMiddleware, express.json({ limit: '16mb', strict: true }));
  app.use('/api/prompt/product-suite', userAuthMiddleware, express.json({ limit: '40mb', strict: true }));
  // 作图 Agent 只传文本（消息体 ≤8000 字符），但 SSE 请求会带长 system 提示，留 1mb 余量。
  // Four 5MB images become roughly 27MB once encoded as data URIs.
  app.use('/api/admin/product-suite-presets', authMiddleware, express.json({ limit: '32mb', strict: true }));
  app.use('/api/admin/skills', authMiddleware, express.json({ limit: '4mb', strict: true }));
  app.use('/api/chat-attachments', chatAttachmentsRouter);
  app.use(express.json({ limit: '64kb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 100 }));

  app.use('/uploads', createUploadStaticMiddleware());
  app.use('/videos', createVideoStaticMiddleware());

  app.get('/api/health', requireSessionUnlessLoopback, async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const health = await getHealthStatus();
    const build = getBuildInfo();
    res.status(health.degraded ? 503 : 200).json({
      ...health,
      service: 'ai-drawing-platform-backend', status: health.degraded ? 'unavailable' : 'ok',
      timestamp: new Date().toISOString(), version: build.version,
      revision: build.revision, builtAt: build.builtAt, buildType: build.buildType,
    });
  });

  app.get('/api/runtime-status', requireSessionUnlessLoopback, asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getRuntimeStatus());
  }));

  app.use('/api/auth', authRouter);
  app.use('/api/user-auth', userAuthRouter);
  app.use('/api/generate', generateRouter);
  app.use('/api/videos', videoRouter);
  app.use('/api/tasks', taskRouter);
  app.use('/api/gallery', galleryRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/config', configRouter);
  app.use('/api/network', networkRouter);
  app.use('/api/prompt', promptRouter);
  app.use('/api/prompt-library', promptLibraryRouter);
  app.use('/api/platforms', createCommercePlatformsRouter(createPlatformRepository(prisma)));
  app.use('/api/suite-packs', suitePackRouter);
  app.use('/api/feedback', feedbackRouter);
  app.use('/api/agent', agentRouter);
  app.use('/api/companion', companionRouter);
  app.use('/api/skills', skillsRouter);
  app.use('/api/admin/skills', adminSkillsRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // The Windows desktop package serves the compiled React application from the
  // same local origin as the API. Development keeps using Vite's proxy.
  const frontendDirectory = process.env.FRONTEND_DIST_DIR?.trim();
  if (frontendDirectory) {
    const resolvedFrontendDirectory = path.resolve(frontendDirectory);
    const indexFile = path.join(resolvedFrontendDirectory, 'index.html');
    if (existsSync(indexFile)) {
      app.use(express.static(resolvedFrontendDirectory, frontendStaticOptions(resolvedFrontendDirectory, environment.isProduction)));
      app.get('*', (_req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(indexFile);
      });
    } else {
      logger.warn(`FRONTEND_DIST_DIR does not contain index.html: ${resolvedFrontendDirectory}`);
    }
  }

  app.use(errorHandler);
  return app;
}

const app = createApp();
export default app;
