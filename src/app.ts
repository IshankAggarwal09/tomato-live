import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { Env } from './config/env.js';
import { checkDatabaseHealth } from './db/health.js';
import { getPool } from './db/pool.js';
import { openApiSpec } from './docs/openapi.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createEvalRouter } from './modules/eval/eval.routes.js';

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

  // Relax CSP for Swagger UI inline scripts/styles while keeping Helmet defaults elsewhere.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
        },
      },
    }),
  );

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

  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  if (config.DATABASE_URL) {
    const pool = getPool(config);
    app.use('/api/auth', createAuthRouter(config, pool));
    app.use('/api/eval', createEvalRouter(config, pool));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
