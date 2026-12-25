import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { authenticate, requireRoles } from '../auth/auth.middleware.js';
import { calculateEta } from './eta.service.js';
import {
  fetchOrderEventsSinceVersion,
  fetchTrackingSnapshot,
  type TrackingSnapshotRow,
} from './tracking.repository.js';

const orderIdSchema = z.string().uuid();

export interface TrackingEventPayload {
  order_id: string;
  status: string;
  rider_id: string | null;
  location: { lat: number; lng: number } | null;
  eta_seconds: number | null;
  eta_minutes: number | null;
  estimated_delivery_at: string | null;
  distance_meters: number | null;
  rider_online: boolean;
  location_updated_at: string | null;
  timestamp: string;
}

function buildTrackingPayload(row: TrackingSnapshotRow, config: Env): TrackingEventPayload {
  const isTerminal = row.status === 'DELIVERED' || row.status === 'CANCELLED';
  const showRiderLocation = Boolean(
    !isTerminal &&
    row.assigned_rider_id &&
    row.rider_online &&
    row.rider_lat !== null &&
    row.rider_lng !== null,
  );

  const eta = calculateEta(
    {
      status: row.status,
      hasAssignedRider: Boolean(row.assigned_rider_id),
      riderOnline: row.rider_online,
      riderToRestaurantMeters: row.rider_to_restaurant_meters,
      restaurantToDeliveryMeters: row.restaurant_to_delivery_meters,
      riderToDeliveryMeters: row.rider_to_delivery_meters,
    },
    {
      avgSpeedKmh: config.ETA_AVG_SPEED_KMH,
      roadFactor: config.ETA_ROAD_FACTOR,
      pickupHandlingSeconds: config.ETA_PICKUP_HANDLING_SECONDS,
    },
  );

  return {
    order_id: row.order_id,
    status: row.status,
    rider_id: row.assigned_rider_id,
    location: showRiderLocation ? { lat: row.rider_lat!, lng: row.rider_lng! } : null,
    eta_seconds: eta.eta_seconds,
    eta_minutes: eta.eta_minutes,
    estimated_delivery_at: eta.estimated_delivery_at,
    distance_meters: eta.distance_meters,
    rider_online: row.assigned_rider_id ? row.rider_online : false,
    location_updated_at:
      showRiderLocation && row.location_updated_at ? row.location_updated_at.toISOString() : null,
    timestamp: new Date().toISOString(),
  };
}

