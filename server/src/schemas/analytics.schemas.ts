import { z } from "zod";

export const GetInterviewHistoryArgsSchema = z.object({
    techStackFilter: z.string().trim().min(1).max(60).optional(),
    limit: z.coerce.number().int().min(1).max(20).default(5),
    daysBack: z.coerce.number().int().min(1).max(365).optional(),
    includeUnattempted: z.boolean().default(false),
});

export const CompareInterviewsArgsSchema = z.object({
    interviewIds: z.array(z.string().trim().min(1)).min(2).max(5),
});

export const GetWeakQuestionsArgsSchema = z.object({
    maxRating: z.coerce.number().min(1).max(10).default(6),
    topicOrTech: z.string().trim().min(1).max(80).optional(),
    limit: z.coerce.number().int().min(1).max(25).default(10),
});

export const GetTopicPerformanceArgsSchema = z.object({
    daysBack: z.coerce.number().int().min(1).max(365).optional(),
    minAttempts: z.coerce.number().int().min(1).max(20).default(1),
});

export const GetProgressOverTimeArgsSchema = z.object({
    topicOrTech: z.string().trim().min(1).max(80).optional(),
    daysBack: z.coerce.number().int().min(1).max(365).default(30),
});

export type GetInterviewHistoryArgs = z.infer<typeof GetInterviewHistoryArgsSchema>;
export type CompareInterviewsArgs = z.infer<typeof CompareInterviewsArgsSchema>;
export type GetWeakQuestionsArgs = z.infer<typeof GetWeakQuestionsArgsSchema>;
export type GetTopicPerformanceArgs = z.infer<typeof GetTopicPerformanceArgsSchema>;
export type GetProgressOverTimeArgs = z.infer<typeof GetProgressOverTimeArgsSchema>;