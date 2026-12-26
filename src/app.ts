import path from 'node:path';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Env } from './config/env.js';
import { checkDatabaseHealth } from './db/health.js';
import { getPool } from './db/pool.js';
import { openApiSpec } from './docs/openapi.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createEvalRouter } from './modules/eval/eval.routes.js';
import { createOrdersRouter } from './modules/orders/orders.routes.js';
import { createPaymentsRouter } from './modules/payments/payments.routes.js';
import { createRestaurantsRouter } from './modules/restaurants/restaurants.routes.js';
import { createAdminRouter } from './modules/admin/admin.routes.js';
import { createRidersRouter } from './modules/riders/riders.routes.js';
import { createSupportRouter } from './modules/support/support.routes.js';
import { createTrackingRouter } from './modules/tracking/tracking.routes.js';

export function createApp(config: Env): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(requestIdMiddleware);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.requestId ?? '',
      customProps: (req) => ({ requestId: req.requestId }),
    }),
  );

  app.use(helmet());

  const allowedOrigins = config.CORS_ORIGIN.split(',').map((origin) => origin.trim());
  app.use(
    cors({
      origin: allowedOrigins.includes('*') ? true : allowedOrigins,
      credentials: true,
    }),
  );

  // Capture rawBody buffer for future HMAC-SHA256 payment webhook signature verification.
  app.use(
    express.json({
      limit: config.BODY_LIMIT,
      verify: (req, _res, buf) => {
        (req as Request).rawBody = buf;
      },
    }),
  );

  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      name: 'tomato-live',
      version: '0.1.0',
      status: 'ok',
      docs: '/docs',
      health: '/healthz',
    });
  });

  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok' });
  });

  app.get('/readyz', async (req: Request, res: Response) => {
    if (!config.DATABASE_URL) {
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Database is not configured.',
          request_id: req.requestId ?? 'unknown',
          details: [],
        },
      });
      return;
    }

    const health = await checkDatabaseHealth(getPool(config), config.DB_CONNECTION_TIMEOUT_MS);
    if (!health.ok) {
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Database is unavailable.',
          request_id: req.requestId ?? 'unknown',
          details: [],
        },
      });
      return;
    }

    res.status(200).json({ status: 'ok' });
  });

  app.get('/openapi.json', (_req: Request, res: Response) => {
    res.status(200).json(openApiSpec);
  });

  app.use('/swagger-assets', express.static(path.resolve('public/swagger-assets')));

  const swaggerHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>TOMATO LIVE API — Swagger UI</title>
    <link rel="stylesheet" href="/swagger-assets/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/swagger-assets/swagger-ui-bundle.js"></script>
    <script src="/swagger-assets/swagger-ui-standalone-preset.js"></script>
    <script src="/swagger-assets/swagger-init.js"></script>
  </body>
</html>`;

  app.get(['/docs', '/docs/'], (_req: Request, res: Response) => {
    res.status(200).type('text/html; charset=utf-8').send(swaggerHtml);
  });

  if (config.DATABASE_URL) {
    const pool = getPool(config);
    app.use('/api/auth', createAuthRouter(config, pool));
    app.use('/api/eval', createEvalRouter(config, pool));
    app.use('/api/restaurants', createRestaurantsRouter(config, pool));
    app.use('/api/orders', createOrdersRouter(config, pool));
    app.use('/api/orders', createTrackingRouter(config, pool));
    app.use('/api/payments', createPaymentsRouter(config, pool));
    app.use('/api/admin', createAdminRouter(config, pool));
    app.use('/api/riders', createRidersRouter(config, pool));
    app.use('/api/support', createSupportRouter(config, pool));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
