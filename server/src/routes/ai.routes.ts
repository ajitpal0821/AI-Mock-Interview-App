import { Router, type RequestHandler } from "express";
import { adminDb } from "../config/firebase-admin.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { createUserRateLimiter, type RateLimitOptions } from "../middleware/rate-limit.js";
import { AppError } from "../middleware/error-handler.js";
import {
  GenerateQuestionsInputSchema,
  EvaluateAnswerInputSchema,
} from "../schemas/ai.schemas.js";
import { geminiService, type GeminiService } from "../services/gemini.service.js";
import { env } from "../config/env.js";

export type OwnershipVerifier = (interviewId: string, userId: string) => Promise<void>;

export const verifyInterviewOwnership: OwnershipVerifier = async (
  interviewId: string,
  userId: string
): Promise<void> => {
  const docSnap = await adminDb.collection("interviews").doc(interviewId).get();

  if (!docSnap.exists) {
    throw new AppError(404, "Interview scenario not found.", "SCENARIO_NOT_FOUND");
  }

  const ownerId = docSnap.data()?.userId;
  if (ownerId !== userId) {
    throw new AppError(
      403,
      "Forbidden. You do not have permission to access this interview scenario.",
      "FORBIDDEN"
    );
  }
};

export interface AiRoutesDeps {
  authMiddleware?: RequestHandler;
  rateLimitOptions?: RateLimitOptions;
  service?: GeminiService;
  ownershipVerifier?: OwnershipVerifier;
}

export const createAiRouter = (deps: AiRoutesDeps = {}) => {
  const router = Router();
  const authMiddleware = deps.authMiddleware ?? requireAuth;
  const rateLimiter = createUserRateLimiter(
    deps.rateLimitOptions ?? {
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      maxRequests: env.RATE_LIMIT_MAX_REQUESTS,
    }
  );
  const service = deps.service ?? geminiService;
  const checkOwnership = deps.ownershipVerifier ?? verifyInterviewOwnership;

  // Enforce Clerk JWT authentication first, then per-user rate limiting
  router.use(authMiddleware, rateLimiter);

  /**
   * POST /api/ai/generate-questions
   * Generates 5 structured technical interview questions + benchmark answers.
   */
  router.post("/generate-questions", async (req: AuthenticatedRequest, res) => {
    const input = GenerateQuestionsInputSchema.parse(req.body);
    const questions = await service.generateQuestions(input, req.userId!);
    res.status(200).json({ questions });
  });

  /**
   * POST /api/ai/evaluate-answer
   * Evaluates a user's spoken/typed answer against the benchmark answer.
   * When interviewId is provided, verifies the authenticated user owns that scenario.
   */
  router.post("/evaluate-answer", async (req: AuthenticatedRequest, res) => {
    const input = EvaluateAnswerInputSchema.parse(req.body);

    if (input.interviewId) {
      await checkOwnership(input.interviewId, req.userId!);
    }

    const evaluation = await service.evaluateAnswer(input, req.userId!);
    res.status(200).json({ evaluation });
  });

  return router;
};

export default createAiRouter();
