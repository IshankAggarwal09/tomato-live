import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { authenticate, requireRiderOwnership, requireRoles } from '../auth/auth.middleware.js';
import { acceptRiderOffer, listPendingRiderOffers } from './offers.service.js';
import { upsertRiderLocation } from './riders.repository.js';
import { updateLocationSchema } from './riders.validation.js';
import { getRiderAcceptedRouteResponse } from '../batching/batching.service.js';

const riderIdSchema = z.string().uuid();
const offerIdSchema = z.string().uuid();

export function createRidersRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.post(
    '/:id/location',
    authenticate(config, pool),
    requireRoles('RIDER'),
    requireRiderOwnership('id'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const riderId = riderIdSchema.parse(req.params.id);
        const input = updateLocationSchema.parse(req.body);
        const result = await upsertRiderLocation(pool, riderId, input);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:id/offers',
    authenticate(config, pool),
    requireRoles('RIDER'),
    requireRiderOwnership('id'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const riderId = riderIdSchema.parse(req.params.id);
        const offers = await listPendingRiderOffers(pool, riderId);
        res.status(200).json({ offers });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:id/route',
    authenticate(config, pool),
    requireRoles('RIDER'),
    requireRiderOwnership('id'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const riderId = riderIdSchema.parse(req.params.id);
        const route = await getRiderAcceptedRouteResponse(pool, riderId, {
          avgSpeedKmh: config.ETA_AVG_SPEED_KMH,
          roadFactor: config.ETA_ROAD_FACTOR,
          pickupHandlingSeconds: config.ETA_PICKUP_HANDLING_SECONDS,
        });
        res.status(200).json(route);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/:id/offers/:offerId/accept',
    authenticate(config, pool),
    requireRoles('RIDER'),
    requireRiderOwnership('id'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const riderId = riderIdSchema.parse(req.params.id);
        const offerId = offerIdSchema.parse(req.params.offerId);
        const result = await acceptRiderOffer(pool, riderId, offerId);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
