import { describe, expect, it } from 'vitest';
import {
  classifyPressure,
  evaluateSurgePolicy,
  validateSurgeConfig,
} from '../src/modules/surge/surge.policy.js';
import type { SurgeConfig } from '../src/modules/surge/surge.types.js';

const defaultConfig: SurgeConfig = {
  enabled: true,
  zoneRadiusMeters: 5000,
  busyRatio: 1,
  highRatio: 2,
  criticalRatio: 4,
  highRadiusMultiplier: 1.25,
  criticalRadiusMultiplier: 1.5,
  maxRadiusMeters: 7500,
  busyRetryCapMs: 10000,
  highRetryCapMs: 5000,
  criticalRetryCapMs: 3000,
};

describe('Surge Pressure Policy Unit Tests', () => {
  it('1. classifies zero demand and zero supply as NORMAL with ratio 0', () => {
    expect(classifyPressure(0, 0, defaultConfig)).toEqual({
      pressureLevel: 'NORMAL',
      pressureRatio: 0,
    });
  });

  it('2. classifies zero demand with available supply as NORMAL', () => {
    expect(classifyPressure(0, 5, defaultConfig)).toEqual({
      pressureLevel: 'NORMAL',
      pressureRatio: 0,
    });
  });

  it('3. classifies one waiting order with zero supply as BUSY with null ratio', () => {
    expect(classifyPressure(1, 0, defaultConfig)).toEqual({
      pressureLevel: 'BUSY',
      pressureRatio: null,
    });
  });

  it('4. classifies multiple waiting orders with zero supply as CRITICAL with null ratio', () => {
    expect(classifyPressure(3, 0, defaultConfig)).toEqual({
      pressureLevel: 'CRITICAL',
      pressureRatio: null,
    });
  });

  it('5. classifies NORMAL pressure at ratio <= 1', () => {
    expect(classifyPressure(2, 4, defaultConfig)).toEqual({
      pressureLevel: 'NORMAL',
      pressureRatio: 0.5,
    });
    expect(classifyPressure(3, 3, defaultConfig)).toEqual({
      pressureLevel: 'NORMAL',
      pressureRatio: 1,
    });
  });

  it('6. classifies BUSY pressure at 1 < ratio <= 2', () => {
    expect(classifyPressure(3, 2, defaultConfig)).toEqual({
      pressureLevel: 'BUSY',
      pressureRatio: 1.5,
    });
    expect(classifyPressure(4, 2, defaultConfig)).toEqual({
      pressureLevel: 'BUSY',
      pressureRatio: 2,
    });
  });

  it('7. classifies SURGE pressure at 2 < ratio <= 4', () => {
    expect(classifyPressure(5, 2, defaultConfig)).toEqual({
      pressureLevel: 'SURGE',
      pressureRatio: 2.5,
    });
    expect(classifyPressure(8, 2, defaultConfig)).toEqual({
      pressureLevel: 'SURGE',
      pressureRatio: 4,
    });
  });

  it('8. classifies CRITICAL pressure at ratio > 4', () => {
    expect(classifyPressure(9, 2, defaultConfig)).toEqual({
      pressureLevel: 'CRITICAL',
      pressureRatio: 4.5,
    });
  });

  it('9. rejects invalid surge configurations', () => {
    expect(() => validateSurgeConfig({ ...defaultConfig, zoneRadiusMeters: 0 })).toThrow();
    expect(() => validateSurgeConfig({ ...defaultConfig, highRatio: 0.5, busyRatio: 1 })).toThrow();
    expect(() => validateSurgeConfig({ ...defaultConfig, highRadiusMultiplier: 0.9 })).toThrow();
    expect(() => validateSurgeConfig({ ...defaultConfig, busyRetryCapMs: 0 })).toThrow();
  });

  it('10. preserves base radius and disables expansion when SURGE_ENABLED=false', () => {
    const decision = evaluateSurgePolicy(
      { waitingOrders: 10, availableCapacitySlots: 1, baseRadiusMeters: 5000 },
      { ...defaultConfig, enabled: false },
    );
    expect(decision).toEqual({
      pressureLevel: 'NORMAL',
      effectiveRadiusMeters: 5000,
      expansionUsed: false,
      retryCapMs: null,
      decisionReason: 'SURGE_DISABLED',
    });
  });

  it('11. expands radius under SURGE and caps at maxRadiusMeters under CRITICAL', () => {
    const surgeDecision = evaluateSurgePolicy(
      { waitingOrders: 6, availableCapacitySlots: 2, baseRadiusMeters: 5000 },
      defaultConfig,
    );
    expect(surgeDecision.pressureLevel).toBe('SURGE');
    expect(surgeDecision.effectiveRadiusMeters).toBe(6250);
    expect(surgeDecision.expansionUsed).toBe(true);
    expect(surgeDecision.retryCapMs).toBe(5000);

    const criticalDecision = evaluateSurgePolicy(
      { waitingOrders: 10, availableCapacitySlots: 2, baseRadiusMeters: 5000 },
      { ...defaultConfig, criticalRadiusMultiplier: 2.0 },
    );
    expect(criticalDecision.pressureLevel).toBe('CRITICAL');
    expect(criticalDecision.effectiveRadiusMeters).toBe(7500);
    expect(criticalDecision.retryCapMs).toBe(3000);
  });

  it('12. keeps base radius under BUSY pressure with adaptive retry cap', () => {
    const decision = evaluateSurgePolicy(
      { waitingOrders: 3, availableCapacitySlots: 2, baseRadiusMeters: 5000 },
      defaultConfig,
    );
    expect(decision.pressureLevel).toBe('BUSY');
    expect(decision.effectiveRadiusMeters).toBe(5000);
    expect(decision.expansionUsed).toBe(false);
    expect(decision.retryCapMs).toBe(10000);
  });
});
