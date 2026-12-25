import { describe, it, expect } from 'vitest';
import { buildExpectedDeliveries, createDeliveryTracker } from '../scripts/benchmark-helpers.mjs';

describe('benchmark-helpers accounting', () => {
  it('computes expected deliveries for 1 rider carrying 1 order with multiple subscribers', () => {
    const subs = [
      { subscriberId: 0, orderId: 'o1', riderId: 'r1' },
      { subscriberId: 1, orderId: 'o1', riderId: 'r1' },
      { subscriberId: 2, orderId: 'o1', riderId: 'r1' },
    ];
    const expected = buildExpectedDeliveries(subs, 5);
    expect(expected.size).toBe(15);
  });

  it('computes expected deliveries for 1 rider carrying 2 orders with multiple subscribers', () => {
    const subs = [
      { subscriberId: 0, orderId: 'o1', riderId: 'r1' },
      { subscriberId: 1, orderId: 'o1', riderId: 'r1' },
      { subscriberId: 2, orderId: 'o2', riderId: 'r1' },
      { subscriberId: 3, orderId: 'o2', riderId: 'r1' },
    ];
    const expected = buildExpectedDeliveries(subs, 5);
    expect(expected.size).toBe(20);
  });

  it('detects missing, duplicate, unexpected, and incorrect coordinate deliveries', () => {
    const subs = [
      { subscriberId: 0, orderId: 'o1', riderId: 'r1' },
      { subscriberId: 1, orderId: 'o1', riderId: 'r1' },
    ];
    const expected = buildExpectedDeliveries(subs, 2);
    const tracker = createDeliveryTracker(expected);

    tracker.registerSentPing('o1', 'r1', 1, 28.61, 77.21);
    tracker.registerSentPing('o1', 'r1', 2, 28.62, 77.22);

    expect(tracker.recordReceived(0, 'o1', 'r1', 1, 28.61, 77.21)).toBe('matched');
    expect(tracker.recordReceived(0, 'o1', 'r1', 1, 28.61, 77.21)).toBe('duplicate');
    expect(tracker.recordReceived(0, 'o1', 'r99', 1, 28.61, 77.21)).toBe('unexpected');
    expect(tracker.recordReceived(1, 'o1', 'r1', 1, 28.99, 77.99)).toBe('matched');

    const summary = tracker.getSummary();
    expect(summary.expectedCount).toBe(4);
    expect(summary.matchedCount).toBe(2);
    expect(summary.missingCount).toBe(2); // round 2 for sub 0 and sub 1
    expect(summary.duplicateCount).toBe(1);
    expect(summary.unexpectedCount).toBe(1);
    expect(summary.incorrectCoordinatesCount).toBe(1);
  });
});
