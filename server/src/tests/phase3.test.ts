import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    hydrateAnswerDoc,
    hydrateInterviewDoc,
    type AnswerAttemptRecord,
} from "../schemas/firestore.schemas.js";
import { buildUnifiedAttempts, type UserAnalyticsSnapshot } from "../repositories/analytics.repo.js";
import {
    compareInterviews,
    getInterviewHistory,
    getProgressOverTime,
    getTopicPerformanceSummary,
    getWeakQuestions,
} from "../services/analytics.service.js";

function createMockSnapshot(): UserAnalyticsSnapshot {
    const userId = "user_alice";

    const interviews = [
        // Legacy React interview (no techStackNormalized, no topic tags)
        hydrateInterviewDoc(
            "int_react_1",
            {
                userId,
                position: "Frontend Engineer",
                techStack: "React.js, JS",
                experience: 2,
                questions: [{ question: "Explain closures.", answer: "Lexical scope binding." }],
                createdAt: "2026-12-01T10:00:00.000Z",
            },
            userId
        ),
        // Phase-2 React + Node interview (with topic tags)
        hydrateInterviewDoc(
            "int_react_2",
            {
                userId,
                position: "Senior Frontend Engineer",
                techStack: "React, TypeScript, Node.js",
                techStackNormalized: ["react", "typescript", "node.js"],
                experience: 4,
                questions: [
                    { topic: "React Hooks", question: "Explain useEffect cleanup.", answer: "Prevents leaks." },
                    { topic: "JavaScript Closures", question: "Explain stale closures.", answer: "Captured render values." },
                ],
                createdAt: "2026-12-18T10:00:00.000Z",
            },
            userId
        ),
        // Unattempted scenario (0 answers)
        hydrateInterviewDoc(
            "int_unattempted",
            {
                userId,
                position: "AWS Architect",
                techStack: "AWS, Docker",
                techStackNormalized: ["aws", "docker"],
                experience: 5,
                questions: [{ topic: "AWS Networking", question: "VPC vs NACL?", answer: "Stateful vs stateless." }],
                createdAt: "2026-12-20T10:00:00.000Z",
            },
            userId
        ),
    ];

    // Untouched legacy answer (no attemptId -> must be synthesized into unified attempts)
    const legacyAnswer = hydrateAnswerDoc(
        "ans_legacy_1",
        {
            userId,
            mockIdRef: "int_react_1",
            question: "Explain closures.",
            correctanswer: "Lexical scope binding.",
            useranswer: "Inner function remembers outer variables.",
            aiRating: 5,
            aiFeedback: "Needs deeper lexical environment explanation.",
            createAt: "2026-12-01T10:15:00.000Z",
        },
        userId
    );

    // Phase 2 active answers
    const activeNew1 = hydrateAnswerDoc(
        "ans_new_1",
        {
            userId,
            mockIdRef: "int_react_2",
            question: "Explain useEffect cleanup.",
            correctanswer: "Prevents leaks.",
            useranswer: "Cleanup runs before re-running effect and on unmount.",
            aiRating: 9,
            aiFeedback: "Strong and accurate.",
            topic: "React Hooks",
            techStackNormalized: ["react", "typescript", "node.js"],
            attemptId: "att_2",
            attemptNumber: 1,
            isActive: true,
            createdAt: "2026-12-18T10:10:00.000Z",
        },
        userId
    );

    const activeNew2 = hydrateAnswerDoc(
        "ans_new_2",
        {
            userId,
            mockIdRef: "int_react_2",
            question: "Explain stale closures.",
            correctanswer: "Captured render values.",
            useranswer: "Callbacks capture old state from previous renders.",
            aiRating: 8,
            aiFeedback: "Good improvement on closures.",
            topic: "JavaScript Closures",
            techStackNormalized: ["react", "typescript", "node.js"],
            attemptId: "att_3",
            attemptNumber: 2,
            isActive: true,
            createdAt: "2026-12-18T10:20:00.000Z",
        },
        userId
    );

    const storedAttempts: AnswerAttemptRecord[] = [
        {
            attemptId: "att_2",
            attemptNumber: 1,
            userId,
            mockIdRef: "int_react_2",
            answerDocId: "ans_new_1",
            question: "Explain useEffect cleanup.",
            correctanswer: "Prevents leaks.",
            useranswer: "Cleanup runs before re-running effect and on unmount.",
            aiRating: 9,
            aiFeedback: "Strong and accurate.",
            topic: "React Hooks",
            techStackNormalized: ["react", "typescript", "node.js"],
            recordedAtIso: "2026-12-18T10:10:00.000Z",
        },
        {
            attemptId: "att_3_prev",
            attemptNumber: 1,
            userId,
            mockIdRef: "int_react_2",
            answerDocId: "ans_new_2",
            question: "Explain stale closures.",
            correctanswer: "Captured render values.",
            useranswer: "Old state gets stuck.",
            aiRating: 4,
            aiFeedback: "Too vague.",
            topic: "JavaScript Closures",
            techStackNormalized: ["react", "typescript", "node.js"],
            recordedAtIso: "2026-12-10T10:20:00.000Z",
        },
        {
            attemptId: "att_3",
            attemptNumber: 2,
            userId,
            mockIdRef: "int_react_2",
            answerDocId: "ans_new_2",
            question: "Explain stale closures.",
            correctanswer: "Captured render values.",
            useranswer: "Callbacks capture old state from previous renders.",
            aiRating: 8,
            aiFeedback: "Good improvement on closures.",
            topic: "JavaScript Closures",
            techStackNormalized: ["react", "typescript", "node.js"],
            recordedAtIso: "2026-12-18T10:20:00.000Z",
        },
    ];

    const allAnswers = [legacyAnswer, activeNew1, activeNew2];
    const allAttempts = buildUnifiedAttempts(userId, interviews, allAnswers, storedAttempts);

    return { userId, interviews, activeAnswers: allAnswers, allAttempts };
}

