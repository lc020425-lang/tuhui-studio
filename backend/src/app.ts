import { createCreationRouter } from './routes/creation';
import { createSkillsRouter } from './routes/skills';
import { createIdentityRouter } from './routes/identity';
import { createAssetService } from './assets/service';
import { createAssetsRouter } from './routes/assets';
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
import { agentRouter } from './routes/agent';
import { networkRouter } from './routes/network';
import { userAuthRouter } from './routes/userAuth';
import { videoRouter } from './routes/video';
import { createCommercePlatformsRouter } from './routes/commercePlatforms';
import { createProductProjectsRouter } from './routes/productProjects';
import { createPlatformRepository } from './services/platformRepository';
import { createProductProjectService } from './services/productProjects';
import { createCreationSchemesRouter } from './routes/creationSchemes';
import { createCreationSchemeService, type SchemeDatabase } from './services/creationSchemes';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { environment, getTrustProxySetting } from './config/environment';
import { resolveImageStorageDirectory } from './services/imageStorage';
import { resolveVideoStorageDirectory } from './services/videoStorage';
import { prisma } from './utils/prisma';
import { logger } from './utils/logger';
import { getAiConcurrencyStatus } from './services/aiConcurrency';
import { authMiddleware, userAuthMiddleware, identityActor, UserAuthRequest } from './middleware/auth';
import { asyncHandler } from './utils/asyncHandler';
import { samplesSchemaReady } from './samples/schema';
import { createImageJobService } from './imageJobs/service';
import { isValidVideoAccessToken } from './services/videoAccess';
import { createInternalUpdatesRouter, createUpdatesRouter } from './routes/updates';
import { currentBuildInfo } from './updates/buildInfo';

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
  };

  return async (req, res, next) => {
    const relativePath = req.path.replace(/^\/+/, '');
    const publicUrl = `/uploads/${relativePath}`;
    try {
      const image = await prisma.generatedImage.findFirst({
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
        if (image.isPublic === false && (!image.accessToken || accessToken !== image.accessToken)) {
          res.sendStatus(404);
          return;
        }
        const root = await resolveImageStorageDirectory(image.storageDir, [publicUrl]);
        express.static(root, staticOptions)(req, res, error => {
          if (error) next(error);
          else res.sendStatus(404);
        });
        return;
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
        where: { videoUrl: publicUrl },
        select: { id: true, userId: true, storageDir: true },
      });
      if (!video || !isValidVideoAccessToken(video, req.query.access_token)) {
        res.sendStatus(404);
        return;
      }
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
  app.set('trust proxy', getTrustProxySetting());
  app.use(cors(corsOptions()));
  // Fixed, independently authenticated update routes must remain reachable under a durable hold.
  app.use('/api/internal/update', createInternalUpdatesRouter());
  app.use('/api/admin/updates', createUpdatesRouter());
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

  app.use(requestLogger);
  // Personal declarations have their own authenticated, non-inflating 64 KiB parser.
  app.use('/api/skills', createSkillsRouter());
  app.use('/api/creation', createCreationRouter());

  // /api/generate 的图生图请求含 base64 图片，需要更大的 body 限制。
  // 必须在全局 64kb 限制之前挂载：body-parser 解析成功后设置 req._body=true，
  // 后续 parser 看到此标记会直接 next()，不会重复解析或降级拒绝。
  app.use('/api/generate', userAuthMiddleware, express.json({ limit: '24mb', strict: true }));
  // Local video source images are forwarded to the configured public image host.
  app.use('/api/videos/images', userAuthMiddleware, express.json({ limit: '8mb', strict: true }));
  // The visual prompt helper receives a product image and a reference image.
  // Keep its larger body limit route-specific so other API routes remain small.
  app.use('/api/prompt/img2img', userAuthMiddleware, express.json({ limit: '16mb', strict: true }));
  app.use('/api/prompt/multi-scene', userAuthMiddleware, express.json({ limit: '40mb', strict: true }));
  app.use('/api/prompt/product-analysis', userAuthMiddleware, express.json({ limit: '8mb', strict: true }));
  app.use('/api/prompt/product-copy', userAuthMiddleware, express.json({ limit: '8mb', strict: true }));
  app.use('/api/prompt/product-suite', userAuthMiddleware, express.json({ limit: '40mb', strict: true }));
  // Ecommerce Agent receives up to five authoritative product views plus four style-only references.
  app.use('/api/agent/ecommerce', userAuthMiddleware, express.json({ limit: '64mb', strict: true }));
  // Four 5MB images become roughly 27MB once encoded as data URIs.
  app.use('/api/admin/product-suite-presets', authMiddleware, express.json({ limit: '32mb', strict: true }));
  app.use(express.json({ limit: '64kb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 100 }));


  app.use('/uploads', createUploadStaticMiddleware());
  app.use('/videos', createVideoStaticMiddleware());

  app.get('/api/health', async (_req: Request, res: Response) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        service: 'ai-drawing-platform-backend',
        status: 'ok',
        timestamp: new Date().toISOString(),
        version: currentBuildInfo().version,
      });
    } catch (error) {
      logger.error('Database health check failed', error);
      res.status(503).json({
        service: 'ai-drawing-platform-backend',
        status: 'unavailable',
        timestamp: new Date().toISOString(),
        version: currentBuildInfo().version,
      });
    }
  });

  app.get('/api/runtime-status', userAuthMiddleware, asyncHandler<UserAuthRequest>(async (req, res) => {
    res.set('Cache-Control','private, no-store');res.vary('Authorization');
    const images=await samplesSchemaReady(prisma)?await createImageJobService(prisma).summary(identityActor(req)):undefined;
    res.json({...getAiConcurrencyStatus(),...(images?{images}:{})});
  }));

  app.use('/api/auth', authRouter);
  app.use('/api/identity', createIdentityRouter());
  app.use('/api/user-auth', userAuthRouter);
  app.use('/api/generate', generateRouter);
  app.use('/api/videos', videoRouter);
  app.use('/api/gallery', galleryRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/config', configRouter);
  app.use('/api/network', networkRouter);
  app.use('/api/prompt', promptRouter);
  app.use('/api/prompt-library', promptLibraryRouter);
  app.use('/api/agent', agentRouter);
  app.use('/api/assets', createAssetsRouter(createAssetService(prisma)));
  app.use('/api/platforms', createCommercePlatformsRouter(createPlatformRepository(prisma)));
  app.use('/api/projects', createProductProjectsRouter(createProductProjectService(prisma)));
  app.use('/api/schemes', createCreationSchemesRouter(createCreationSchemeService(prisma as unknown as SchemeDatabase)));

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
      const canvasRuntimeDirectory = path.join(resolvedFrontendDirectory, 'canvas-runtime-v016');
      const canvasRuntimeIndex = path.join(canvasRuntimeDirectory, 'index.html');
      if (existsSync(canvasRuntimeIndex)) {
        app.use('/canvas-runtime-v016', express.static(canvasRuntimeDirectory, {
          index: 'index.html',
          maxAge: environment.isProduction ? '1d' : 0,
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('.html') || filePath.endsWith('platform-model-bootstrap.js')) {
              res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            }
          },
        }));
        app.get('/canvas-runtime-v016/*', (_req, res) => {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.sendFile(canvasRuntimeIndex);
        });
      }
      app.use(express.static(resolvedFrontendDirectory, {
        index: 'index.html',
        maxAge: environment.isProduction ? '1d' : 0,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        },
      }));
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