function writeSseEvent(res: Response, id: string, event: string, data: unknown): boolean {
  if (res.writableEnded || res.destroyed) return false;
  return res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function buildHistoricalEventPayload(
  orderId: string,
  ev: {
    event_type: string;
    order_version: number;
    payload: Record<string, unknown> | null;
    created_at: Date;
  },
): TrackingEventPayload {
  const p = ev.payload ?? {};
  const status =
    typeof p.to_status === 'string'
      ? p.to_status
      : typeof p.status === 'string'
        ? p.status
        : ev.event_type.replace(/^ORDER_/, '');
  const riderId = typeof p.rider_id === 'string' ? p.rider_id : null;
  return {
    order_id: orderId,
    status,
    rider_id: riderId,
    location: null,
    eta_seconds: null,
    eta_minutes: null,
    estimated_delivery_at: null,
    distance_meters: null,
    rider_online: false,
    location_updated_at: null,
    timestamp: ev.created_at.toISOString(),
  };
}

export function createTrackingRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.get(
    '/:id/track',
    authenticate(config, pool),
    requireRoles('CUSTOMER', 'ADMIN'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const orderId = orderIdSchema.parse(req.params.id);
        const initial = await fetchTrackingSnapshot(pool, orderId);
        if (!initial) {
          throw new NotFoundError('Order not found.');
        }

        const auth = req.auth!;
        if (auth.role === 'CUSTOMER' && initial.customer_id !== auth.actorId) {
          throw new ForbiddenError('You do not have permission to track this order.');
        }

        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        res.write('retry: 3000\n\n');

        let closed = false;
        let polling = false;
        let backpressured = false;
        let lastVersion = initial.version;
        let lastRiderId = initial.assigned_rider_id;
        let lastRevision = initial.location_revision ?? 0;
        let lastOnline = initial.rider_online;

        const initialPayload = buildTrackingPayload(initial, config);
        let lastEtaSeconds = initialPayload.eta_seconds;

        const safeWrite = (id: string, event: string, data: unknown): void => {
          if (closed || backpressured) return;
          const ok = writeSseEvent(res, id, event, data);
          if (!ok && !closed && !res.writableEnded && !res.destroyed) {
            backpressured = true;
            res.once('drain', () => {
              backpressured = false;
            });
          }
        };

        const lastEventId = req.header('last-event-id');
        if (lastEventId) {
          const match = /^v(\d+):r\d+:/.exec(lastEventId.trim());
          const sinceVersion = match ? Number(match[1]) : Number.NaN;
          if (
            Number.isInteger(sinceVersion) &&
            sinceVersion >= 0 &&
            sinceVersion < initial.version
          ) {
            const missed = await fetchOrderEventsSinceVersion(
              pool,
              orderId,
              sinceVersion,
              initial.version,
            );
            for (const ev of missed) {
              const evName =
                ev.event_type === 'RIDER_ASSIGNED'
                  ? 'rider_assigned'
                  : ev.event_type === 'ORDER_DELIVERED'
                    ? 'delivered'
                    : ev.event_type === 'ORDER_CANCELLED'
                      ? 'cancelled'
                      : 'order_status';
              if (
                (evName === 'delivered' || evName === 'cancelled') &&
                (initial.status === 'DELIVERED' || initial.status === 'CANCELLED')
              ) {
                continue;
              }
              if (evName === 'rider_assigned' && initial.assigned_rider_id) {
                lastRiderId = initial.assigned_rider_id;
              }
              safeWrite(
                `v${ev.order_version}:r0:${evName}`,
                evName,
                buildHistoricalEventPayload(orderId, ev),
              );
            }
          }
        }

        safeWrite(`v${lastVersion}:r${lastRevision}:snapshot`, 'snapshot', initialPayload);

        if (initial.status === 'DELIVERED') {
          safeWrite(`v${lastVersion}:r${lastRevision}:delivered`, 'delivered', initialPayload);
          res.end();
          return;
        }
        if (initial.status === 'CANCELLED') {
          safeWrite(`v${lastVersion}:r${lastRevision}:cancelled`, 'cancelled', initialPayload);
          res.end();
          return;
        }

        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(pollTimer);
          clearInterval(heartbeatTimer);
          clearTimeout(maxLifetimeTimer);
          if (jwtExpiryTimer) clearTimeout(jwtExpiryTimer);
          if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
        };

        req.on('aborted', cleanup);
        res.on('close', cleanup);

        const rawAuth = req.header('authorization');
        let jwtExpiryTimer: ReturnType<typeof setTimeout> | undefined;
        if (rawAuth?.startsWith('Bearer ')) {
          try {
            const parts = rawAuth.slice(7).split('.');
            if (parts[1]) {
              const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
                exp?: number;
              };
              if (typeof claims.exp === 'number') {
                const msUntilExpiry = claims.exp * 1000 - Date.now();
                if (msUntilExpiry <= 0) {
                  cleanup();
                  return;
                }
                jwtExpiryTimer = setTimeout(cleanup, Math.min(msUntilExpiry, 2_147_483_647));
              }
            }
          } catch {
            // Already authenticated by middleware
          }
        }

        const heartbeatTimer = setInterval(() => {
          if (!closed && !backpressured && !res.writableEnded && !res.destroyed) {
            res.write(': heartbeat\n\n');
          }
        }, 15_000);

        const maxLifetimeTimer = setTimeout(cleanup, config.TRACKING_MAX_STREAM_MS);

        const pollTimer = setInterval(() => {
          if (closed || polling || backpressured) return;
          polling = true;
          void fetchTrackingSnapshot(pool, orderId)
            .then(async (row) => {
              if (closed || !row) return;
              const payload = buildTrackingPayload(row, config);
              const rev = row.location_revision ?? 0;

              if (row.assigned_rider_id && row.assigned_rider_id !== lastRiderId) {
                lastRiderId = row.assigned_rider_id;
                safeWrite(`v${row.version}:r${rev}:rider_assigned`, 'rider_assigned', payload);
              }

              if (row.version > lastVersion + 1) {
                const missed = await fetchOrderEventsSinceVersion(
                  pool,
                  orderId,
                  lastVersion,
                  row.version - 1,
                );
                for (const ev of missed) {
                  const evName =
                    ev.event_type === 'RIDER_ASSIGNED' ? 'rider_assigned' : 'order_status';
                  safeWrite(
                    `v${ev.order_version}:r0:${evName}`,
                    evName,
                    buildHistoricalEventPayload(orderId, ev),
                  );
                }
              }

              if (row.version !== lastVersion) {
                lastVersion = row.version;
                if (row.status === 'DELIVERED') {
                  safeWrite(`v${row.version}:r${rev}:delivered`, 'delivered', payload);
                  cleanup();
                  return;
                }
                if (row.status === 'CANCELLED') {
                  safeWrite(`v${row.version}:r${rev}:cancelled`, 'cancelled', payload);
                  cleanup();
                  return;
                }
                safeWrite(`v${row.version}:r${rev}:order_status`, 'order_status', payload);
              }

              if (row.assigned_rider_id && !row.rider_online && lastOnline) {
                lastOnline = false;
                safeWrite(`v${row.version}:r${rev}:rider_offline`, 'rider_offline', payload);
              } else if (row.assigned_rider_id && row.rider_online && rev !== lastRevision) {
                lastOnline = true;
                lastRevision = rev;
                safeWrite(`v${row.version}:r${rev}:rider_location`, 'rider_location', payload);
              }

              if (payload.eta_seconds !== lastEtaSeconds) {
                lastEtaSeconds = payload.eta_seconds;
                safeWrite(`v${row.version}:r${rev}:eta_updated`, 'eta_updated', payload);
              }
            })
            .catch(() => {
              cleanup();
            })
            .finally(() => {
              polling = false;
            });
        }, config.TRACKING_POLL_INTERVAL_MS);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
