import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors.js';
import { findActorAuthContext } from './auth.repository.js';
import type { ActorRole } from './auth.types.js';
import { verifyAccessToken } from './jwt.js';

export function authenticate(config: Env, pool: Pool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.header('authorization');
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new UnauthorizedError('Missing or malformed Authorization header.');
      }

      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        throw new UnauthorizedError('Missing access token.');
      }

      const claims = await verifyAccessToken(config, token);
      const actor = await findActorAuthContext(pool, claims.sub);

      if (!actor) {
        throw new UnauthorizedError('Actor not found.');
      }
      if (!actor.isActive) {
        throw new ForbiddenError('Actor account is inactive.');
      }
      if (actor.role !== claims.role) {
        throw new UnauthorizedError('Token role does not match actor role.');
      }
      if (actor.role === 'RIDER' && !actor.riderId) {
        throw new ForbiddenError('Rider profile is inactive or missing.');
      }
      if (actor.role === 'RESTAURANT' && !actor.restaurantId) {
        throw new ForbiddenError('Restaurant profile is inactive or missing.');
      }

      req.auth = {
        actorId: actor.actorId,
        role: actor.role,
        riderId: actor.riderId,
        restaurantId: actor.restaurantId,
        capacity: actor.capacity,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRoles(...allowedRoles: ActorRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    if (!allowedRoles.includes(req.auth.role)) {
      next(new ForbiddenError('Insufficient role permissions.'));
      return;
    }
    next();
  };
}

export function requireRiderOwnership(paramName = 'id') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    if (
      req.auth.role !== 'RIDER' ||
      !req.auth.riderId ||
      req.params[paramName] !== req.auth.riderId
    ) {
      next(new ForbiddenError('You do not own this rider resource.'));
      return;
    }
    next();
  };
}

export function requireRestaurantOwnership(paramName = 'id') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    if (
      req.auth.role !== 'RESTAURANT' ||
      !req.auth.restaurantId ||
      req.params[paramName] !== req.auth.restaurantId
    ) {
      next(new ForbiddenError('You do not own this restaurant resource.'));
      return;
    }
    next();
  };
}

export function requireCustomerOwnership(paramName = 'id') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    if (req.auth.role !== 'CUSTOMER' || req.params[paramName] !== req.auth.actorId) {
      next(new ForbiddenError('You do not own this customer resource.'));
      return;
    }
    next();
  };
}
