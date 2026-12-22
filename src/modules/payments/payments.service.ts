import type { DatabaseError, Pool } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import { appendOrderEvent, findOrderById } from '../orders/orders.repository.js';
import type { PaymentWebhookInput } from './payments.validation.js';

export async function processPaymentWebhook(
  pool: Pool,
  input: PaymentWebhookInput,
): Promise<{ status: 'processed'; order_id: string }> {
  try {
    return await withTransaction(pool, async (client) => {
      const order = await findOrderById(client, input.data.order_id, true);
      if (!order) {
        throw new NotFoundError('Order not found.');
      }

      if (order.status === 'CANCELLED' || order.status === 'DELIVERED') {
        throw new ConflictError(
          'ORDER_NOT_PAYABLE',
          `Cannot process payment for order in ${order.status} status.`,
        );
      }

      if (order.payment_status === 'SUCCEEDED') {
        throw new ConflictError('ORDER_ALREADY_PAID', 'Order has already been paid.');
      }

      if (input.data.amount !== order.total_minor) {
        throw new BadRequestError('Payment amount does not match order total.');
      }

      await client.query(
        `INSERT INTO payment_events (provider_event_id, order_id, event_type, amount_minor, status)
         VALUES ($1, $2, $3, $4, 'PROCESSED')`,
        [input.id, order.id, input.type, input.data.amount],
      );

      const { rows } = await client.query<{ version: number }>(
        `UPDATE orders
         SET payment_status = 'SUCCEEDED', version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING version`,
        [order.id],
      );

      await appendOrderEvent(client, {
        orderId: order.id,
        eventType: 'PAYMENT_SUCCEEDED',
        actorId: null,
        orderVersion: rows[0]!.version,
        payload: { provider_event_id: input.id, amount_minor: input.data.amount },
      });

      return { status: 'processed', order_id: order.id };
    });
  } catch (err) {
    const dbErr = err as DatabaseError;
    if (dbErr?.code === '23505') {
      if (dbErr.constraint === 'payment_events_provider_event_id_key') {
        throw new ConflictError('PAYMENT_EVENT_REPLAY', 'Duplicate payment webhook event.');
      }
      if (dbErr.constraint === 'uq_payment_events_order_succeeded') {
        throw new ConflictError('ORDER_ALREADY_PAID', 'Order has already been paid.');
      }
    }
    throw err;
  }
}
