import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { BadRequestError } from '../../lib/errors.js';
import { authenticate, requireRoles } from '../auth/auth.middleware.js';
import { rateLimitByActor } from '../rateLimit/rateLimit.middleware.js';
import { createOrder, getOrderDetails, transitionOrderStatus } from './orders.service.js';
import { createOrderSchema, updateOrderStatusSchema } from './orders.validation.js';

const orderIdSchema = z.string().uuid();

export function createOrdersRouter(config: Env, pool: Pool): Router {
  const router = Router();
  const auth = authenticate(config, pool);

  router.post(
    '/',
    auth,
    requireRoles('CUSTOMER'),
    rateLimitByActor(config, pool, 'order_create'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const rawKey = req.header('idempotency-key');
        const idempotencyKey = rawKey?.trim();
        if (!idempotencyKey || idempotencyKey.length > 128) {
          throw new BadRequestError('Idempotency-Key header is required (1-128 characters).');
        }

        const input = createOrderSchema.parse(req.body);
        const { order, replayed } = await createOrder(
          pool,
          req.auth!.actorId,
          idempotencyKey,
          input,
        );
        if (replayed) {
          res.setHeader('X-Idempotent-Replay', 'true');
        }
        res.status(replayed ? 200 : 201).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/:id', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orderId = orderIdSchema.parse(req.params.id);
      const order = await getOrderDetails(pool, orderId, req.auth!);
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/status', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orderId = orderIdSchema.parse(req.params.id);
      const input = updateOrderStatusSchema.parse(req.body);
      const order = await transitionOrderStatus(pool, orderId, req.auth!, input);
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
