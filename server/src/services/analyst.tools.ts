import type { UserAnalyticsSnapshot } from "../repositories/analytics.repo.js";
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
} from "./analytics.service.js";

export interface ToolExecutionResult {
    ok: boolean;
    output?: Record<string, unknown>;
    error?: string;
}

export function executeAnalystTool(
    toolName: string,
    rawArgs: Record<string, unknown> | undefined,
    snapshot: UserAnalyticsSnapshot,
    now: Date = new Date()
): ToolExecutionResult {
    const argsObj = rawArgs ?? {};

    switch (toolName) {
        case "get_interview_history": {
            const parsed = GetInterviewHistoryArgsSchema.safeParse(argsObj);
            if (!parsed.success) {
                return { ok: false, error: `Invalid arguments for get_interview_history: ${parsed.error.message}` };
            }
            return { ok: true, output: getInterviewHistory(snapshot, parsed.data, now) };
        }

        case "compare_interviews": {
            const parsed = CompareInterviewsArgsSchema.safeParse(argsObj);
            if (!parsed.success) {
                return { ok: false, error: `Invalid arguments for compare_interviews: ${parsed.error.message}` };
            }
            return { ok: true, output: compareInterviews(snapshot, parsed.data) };
        }

        case "get_weak_questions": {
            const parsed = GetWeakQuestionsArgsSchema.safeParse(argsObj);
            if (!parsed.success) {
                return { ok: false, error: `Invalid arguments for get_weak_questions: ${parsed.error.message}` };
            }
            return { ok: true, output: getWeakQuestions(snapshot, parsed.data) };
        }

        case "get_topic_performance_summary": {
            const parsed = GetTopicPerformanceArgsSchema.safeParse(argsObj);
            if (!parsed.success) {
                return { ok: false, error: `Invalid arguments for get_topic_performance_summary: ${parsed.error.message}` };
            }
            return { ok: true, output: getTopicPerformanceSummary(snapshot, parsed.data, now) };
        }

        case "get_progress_over_time": {
            const parsed = GetProgressOverTimeArgsSchema.safeParse(argsObj);
            if (!parsed.success) {
                return { ok: false, error: `Invalid arguments for get_progress_over_time: ${parsed.error.message}` };
            }
            return { ok: true, output: getProgressOverTime(snapshot, parsed.data, now) };
        }

        default:
            return {
                ok: false,
                error: `Unknown tool "${toolName}". Available tools: get_interview_history, compare_interviews, get_weak_questions, get_topic_performance_summary, get_progress_over_time.`,
            };
    }
}