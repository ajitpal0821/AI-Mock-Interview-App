import crypto from "node:crypto";
import { z } from "zod";
import { AppError } from "../middleware/error-handler.js";

const TECH_ALIASES: Record<string, string> = {
  reactjs: "react",
  "react.js": "react",
  "react js": "react",
  nodejs: "node.js",
  node: "node.js",
  "node js": "node.js",
  nextjs: "next.js",
  "next js": "next.js",
  expressjs: "express",
  "express.js": "express",
  ts: "typescript",
  js: "javascript",
  ecmascript: "javascript",
  postgres: "postgresql",
  mongo: "mongodb",
  k8s: "kubernetes",
  vuejs: "vue",
  "vue.js": "vue",
  tailwindcss: "tailwind css",
  tailwind: "tailwind css",
  "aws cloud": "aws",
  "amazon web services": "aws",
  gcp: "google cloud",
};

/**
 * Normalizes a free-text techStack string (or array) into clean, deduplicated lowercase tokens.
 * Preserves original `techStack` string separately for backward compatibility.
 */
export function normalizeTechStack(input?: string | string[] | null): string[] {
  if (!input) return [];

  const rawTokens = Array.isArray(input)
    ? input
    : input.split(/[,/;|&]+/);

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const raw of rawTokens) {
    const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!cleaned) continue;

    const canonical = TECH_ALIASES[cleaned] ?? cleaned;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      normalized.push(canonical);
    }
  }

  return normalized;
}

/**
 * Safely normalizes Firestore Timestamp, serialized timestamp object, Date, or ISO string to ISO-8601.
 * Returns null if missing or invalid so legacy docs never throw at runtime.
 */
export function normalizeTimestampToIso(value: unknown): string | null {
  if (!value) return null;

  if (typeof value === "string") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === "function") {
      const d = (obj.toDate as () => Date)();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
    }
    const seconds =
      typeof obj.seconds === "number"
        ? obj.seconds
        : typeof obj._seconds === "number"
          ? obj._seconds
          : null;
    if (seconds !== null) {
      return new Date(seconds * 1000).toISOString();
    }
  }

  return null;
}

/* -------------------- BACKWARD-COMPATIBLE SCHEMAS -------------------- */

export const FirestoreQuestionSchema = z.object({
  question: z.string().min(1),
  answer: z.string().min(1),
  topic: z.string().trim().min(1).max(80).optional(),
});

export const FirestoreInterviewSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  position: z.string().default(""),
  description: z.string().default(""),
  experience: z.coerce.number().default(0),
  techStack: z.string().default(""),
  techStackNormalized: z.array(z.string()).optional(),
  questions: z.array(FirestoreQuestionSchema).default([]),
  createdAt: z.unknown().optional(),
  updatedAt: z.unknown().optional(),
  updateAt: z.unknown().optional(),
});

export const FirestoreAnswerSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  mockIdRef: z.string().min(1),
  question: z.string().min(1),
  correctanswer: z.string().default(""),
  useranswer: z.string().default(""),
  aiFeedback: z.string().default(""),
  aiRating: z.coerce.number().min(0).max(10).default(0),
  topic: z.string().trim().min(1).max(80).optional(),
  techStackNormalized: z.array(z.string()).optional(),
  attemptId: z.string().optional(),
  attemptNumber: z.coerce.number().int().min(1).optional(),
  isActive: z.boolean().optional(),
  archivedAt: z.unknown().optional(),
  createdAt: z.unknown().optional(),
  createAt: z.unknown().optional(),
  updatedAt: z.unknown().optional(),
  updateAt: z.unknown().optional(),
});

export const AnswerAttemptSchema = z.object({
  attemptId: z.string().min(1),
  attemptNumber: z.number().int().min(1),
  userId: z.string().min(1),
  mockIdRef: z.string().min(1),
  answerDocId: z.string().min(1),
  question: z.string().min(1),
  correctanswer: z.string(),
  useranswer: z.string(),
  aiRating: z.number().min(0).max(10),
  aiFeedback: z.string(),
  topic: z.string().optional(),
  techStackNormalized: z.array(z.string()).optional(),
  recordedAtIso: z.string(),
  createdAt: z.unknown().optional(),
});

