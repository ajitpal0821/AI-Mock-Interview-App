import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RequestHandler } from "express";
import { createApp } from "../app.js";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";
import { hydrateAnswerDoc, hydrateInterviewDoc } from "../schemas/firestore.schemas.js";
import { buildUnifiedAttempts, type UserAnalyticsSnapshot } from "../repositories/analytics.repo.js";
import {
    createAnalystService,
    type AnalystModelRunner,
    type ModelTurnResult,
} from "../services/analyst.service.js";
import { ANALYST_TOOL_DECLARATIONS } from "../schemas/analyst.schemas.js";

function buildSnapshot(userId: string): UserAnalyticsSnapshot {
    const interviews = [
        hydrateInterviewDoc(
            "int_react_1",
            {
                userId,
                position: "Frontend Engineer",
                techStack: "React, JavaScript",
                techStackNormalized: ["react", "javascript"],
                experience: 2,
                questions: [{ topic: "React Hooks", question: "Explain useEffect.", answer: "Runs side effects." }],
                createdAt: "2026-12-01T10:00:00.000Z",
            },
            userId
        ),
        hydrateInterviewDoc(
            "int_react_2",
            {
                userId,
                position: "Senior Frontend Engineer",
                techStack: "React, TypeScript",
                techStackNormalized: ["react", "typescript"],
                experience: 4,
                questions: [{ topic: "React Hooks", question: "Explain useMemo.", answer: "Memoizes derived values." }],
                createdAt: "2026-12-15T10:00:00.000Z",
            },
            userId
        ),
    ];

    const answers = [
        hydrateAnswerDoc(
            "ans_1",
            {
                userId,
                mockIdRef: "int_react_1",
                question: "Explain useEffect.",
                correctanswer: "Runs side effects.",
                useranswer: "It runs after render to sync with external systems.",
                aiRating: 6,
                aiFeedback: "Mention cleanup functions.",
                topic: "React Hooks",
                createdAt: "2026-12-01T10:15:00.000Z",
            },
            userId
        ),
        hydrateAnswerDoc(
            "ans_2",
            {
                userId,
                mockIdRef: "int_react_2",
                question: "Explain useMemo.",
                correctanswer: "Memoizes derived values.",
                useranswer: "Caches expensive computations between renders based on dependencies.",
                aiRating: 9,
                aiFeedback: "Strong explanation.",
                topic: "React Hooks",
                createdAt: "2026-12-15T10:15:00.000Z",
            },
            userId
        ),
    ];

    return {
        userId,
        interviews,
        activeAnswers: answers,
        allAttempts: buildUnifiedAttempts(userId, interviews, answers, []),
    };
}

