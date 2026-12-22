import { z } from 'zod';

const orderItemInputSchema = z
  .object({
    sku: z.string().trim().min(1).max(64).optional(),
    menu_item_id: z.string().uuid().optional(),
    quantity: z.number().int().min(1).max(50),
  })
  .strict()
  .refine((item) => (item.sku ? 1 : 0) + (item.menu_item_id ? 1 : 0) === 1, {
    message: 'Each item must specify exactly one of sku or menu_item_id.',
  });

export const createOrderSchema = z
  .object({
    restaurant_id: z.string().uuid(),
    items: z.array(orderItemInputSchema).min(1).max(50),
    delivery_location: z
      .object({
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
      })
      .strict(),
  })
  .strict();

export const updateOrderStatusSchema = z
  .object({
    status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