export type HydratedInterview = z.infer<typeof FirestoreInterviewSchema> & {
  techStackNormalized: string[];
  createdAtIso: string | null;
  updatedAtIso: string | null;
};

export type HydratedAnswer = z.infer<typeof FirestoreAnswerSchema> & {
  isActive: boolean;
  attemptNumber: number;
  createdAtIso: string | null;
  updatedAtIso: string | null;
};

export type AnswerAttemptRecord = z.infer<typeof AnswerAttemptSchema>;

/**
 * Safely hydrates a legacy or Phase-2 interview document.
 * Computes `techStackNormalized` on the fly when absent on legacy docs.
 */
export function hydrateInterviewDoc(
  id: string,
  raw: Record<string, unknown>,
  expectedUserId?: string
): HydratedInterview {
  const parsed = FirestoreInterviewSchema.parse({ id, ...raw });

  if (expectedUserId && parsed.userId !== expectedUserId) {
    throw new AppError(403, "Forbidden. You do not own this interview scenario.", "FORBIDDEN");
  }

  return {
    ...parsed,
    techStackNormalized:
      parsed.techStackNormalized && parsed.techStackNormalized.length > 0
        ? normalizeTechStack(parsed.techStackNormalized)
        : normalizeTechStack(parsed.techStack),
    createdAtIso: normalizeTimestampToIso(parsed.createdAt),
    updatedAtIso: normalizeTimestampToIso(parsed.updatedAt ?? parsed.updateAt),
  };
}

/**
 * Safely hydrates a legacy or Phase-2 answer document.
 * Treats missing `isActive` as `true` and resolves legacy `createAt` / `updateAt` keys.
 */
export function hydrateAnswerDoc(
  id: string,
  raw: Record<string, unknown>,
  expectedUserId?: string
): HydratedAnswer {
  const parsed = FirestoreAnswerSchema.parse({ id, ...raw });

  if (expectedUserId && parsed.userId !== expectedUserId) {
    throw new AppError(403, "Forbidden. You do not own this answer record.", "FORBIDDEN");
  }

  return {
    ...parsed,
    isActive: parsed.isActive !== false,
    attemptNumber: parsed.attemptNumber ?? 1,
    createdAtIso: normalizeTimestampToIso(parsed.createdAt ?? parsed.createAt),
    updatedAtIso: normalizeTimestampToIso(parsed.updatedAt ?? parsed.updateAt),
  };
}

export interface PlanRetakeWriteInput {
  authenticatedUserId: string;
  mockIdRef: string;
  answerDocId: string;
  question: string;
  correctanswer: string;
  useranswer: string;
  aiRating: number;
  aiFeedback: string;
  topic?: string;
  techStackNormalized?: string[];
  existingAnswer?: HydratedAnswer | null;
  nowIso?: string;
}

export interface RetakeWritePlan {
  /** Populated only when overwriting a legacy pre-Phase-2 doc that was never recorded in answer_attempts */
  backfillAttempt: AnswerAttemptRecord | null;
  /** New immutable attempt record to append to answer_attempts */
  newAttempt: AnswerAttemptRecord;
  /** Fields to write to the active answers/{answerDocId} document */
  activeAnswerPatch: {
    userId: string;
    mockIdRef: string;
    question: string;
    correctanswer: string;
    useranswer: string;
    aiRating: number;
    aiFeedback: string;
    attemptId: string;
    attemptNumber: number;
    isActive: true;
    topic?: string;
    techStackNormalized?: string[];
  };
}

/**
 * Plans an additive, non-destructive answer save or retake:
 * - Enforces cross-user ownership check when updating an existing answer.
 * - Preserves legacy pre-Phase-2 answers via `backfillAttempt` before updating.
 * - Produces an immutable `AnswerAttemptRecord` with a unique `attemptId` and incremented `attemptNumber`.
 */
