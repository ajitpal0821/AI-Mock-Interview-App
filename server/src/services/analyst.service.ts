import {
    GoogleGenAI,
    HarmBlockThreshold,
    HarmCategory,
    type Content,
    type FunctionCall,
    type Part,
} from "@google/genai";
import { env } from "../config/env.js";
import { AppError } from "../middleware/error-handler.js";
import {
    analyticsRepo,
    type AnalyticsRepository,
    type UserAnalyticsSnapshot,
} from "../repositories/analytics.repo.js";
import {
    ANALYST_TOOL_DECLARATIONS,
    type AnalystChatRequest,
} from "../schemas/analyst.schemas.js";
import { executeAnalystTool } from "./analyst.tools.js";

const MAX_TOOL_TURNS = 5;

const CANDIDATE_MODELS = [
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-2.0-flash-lite",
];

const SAFETY_SETTINGS = [
    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
];

const ANALYST_SYSTEM_INSTRUCTION = `
You are an objective, data-driven AI Interview Performance Analyst helping a software engineering candidate review their real mock interview history.

Strict Rules:
1. ALWAYS use the provided tools to retrieve real interview data before answering questions about scores, history, weak topics, comparisons, or progress. Never guess or fabricate numbers, dates, roles, or questions.
2. When comparing interviews (e.g., "Compare my last three React interviews"), first call get_interview_history with the appropriate filter to obtain exact interviewIds, then call compare_interviews with those IDs.
3. For preparation roadmaps ("What should I prepare next?"), combine insights from get_topic_performance_summary and get_weak_questions so recommendations are grounded in actual low-scoring areas.
4. If the user has no matching data or insufficient data (e.g., only 1 interview when asked to compare 3, or trend = "insufficient_data"), state that honestly and summarize what IS available.
5. Write in clear, simple English. Use short paragraphs or simple bullet points ("- "), use **bold** sparingly only for key scores, topic names, or takeaways, and avoid markdown tables or heavy ### headings. Cite exact scores (e.g., 7.5/10), dates, and topic names returned by tools.
6. Never mention internal tool names, JSON schemas, or Firestore internals to the user.
`.trim();

export interface ToolTraceItem {
    name: string;
    args: Record<string, unknown>;
    ok: boolean;
    durationMs: number;
}

export interface AnalystChatResponse {
    answer: string;
    toolsUsed: ToolTraceItem[];
    meta: {
        model: string;
        turns: number;
        latencyMs: number;
        inputTokens: number;
        outputTokens: number;
    };
}
export type AnalystStreamEvent =
    | { type: "tool_start"; name: string }
    | { type: "tool_end"; name: string; ok: boolean; durationMs: number }
    | { type: "token"; text: string }
    | { type: "done"; answer: string; toolsUsed: ToolTraceItem[]; meta: AnalystChatResponse["meta"] };

export interface AnalystService {
    chat(userId: string, request: AnalystChatRequest): Promise<AnalystChatResponse>;
    chatStream?(
        userId: string,
        request: AnalystChatRequest,
        onEvent: (event: AnalystStreamEvent) => void,
        signal?: AbortSignal
    ): Promise<AnalystChatResponse>;
}
export interface ModelTurnResult {
    text?: string;
    functionCalls?: FunctionCall[];
    modelContent?: Content;
    inputTokens?: number;
    outputTokens?: number;
}

export interface AnalystModelRunner {
    generateTurn(params: {
        model: string;
        contents: Content[];
        systemInstruction: string;
    }): Promise<ModelTurnResult>;
    generateTurnStream?(params: {
        model: string;
        contents: Content[];
        systemInstruction: string;
        onToken: (text: string) => void;
        signal?: AbortSignal;
    }): Promise<ModelTurnResult>;
}