describe("Phase 3 — Deterministic Analytics Service", () => {
    const now = new Date("2026-12-23T00:00:00.000Z");

    it("1. getInterviewHistory filters by techStack, excludes unattempted by default, and sorts newest first", () => {
        const snap = createMockSnapshot();
        const res = getInterviewHistory(
            snap,
            { techStackFilter: "ReactJS", limit: 5, includeUnattempted: false },
            now
        );

        assert.equal(res.totalMatchingInterviews, 2);
        assert.equal(res.interviews[0].interviewId, "int_react_2");
        assert.equal(res.interviews[0].averageScore, 8.5);
        assert.equal(res.interviews[1].interviewId, "int_react_1");
        assert.equal(res.interviews[1].averageScore, 5);
    });

    it("2. compareInterviews computes exact score delta across sessions", () => {
        const snap = createMockSnapshot();
        const res = compareInterviews(snap, { interviewIds: ["int_react_1", "int_react_2"] });

        assert.equal(res.comparedCount, 2);
        assert.equal(res.scoreDeltaFirstToLatest, 3.5); // 8.5 - 5.0
        assert.equal(res.weakestSessionId, "int_react_1");
        assert.equal(res.strongestSessionId, "int_react_2");
    });

    it("3. getWeakQuestions returns only questions whose latest attempt is <= maxRating", () => {
        const snap = createMockSnapshot();
        const res = getWeakQuestions(snap, { maxRating: 6, limit: 10 });

        // "Explain stale closures." improved from 4 -> 8, so only legacy "Explain closures." (5) remains weak!
        assert.equal(res.totalWeakQuestionsFound, 1);
        assert.equal(res.questions[0].question, "Explain closures.");
        assert.equal(res.questions[0].aiRating, 5);
    });

    it("4. getTopicPerformanceSummary ranks weakest to strongest and tracks untagged legacy attempts", () => {
        const snap = createMockSnapshot();
        const res = getTopicPerformanceSummary(snap, { minAttempts: 1 }, now);

        assert.equal(res.totalAttemptsAnalyzed, 4); // 3 stored + 1 synthesized legacy
        assert.equal(res.untaggedLegacyAttemptsCount, 1);
        assert.equal(res.strongestTopics[0].topic, "React Hooks");
        assert.equal(res.strongestTopics[0].averageScore, 9);
    });

    it("5. getProgressOverTime calculates improvement trend across attempts", () => {
        const snap = createMockSnapshot();
        const res = getProgressOverTime(snap, { topicOrTech: "JavaScript", daysBack: 30 }, now);

        assert.equal(res.attemptCount, 3); // 5 (Dec 1) -> 4 (Dec 10) -> 8 (Dec 18)
        assert.equal(res.trend, "improving");
        assert.ok((res.delta ?? 0) > 0);
    });
});