import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "./auth.js";
import { AppError } from "./error-handler.js";

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
}

/**
 * In-memory per-user sliding-window rate limiter.
 * Must be mounted AFTER requireAuth so keys are derived from the verified Clerk userId.
 */
export const createUserRateLimiter = ({ windowMs, maxRequests }: RateLimitOptions) => {
  const userRequests = new Map<string, number[]>();

  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const key = req.userId || req.ip || "anonymous";
    const now = Date.now();
    const windowStart = now - windowMs;

    const recentTimestamps = (userRequests.get(key) ?? []).filter((ts) => ts > windowStart);

    if (recentTimestamps.length >= maxRequests) {
      const oldestTimestamp = recentTimestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTimestamp + windowMs - now) / 1000));

      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.setHeader("X-RateLimit-Limit", String(maxRequests));
      res.setHeader("X-RateLimit-Remaining", "0");
      res.setHeader("X-RateLimit-Reset", String(Math.ceil((oldestTimestamp + windowMs) / 1000)));

      next(
        new AppError(
          429,
          `Rate limit exceeded. Maximum ${maxRequests} AI requests allowed per ${Math.round(windowMs / 60000)} minute(s). Please retry in ${retryAfterSeconds}s.`,
          "RATE_LIMIT_EXCEEDED",
          { retryAfterSeconds }
        )
      );
      return;
    }

    recentTimestamps.push(now);
    userRequests.set(key, recentTimestamps);

    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(maxRequests - recentTimestamps.length));
    next();
  };
};
