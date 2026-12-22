import { Router } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { isFirebaseAdminReady } from "../config/firebase-admin.js";

const router = Router();

// All routes in this router require a verified Clerk session token
router.use(requireAuth);

/**
 * GET /api/health
 * Protected connectivity check confirming Clerk JWT verification and Firebase Admin initialization.
 */
router.get("/health", (_req: AuthenticatedRequest, res) => {
  res.status(200).json({
    status: "ok",
    service: "mockai-backend",
    authenticated: true,
    firebaseAdmin: isFirebaseAdminReady() ? "initialized" : "not_initialized",
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /api/me
 * Returns the authenticated user's verified Clerk ID.
 */
router.get("/me", (req: AuthenticatedRequest, res) => {
  res.status(200).json({
    userId: req.userId,
    sessionId: req.sessionId ?? null,
  });
});

export default router;
