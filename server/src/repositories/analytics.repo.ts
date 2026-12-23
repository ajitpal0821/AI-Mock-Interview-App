import { adminDb } from "../config/firebase-admin.js";
import {
    AnswerAttemptSchema,
    getOrderedAttempts,
    hydrateAnswerDoc,
    hydrateInterviewDoc,
    normalizeTimestampToIso,
    selectActiveAnswers,
    type AnswerAttemptRecord,
    type HydratedAnswer,
    type HydratedInterview,
} from "../schemas/firestore.schemas.js";

export interface UserAnalyticsSnapshot {
    userId: string;
    interviews: HydratedInterview[];
    activeAnswers: HydratedAnswer[];
    allAttempts: AnswerAttemptRecord[];
}

export interface AnalyticsRepository {
    getUserSnapshot(userId: string): Promise<UserAnalyticsSnapshot>;
}

/**
 * Pure helper: combines explicit `answer_attempts` docs with untouched legacy `answers` docs
 * (pre-Phase-2 answers that have no `attemptId` and therefore no row in `answer_attempts` yet).
 */
export function buildUnifiedAttempts(
    userId: string,
    interviews: HydratedInterview[],
    allAnswers: HydratedAnswer[],
    storedAttempts: AnswerAttemptRecord[]
): AnswerAttemptRecord[] {
    const interviewMap = new Map(interviews.map((i) => [i.id, i]));
    const existingAttemptIds = new Set(storedAttempts.map((a) => a.attemptId));
    const combined: AnswerAttemptRecord[] = [...storedAttempts];

    for (const ans of allAnswers) {
        // Only synthesize for untouched legacy docs (Phase 2 docs already exist in answer_attempts)
        if (ans.attemptId) continue;

        const syntheticId = `legacy_${ans.id}_v1`;
        if (existingAttemptIds.has(syntheticId)) continue;

        const parentInterview = interviewMap.get(ans.mockIdRef);
        const matchedQuestion = parentInterview?.questions.find((q) => q.question === ans.question);
        const resolvedTopic = ans.topic ?? matchedQuestion?.topic;
        const resolvedTech =
            ans.techStackNormalized && ans.techStackNormalized.length > 0
                ? ans.techStackNormalized
                : parentInterview?.techStackNormalized;

        combined.push({
            attemptId: syntheticId,
            attemptNumber: 1,
            userId: ans.userId,
            mockIdRef: ans.mockIdRef,
            answerDocId: ans.id,
            question: ans.question,
            correctanswer: ans.correctanswer,
            useranswer: ans.useranswer,
            aiRating: ans.aiRating,
            aiFeedback: ans.aiFeedback,
            ...(resolvedTopic ? { topic: resolvedTopic } : {}),
            ...(resolvedTech?.length ? { techStackNormalized: resolvedTech } : {}),
            recordedAtIso: ans.updatedAtIso ?? ans.createdAtIso ?? new Date(0).toISOString(),
        });
    }

    return getOrderedAttempts(combined, userId);
}

export const analyticsRepo: AnalyticsRepository = {
    async getUserSnapshot(userId: string): Promise<UserAnalyticsSnapshot> {
        if (!userId) {
            throw new Error("userId is required to load analytics snapshot.");
        }

        // 3 parallel queries, ALL strictly scoped to verified Clerk userId
        const [interviewsSnap, answersSnap, attemptsSnap] = await Promise.all([
            adminDb.collection("interviews").where("userId", "==", userId).get(),
            adminDb.collection("answers").where("userId", "==", userId).get(),
            adminDb.collection("answer_attempts").where("userId", "==", userId).get(),
        ]);

        const interviews: HydratedInterview[] = [];
        for (const docSnap of interviewsSnap.docs) {
            try {
                interviews.push(hydrateInterviewDoc(docSnap.id, docSnap.data(), userId));
            } catch (err) {
                console.warn(`[analytics.repo] Skipped malformed interview ${docSnap.id}:`, err);
            }
        }

        const allAnswers: HydratedAnswer[] = [];
        for (const docSnap of answersSnap.docs) {
            try {
                allAnswers.push(hydrateAnswerDoc(docSnap.id, docSnap.data(), userId));
            } catch (err) {
                console.warn(`[analytics.repo] Skipped malformed answer ${docSnap.id}:`, err);
            }
        }

        const storedAttempts: AnswerAttemptRecord[] = [];
        for (const docSnap of attemptsSnap.docs) {
            const raw = docSnap.data();
            if (raw.userId !== userId) continue;

            const parsed = AnswerAttemptSchema.safeParse({
                ...raw,
                recordedAtIso:
                    typeof raw.recordedAtIso === "string"
                        ? raw.recordedAtIso
                        : normalizeTimestampToIso(raw.createdAt) ?? new Date(0).toISOString(),
            });

            if (parsed.success) {
                storedAttempts.push(parsed.data);
            } else {
                console.warn(`[analytics.repo] Skipped malformed attempt ${docSnap.id}`);
            }
        }

        const activeAnswers = selectActiveAnswers(allAnswers, userId);
        const allAttempts = buildUnifiedAttempts(userId, interviews, allAnswers, storedAttempts);

        return {
            userId,
            interviews,
            activeAnswers,
            allAttempts,
        };
    },
};