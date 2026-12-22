import {
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  type Schema,
} from "@google/genai";
import { z } from "zod";
import { env } from "../config/env.js";
import { AppError } from "../middleware/error-handler.js";
import {
  GeneratedQuestionsOutputSchema,
  EvaluationOutputSchema,
  geminiQuestionsResponseSchema,
  geminiEvaluationResponseSchema,
  type GenerateQuestionsInput,
  type GeneratedQuestion,
  type EvaluateAnswerInput,
  type EvaluationOutput,
} from "../schemas/ai.schemas.js";

const SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
];

const INFERENCE_PROFILES = {
  generation: {
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    maxOutputTokens: 4096,
  },
  evaluation: {
    temperature: 0.15,
    topP: 0.8,
    topK: 20,
    maxOutputTokens: 1024,
  },
} as const;

const CANDIDATE_MODELS = [
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
];

let geminiClient: GoogleGenAI | null = null;
const getGeminiClient = (): GoogleGenAI => {
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  }
  return geminiClient;
};

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Gemini request timed out after ${ms}ms`);
    this.name = "TimeoutError";
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface StructuredGenerationOptions<T> {
  task: "generate_questions" | "evaluate_answer";
  profile: keyof typeof INFERENCE_PROFILES;
  systemInstruction: string;
  prompt: string;
  responseSchema: Schema;
  zodSchema: z.ZodType<T>;
  userId: string;
}

async function runStructuredGeneration<T>(options: StructuredGenerationOptions<T>): Promise<T> {
  const ai = getGeminiClient();
  const profileConfig = INFERENCE_PROFILES[options.profile];

  let lastError: unknown = null;
  let allTimedOut = true;

  for (const modelName of CANDIDATE_MODELS) {
    const startTime = Date.now();
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: modelName,
          contents: options.prompt,
          config: {
            ...profileConfig,
            systemInstruction: options.systemInstruction,
            responseMimeType: "application/json",
            responseSchema: options.responseSchema,
            safetySettings: SAFETY_SETTINGS,
          },
        }),
        env.GEMINI_TIMEOUT_MS
      );

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error(`Model "${modelName}" returned an empty response.`);
      }

      const parsedJson: unknown = JSON.parse(rawText);
      const validated = options.zodSchema.safeParse(parsedJson);

      if (!validated.success) {
        throw new Error(`Structured output validation failed: ${validated.error.message}`);
      }

      console.info(
        JSON.stringify({
          event: "gemini_call_success",
          task: options.task,
          userId: options.userId,
          model: modelName,
          latencyMs: Date.now() - startTime,
          inputTokens: response.usageMetadata?.promptTokenCount ?? null,
          outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
        })
      );

      return validated.data;
    } catch (err) {
      if (!(err instanceof TimeoutError)) {
        allTimedOut = false;
      }
      lastError = err;

      console.warn(
        JSON.stringify({
          event: "gemini_model_fallback",
          task: options.task,
          model: modelName,
          latencyMs: Date.now() - startTime,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  if (allTimedOut) {
    throw new AppError(
      504,
      "The AI service took too long to respond. Please try again.",
      "AI_TIMEOUT"
    );
  }

  throw new AppError(
    502,
    "Unable to generate a valid AI response right now. Please try again shortly.",
    "AI_PROVIDER_ERROR",
    env.NODE_ENV === "development" && lastError instanceof Error
      ? { cause: lastError.message }
      : undefined
  );
}

export interface GeminiService {
  generateQuestions(input: GenerateQuestionsInput, userId: string): Promise<GeneratedQuestion[]>;
  evaluateAnswer(input: EvaluateAnswerInput, userId: string): Promise<EvaluationOutput>;
}

export const geminiService: GeminiService = {
  generateQuestions(input: GenerateQuestionsInput, userId: string): Promise<GeneratedQuestion[]> {
    const prompt = `
Generate EXACTLY 5 technical interview questions with a specific topic tag and detailed benchmark answer for each.

Job Information:
- Job Position: ${input.position}
- Job Description: ${input.description}
- Years of Experience Required: ${input.experience}
- Tech Stack: ${input.techStack}

Requirements:
- Assign each question a concise, specific 2-4 word "topic" tag (e.g., "React Hooks", "JavaScript Closures", "Node.js Event Loop", "Database Indexing", "AWS Networking").
- Cover distinct technical areas relevant to the tech stack and role.
- Keep answers clear, structured, accurate, and calibrated to ${input.experience} years of experience.
`.trim();

    return runStructuredGeneration({
      task: "generate_questions",
      profile: "generation",
      systemInstruction:
        "You are an experienced technical interviewer. Produce realistic, role-calibrated technical interview questions with concise topic tags and clear benchmark answers strictly matching the requested JSON schema.",
      prompt,
      responseSchema: geminiQuestionsResponseSchema,
      zodSchema: GeneratedQuestionsOutputSchema,
      userId,
    });
  },

  evaluateAnswer(input: EvaluateAnswerInput, userId: string): Promise<EvaluationOutput> {
    const prompt = `
Evaluate the candidate's spoken answer against the question and benchmark answer.
Minor speech-to-text transcription typos should not be penalized when technical intent is clear.

Question:
${input.question}

Correct Benchmark Answer:
${input.idealAnswer}

Candidate Answer:
${input.userAnswer}
`.trim();

    return runStructuredGeneration({
      task: "evaluate_answer",
      profile: "evaluation",
      systemInstruction:
        "You are an objective technical interviewer grading candidate answers on a 1 to 10 scale with concise, constructive, actionable feedback. Strictly follow the JSON schema.",
      prompt,
      responseSchema: geminiEvaluationResponseSchema,
      zodSchema: EvaluationOutputSchema,
      userId,
    });
  },
};