class TimeoutError extends Error {
    constructor(ms: number) {
        super(`Gemini analyst request timed out after ${ms}ms`);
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

let geminiClient: GoogleGenAI | null = null;
const getGeminiClient = (): GoogleGenAI => {
    if (!geminiClient) {
        geminiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    }
    return geminiClient;
};

const defaultModelRunner: AnalystModelRunner = {
    async generateTurn({ model, contents, systemInstruction }) {
        const ai = getGeminiClient();
        const response = await withTimeout(
            ai.models.generateContent({
                model,
                contents,
                config: {
                    temperature: 0.2,
                    topP: 0.85,
                    maxOutputTokens: 2048,
                    systemInstruction,
                    tools: [{ functionDeclarations: ANALYST_TOOL_DECLARATIONS }],
                    safetySettings: SAFETY_SETTINGS,
                },
            }),
            env.GEMINI_TIMEOUT_MS
        );

        return {
            text: response.text?.trim(),
            functionCalls: response.functionCalls,
            modelContent: response.candidates?.[0]?.content,
            inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
            outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
        };
    },
    async generateTurnStream({ model, contents, systemInstruction, onToken, signal }) {
        const ai = getGeminiClient();
        const stream = await withTimeout(
            ai.models.generateContentStream({
                model,
                contents,
                config: {
                    temperature: 0.2,
                    topP: 0.85,
                    maxOutputTokens: 2048,
                    systemInstruction,
                    tools: [{ functionDeclarations: ANALYST_TOOL_DECLARATIONS }],
                    safetySettings: SAFETY_SETTINGS,
                    abortSignal: signal,
                },
            }),
            env.GEMINI_TIMEOUT_MS
        );

        let fullText = "";
        const collectedCalls: FunctionCall[] = [];
        const collectedParts: Part[] = [];
        let inputTokens = 0;
        let outputTokens = 0;

        for await (const chunk of stream) {
            if (signal?.aborted) {
                break;
            }

            const parts = chunk.candidates?.[0]?.content?.parts;
            if (parts && parts.length > 0) {
                collectedParts.push(...parts);
            }

            if (chunk.functionCalls && chunk.functionCalls.length > 0) {
                collectedCalls.push(...chunk.functionCalls);
            }

            const deltaText = chunk.text;
            if (deltaText) {
                fullText += deltaText;
                onToken(deltaText);
            }

            if (chunk.usageMetadata) {
                inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
                outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
            }
        }

        return {
            text: fullText.trim(),
            functionCalls: collectedCalls.length > 0 ? collectedCalls : undefined,
            modelContent: collectedParts.length > 0 ? { role: "model", parts: collectedParts } : undefined,
            inputTokens,
            outputTokens,
        };
    },
};

export interface AnalystServiceDeps {
    repo?: AnalyticsRepository;
    modelRunner?: AnalystModelRunner;
    models?: string[];
    now?: () => Date;
}

export interface AnalystService {
    chat(userId: string, request: AnalystChatRequest): Promise<AnalystChatResponse>;
}

export const createAnalystService = (deps: AnalystServiceDeps = {}): AnalystService => {
    const repo = deps.repo ?? analyticsRepo;
    const modelRunner = deps.modelRunner ?? defaultModelRunner;
    const models = deps.models ?? CANDIDATE_MODELS;
    const getNow = deps.now ?? (() => new Date());

    return {
        async chat(userId: string, request: AnalystChatRequest): Promise<AnalystChatResponse> {
            const overallStart = Date.now();

            // Lazy per-request Firestore snapshot cache (queried at most ONCE even across multi-tool turns)
            let cachedSnapshot: UserAnalyticsSnapshot | null = null;
            const getSnapshotOnce = async (): Promise<UserAnalyticsSnapshot> => {
                if (!cachedSnapshot) {
                    cachedSnapshot = await repo.getUserSnapshot(userId);
                }
                return cachedSnapshot;
            };

            const initialContents: Content[] = [
                ...request.history.map((m) => ({
                    role: m.role,
                    parts: [{ text: m.text }],
                })),
                {
                    role: "user",
                    parts: [{ text: request.message }],
                },
            ];

            let lastError: unknown = null;
            let allTimedOut = true;

            for (const modelName of models) {
                // Fresh conversation state per fallback model attempt
                const contents: Content[] = [...initialContents];
                const toolsUsed: ToolTraceItem[] = [];
                let totalInputTokens = 0;
                let totalOutputTokens = 0;

                try {
                    for (let turn = 1; turn <= MAX_TOOL_TURNS; turn++) {
                        const turnResult = await modelRunner.generateTurn({
                            model: modelName,
                            contents,
                            systemInstruction: ANALYST_SYSTEM_INSTRUCTION,
                        });

                        totalInputTokens += turnResult.inputTokens ?? 0;
                        totalOutputTokens += turnResult.outputTokens ?? 0;

                        const calls = turnResult.functionCalls ?? [];

                        // Base case: model produced a final text answer with no further tool calls
                        if (calls.length === 0) {
                            const answer = turnResult.text?.trim();
                            if (!answer) {
                                throw new Error(`Model "${modelName}" returned an empty analyst response.`);
                            }

                            const latencyMs = Date.now() - overallStart;
                            console.info(
                                JSON.stringify({
                                    event: "analyst_chat_success",
                                    userId,
                                    model: modelName,
                                    turns: turn,
                                    toolsUsed: toolsUsed.map((t) => t.name),
                                    latencyMs,
                                    inputTokens: totalInputTokens,
                                    outputTokens: totalOutputTokens,
                                })
                            );

                            return {
                                answer,
                                toolsUsed,
                                meta: {
                                    model: modelName,
                                    turns: turn,
                                    latencyMs,
                                    inputTokens: totalInputTokens,
                                    outputTokens: totalOutputTokens,
                                },
                            };
                        }

                        // Append exact model turn (preserving functionCall parts & any thought signatures)
                        const modelTurn: Content = turnResult.modelContent ?? {
                            role: "model",
                            parts: calls.map((call) => ({ functionCall: call })),
                        };
                        contents.push(modelTurn);

                        // Execute all requested tool calls for this turn against the verified user's snapshot
                        const snapshot = await getSnapshotOnce();
                        const responseParts: Part[] = [];

                        for (const call of calls) {
                            const toolName = call.name ?? "unknown_tool";
                            const toolArgs = (call.args ?? {}) as Record<string, unknown>;
                            const toolStart = Date.now();

                            const execResult = executeAnalystTool(toolName, toolArgs, snapshot, getNow());

                            toolsUsed.push({
                                name: toolName,
                                args: toolArgs,
                                ok: execResult.ok,
                                durationMs: Date.now() - toolStart,
                            });

                            responseParts.push({
                                functionResponse: {
                                    ...(call.id ? { id: call.id } : {}),
                                    name: toolName,
                                    response: execResult.ok
                                        ? { output: execResult.output }
                                        : { error: execResult.error },
                                },
                            });
                        }

                        // Feed deterministic tool results back to Gemini for the next turn
                        contents.push({
                            role: "user",
                            parts: responseParts,
                        });
                    }

                    // Guardrail: model hit MAX_TOOL_TURNS without producing a final text answer
                    throw new AppError(
                        502,
                        "The analyst needed too many reasoning steps to answer that question. Please try asking a more specific question.",
                        "ANALYST_MAX_TURNS_EXCEEDED"
                    );
                } catch (err) {
                    if (err instanceof AppError && err.code === "ANALYST_MAX_TURNS_EXCEEDED") {
                        throw err;
                    }
                    if (!(err instanceof TimeoutError)) {
                        allTimedOut = false;
                    }
                    lastError = err;

                    console.warn(
                        JSON.stringify({
                            event: "analyst_model_fallback",
                            model: modelName,
                            userId,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    );
                }
            }

            if (allTimedOut) {
                throw new AppError(
                    504,
                    "The Performance Analyst took too long to respond. Please try again.",
                    "AI_TIMEOUT"
                );
            }

            throw new AppError(
                502,
                "Unable to generate performance analysis right now. Please try again shortly.",
                "AI_PROVIDER_ERROR",
                env.NODE_ENV === "development" && lastError instanceof Error
                    ? { cause: lastError.message }
                    : undefined
            );
        },
        async chatStream(
            userId: string,
            request: AnalystChatRequest,
            onEvent: (event: AnalystStreamEvent) => void,
            signal?: AbortSignal
        ): Promise<AnalystChatResponse> {
            const overallStart = Date.now();
            let cachedSnapshot: UserAnalyticsSnapshot | null = null;
            const getSnapshotOnce = async (): Promise<UserAnalyticsSnapshot> => {
                if (!cachedSnapshot) {
                    cachedSnapshot = await repo.getUserSnapshot(userId);
                }
                return cachedSnapshot;
            };

            const initialContents: Content[] = [
                ...request.history.map((m) => ({
                    role: m.role,
                    parts: [{ text: m.text }],
                })),
                { role: "user", parts: [{ text: request.message }] },
            ];

            let lastError: unknown = null;
            let allTimedOut = true;

            for (const modelName of models) {
                const contents: Content[] = [...initialContents];
                const toolsUsed: ToolTraceItem[] = [];
                let totalInputTokens = 0;
                let totalOutputTokens = 0;
                let emittedAnyToken = false;

                try {
                    for (let turn = 1; turn <= MAX_TOOL_TURNS; turn++) {
                        if (signal?.aborted) {
                            throw new AppError(499, "Client disconnected.", "CLIENT_ABORTED");
                        }

                        const turnResult = modelRunner.generateTurnStream
                            ? await modelRunner.generateTurnStream({
                                model: modelName,
                                contents,
                                systemInstruction: ANALYST_SYSTEM_INSTRUCTION,
                                onToken: (text) => {
                                    emittedAnyToken = true;
                                    onEvent({ type: "token", text });
                                },
                                signal,
                            })
                            : await modelRunner.generateTurn({
                                model: modelName,
                                contents,
                                systemInstruction: ANALYST_SYSTEM_INSTRUCTION,
                            });

                        totalInputTokens += turnResult.inputTokens ?? 0;
                        totalOutputTokens += turnResult.outputTokens ?? 0;

                        const calls = turnResult.functionCalls ?? [];

                        if (calls.length === 0) {
                            const answer = turnResult.text?.trim();
                            if (!answer) {
                                throw new Error(`Model "${modelName}" returned an empty streamed response.`);
                            }

                            // Fallback for non-streaming mock runners in tests
                            if (!emittedAnyToken) {
                                onEvent({ type: "token", text: answer });
                            }

                            const meta: AnalystChatResponse["meta"] = {
                                model: modelName,
                                turns: turn,
                                latencyMs: Date.now() - overallStart,
                                inputTokens: totalInputTokens,
                                outputTokens: totalOutputTokens,
                            };

                            console.info(
                                JSON.stringify({
                                    event: "analyst_stream_success",
                                    userId,
                                    model: modelName,
                                    turns: turn,
                                    toolsUsed: toolsUsed.map((t) => t.name),
                                    latencyMs: meta.latencyMs,
                                    inputTokens: totalInputTokens,
                                    outputTokens: totalOutputTokens,
                                })
                            );

                            onEvent({ type: "done", answer, toolsUsed, meta });
                            return { answer, toolsUsed, meta };
                        }

                        const modelTurn: Content = turnResult.modelContent ?? {
                            role: "model",
                            parts: calls.map((call) => ({ functionCall: call })),
                        };
                        contents.push(modelTurn);

                        const snapshot = await getSnapshotOnce();
                        const responseParts: Part[] = [];

                        for (const call of calls) {
                            const toolName = call.name ?? "unknown_tool";
                            const toolArgs = (call.args ?? {}) as Record<string, unknown>;
                            const toolStart = Date.now();

                            onEvent({ type: "tool_start", name: toolName });
                            const execResult = executeAnalystTool(toolName, toolArgs, snapshot, getNow());
                            const durationMs = Date.now() - toolStart;
                            onEvent({ type: "tool_end", name: toolName, ok: execResult.ok, durationMs });

                            toolsUsed.push({ name: toolName, args: toolArgs, ok: execResult.ok, durationMs });

                            responseParts.push({
                                functionResponse: {
                                    ...(call.id ? { id: call.id } : {}),
                                    name: toolName,
                                    response: execResult.ok
                                        ? { output: execResult.output }
                                        : { error: execResult.error },
                                },
                            });
                        }

                        contents.push({ role: "user", parts: responseParts });
                    }

                    throw new AppError(
                        502,
                        "The analyst needed too many reasoning steps. Please try a more specific question.",
                        "ANALYST_MAX_TURNS_EXCEEDED"
                    );
                } catch (err) {
                    if (err instanceof AppError && (err.code === "CLIENT_ABORTED" || err.code === "ANALYST_MAX_TURNS_EXCEEDED")) {
                        throw err;
                    }
                    // Never silently restart a fallback model if tokens were already streamed to the UI
                    if (emittedAnyToken) {
                        throw new AppError(502, "Stream interrupted mid-response. Please try again.", "STREAM_INTERRUPTED");
                    }
                    if (!(err instanceof TimeoutError)) {
                        allTimedOut = false;
                    }
                    lastError = err;
                    console.warn(
                        JSON.stringify({
                            event: "analyst_stream_fallback",
                            model: modelName,
                            userId,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    );
                }
            }

            if (allTimedOut) {
                throw new AppError(504, "The Performance Analyst took too long to respond.", "AI_TIMEOUT");
            }

            throw new AppError(
                502,
                "Unable to stream performance analysis right now. Please try again shortly.",
                "AI_PROVIDER_ERROR",
                env.NODE_ENV === "development" && lastError instanceof Error
                    ? { cause: lastError.message }
                    : undefined
            );
        },
    };
};

export const analystService = createAnalystService();