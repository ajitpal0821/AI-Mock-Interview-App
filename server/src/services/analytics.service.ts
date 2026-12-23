import {
    normalizeTechStack,
    type AnswerAttemptRecord,
    type HydratedInterview,
} from "../schemas/firestore.schemas.js";
import type { UserAnalyticsSnapshot } from "../repositories/analytics.repo.js";
import type {
    CompareInterviewsArgs,
    GetInterviewHistoryArgs,
    GetProgressOverTimeArgs,
    GetTopicPerformanceArgs,
    GetWeakQuestionsArgs,
} from "../schemas/analytics.schemas.js";

const round1 = (n: number): number => Math.round(n * 10) / 10;

const truncate = (text: string, max = 260): string =>
    text.length <= max ? text : `${text.slice(0, max - 3)}...`;

function getCutoffIso(daysBack: number, now: Date): string {
    return new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000).toISOString();
}

function matchesTechFilter(techStackNormalized: string[], rawTechStack: string, filter: string): boolean {
    const normalizedFilter = normalizeTechStack(filter);
    const needle = normalizedFilter[0] ?? filter.trim().toLowerCase();
    if (!needle) return true;

    return (
        techStackNormalized.some((t) => t === needle || t.includes(needle)) ||
        rawTechStack.toLowerCase().includes(needle)
    );
}

function resolveTopicForAttempt(
    attempt: AnswerAttemptRecord,
    interview?: HydratedInterview
): string {
    if (attempt.topic?.trim()) return attempt.topic.trim();

    const matchedQ = interview?.questions.find((q) => q.question === attempt.question);
    if (matchedQ?.topic?.trim()) return matchedQ.topic.trim();

    const fallbackTech =
        attempt.techStackNormalized?.[0] ?? interview?.techStackNormalized?.[0];
    return fallbackTech ? `${fallbackTech} (General)` : "General / Untagged";
}

function matchesTopicOrTech(
    attempt: AnswerAttemptRecord,
    interview: HydratedInterview | undefined,
    queryStr: string
): boolean {
    const normalizedTokens = normalizeTechStack(queryStr);
    const needle = normalizedTokens[0] ?? queryStr.trim().toLowerCase();
    const rawNeedle = queryStr.trim().toLowerCase();

    const topic = resolveTopicForAttempt(attempt, interview).toLowerCase();
    const techs = attempt.techStackNormalized ?? interview?.techStackNormalized ?? [];
    const rawStack = (interview?.techStack ?? "").toLowerCase();
    const questionText = attempt.question.toLowerCase();

    return (
        topic.includes(rawNeedle) ||
        topic.includes(needle) ||
        techs.some((t) => t === needle || t.includes(needle)) ||
        rawStack.includes(rawNeedle) ||
        questionText.includes(rawNeedle)
    );
}

/* -------------------- TOOL 1: getInterviewHistory -------------------- */

export function getInterviewHistory(
    snapshot: UserAnalyticsSnapshot,
    args: GetInterviewHistoryArgs,
    now: Date = new Date()
) {
    const cutoffIso = args.daysBack ? getCutoffIso(args.daysBack, now) : null;

    // Group active answers by mockIdRef
    const activeByInterview = new Map<string, number[]>();
    for (const ans of snapshot.activeAnswers) {
        const arr = activeByInterview.get(ans.mockIdRef) ?? [];
        arr.push(ans.aiRating);
        activeByInterview.set(ans.mockIdRef, arr);
    }

    // Fallback: latest attempt per question if active answers were soft-archived via Clear & Retake
    const attemptsByInterview = new Map<string, AnswerAttemptRecord[]>();
    for (const att of snapshot.allAttempts) {
        const arr = attemptsByInterview.get(att.mockIdRef) ?? [];
        arr.push(att);
        attemptsByInterview.set(att.mockIdRef, arr);
    }

    const summaries = snapshot.interviews
        .filter((interview) => {
            if (cutoffIso && interview.createdAtIso && interview.createdAtIso < cutoffIso) {
                return false;
            }
            if (
                args.techStackFilter &&
                !matchesTechFilter(interview.techStackNormalized, interview.techStack, args.techStackFilter)
            ) {
                return false;
            }
            return true;
        })
        .map((interview) => {
            const activeRatings = activeByInterview.get(interview.id) ?? [];
            const allInterviewAttempts = attemptsByInterview.get(interview.id) ?? [];

            let ratingsToAverage = activeRatings;
            let status: "active" | "archived_only" | "unattempted" = "active";

            if (activeRatings.length === 0 && allInterviewAttempts.length > 0) {
                // Compute latest attempt per question for archived interviews
                const latestByQ = new Map<string, AnswerAttemptRecord>();
                for (const att of allInterviewAttempts) {
                    latestByQ.set(att.question, att);
                }
                ratingsToAverage = [...latestByQ.values()].map((a) => a.aiRating);
                status = "archived_only";
            } else if (activeRatings.length === 0) {
                status = "unattempted";
            }

            const averageScore =
                ratingsToAverage.length > 0
                    ? round1(ratingsToAverage.reduce((s, r) => s + r, 0) / ratingsToAverage.length)
                    : null;

            return {
                interviewId: interview.id,
                position: interview.position,
                experience: interview.experience,
                techStack: interview.techStack,
                techStackNormalized: interview.techStackNormalized,
                createdAt: interview.createdAtIso,
                totalQuestions: interview.questions.length,
                answeredCount: ratingsToAverage.length,
                totalAttemptsRecorded: allInterviewAttempts.length,
                averageScore,
                status,
            };
        })
        .filter((item) => args.includeUnattempted || item.answeredCount > 0)
        .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

    return {
        totalMatchingInterviews: summaries.length,
        interviews: summaries.slice(0, args.limit),
    };
}

