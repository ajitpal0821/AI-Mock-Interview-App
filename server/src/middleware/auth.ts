import type { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { AppError } from "./error-handler.js";

export interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string | null;
}

/**
 * Verifies that Clerk middleware authenticated the incoming Bearer token
 * and attaches the trusted Clerk userId to req.userId.
 *
 * SECURITY: Always derive user identity from this verified JWT — never from req.body or req.query.
 */
export const requireAuth = (
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void => {
  const auth = getAuth(req);

  if (!auth.userId) {
    next(
      new AppError(
        401,
        "Unauthorized. Provide a valid Clerk session token in the Authorization: Bearer <token> header.",
        "UNAUTHORIZED"
      )
    );
    return;
  }

  req.userId = auth.userId;
  req.sessionId = auth.sessionId ?? null;
  next();
};
