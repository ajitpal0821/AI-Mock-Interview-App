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
export interface AnalystStreamHandlers {
  onToolStart?: (name: string) => void;
  onToolEnd?: (tool: { name: string; ok: boolean; durationMs: number }) => void;
  onToken?: (text: string) => void;
  onDone?: (payload: {
    answer: string;
    toolsUsed: AnalystToolTrace[];
    meta: AnalystChatResponse["meta"];
  }) => void;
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
  async askAnalystStream(
    payload: { message: string; history: AnalystChatMessage[] },
    token: string | null,
    handlers: AnalystStreamHandlers,
    signal?: AbortSignal
  ): Promise<void> {
    if (!token) {
      throw new Error("Your session has expired. Please sign in again.");
    }

    const response = await fetch(`${API_BASE_URL}/api/analyst/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal,
    });

    // Pre-stream errors (401, 400, 429) arrive as standard JSON
    if (!response.ok) {
      const errBody = (await response.json().catch(() => ({}))) as BackendErrorBody;
      throw new Error(
        errBody?.error?.message || `Streaming request failed (HTTP ${response.status}).`
      );
    }

    if (!response.body) {
      throw new Error("Browser does not support streaming responses.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    const dispatchFrame = (rawFrame: string) => {
      let eventName = "message";
      const dataLines: string[] = [];

      for (const line of rawFrame.split(/\r?\n/)) {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length === 0) return;
      const parsed = JSON.parse(dataLines.join("\n"));

      switch (eventName) {
        case "tool_start":
          handlers.onToolStart?.(parsed.name);
          break;
        case "tool_end":
          handlers.onToolEnd?.(parsed);
          break;
        case "token":
          handlers.onToken?.(parsed.text);
          break;
        case "done":
          handlers.onDone?.(parsed);
          break;
        case "error":
          throw new Error(parsed.message || "Streaming error occurred.");
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        // `{ stream: true }` prevents corrupting split multi-byte UTF-8 emojis/chars
        buffer += decoder.decode(value, { stream: true });

        // SSE events are separated by blank lines (\n\n)
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? ""; // Keep incomplete trailing frame for next chunk

        for (const frame of frames) {
          if (frame.trim()) {
            dispatchFrame(frame);
          }
        }
      }

      // Flush any remaining buffered frame
      buffer += decoder.decode();
      if (buffer.trim()) {
        dispatchFrame(buffer);
      }
    } finally {
      reader.releaseLock();
    }
  },
};