/* -------------------- TOOL 2: compareInterviews -------------------- */

export function compareInterviews(
    snapshot: UserAnalyticsSnapshot,
    args: CompareInterviewsArgs
) {
    const interviewMap = new Map(snapshot.interviews.map((i) => [i.id, i]));

    const sessions = args.interviewIds
        .map((id) => interviewMap.get(id))
        .filter((i): i is HydratedInterview => Boolean(i))
        .map((interview) => {
            const answers = snapshot.activeAnswers.filter((a) => a.mockIdRef === interview.id);
            const attempts = snapshot.allAttempts.filter((a) => a.mockIdRef === interview.id);

            // Use active answers if present; otherwise latest attempt per question
            const effectiveRecords =
                answers.length > 0
                    ? answers.map((a) => ({
                        question: a.question,
                        topic: a.topic ?? interview.questions.find((q) => q.question === a.question)?.topic ?? "General",
                        aiRating: a.aiRating,
                        aiFeedback: truncate(a.aiFeedback, 180),
                        attemptNumber: a.attemptNumber,
                    }))
                    : (() => {
                        const latest = new Map<string, AnswerAttemptRecord>();
                        for (const att of attempts) latest.set(att.question, att);
                        return [...latest.values()].map((a) => ({
                            question: a.question,
                            topic: resolveTopicForAttempt(a, interview),
                            aiRating: a.aiRating,
                            aiFeedback: truncate(a.aiFeedback, 180),
                            attemptNumber: a.attemptNumber,
                        }));
                    })();

            const averageScore =
                effectiveRecords.length > 0
                    ? round1(effectiveRecords.reduce((s, r) => s + r.aiRating, 0) / effectiveRecords.length)
                    : null;

            return {
                interviewId: interview.id,
                position: interview.position,
                techStack: interview.techStack,
                createdAt: interview.createdAtIso,
                answeredCount: effectiveRecords.length,
                averageScore,
                questions: effectiveRecords,
            };
        })
        .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));

    const scored = sessions.filter((s) => s.averageScore !== null);
    const scoreDelta =
        scored.length >= 2
            ? round1(scored[scored.length - 1].averageScore! - scored[0].averageScore!)
            : null;

    const sortedByScore = [...scored].sort((a, b) => a.averageScore! - b.averageScore!);

    return {
        comparedCount: sessions.length,
        missingInterviewIds: args.interviewIds.filter((id) => !interviewMap.has(id)),
        scoreDeltaFirstToLatest: scoreDelta,
        weakestSessionId: sortedByScore[0]?.interviewId ?? null,
        strongestSessionId: sortedByScore[sortedByScore.length - 1]?.interviewId ?? null,
        sessions,
    };
}

/* -------------------- TOOL 3: getWeakQuestions -------------------- */

export function getWeakQuestions(
    snapshot: UserAnalyticsSnapshot,
    args: GetWeakQuestionsArgs
) {
    const interviewMap = new Map(snapshot.interviews.map((i) => [i.id, i]));

    // Evaluate latest attempt per (mockIdRef, question) so fixed questions aren't misreported as still weak
    const latestByQuestion = new Map<string, AnswerAttemptRecord>();
    for (const att of snapshot.allAttempts) {
        latestByQuestion.set(`${att.mockIdRef}::${att.question}`, att);
    }

    const weak = [...latestByQuestion.values()]
        .filter((att) => att.aiRating <= args.maxRating)
        .filter((att) => {
            if (!args.topicOrTech) return true;
            return matchesTopicOrTech(att, interviewMap.get(att.mockIdRef), args.topicOrTech);
        })
        .sort((a, b) => a.aiRating - b.aiRating || b.recordedAtIso.localeCompare(a.recordedAtIso))
        .slice(0, args.limit)
        .map((att) => {
            const interview = interviewMap.get(att.mockIdRef);
            return {
                interviewId: att.mockIdRef,
                position: interview?.position ?? "Unknown Role",
                topic: resolveTopicForAttempt(att, interview),
                question: att.question,
                aiRating: att.aiRating,
                attemptNumber: att.attemptNumber,
                aiFeedback: truncate(att.aiFeedback, 240),
                recordedAt: att.recordedAtIso,
            };
        });

    return {
        thresholdMaxRating: args.maxRating,
        totalWeakQuestionsFound: weak.length,
        questions: weak,
    };
}

