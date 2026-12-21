import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { NotFoundError } from '../../lib/errors.js';
import { createEvalActors } from './eval.service.js';
import { evalActorsSchema } from './eval.validation.js';

export function createEvalRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.post('/actors', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!config.ENABLE_EVAL) {
        throw new NotFoundError('Evaluation endpoint is disabled.');
      }

      const input = evalActorsSchema.parse(req.body);
      const result = await createEvalActors(config, pool, input);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
