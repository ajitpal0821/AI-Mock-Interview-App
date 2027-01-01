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
    /**
 * POST /api/analyst/chat/stream
 * Streams live tool-execution status and token-by-token Gemini responses over SSE.
 */
    router.post("/chat/stream", async (req: AuthenticatedRequest, res) => {
        // 1. Validate BEFORE setting SSE headers (so invalid body returns standard HTTP 400)
        const payload = AnalystChatRequestSchema.parse(req.body);

        // 2. Open SSE stream
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no"); // Disables Nginx/proxy buffering in prod
        res.flushHeaders();

        const abortController = new AbortController();

        // Use res.on("close") (NOT req.on("close"), which fires early on POST body end in Node 18+)
        res.on("close", () => {
            if (!res.writableEnded) {
                abortController.abort();
            }
        });

        const writeSse = (event: string, data: unknown) => {
            if (res.writableEnded || abortController.signal.aborted) return;
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        try {
            if (service.chatStream) {
                await service.chatStream(
                    req.userId!,
                    payload,
                    (evt) => {
                        const { type, ...rest } = evt;
                        writeSse(type, rest);
                    },
                    abortController.signal
                );
            } else {
                // Graceful fallback if an injected service only implements chat()
                const result = await service.chat(req.userId!, payload);
                writeSse("token", { text: result.answer });
                writeSse("done", result);
            }
        } catch (error) {
            if (!abortController.signal.aborted) {
                const message =
                    error instanceof Error
                        ? error.message
                        : "An error occurred while streaming your analysis.";
                writeSse("error", { message });
            }
        } finally {
            if (!res.writableEnded) {
                res.end();
            }
        }
    });

    return router;
};

export default createAnalystRouter();