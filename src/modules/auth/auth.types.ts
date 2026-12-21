export type ActorRole = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';

export const ACTOR_ROLES: readonly ActorRole[] = [
  'CUSTOMER',
  'RESTAURANT',
  'RIDER',
  'ADMIN',
] as const;

export interface JwtClaims {
  sub: string;
  role: ActorRole;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
}

export interface AuthContext {
  actorId: string;
  role: ActorRole;
  riderId?: string;
  restaurantId?: string;
  capacity?: number;
}
