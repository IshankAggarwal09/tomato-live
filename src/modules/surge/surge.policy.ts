import type { PressureLevel, SurgeAdaptiveDecision, SurgeConfig } from './surge.types.js';

export function validateSurgeConfig(config: SurgeConfig): void {
  if (
    !Number.isFinite(config.zoneRadiusMeters) ||
    config.zoneRadiusMeters <= 0 ||
    !Number.isFinite(config.maxRadiusMeters) ||
    config.maxRadiusMeters <= 0
  ) {
    throw new Error('Invalid surge radius configuration');
  }
  if (
    !Number.isFinite(config.busyRatio) ||
    !Number.isFinite(config.highRatio) ||
    !Number.isFinite(config.criticalRatio) ||
    config.busyRatio <= 0 ||
    config.highRatio < config.busyRatio ||
    config.criticalRatio < config.highRatio
  ) {
    throw new Error('Invalid surge ratio thresholds');
  }
  if (
    !Number.isFinite(config.highRadiusMultiplier) ||
    config.highRadiusMultiplier < 1 ||
    !Number.isFinite(config.criticalRadiusMultiplier) ||
    config.criticalRadiusMultiplier < config.highRadiusMultiplier
  ) {
    throw new Error('Invalid surge radius multipliers');
  }
  if (
    !Number.isFinite(config.busyRetryCapMs) ||
    config.busyRetryCapMs <= 0 ||
    !Number.isFinite(config.highRetryCapMs) ||
    config.highRetryCapMs <= 0 ||
    !Number.isFinite(config.criticalRetryCapMs) ||
    config.criticalRetryCapMs <= 0
  ) {
    throw new Error('Invalid surge retry caps');
  }
}

export function classifyPressure(
  waitingOrders: number,
  availableCapacitySlots: number,
  config: SurgeConfig,
): { pressureLevel: PressureLevel; pressureRatio: number | null } {
  validateSurgeConfig(config);

  if (waitingOrders <= 0) {
    return { pressureLevel: 'NORMAL', pressureRatio: 0 };
  }

  if (availableCapacitySlots <= 0) {
    return {
      pressureLevel: waitingOrders > 1 ? 'CRITICAL' : 'BUSY',
      pressureRatio: null,
    };
  }

  const ratio = Number((waitingOrders / availableCapacitySlots).toFixed(4));
  if (ratio <= config.busyRatio) {
    return { pressureLevel: 'NORMAL', pressureRatio: ratio };
  }
  if (ratio <= config.highRatio) {
    return { pressureLevel: 'BUSY', pressureRatio: ratio };
  }
  if (ratio <= config.criticalRatio) {
    return { pressureLevel: 'SURGE', pressureRatio: ratio };
  }
  return { pressureLevel: 'CRITICAL', pressureRatio: ratio };
}

export function evaluateSurgePolicy(
  input: {
    waitingOrders: number;
    availableCapacitySlots: number;
    baseRadiusMeters: number;
  },
  config: SurgeConfig,
): SurgeAdaptiveDecision {
  validateSurgeConfig(config);

  if (!config.enabled) {
    return {
      pressureLevel: 'NORMAL',
      effectiveRadiusMeters: input.baseRadiusMeters,
      expansionUsed: false,
      retryCapMs: null,
      decisionReason: 'SURGE_DISABLED',
    };
  }

  const { pressureLevel } = classifyPressure(
    input.waitingOrders,
    input.availableCapacitySlots,
    config,
  );

  if (pressureLevel === 'NORMAL') {
    return {
      pressureLevel,
      effectiveRadiusMeters: input.baseRadiusMeters,
      expansionUsed: false,
      retryCapMs: null,
      decisionReason: 'NORMAL_PRESSURE',
    };
  }

  if (pressureLevel === 'BUSY') {
    return {
      pressureLevel,
      effectiveRadiusMeters: input.baseRadiusMeters,
      expansionUsed: false,
      retryCapMs: config.busyRetryCapMs,
      decisionReason: 'BUSY_PRESSURE_BASE_RADIUS',
    };
  }

  const multiplier =
    pressureLevel === 'CRITICAL' ? config.criticalRadiusMultiplier : config.highRadiusMultiplier;
  const expanded = Math.min(
    config.maxRadiusMeters,
    Math.max(input.baseRadiusMeters, Math.round(input.baseRadiusMeters * multiplier)),
  );
  const retryCapMs =
    pressureLevel === 'CRITICAL' ? config.criticalRetryCapMs : config.highRetryCapMs;

  return {
    pressureLevel,
    effectiveRadiusMeters: expanded,
    expansionUsed: expanded > input.baseRadiusMeters,
    retryCapMs,
    decisionReason:
      pressureLevel === 'CRITICAL' ? 'CRITICAL_PRESSURE_EXPANSION' : 'SURGE_PRESSURE_EXPANSION',
  };
}
