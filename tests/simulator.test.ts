import { describe, it, expect } from 'vitest';
import { createSeededRng, parseSimulatorArgs } from '../scripts/simulator/config.mjs';
import { validateLocalTestDatabaseUrl } from '../scripts/simulator/environment.mjs';
import { auditHistoricalCapacity } from '../scripts/simulator/integrity.mjs';
import { computePercentiles } from '../scripts/simulator/metrics.mjs';

describe('simulator config, safety, metrics, and integrity', () => {
  it('parses valid CLI args and rejects invalid/negative values', () => {
    const def = parseSimulatorArgs([]);
    expect(def.orders).toBe(200);
    expect(def.riders).toBe(100);

    const custom = parseSimulatorArgs(['--orders=300', '--riders=100', '--duration=120']);
    expect(custom.orders).toBe(300);
    expect(custom.customers).toBe(300);
    expect(custom.orderArrivalWindowSeconds).toBe(120);

    expect(() => parseSimulatorArgs(['--orders=-5'])).toThrow();
    expect(() => parseSimulatorArgs(['--riders=abc'])).toThrow();
    expect(() => parseSimulatorArgs(['--offer-poll-ms=50'])).toThrow();
    expect(() => parseSimulatorArgs(['--unknown=1'])).toThrow();
  });

  it('produces reproducible seeded random sequences', () => {
    const r1 = createSeededRng(42);
    const r2 = createSeededRng(42);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);
  });

  it('rejects remote, Neon, or non-test database URLs', () => {
    expect(() => validateLocalTestDatabaseUrl('')).toThrow();
    expect(() =>
      validateLocalTestDatabaseUrl('postgresql://u:p@ep-cool-123.neon.tech/tomato_live_test'),
    ).toThrow();
    expect(() =>
      validateLocalTestDatabaseUrl('postgresql://u:p@127.0.0.1:5434/tomato_live_dev'),
    ).toThrow();
    expect(
      validateLocalTestDatabaseUrl('postgresql://u:p@127.0.0.1:5435/tomato_live_test'),
    ).toContain('tomato_live_test');
  });

  it('computes percentiles and handles empty samples', () => {
    expect(computePercentiles([])).toEqual({
      count: 0,
      p50: null,
      p95: null,
      p99: null,
      max: null,
    });
    const res = computePercentiles([10, 20, 30, 40, 50]);
    expect(res.count).toBe(5);
    expect(res.max).toBe(50);
  });

  it('detects historical capacity violations, overlapping slots, and allows exact-timestamp reuse', () => {
    const t0 = '2026-12-26T00:00:00.000Z';
    const t1 = '2026-12-26T00:01:00.000Z';
    const t2 = '2026-12-26T00:02:00.000Z';

    // Exact-timestamp reuse on slot 0 (release at t1, acquire at t1) -> 0 violations
    const clean = auditHistoricalCapacity(
      [
        { rider_id: 'r1', slot_index: 0, created_at: t0, resolved_at: t1 },
        { rider_id: 'r1', slot_index: 0, created_at: t1, resolved_at: t2 },
      ],
      2,
    );
    expect(clean.capacityViolations).toBe(0);
    expect(clean.overlappingSlotReservations).toBe(0);

    // Overlapping slot 0 -> 1 overlap
    const overlap = auditHistoricalCapacity(
      [
        { rider_id: 'r1', slot_index: 0, created_at: t0, resolved_at: t2 },
        { rider_id: 'r1', slot_index: 0, created_at: t1, resolved_at: t2 },
      ],
      2,
    );
    expect(overlap.overlappingSlotReservations).toBe(1);
  });
});
