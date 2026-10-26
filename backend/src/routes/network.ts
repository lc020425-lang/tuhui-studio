import { NextFunction, Response, Router } from 'express';
import { userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { detectNetworkEntryPoints, frontendPortFromEnvironment } from '../services/networkEntryPoints';
import { isLoopbackAddress } from '../utils/ipAddress';

export const networkRouter = Router();

networkRouter.get(
  '/entry-points',
  userAuthMiddleware,
  (req: UserAuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!isLoopbackAddress(req.ip)) {
        res.status(403).json({ error: 'Network entry-point discovery is available only on the local computer' });
        return;
      }
      const entryPoints = detectNetworkEntryPoints();
      res.json({
        port: frontendPortFromEnvironment(),
        entryPoints,
        // Retained for clients built before entry-point metadata was added.
        urls: entryPoints.map(entryPoint => entryPoint.url),
      });
    } catch (error) {
      next(error);
    }
  },
);
