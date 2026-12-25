import { randomUUID } from 'node:crypto';

/**
 * Generates an isolated geographic center for a smoke test scenario
 * so concurrent or recent runs do not collide with online riders from other runs.
 */
export function generateIsolatedTestArea(slotIndex = 0) {
  const entropy = (Date.now() % 100000) / 100000;
  const latOffset = (slotIndex * 0.5 + entropy * 0.4) % 40;
  const lngOffset = (slotIndex * 0.7 + entropy * 0.6) % 60;
  const lat = Number((10 + latOffset).toFixed(5));
  const lng = Number((60 + lngOffset).toFixed(5));
  return { lat, lng };
}

/**
 * Computes Rider A (closer) and Rider B (farther, within 5km dispatch radius)
 * positions relative to the test area center, accounting for eval restaurant jitter.
 */
export function computeTestPositions(center) {
  return {
    riderA: {
      lat: Number((center.lat + 0.0001).toFixed(6)),
      lng: Number((center.lng + 0.0001).toFixed(6)),
    },
    riderB: {
      lat: Number((center.lat + 0.025).toFixed(6)),
      lng: Number((center.lng + 0.025).toFixed(6)),
    },
    delivery: {
      lat: Number((center.lat + 0.001).toFixed(6)),
      lng: Number((center.lng + 0.001).toFixed(6)),
    },
  };
}

/**
 * Executes an HTTP request with a bounded timeout and validates the expected status.
 * Never logs tokens, secrets, or authorization headers.
 */
export async function requestJson(
  url,
  options,
  operationName,
  expectedStatus = 200,
  timeoutMs = 10000,
) {
  const start = performance.now();
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const elapsedMs = Math.round(performance.now() - start);
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (res.status !== expectedStatus) {
    const errCode = body?.error?.code ?? 'HTTP_ERROR';
    const errMsg = body?.error?.message ?? text.slice(0, 200);
    const reqId = body?.error?.request_id ?? res.headers.get('x-request-id') ?? 'unknown';
    const err = new Error(
      `${operationName} failed: status=${res.status} code=${errCode} message=${errMsg} request_id=${reqId} elapsed_ms=${elapsedMs}`,
    );
    err.status = res.status;
    err.code = errCode;
    err.requestId = reqId;
    throw err;
  }

  return { status: res.status, body, elapsedMs };
}

/**
 * Polls Rider A and Rider B offers concurrently until the monotonic deadline,
 * matching against the exact orderId.
 */
export async function pollOffersWithDeadline({
  baseUrl,
  orderId,
  riderA,
  riderB,
  deadlineMs = 15000,
  pollIntervalMs = 500,
  pingFn,
}) {
  const start = performance.now();
  const deadline = start + deadlineMs;
  let lastPingAt = start;
  let pinging = false;

  try {
    while (performance.now() < deadline) {
      const now = performance.now();
      if (pingFn && !pinging && now - lastPingAt >= 5000) {
        pinging = true;
        lastPingAt = now;
        try {
          await pingFn();
        } finally {
          pinging = false;
        }
      }

      const [resA, resB] = await Promise.all([
        requestJson(
          `${baseUrl}/api/riders/${riderA.id}/offers`,
          { headers: { Authorization: `Bearer ${riderA.token}` } },
          'pollRiderAOffers',
          200,
        ),
        requestJson(
          `${baseUrl}/api/riders/${riderB.id}/offers`,
          { headers: { Authorization: `Bearer ${riderB.token}` } },
          'pollRiderBOffers',
          200,
        ),
      ]);

      const offersA = resA.body?.offers ?? [];
      const offersB = resB.body?.offers ?? [];
      const matchA = offersA.find((o) => o.order_id === orderId);
      const matchB = offersB.find((o) => o.order_id === orderId);

      if (matchA) {
        return {
          classification: 'OFFER_CREATED_FOR_EXPECTED_RIDER',
          selectedRider: 'A',
          offer: matchA,
          elapsedMs: Math.round(performance.now() - start),
        };
      }
      if (matchB) {
        return {
          classification: 'OFFER_CREATED_FOR_WRONG_RIDER',
          selectedRider: 'B',
          offer: matchB,
          elapsedMs: Math.round(performance.now() - start),
        };
      }

      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    return {
      classification: 'UNKNOWN_TIMEOUT',
      selectedRider: null,
      offer: null,
      elapsedMs: Math.round(performance.now() - start),
    };
  } finally {
    // Cleanup hook if needed
  }
}

export function createRunId() {
  return randomUUID().slice(0, 8);
}
