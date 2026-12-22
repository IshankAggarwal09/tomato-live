import { z } from 'zod';

export const paymentWebhookSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    type: z.literal('payment.succeeded'),
    data: z
      .object({
        order_id: z.string().uuid(),
        amount: z.number().int().positive(),
      })
      .strict(),
  })
  .strict();

export type PaymentWebhookInput = z.infer<typeof paymentWebhookSchema>;