/* -------------------- TOOL 4: getTopicPerformanceSummary -------------------- */

export function getTopicPerformanceSummary(
    snapshot: UserAnalyticsSnapshot,
    args: GetTopicPerformanceArgs,
    now: Date = new Date()
) {
    const interviewMap = new Map(snapshot.interviews.map((i) => [i.id, i]));
    const cutoffIso = args.daysBack ? getCutoffIso(args.daysBack, now) : null;

    const filtered = snapshot.allAttempts.filter(
        (att) => !cutoffIso || att.recordedAtIso >= cutoffIso
    );

    const byTopic = new Map<
        string,
        { ratings: number[]; latestRating: number; latestAt: string }
    >();

    let untaggedCount = 0;

    for (const att of filtered) {
        const interview = interviewMap.get(att.mockIdRef);
        if (!att.topic && !interview?.questions.find((q) => q.question === att.question)?.topic) {
            untaggedCount += 1;
        }

        const topicKey = resolveTopicForAttempt(att, interview);
        const bucket = byTopic.get(topicKey) ?? {
            ratings: [],
            latestRating: att.aiRating,
            latestAt: att.recordedAtIso,
        };

        bucket.ratings.push(att.aiRating);
        if (att.recordedAtIso >= bucket.latestAt) {
            bucket.latestRating = att.aiRating;
            bucket.latestAt = att.recordedAtIso;
        }
        byTopic.set(topicKey, bucket);
    }

    const topics = [...byTopic.entries()]
        .filter(([, b]) => b.ratings.length >= args.minAttempts)
        .map(([topic, b]) => ({
            topic,
            attemptCount: b.ratings.length,
            averageScore: round1(b.ratings.reduce((s, r) => s + r, 0) / b.ratings.length),
            lowestScore: Math.min(...b.ratings),
            highestScore: Math.max(...b.ratings),
            latestScore: b.latestRating,
        }))
        .sort((a, b) => a.averageScore - b.averageScore);

    return {
        totalAttemptsAnalyzed: filtered.length,
        untaggedLegacyAttemptsCount: untaggedCount,
        weakestTopics: topics.slice(0, 5),
        strongestTopics: [...topics].reverse().slice(0, 5),
        allTopics: topics,
    };
}

/* -------------------- TOOL 5: getProgressOverTime -------------------- */

export function getProgressOverTime(
    snapshot: UserAnalyticsSnapshot,
    args: GetProgressOverTimeArgs,
    now: Date = new Date()
) {
    const interviewMap = new Map(snapshot.interviews.map((i) => [i.id, i]));
    const cutoffIso = getCutoffIso(args.daysBack, now);

    const matching = snapshot.allAttempts
        .filter((att) => att.recordedAtIso >= cutoffIso)
        .filter((att) => {
            if (!args.topicOrTech) return true;
            return matchesTopicOrTech(att, interviewMap.get(att.mockIdRef), args.topicOrTech);
        })
        .sort((a, b) => a.recordedAtIso.localeCompare(b.recordedAtIso));

    const dataPoints = matching.map((att) => {
        const interview = interviewMap.get(att.mockIdRef);
        return {
            date: att.recordedAtIso.slice(0, 10),
            recordedAt: att.recordedAtIso,
            interviewId: att.mockIdRef,
            position: interview?.position ?? "Unknown Role",
            topic: resolveTopicForAttempt(att, interview),
            attemptNumber: att.attemptNumber,
            score: att.aiRating,
        };
    });

    if (dataPoints.length < 2) {
        return {
            topicOrTech: args.topicOrTech ?? "overall",
            daysBack: args.daysBack,
            attemptCount: dataPoints.length,
            earlyAverage: dataPoints[0]?.score ?? null,
            recentAverage: dataPoints[0]?.score ?? null,
            delta: null,
            trend: "insufficient_data" as const,
            dataPoints,
        };
    }

    const midpoint = Math.floor(dataPoints.length / 2);
    const earlySlice = dataPoints.slice(0, midpoint);
    const recentSlice = dataPoints.slice(midpoint);

    const earlyAverage = round1(
        earlySlice.reduce((s, p) => s + p.score, 0) / earlySlice.length
    );
    const recentAverage = round1(
        recentSlice.reduce((s, p) => s + p.score, 0) / recentSlice.length
    );
    const delta = round1(recentAverage - earlyAverage);

    const trend =
        delta >= 0.5 ? "improving" : delta <= -0.5 ? "declining" : "stable";

    return {
        topicOrTech: args.topicOrTech ?? "overall",
        daysBack: args.daysBack,
        attemptCount: dataPoints.length,
        earlyAverage,
        recentAverage,
        delta,
        trend,
        dataPoints,
    };
}