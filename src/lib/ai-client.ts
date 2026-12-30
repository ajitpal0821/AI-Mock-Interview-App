export interface GeneratedQuestion {
  question: string;
  answer: string;
  topic?: string;
}

export interface EvaluationResult {
  ratings: number;
  feedback: string;
}

export interface GenerateQuestionsPayload {
  position: string;
  description: string;
  experience: number;
  techStack: string;
}

export interface EvaluateAnswerPayload {
  interviewId?: string;
  question: string;
  idealAnswer: string;
  userAnswer: string;
}
export interface AnalystChatMessage {
  role: "user" | "model";
  text: string;
}

export interface AnalystToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
}

export interface AnalystChatResponse {
  answer: string;
  toolsUsed: AnalystToolTrace[];
  meta: {
    model: string;
    turns: number;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
  };
}

interface BackendErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, string[] | undefined>;
  };
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

async function postAuthorizedJson<TResponse>(
  path: string,
  payload: unknown,
  token: string | null
): Promise<TResponse> {
  if (!token) {
    throw new Error("Your session has expired. Please sign in again.");
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  const data = (await response.json().catch(() => ({}))) as TResponse & BackendErrorBody;

  if (!response.ok) {
    const message =
      data?.error?.message || `AI service request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }

  return data;
}

export const aiClient = {
  async generateQuestions(
    payload: GenerateQuestionsPayload,
    token: string | null
  ): Promise<GeneratedQuestion[]> {
    const data = await postAuthorizedJson<{ questions: GeneratedQuestion[] }>(
      "/api/ai/generate-questions",
      payload,
      token
    );
    return data.questions;
  },

  async evaluateAnswer(
    payload: EvaluateAnswerPayload,
    token: string | null
  ): Promise<EvaluationResult> {
    const data = await postAuthorizedJson<{ evaluation: EvaluationResult }>(
      "/api/ai/evaluate-answer",
      payload,
      token
    );
    return data.evaluation;
  },
  async askAnalyst(
    payload: { message: string; history: AnalystChatMessage[] },
    token: string | null
  ): Promise<AnalystChatResponse> {
    return postAuthorizedJson<AnalystChatResponse>(
      "/api/analyst/chat",
      payload,
      token
    );
  },
};
