import { z } from 'zod';

export const evalActorsSchema = z
  .object({
    riders: z.number().int().min(0).max(500),
    restaurants: z.number().int().min(0).max(100),
    customers: z.number().int().min(0).max(1000),
    near: z
      .object({
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
      })
      .strict(),
    rider_capacity: z.number().int().min(1).max(10),
  })
  .strict();

export type EvalActorsInput = z.infer<typeof evalActorsSchema>;
