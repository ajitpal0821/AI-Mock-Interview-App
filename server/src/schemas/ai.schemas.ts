import { z } from "zod";
import { Type, type Schema } from "@google/genai";

/* -------------------- 1. QUESTION GENERATION -------------------- */

export const GenerateQuestionsInputSchema = z.object({
  position: z.string().trim().min(1, "Position is required").max(100),
  description: z.string().trim().min(10, "Description must be at least 10 characters").max(2000),
  experience: z.coerce.number().min(0, "Experience must be 0 or more").max(50),
  techStack: z.string().trim().min(1, "Tech stack is required").max(500),
});

export const QuestionItemSchema = z.object({
  question: z.string().trim().min(5),
  answer: z.string().trim().min(10),
  topic: z.string().trim().min(2).max(80).optional(),
});

export const GeneratedQuestionsOutputSchema = z.array(QuestionItemSchema).min(1).max(10);

export type GenerateQuestionsInput = z.infer<typeof GenerateQuestionsInputSchema>;
export type GeneratedQuestion = z.infer<typeof QuestionItemSchema>;

export const geminiQuestionsResponseSchema: Schema = {
  type: Type.ARRAY,
  description: "Exactly 5 technical interview questions with concise topic tags and structured benchmark answers.",
  items: {
    type: Type.OBJECT,
    properties: {
      topic: {
        type: Type.STRING,
        description:
          "Concise 2-4 word technical topic tag (e.g., 'React Hooks', 'JavaScript Closures', 'Node.js Event Loop', 'Database Indexing', 'AWS Networking').",
      },
      question: {
        type: Type.STRING,
        description: "A realistic technical interview question calibrated to the role.",
      },
      answer: {
        type: Type.STRING,
        description: "A clear, structured, professional benchmark answer.",
      },
    },
    required: ["topic", "question", "answer"],
  },
};

/* -------------------- 2. ANSWER EVALUATION -------------------- */

export const EvaluateAnswerInputSchema = z.object({
  interviewId: z.string().trim().min(1).optional(),
  question: z.string().trim().min(5, "Question is required").max(2000),
  idealAnswer: z.string().trim().min(5, "Benchmark answer is required").max(5000),
  userAnswer: z
    .string()
    .trim()
    .min(30, "Answer must be at least 30 characters for accurate evaluation")
    .max(10000),
});

export const EvaluationOutputSchema = z.object({
  ratings: z.number().min(1).max(10),
  feedback: z.string().trim().min(5),
});

export type EvaluateAnswerInput = z.infer<typeof EvaluateAnswerInputSchema>;
export type EvaluationOutput = z.infer<typeof EvaluationOutputSchema>;

export const geminiEvaluationResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    ratings: {
      type: Type.NUMBER,
      description: "Objective score from 1 to 10.",
    },
    feedback: {
      type: Type.STRING,
      description: "Concise, constructive, and actionable evaluation feedback.",
    },
  },
  required: ["ratings", "feedback"],
};
