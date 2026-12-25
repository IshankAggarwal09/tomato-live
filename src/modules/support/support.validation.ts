import { z } from 'zod';

export const supportAskSchema = z.object({
  order_id: z.string().uuid('order_id must be a valid UUID'),
  question: z
    .string()
    .trim()
    .min(1, 'question cannot be empty')
    .max(500, 'question must be at most 500 characters'),
});

export const emptyToolArgsSchema = z.object({}).strict();
