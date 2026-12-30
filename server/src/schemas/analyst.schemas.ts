import { z } from "zod";
import { Type, type FunctionDeclaration } from "@google/genai";

export const AnalystChatMessageSchema = z.object({
    role: z.enum(["user", "model"]),
    text: z.string().trim().min(1).max(4000),
});

export const AnalystChatRequestSchema = z.object({
    message: z
        .string()
        .trim()
        .min(2, "Please enter a question about your interview performance.")
        .max(1500, "Question must be 1500 characters or fewer."),
    history: z.array(AnalystChatMessageSchema).max(12).default([]),
});

export type AnalystChatMessage = z.infer<typeof AnalystChatMessageSchema>;
export type AnalystChatRequest = z.infer<typeof AnalystChatRequestSchema>;

export type AnalystToolName =
    | "get_interview_history"
    | "compare_interviews"
    | "get_weak_questions"
    | "get_topic_performance_summary"
    | "get_progress_over_time";

/**
 * Gemini Function Declarations for all 5 deterministic analytics tools.
 * SECURITY: Notice `userId` is NEVER exposed as a parameter — it is always injected server-side.
 */
export const ANALYST_TOOL_DECLARATIONS: FunctionDeclaration[] = [
    {
        name: "get_interview_history",
        description:
            "Retrieve the authenticated user's completed interview sessions sorted newest first, with computed overall average scores, dates, roles, and tech stacks. Use this for questions like 'What was my last interview score?' or to find interviewIds before calling compare_interviews.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                techStackFilter: {
                    type: Type.STRING,
                    description: "Optional technology filter (e.g. 'React', 'JavaScript', 'Node.js').",
                },
                limit: {
                    type: Type.INTEGER,
                    description: "Maximum interviews to return (1 to 20, default 5).",
                },
                daysBack: {
                    type: Type.INTEGER,
                    description: "Optional lookback window in days (e.g. 30 for the last month).",
                },
                includeUnattempted: {
                    type: Type.BOOLEAN,
                    description: "Whether to include scenarios with 0 answered questions (default false).",
                },
            },
        },
    },
    {
        name: "compare_interviews",
        description:
            "Compare 2 to 5 specific interview sessions side by side, returning per-session scores, overall score delta from oldest to newest, strongest/weakest sessions, and question-level summaries. Call get_interview_history first to obtain valid interviewIds.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                interviewIds: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: "Array of 2 to 5 interview IDs to compare.",
                },
            },
            required: ["interviewIds"],
        },
    },
    {
        name: "get_weak_questions",
        description:
            "Find individual interview questions where the user's latest score is at or below a rating threshold, sorted from lowest to highest score. Use for 'Which questions did I perform poorly on?' or targeted weakness drills.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                maxRating: {
                    type: Type.NUMBER,
                    description: "Upper rating threshold on a 1-10 scale (default 6).",
                },
                topicOrTech: {
                    type: Type.STRING,
                    description: "Optional topic or technology filter (e.g. 'React Hooks', 'JavaScript').",
                },
                limit: {
                    type: Type.INTEGER,
                    description: "Maximum weak questions to return (1 to 25, default 10).",
                },
            },
        },
    },
    {
        name: "get_topic_performance_summary",
        description:
            "Aggregate average, lowest, highest, and latest scores grouped by technical topic across all attempts, ranked from weakest to strongest. Use for 'What are my weakest technical topics?' or 'What should I prepare next?'.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                daysBack: {
                    type: Type.INTEGER,
                    description: "Optional lookback window in days (omit for all-time history).",
                },
                minAttempts: {
                    type: Type.INTEGER,
                    description: "Minimum attempts required for a topic to be included (default 1).",
                },
            },
        },
    },
    {
        name: "get_progress_over_time",
        description:
            "Compute chronological score progression, early vs. recent average, score delta, and trend ('improving', 'declining', 'stable', or 'insufficient_data') overall or for a specific skill/topic. Use for 'Have I improved in JavaScript over the last month?'.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                topicOrTech: {
                    type: Type.STRING,
                    description: "Optional skill or topic filter (e.g. 'JavaScript', 'React'). Omit for overall trend.",
                },
                daysBack: {
                    type: Type.INTEGER,
                    description: "Lookback window in days (1 to 365, default 30).",
                },
            },
        },
    },
];