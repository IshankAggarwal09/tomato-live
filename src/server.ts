import 'dotenv/config';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { closePool } from './db/pool.js';
import { logger } from './lib/logger.js';

const app = createApp(env);

const server = app.listen(env.PORT, env.HOST, () => {
  logger.info(
    { port: env.PORT, host: env.HOST, env: env.NODE_ENV },
    'TOMATO LIVE server listening',
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'Shutdown signal received, closing HTTP server');
  server.close(async (err) => {
    if (err) {
      logger.error({ err }, 'Error during HTTP server shutdown');
      process.exit(1);
    }
    try {
      await closePool();
      logger.info('HTTP server and database pool closed cleanly');
      process.exit(0);
    } catch (poolErr) {
      logger.error({ err: poolErr }, 'Error closing database pool');
      process.exit(1);
    }
  });

  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
