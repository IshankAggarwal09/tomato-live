import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { withTransaction } from '../../db/transaction.js';
import { signAccessToken } from '../auth/jwt.js';
import { insertEvalFixtures } from './eval.repository.js';
import type { EvalActorsInput } from './eval.validation.js';

export interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

export async function createEvalActors(
  config: Env,
  pool: Pool,
  input: EvalActorsInput,
): Promise<EvalActorsResponse> {
  const created = await withTransaction(pool, (client) => insertEvalFixtures(client, input));

  const [riders, restaurants, customers] = await Promise.all([
    Promise.all(
      created.riders.map(async (r) => ({
        id: r.id,
        token: await signAccessToken(config, { actorId: r.actorId, role: 'RIDER' }),
        capacity: r.capacity,
      })),
    ),
    Promise.all(
      created.restaurants.map(async (r) => ({
        id: r.id,
        token: await signAccessToken(config, { actorId: r.actorId, role: 'RESTAURANT' }),
      })),
    ),
    Promise.all(
      created.customers.map(async (c) => ({
        id: c.id,
        token: await signAccessToken(config, { actorId: c.id, role: 'CUSTOMER' }),
      })),
    ),
  ]);

  return { riders, restaurants, customers };
}
