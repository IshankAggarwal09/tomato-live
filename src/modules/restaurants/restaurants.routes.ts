import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { NotFoundError } from '../../lib/errors.js';
import { authenticate } from '../auth/auth.middleware.js';

const restaurantIdSchema = z.string().uuid();

interface MenuItemRow {
  id: string;
  sku: string;
  name: string;
  price_minor: number;
  is_available: boolean;
}

export function createRestaurantsRouter(config: Env, pool: Pool): Router {
  const router = Router();

  router.get(
    '/:id/menu',
    authenticate(config, pool),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const restaurantId = restaurantIdSchema.parse(req.params.id);

        const restRes = await pool.query<{ id: string }>(
          'SELECT id FROM restaurants WHERE id = $1',
          [restaurantId],
        );
        if (restRes.rowCount === 0) {
          throw new NotFoundError('Restaurant not found.');
        }

        const { rows } = await pool.query<MenuItemRow>(
          `SELECT id, sku, name, price_minor, is_available
           FROM menu_items
           WHERE restaurant_id = $1 AND is_available = true
           ORDER BY sku ASC`,
          [restaurantId],
        );

        res.status(200).json({
          restaurant_id: restaurantId,
          currency: 'INR',
          items: rows,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
