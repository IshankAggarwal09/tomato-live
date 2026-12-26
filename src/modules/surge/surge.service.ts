import type { Env } from '../../config/env.js';
import type { SurgeConfig } from './surge.types.js';

export function buildSurgeConfig(env: Env): SurgeConfig {
  return {
    enabled: env.SURGE_ENABLED,
    zoneRadiusMeters: env.SURGE_ZONE_RADIUS_METERS,
    busyRatio: env.SURGE_BUSY_RATIO,
    highRatio: env.SURGE_HIGH_RATIO,
    criticalRatio: env.SURGE_CRITICAL_RATIO,
    highRadiusMultiplier: env.SURGE_HIGH_RADIUS_MULTIPLIER,
    criticalRadiusMultiplier: env.SURGE_CRITICAL_RADIUS_MULTIPLIER,
    maxRadiusMeters: env.SURGE_MAX_RADIUS_METERS,
    busyRetryCapMs: env.SURGE_BUSY_RETRY_CAP_MS,
    highRetryCapMs: env.SURGE_HIGH_RETRY_CAP_MS,
    criticalRetryCapMs: env.SURGE_CRITICAL_RETRY_CAP_MS,
  };
}
