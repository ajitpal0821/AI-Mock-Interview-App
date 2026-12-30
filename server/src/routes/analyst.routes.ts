import { Router, type RequestHandler } from "express";
import { env } from "../config/env.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { createUserRateLimiter, type RateLimitOptions } from "../middleware/rate-limit.js";
import { AnalystChatRequestSchema } from "../schemas/analyst.schemas.js";
import { analystService, type AnalystService } from "../services/analyst.service.js";

export interface AnalystRoutesDeps {
    authMiddleware?: RequestHandler;
    rateLimitOptions?: RateLimitOptions;
    service?: AnalystService;
}

export const createAnalystRouter = (deps: AnalystRoutesDeps = {}) => {
    const router = Router();
    const authMiddleware = deps.authMiddleware ?? requireAuth;
    const rateLimiter = createUserRateLimiter(
        deps.rateLimitOptions ?? {
            windowMs: env.RATE_LIMIT_WINDOW_MS,
            maxRequests: env.RATE_LIMIT_MAX_REQUESTS,
        }
    );
    const service = deps.service ?? analystService;

    // Enforce Clerk JWT auth first, then per-user rate limit
    router.use(authMiddleware, rateLimiter);

    /**
     * POST /api/analyst/chat
     * Runs the Gemini Function-Calling Performance Analyst scoped strictly to req.userId.
     */
    router.post("/chat", async (req: AuthenticatedRequest, res) => {
        const payload = AnalystChatRequestSchema.parse(req.body);
        const result = await service.chat(req.userId!, payload);
        res.status(200).json(result);
    });

    return router;
};

export default createAnalystRouter();