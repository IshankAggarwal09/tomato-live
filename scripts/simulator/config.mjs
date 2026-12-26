import { z } from 'zod';

const simConfigSchema = z.object({
  profile: z.enum(['baseline', 'evaluation', 'burst', 'custom']).default('custom'),
  orders: z.number().int().min(1).max(2000),
  riders: z.number().int().min(1).max(500),
  restaurants: z.number().int().min(1).max(100),
  customers: z.number().int().min(1).max(2000),
  riderCapacity: z.number().int().min(1).max(10),
  locationIntervalMs: z.number().int().min(500).max(30000),
  offerPollIntervalMs: z.number().int().min(200).max(10000),
  orderArrivalWindowSeconds: z.number().int().min(1).max(600),
  maximumDrainSeconds: z.number().int().min(10).max(600),
  seed: z.number().int().min(1).max(2147483647),
});

const PROFILES = {
  baseline: {
    profile: 'baseline',
    orders: 200,
    riders: 100,
    restaurants: 10,
    customers: 200,
    riderCapacity: 2,
    locationIntervalMs: 5000,
    offerPollIntervalMs: 1000,
    orderArrivalWindowSeconds: 60,
    maximumDrainSeconds: 180,
  },
  evaluation: {
    profile: 'evaluation',
    orders: 300,
    riders: 100,
    restaurants: 10,
    customers: 300,
    riderCapacity: 2,
    locationIntervalMs: 5000,
    offerPollIntervalMs: 1000,
    orderArrivalWindowSeconds: 120,
    maximumDrainSeconds: 180,
  },
  burst: {
    profile: 'burst',
    orders: 100,
    riders: 20,
    restaurants: 3,
    customers: 100,
    riderCapacity: 2,
    locationIntervalMs: 5000,
    offerPollIntervalMs: 1000,
    orderArrivalWindowSeconds: 10,
    maximumDrainSeconds: 180,
  },
};

export function parseSimulatorArgs(argv = process.argv.slice(2)) {
  const raw = {
    profile: 'custom',
    orders: 200,
    riders: 100,
    restaurants: 10,
    customers: 200,
    riderCapacity: 2,
    locationIntervalMs: 5000,
    offerPollIntervalMs: 1000,
    orderArrivalWindowSeconds: 60,
    maximumDrainSeconds: 180,
    seed: 20261226,
  };

  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.+)$/.exec(arg);
    if (!match) {
      throw new Error(`Invalid CLI argument: ${arg}. Expected --key=value`);
    }
    const [, key, val] = match;
    if (key === 'profile') {
      if (!(val in PROFILES)) {
        throw new Error(`Unknown profile: ${val}`);
      }
      Object.assign(raw, PROFILES[val]);
      continue;
    }
    const num = Number(val);
    if (!Number.isFinite(num)) {
      throw new Error(`Non-numeric value for --${key}: ${val}`);
    }
    if (key === 'orders') {
      raw.orders = num;
      if (!argv.some((a) => a.startsWith('--customers='))) {
        raw.customers = num;
      }
    } else if (key === 'riders') raw.riders = num;
    else if (key === 'restaurants') raw.restaurants = num;
    else if (key === 'customers') raw.customers = num;
    else if (key === 'capacity') raw.riderCapacity = num;
    else if (key === 'ping-ms') raw.locationIntervalMs = num;
    else if (key === 'offer-poll-ms') raw.offerPollIntervalMs = num;
    else if (key === 'duration') raw.orderArrivalWindowSeconds = num;
    else if (key === 'drain') raw.maximumDrainSeconds = num;
    else if (key === 'seed') raw.seed = num;
    else throw new Error(`Unknown CLI flag: --${key}`);
  }

  return simConfigSchema.parse(raw);
}

export function createSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