export function planRetakeWrite(input: PlanRetakeWriteInput): RetakeWritePlan {
  const { existingAnswer, authenticatedUserId } = input;

  if (existingAnswer && existingAnswer.userId !== authenticatedUserId) {
    throw new AppError(
      403,
      "Forbidden. Cannot overwrite another user's answer record.",
      "FORBIDDEN"
    );
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  let backfillAttempt: AnswerAttemptRecord | null = null;
  let nextAttemptNumber = 1;

  if (existingAnswer) {
    nextAttemptNumber = existingAnswer.attemptNumber + 1;

    // Legacy doc created before Phase 2 (no attemptId): snapshot it as Attempt #1 so history is never lost
    if (!existingAnswer.attemptId && existingAnswer.useranswer) {
      backfillAttempt = AnswerAttemptSchema.parse({
        attemptId: `legacy_${existingAnswer.id}_v1`,
        attemptNumber: 1,
        userId: existingAnswer.userId,
        mockIdRef: existingAnswer.mockIdRef,
        answerDocId: existingAnswer.id,
        question: existingAnswer.question,
        correctanswer: existingAnswer.correctanswer,
        useranswer: existingAnswer.useranswer,
        aiRating: existingAnswer.aiRating,
        aiFeedback: existingAnswer.aiFeedback,
        ...(existingAnswer.topic ? { topic: existingAnswer.topic } : {}),
        ...(existingAnswer.techStackNormalized?.length
          ? { techStackNormalized: existingAnswer.techStackNormalized }
          : {}),
        recordedAtIso: existingAnswer.updatedAtIso ?? existingAnswer.createdAtIso ?? nowIso,
      });
    }
  }

  const attemptId = `att_${crypto.randomUUID()}`;
  const cleanTopic = input.topic?.trim() || existingAnswer?.topic;
  const cleanTech =
    input.techStackNormalized && input.techStackNormalized.length > 0
      ? normalizeTechStack(input.techStackNormalized)
      : existingAnswer?.techStackNormalized;

  const newAttempt = AnswerAttemptSchema.parse({
    attemptId,
    attemptNumber: nextAttemptNumber,
    userId: authenticatedUserId,
    mockIdRef: input.mockIdRef,
    answerDocId: input.answerDocId,
    question: input.question,
    correctanswer: input.correctanswer,
    useranswer: input.useranswer,
    aiRating: input.aiRating,
    aiFeedback: input.aiFeedback,
    ...(cleanTopic ? { topic: cleanTopic } : {}),
    ...(cleanTech?.length ? { techStackNormalized: cleanTech } : {}),
    recordedAtIso: nowIso,
  });

  const activeAnswerPatch: RetakeWritePlan["activeAnswerPatch"] = {
    userId: authenticatedUserId,
    mockIdRef: input.mockIdRef,
    question: input.question,
    correctanswer: input.correctanswer,
    useranswer: input.useranswer,
    aiRating: input.aiRating,
    aiFeedback: input.aiFeedback,
    attemptId,
    attemptNumber: nextAttemptNumber,
    isActive: true,
    ...(cleanTopic ? { topic: cleanTopic } : {}),
    ...(cleanTech?.length ? { techStackNormalized: cleanTech } : {}),
  };

  return { backfillAttempt, newAttempt, activeAnswerPatch };
}

/**
 * Returns only active answers belonging strictly to `authenticatedUserId`.
 * Legacy docs without `isActive` default to active (`true`).
 */
export function selectActiveAnswers(
  answers: HydratedAnswer[],
  authenticatedUserId: string
): HydratedAnswer[] {
  return answers.filter((a) => a.userId === authenticatedUserId && a.isActive);
}

/**
 * Returns chronological attempt history scoped strictly to `authenticatedUserId`.
 */
export function getOrderedAttempts(
  attempts: AnswerAttemptRecord[],
  authenticatedUserId: string,
  mockIdRef?: string
): AnswerAttemptRecord[] {
  return attempts
    .filter((a) => {
      if (a.userId !== authenticatedUserId) return false;
      if (mockIdRef && a.mockIdRef !== mockIdRef) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.recordedAtIso !== b.recordedAtIso) {
        return a.recordedAtIso.localeCompare(b.recordedAtIso);
      }
      return a.attemptNumber - b.attemptNumber;
    });
}
