export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

export function deliveryKey(subscriberId, orderId, riderId, round) {
  return `${subscriberId}:${orderId}:${riderId}:${round}`;
}

/**
 * Builds the expected delivery set dynamically from subscriber->order->rider relationships
 * and the number of movement rounds.
 */
export function buildExpectedDeliveries(subscribers, rounds) {
  const expected = new Set();
  for (const sub of subscribers) {
    if (!sub.riderId) continue;
    for (let round = 1; round <= rounds; round++) {
      expected.add(deliveryKey(sub.subscriberId, sub.orderId, sub.riderId, round));
    }
  }
  return expected;
}

export function createDeliveryTracker(expectedDeliveries) {
  const receivedUnique = new Set();
  const duplicateDeliveries = [];
  const unexpectedDeliveries = [];
  const incorrectCoordinates = [];
  const coordLookup = new Map(); // `${orderId}:${riderId}:${round}` -> { lat, lng }

  return {
    registerSentPing(orderId, riderId, round, lat, lng) {
      coordLookup.set(`${orderId}:${riderId}:${round}`, { lat, lng });
    },
    recordReceived(subscriberId, orderId, riderId, round, lat, lng) {
      const key = deliveryKey(subscriberId, orderId, riderId, round);
      const sent = coordLookup.get(`${orderId}:${riderId}:${round}`);
      if (sent && (Math.abs(sent.lat - lat) > 0.0001 || Math.abs(sent.lng - lng) > 0.0001)) {
        incorrectCoordinates.push({ key, sent, received: { lat, lng } });
      }
      if (!expectedDeliveries.has(key)) {
        unexpectedDeliveries.push(key);
        return 'unexpected';
      }
      if (receivedUnique.has(key)) {
        duplicateDeliveries.push(key);
        return 'duplicate';
      }
      receivedUnique.add(key);
      return 'matched';
    },
    getSummary() {
      const missingDeliveries = [];
      for (const key of expectedDeliveries) {
        if (!receivedUnique.has(key)) {
          missingDeliveries.push(key);
        }
      }
      return {
        expectedCount: expectedDeliveries.size,
        matchedCount: receivedUnique.size,
        missingCount: missingDeliveries.length,
        duplicateCount: duplicateDeliveries.length,
        unexpectedCount: unexpectedDeliveries.length,
        incorrectCoordinatesCount: incorrectCoordinates.length,
      };
    },
  };
}
