import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function computePercentiles(samples) {
  if (samples.length === 0) {
    return { count: 0, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return {
    count: sorted.length,
    p50: Math.round(pick(50)),
    p95: Math.round(pick(95)),
    p99: Math.round(pick(99)),
    max: Math.round(sorted[sorted.length - 1]),
  };
}

export function createMetricsCollector() {
  const statusCounts = {};
  let totalHttpRequests = 0;
  let successfulRequests = 0;
  const latencies = {
    orderCreate: [],
    payment: [],
    restaurantTransition: [],
    riderLocation: [],
    offerDiscovery: [],
    offerAccept: [],
    readyToFirstOffer: [],
    readyToAssign: [],
    orderCompletion: [],
  };

  return {
    recordHttp(status, elapsedMs) {
      totalHttpRequests++;
      const key = String(status);
      statusCounts[key] = (statusCounts[key] ?? 0) + 1;
      if (typeof status === 'number' && status >= 200 && status < 400) {
        successfulRequests++;
      }
      void elapsedMs;
    },
    recordLatency(bucket, ms) {
      if (latencies[bucket]) {
        latencies[bucket].push(ms);
      }
    },
    summarize() {
      const percentiles = {};
      for (const [k, arr] of Object.entries(latencies)) {
        percentiles[k] = computePercentiles(arr);
      }
      return {
        totalHttpRequests,
        successfulRequests,
        statusCounts,
        percentiles,
      };
    },
  };
}

export async function writeSanitizedReport(runId, report) {
  const dir = path.resolve('reports/simulator');
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${runId}.json`);
  await writeFile(filePath, JSON.stringify(report, null, 2), 'utf8');
  return filePath;
}
