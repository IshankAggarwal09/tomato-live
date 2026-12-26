export type PressureLevel = 'NORMAL' | 'BUSY' | 'SURGE' | 'CRITICAL';

export interface DispatchPressureSnapshot {
  waitingOrders: number;
  onlineRiders: number;
  availableRiders: number;
  totalCapacitySlots: number;
  availableCapacitySlots: number;
  pendingReservations: number;
  acceptedAssignments: number;
  oldestWaitingSeconds: number;
  pressureRatio: number | null;
  pressureLevel: PressureLevel;
  calculatedAt: string;
}

export interface SurgeConfig {
  enabled: boolean;
  zoneRadiusMeters: number;
  busyRatio: number;
  highRatio: number;
  criticalRatio: number;
  highRadiusMultiplier: number;
  criticalRadiusMultiplier: number;
  maxRadiusMeters: number;
  busyRetryCapMs: number;
  highRetryCapMs: number;
  criticalRetryCapMs: number;
}

export interface SurgeAdaptiveDecision {
  pressureLevel: PressureLevel;
  effectiveRadiusMeters: number;
  expansionUsed: boolean;
  retryCapMs: number | null;
  decisionReason: string;
}
