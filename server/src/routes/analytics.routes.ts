import { Router } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { analyticsRepo } from "../repositories/analytics.repo.js";
import {
    CompareInterviewsArgsSchema,
    GetInterviewHistoryArgsSchema,
    GetProgressOverTimeArgsSchema,
    GetTopicPerformanceArgsSchema,
    GetWeakQuestionsArgsSchema,
} from "../schemas/analytics.schemas.js";
import {
    compareInterviews,
    getInterviewHistory,
    getProgressOverTime,
    getTopicPerformanceSummary,
    getWeakQuestions,
} from "../services/analytics.service.js";

const router = Router();
router.use(requireAuth);

router.get("/history", async (req: AuthenticatedRequest, res) => {
    const args = GetInterviewHistoryArgsSchema.parse({
        techStackFilter: req.query.techStackFilter,
        limit: req.query.limit,
        daysBack: req.query.daysBack,
        includeUnattempted: req.query.includeUnattempted === "true",
    });
    const snapshot = await analyticsRepo.getUserSnapshot(req.userId!);
    res.json(getInterviewHistory(snapshot, args));
});

router.post("/compare", async (req: AuthenticatedRequest, res) => {
    const args = CompareInterviewsArgsSchema.parse(req.body);
    const snapshot = await analyticsRepo.getUserSnapshot(req.userId!);
    res.json(compareInterviews(snapshot, args));
});

router.get("/weak-questions", async (req: AuthenticatedRequest, res) => {
    const args = GetWeakQuestionsArgsSchema.parse({
        maxRating: req.query.maxRating,
        topicOrTech: req.query.topicOrTech,
        limit: req.query.limit,
    });
    const snapshot = await analyticsRepo.getUserSnapshot(req.userId!);
    res.json(getWeakQuestions(snapshot, args));
});

router.get("/topics", async (req: AuthenticatedRequest, res) => {
    const args = GetTopicPerformanceArgsSchema.parse({
        daysBack: req.query.daysBack,
        minAttempts: req.query.minAttempts,
    });
    const snapshot = await analyticsRepo.getUserSnapshot(req.userId!);
    res.json(getTopicPerformanceSummary(snapshot, args));
});

router.get("/progress", async (req: AuthenticatedRequest, res) => {
    const args = GetProgressOverTimeArgsSchema.parse({
        topicOrTech: req.query.topicOrTech,
        daysBack: req.query.daysBack,
    });
    const snapshot = await analyticsRepo.getUserSnapshot(req.userId!);
    res.json(getProgressOverTime(snapshot, args));
});

export default router;