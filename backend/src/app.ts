import 'dotenv/config';
import { existsSync } from 'fs';
import path from 'path';
import express, { Request, Response } from 'express';
import cors, { CorsOptions } from 'cors';
import compression from 'compression';
import { backendModules } from './modules';
import { chatAttachmentsRouter } from './routes/chatAttachments';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { environment, getTrustProxySetting } from './config/environment';
import { resolveImageStorageDirectory } from './services/imageStorage';
import { getVideoUploadDirectory, resolveVideoStorageDirectory } from './services/videoStorage';
import { frontendStaticOptions } from './services/frontendStatic';
import { prisma } from './utils/prisma';
import { parseStoredReferences } from './services/imageChatHistory';
import { logger } from './utils/logger';
import { asyncHandler } from './utils/asyncHandler';
import { getHealthStatus, getRuntimeStatus } from './services/runtimeStatus';
import { authMiddleware, requireSessionUnlessLoopback, userAuthMiddleware } from './middleware/auth';
import { isValidVideoAccessToken, isValidVideoSourceAccessToken, isValidVideoSourceFilename } from './services/videoAccess';
import { updatesRouter } from './routes/updates';
import { getBuildInfo } from './services/buildInfo';
import { validUpdaterAuthorization } from './services/updateCredentials';
import { getUpdateReadiness } from './services/updateReadiness';
import { canReadGeneratedImage, timingSafeTokenEqual } from './services/imageAccess';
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
    maxAge: environment.isProduction ? 300_000 : 0,
    immutable: false,
    // Stored originals keep provider/browser bytes as-is; never let a browser sniff them as another type.
    setHeaders: (res: Response) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (environment.isProduction && !res.getHeader('Cache-Control')) {
        res.setHeader('Cache-Control', 'private, max-age=300, must-revalidate');
      }
    },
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
          select: { storageDir: true, isPublic: true, accessToken: true, user: { select: { isActive: true } } },
        });
      if (image) {
        const privateAccess = isPersonalEdition() || !image.isPublic;
        const ownerInactive = 'user' in image && image.user?.isActive === false;
        const accessToken = typeof req.query.access_token === 'string' ? req.query.access_token : '';
        if ((privateAccess && ownerInactive) || !canReadGeneratedImage(image, accessToken)) {
          res.sendStatus(404);
          return;
        }
        const root = await resolveImageStorageDirectory(image.storageDir, [publicUrl]);
        if (privateAccess) res.setHeader('Cache-Control', 'private, no-store');
        express.static(root, { ...staticOptions, ...(privateAccess ? { cacheControl: false, maxAge: 0 } : {}) })(req, res, error => {
          if (error) next(error);
          else res.sendStatus(404);
        });
        return;
      }

      if (publicUrl.startsWith('/uploads/image-chat/')) {
        const chatPathMatch = /^\/uploads\/image-chat\/([A-Za-z0-9_-]{1,64})\/[^/]+$/.exec(publicUrl);
        if (!chatPathMatch) {
          res.sendStatus(404);
          return;
        }
        const sessionId = chatPathMatch[1];
        const turn = await prisma.imageChatTurn.findFirst({
          where: { sessionId, referenceImages: { contains: publicUrl } },
          select: { referenceImages: true, generation: { select: { storageDir: true } } },
        });
        const token = typeof req.query.access_token === 'string' ? req.query.access_token : '';
        const reference = parseStoredReferences(turn?.referenceImages).find(item => item.url === publicUrl);
        if (timingSafeTokenEqual(reference?.accessToken, token)) {
          const root = await resolveImageStorageDirectory(turn?.generation?.storageDir, [publicUrl]);
          res.setHeader('Cache-Control', 'private, no-store');
          express.static(root, { ...staticOptions, cacheControl: false, maxAge: 0 })(req, res, error => {
            if (error) next(error);
            else res.sendStatus(404);
          });
          return;
        }
      }

      if (publicUrl.startsWith('/uploads/suite-presets/')) {
        if (!/^\/uploads\/suite-presets\/[^/]+$/.test(publicUrl)) {
          res.sendStatus(404);
          return;
        }
        const preset = await prisma.productSuitePreset.findFirst({
          where: { isActive: true, referenceImages: { contains: publicUrl } },
          select: { storageDir: true, referenceImages: true },
        });
        let matchedPreset = false;
        if (preset) {
          try {
            const parsed: unknown = JSON.parse(preset.referenceImages || '[]');
            matchedPreset = Array.isArray(parsed) && parsed.some(entry => (
              entry === publicUrl
              || (entry && typeof entry === 'object' && (entry as { url?: unknown }).url === publicUrl)
            ));
          } catch {
            matchedPreset = false;
          }
        }
        if (preset && matchedPreset) {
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
    maxAge: 0,
    cacheControl: false,
    immutable: false,
  };

  return async (req, res, next) => {
    const relativePath = req.path.replace(/^\/+/, '');
    const publicUrl = `/videos/${relativePath}`;
    const sourceMatch = /^sources\/([^/]+)$/.exec(relativePath);
    if (sourceMatch) {
      const filename = sourceMatch[1];
      if (!isValidVideoSourceFilename(filename) || !isValidVideoSourceAccessToken(filename, req.query.access_token)) {
        res.sendStatus(404);
        return;
      }
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      express.static(getVideoUploadDirectory(), staticOptions)(req, res, error => {
        if (error) next(error);
        else res.sendStatus(404);
      });
      return;
    }
    try {
      const video = await prisma.generatedVideo.findFirst({
        where: { videoUrl: publicUrl },
        select: { id: true, userId: true, storageDir: true, user: { select: { isActive: true } } },
      });
      if (!video || video.user?.isActive === false || !isValidVideoAccessToken(video, req.query.access_token)) {
        res.sendStatus(404);
        return;
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const root = await resolveVideoStorageDirectory(video.storageDir, publicUrl);
      express.static(root, staticOptions)(req, res, error => {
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
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.set('trust proxy', getTrustProxySetting());
  app.use(cors(corsOptions()));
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

  // Attach request logging before body parsers and chat attachments so auth/400/413 rejections
  // and multipart uploads receive X-Request-Id and structured http_request_finished logs.
  app.use(requestLogger);

  // Authenticate large JSON bodies before parsing; keep these exceptions ahead
  // of the global 64kb parser and keep multipart attachments outside it.
  backendModules.installBodyPolicies(app, { user: userAuthMiddleware, admin: authMiddleware });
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

  backendModules.mountRoutes(app);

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
