import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { rateLimitByActor } from '../rateLimit/rateLimit.middleware.js';
import { authenticate } from './auth.middleware.js';

export function createAuthRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.get(
    '/me',
    authenticate(config, pool),
    rateLimitByActor(config, pool, 'auth_me'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const response: Record<string, unknown> = {
        id: auth.actorId,
        role: auth.role,
      };

      if (auth.role === 'RIDER') {
        response.rider_id = auth.riderId;
        response.capacity = auth.capacity;
      } else if (auth.role === 'RESTAURANT') {
        response.restaurant_id = auth.restaurantId;
      }

      res.status(200).json(response);
    },
  );

  return router;
}