describe("Phase 4 — Gemini Function-Calling Analyst Orchestrator", () => {
    it("1. Tool declarations never expose userId to Gemini (prompt-injection safety)", () => {
        for (const decl of ANALYST_TOOL_DECLARATIONS) {
            const props = (decl.parameters?.properties ?? {}) as Record<string, unknown>;
            assert.equal("userId" in props, false, `Tool ${decl.name} must NOT expose userId`);
        }
    });

    it("2. Executes a multi-turn tool chain (history -> compare) and caches Firestore snapshot once", async () => {
        let repoCalls = 0;
        let turnIndex = 0;
        const seenToolResponses: unknown[] = [];

        const mockRunner: AnalystModelRunner = {
            async generateTurn({ contents }) {
                turnIndex += 1;

                if (turnIndex === 1) {
                    return {
                        functionCalls: [
                            { id: "call_1", name: "get_interview_history", args: { techStackFilter: "React", limit: 3 } },
                        ],
                        inputTokens: 120,
                        outputTokens: 30,
                    };
                }

                if (turnIndex === 2) {
                    const lastTurn = contents[contents.length - 1];
                    seenToolResponses.push(lastTurn);
                    return {
                        functionCalls: [
                            { id: "call_2", name: "compare_interviews", args: { interviewIds: ["int_react_1", "int_react_2"] } },
                        ],
                        inputTokens: 200,
                        outputTokens: 35,
                    };
                }

                const lastTurn = contents[contents.length - 1];
                seenToolResponses.push(lastTurn);
                return {
                    text: "Your React score improved by +3.0 points, from 6/10 on Dec 1 to 9/10 on Dec 15.",
                    inputTokens: 260,
                    outputTokens: 40,
                };
            },
        };

        const service = createAnalystService({
            repo: {
                async getUserSnapshot(uid) {
                    repoCalls += 1;
                    assert.equal(uid, "user_alice");
                    return buildSnapshot(uid);
                },
            },
            modelRunner: mockRunner,
            models: ["gemini-2.5-flash"],
            now: () => new Date("2026-12-30T00:00:00.000Z"),
        });

        const result = await service.chat("user_alice", {
            message: "Compare my React interviews",
            history: [],
        });

        assert.equal(repoCalls, 1, "Snapshot must be loaded once and reused across turns");
        assert.equal(result.meta.turns, 3);
        assert.equal(result.toolsUsed.length, 2);
        assert.deepEqual(
            result.toolsUsed.map((t) => t.name),
            ["get_interview_history", "compare_interviews"]
        );
        assert.equal(result.meta.inputTokens, 580);
        assert.ok(result.answer.includes("+3.0"));
        assert.equal(seenToolResponses.length, 2);
    });

    it("3. Handles invalid tool args gracefully so Gemini can self-correct on next turn", async () => {
        let turn = 0;
        let sawErrorPayload = false;

        const mockRunner: AnalystModelRunner = {
            async generateTurn({ contents }) {
                turn += 1;
                if (turn === 1) {
                    // Invalid: compare_interviews requires at least 2 interviewIds
                    return {
                        functionCalls: [{ id: "bad_1", name: "compare_interviews", args: { interviewIds: ["only_one"] } }],
                    };
                }

                const lastParts = contents[contents.length - 1]?.parts ?? [];
                const fnResp = (lastParts[0] as { functionResponse?: { response?: { error?: string } } })?.functionResponse;
                if (fnResp?.response?.error?.includes("Invalid arguments")) {
                    sawErrorPayload = true;
                }
                return { text: "You need at least two interviews to compare." };
            },
        };

        const service = createAnalystService({
            repo: { async getUserSnapshot(uid) { return buildSnapshot(uid); } },
            modelRunner: mockRunner,
            models: ["gemini-2.5-flash"],
        });

        const result = await service.chat("user_alice", { message: "Compare my interviews", history: [] });
        assert.equal(sawErrorPayload, true);
        assert.equal(result.toolsUsed[0].ok, false);
        assert.ok(result.answer.includes("at least two"));
    });

    it("4. Aborts infinite tool-calling loops with 502 ANALYST_MAX_TURNS_EXCEEDED", async () => {
        const loopingRunner: AnalystModelRunner = {
            async generateTurn(): Promise<ModelTurnResult> {
                return {
                    functionCalls: [{ name: "get_interview_history", args: { limit: 5 } }],
                };
            },
        };

        const service = createAnalystService({
            repo: { async getUserSnapshot(uid) { return buildSnapshot(uid); } },
            modelRunner: loopingRunner,
            models: ["gemini-2.5-flash"],
        });

        await assert.rejects(
            () => service.chat("user_alice", { message: "Loop forever", history: [] }),
            (err: unknown) => err instanceof AppError && err.code === "ANALYST_MAX_TURNS_EXCEEDED" && err.statusCode === 502
        );
    });

    it("5. HTTP POST /api/analyst/chat enforces 401 auth, 400 validation, and 429 rate limiting", async () => {
        const mockAuth: RequestHandler = (req: AuthenticatedRequest, _res, next) => {
            if (req.headers.authorization === "Bearer valid-alice") {
                req.userId = "user_alice";
                next();
                return;
            }
            next(new AppError(401, "Unauthorized", "UNAUTHORIZED"));
        };

        const app = createApp({
            clerkHandler: (_req, _res, next) => next(),
            analystRoutesDeps: {
                authMiddleware: mockAuth,
                rateLimitOptions: { windowMs: 60_000, maxRequests: 1 },
                service: {
                    async chat(uid, req) {
                        return {
                            answer: `Analyzed for ${uid}: ${req.message}`,
                            toolsUsed: [],
                            meta: { model: "gemini-2.5-flash", turns: 1, latencyMs: 5, inputTokens: 10, outputTokens: 10 },
                        };
                    },
                },
            },
        });

        const server: Server = await new Promise((resolve) => {
            const s = app.listen(0, () => resolve(s));
        });

        try {
            const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

            // 401 without token
            const r401 = await fetch(`${baseUrl}/api/analyst/chat`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ message: "What was my last score?" }),
            });
            assert.equal(r401.status, 401);

            // 400 empty message
            const r400 = await fetch(`${baseUrl}/api/analyst/chat`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: "Bearer valid-alice" },
                body: JSON.stringify({ message: "" }),
            });
            assert.equal(r400.status, 400);

            // 200 valid request (Wait: r400 already consumed the 1 rate-limit slot? Yes! Let's check!)
            // Because rateLimiter runs before route handler, r400 counted as request #1 -> next call returns 429!
            const r429 = await fetch(`${baseUrl}/api/analyst/chat`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: "Bearer valid-alice" },
                body: JSON.stringify({ message: "What was my last score?" }),
            });
            assert.equal(r429.status, 429);
        } finally {
            server.close();
        }
    });
    it("6. POST /api/analyst/chat/stream emits SSE tool_start, tool_end, token, and done events", async () => {
        const mockAuth: RequestHandler = (req: AuthenticatedRequest, _res, next) => {
            req.userId = "user_alice";
            next();
        };

        let turn = 0;
        const streamingService = createAnalystService({
            repo: { async getUserSnapshot(uid) { return buildSnapshot(uid); } },
            models: ["gemini-2.5-flash"],
            modelRunner: {
                async generateTurn() {
                    throw new Error("Should use generateTurnStream");
                },
                async generateTurnStream({ onToken }) {
                    turn += 1;
                    if (turn === 1) {
                        return {
                            functionCalls: [{ id: "c1", name: "get_interview_history", args: { limit: 2 } }],
                            inputTokens: 100,
                            outputTokens: 20,
                        };
                    }
                    onToken("Your last score ");
                    onToken("was 9/10.");
                    return { text: "Your last score was 9/10.", inputTokens: 180, outputTokens: 25 };
                },
            },
        });

        const app = createApp({
            clerkHandler: (_req, _res, next) => next(),
            analystRoutesDeps: { authMiddleware: mockAuth, service: streamingService },
        });

        const server: Server = await new Promise((resolve) => {
            const s = app.listen(0, () => resolve(s));
        });

        try {
            const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const res = await fetch(`${baseUrl}/api/analyst/chat/stream`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ message: "What was my last score?" }),
            });

            assert.equal(res.status, 200);
            assert.ok(res.headers.get("content-type")?.includes("text/event-stream"));

            const rawStream = await res.text();
            assert.ok(rawStream.includes("event: tool_start"));
            assert.ok(rawStream.includes("event: tool_end"));
            assert.ok(rawStream.includes('event: token\ndata: {"text":"Your last score "}'));
            assert.ok(rawStream.includes('event: token\ndata: {"text":"was 9/10."}'));
            assert.ok(rawStream.includes("event: done"));
        } finally {
            server.close();
        }
    });
});