export type RateLimitPolicyName = 'support_ask' | 'auth_me' | 'order_create';

export interface RateLimitPolicy {
  name: RateLimitPolicyName;
  maxRequests: number;
  windowSeconds: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetEpochSeconds: number;
  retryAfterSeconds: number;
}
