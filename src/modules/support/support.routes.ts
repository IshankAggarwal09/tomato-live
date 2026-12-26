import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { authenticate, requireRoles } from '../auth/auth.middleware.js';
import { rateLimitByActor } from '../rateLimit/rateLimit.middleware.js';
import { createGroqSupportProvider, type SupportAiProvider } from './support.provider.js';
import { askSupport } from './support.service.js';
import { supportAskSchema } from './support.validation.js';

export function createSupportRouter(
  config: Env,
  pool: Pool,
  overrideProvider?: SupportAiProvider | null,
): Router {
  const router = Router();
  const provider =
    overrideProvider !== undefined ? overrideProvider : createGroqSupportProvider(config);

  router.post(
    '/ask',
    authenticate(config, pool),
    requireRoles('CUSTOMER', 'ADMIN'),
    rateLimitByActor(config, pool, 'support_ask'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = supportAskSchema.parse(req.body);
        const auth = req.auth!;
        const result = await askSupport({
          orderId: body.order_id,
          question: body.question,
          actorId: auth.actorId,
          role: auth.role as 'CUSTOMER' | 'ADMIN',
          requestId: req.requestId ?? 'unknown',
          pool,
          config,
          provider,
        });
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
