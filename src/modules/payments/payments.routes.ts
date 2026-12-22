import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { processPaymentWebhook } from './payments.service.js';
import { verifyWebhookSignature } from './payments.signature.js';
import { paymentWebhookSchema } from './payments.validation.js';

export function createPaymentsRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.post('/webhook', async (req: Request, res: Response, next: NextFunction) => {
    try {
      verifyWebhookSignature({
        secret: config.PAYMENT_WEBHOOK_SECRET,
        signatureHeader: req.header('x-signature'),
        rawBody: req.rawBody,
        toleranceSeconds: config.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
      });

      const input = paymentWebhookSchema.parse(req.body);
      const result = await processPaymentWebhook(pool, input);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
