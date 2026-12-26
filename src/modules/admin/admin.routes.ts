import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { NotFoundError } from '../../lib/errors.js';
import { authenticate, requireRoles } from '../auth/auth.middleware.js';
import { evaluateSurgePolicy } from '../surge/surge.policy.js';
import { getDispatchPressureSnapshot } from '../surge/surge.repository.js';
import { buildSurgeConfig } from '../surge/surge.service.js';

const pressureQuerySchema = z.object({
  restaurant_id: z.string().uuid('restaurant_id must be a valid UUID'),
});

export function createAdminRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.get(
    '/dispatch/pressure',
    authenticate(config, pool),
    requireRoles('ADMIN'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { restaurant_id } = pressureQuerySchema.parse(req.query);
        const restRes = await pool.query<{ lat: number; lng: number }>(
          `SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
           FROM restaurants WHERE id = $1`,
          [restaurant_id],
        );
        const rest = restRes.rows[0];
        if (!rest) {
          throw new NotFoundError('Restaurant not found.');
        }

        const surgeConfig = buildSurgeConfig(config);
        const snapshot = await getDispatchPressureSnapshot(pool, {
          lat: Number(rest.lat),
          lng: Number(rest.lng),
          radiusMeters: surgeConfig.zoneRadiusMeters,
          config: surgeConfig,
        });
        const decision = evaluateSurgePolicy(
          {
            waitingOrders: snapshot.waitingOrders,
            availableCapacitySlots: snapshot.availableCapacitySlots,
            baseRadiusMeters: config.DISPATCH_RADIUS_METERS,
          },
          surgeConfig,
        );

        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({
          restaurant_id,
          observed_at: snapshot.calculatedAt,
          surge_enabled: surgeConfig.enabled,
          zone_radius_meters: surgeConfig.zoneRadiusMeters,
          waiting_orders: snapshot.waitingOrders,
          online_riders: snapshot.onlineRiders,
          available_capacity_slots: snapshot.availableCapacitySlots,
          pressure_ratio: snapshot.pressureRatio,
          pressure_level: snapshot.pressureLevel,
          base_radius_meters: config.DISPATCH_RADIUS_METERS,
          effective_radius_meters: decision.effectiveRadiusMeters,
          retry_cap_ms: decision.retryCapMs,
          radius_expansion_allowed: decision.expansionUsed,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
