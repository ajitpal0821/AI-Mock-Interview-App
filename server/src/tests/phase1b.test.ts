import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RequestHandler } from "express";
import { createApp } from "../app.js";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";
import type { GeminiService } from "../services/gemini.service.js";

/**
 * Helper: spins up an isolated Express instance on an ephemeral port (port 0)
 * using injected test doubles so we can test auth, validation, rate limiting,
 * ownership checks, and Gemini error handling deterministically without burning quota.
 */
async function startTestServer(options: {
  service?: GeminiService;
  maxRequests?: number;
  windowMs?: number;
  ownedScenarios?: Record<string, string>; // interviewId -> ownerUserId
}) {
  // Simulates Clerk middleware + requireAuth:
  // Accepts "Authorization: Bearer test-user:<userId>" as a verified JWT; rejects anything else with 401.
  const mockAuthMiddleware: RequestHandler = (req: AuthenticatedRequest, _res, next) => {
    const header = req.headers.authorization;
    if (header && header.startsWith("Bearer test-user:")) {
      req.userId = header.replace("Bearer test-user:", "").trim();
      req.sessionId = "sess_test_123";
      next();
      return;
    }
    next(new AppError(401, "Unauthorized. Provide a valid Clerk session token.", "UNAUTHORIZED"));
  };

  const defaultService: GeminiService = {
    async generateQuestions() {
      return [
        { question: "Explain React reconciliation and Fiber.", answer: "Fiber enables incremental rendering by breaking work into units." },
        { question: "How does useMemo differ from useCallback?", answer: "useMemo memoizes values; useCallback memoizes function references." },
        { question: "What causes memory leaks in React effects?", answer: "Uncleaned subscriptions, timers, or async callbacks after unmount." },
        { question: "Explain TypeScript discriminated unions.", answer: "A common literal property narrows union types safely at compile time." },
        { question: "How would you optimize a slow list render?", answer: "Use virtualization, stable keys, and memoized row components." },
      ];
    },
    async evaluateAnswer() {
      return {
        ratings: 8,
        feedback: "Clear explanation of reconciliation and Fiber; mention priority lanes for deeper insight.",
      };
    },
  };

  const scenarios = options.ownedScenarios ?? {
    "interview-owned-by-alice": "user_alice",
    "interview-owned-by-bob": "user_bob",
  };

  const app = createApp({
    clerkHandler: (_req, _res, next) => next(),
    aiRoutesDeps: {
      authMiddleware: mockAuthMiddleware,
      rateLimitOptions: {
        windowMs: options.windowMs ?? 60_000,
        maxRequests: options.maxRequests ?? 20,
      },
      service: options.service ?? defaultService,
      ownershipVerifier: async (interviewId, userId) => {
        const owner = scenarios[interviewId];
        if (!owner) {
          throw new AppError(404, "Interview scenario not found.", "SCENARIO_NOT_FOUND");
        }
        if (owner !== userId) {
          throw new AppError(403, "Forbidden. You do not own this interview scenario.", "FORBIDDEN");
        }
      },
    },
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe("Phase 1B — AI Endpoints, Security & Rate Limiting", () => {
  let server: Server;
  let baseUrl: string;

  before(async () => {
    const started = await startTestServer({ maxRequests: 20 });
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(() => {
    server.close();
  });

  it("1. Rejects unauthenticated requests with 401 UNAUTHORIZED", async () => {
    const res = await fetch(`${baseUrl}/api/ai/generate-questions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        position: "Frontend Engineer",
        description: "Build accessible web apps with React and TypeScript.",
        experience: 3,
        techStack: "React, TypeScript",
      }),
    });
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(res.status, 401);
    assert.equal(body.error.code, "UNAUTHORIZED");
  });

  it("2. Generates structured interview questions for authenticated valid payload (200)", async () => {
    const res = await fetch(`${baseUrl}/api/ai/generate-questions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-user:user_alice",
      },
      body: JSON.stringify({
        position: "Senior Frontend Engineer",
        description: "Architect scalable React SPAs with strong TypeScript guarantees.",
        experience: 4,
        techStack: "React, TypeScript, Vite",
      }),
    });
    const body = (await res.json()) as { questions: Array<{ question: string; answer: string }> };
    assert.equal(res.status, 200);
    assert.equal(body.questions.length, 5);
    assert.ok(body.questions[0].question.length >= 5);
    assert.ok(body.questions[0].answer.length >= 10);
  });

  it("3. Evaluates candidate answer for scenario owned by authenticated user (200)", async () => {
    const res = await fetch(`${baseUrl}/api/ai/evaluate-answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-user:user_alice",
      },
      body: JSON.stringify({
        interviewId: "interview-owned-by-alice",
        question: "Explain React reconciliation and Fiber.",
        idealAnswer: "Fiber breaks rendering work into interruptible units to prioritize urgent updates.",
        userAnswer:
          "React Fiber splits rendering into incremental units of work so high-priority updates like typing stay responsive.",
      }),
    });
    const body = (await res.json()) as { evaluation: { ratings: number; feedback: string } };
    assert.equal(res.status, 200);
    assert.equal(body.evaluation.ratings, 8);
    assert.ok(body.evaluation.feedback.length > 10);
  });

  it("4. Rejects invalid request payloads with 400 VALIDATION_ERROR", async () => {
    const res1 = await fetch(`${baseUrl}/api/ai/generate-questions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-user:user_alice",
      },
      body: JSON.stringify({
        position: "",
        description: "short",
        experience: -2,
        techStack: "",
      }),
    });
    const body1 = (await res1.json()) as { error: { code: string; details: Record<string, unknown> } };
    assert.equal(res1.status, 400);
    assert.equal(body1.error.code, "VALIDATION_ERROR");
    assert.ok(body1.error.details.position);

    const res2 = await fetch(`${baseUrl}/api/ai/evaluate-answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-user:user_alice",
      },
      body: JSON.stringify({
        question: "Explain closures",
        idealAnswer: "A closure captures its lexical environment.",
        userAnswer: "Too brief",
      }),
    });
    const body2 = (await res2.json()) as { error: { code: string; details: Record<string, unknown> } };
    assert.equal(res2.status, 400);
    assert.equal(body2.error.code, "VALIDATION_ERROR");
    assert.ok(body2.error.details.userAnswer);
  });

  it("5. Blocks cross-user access attempts with 403 FORBIDDEN and missing scenarios with 404", async () => {
    // Alice tries to evaluate against Bob's interviewId
    const resForbidden = await fetch(`${baseUrl}/api/ai/evaluate-answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-user:user_alice",
      },
      body: JSON.stringify({
        interviewId: "interview-owned-by-bob",
        question: "Explain closures in JavaScript.",
        idealAnswer: "A closure retains access to its outer lexical scope even after the outer function returns.",
        userAnswer:
          "Closures allow an inner function to remember variables from its outer scope after execution completes.",
      }),
    });
    const bodyForbidden = (await resForbidden.json()) as { error: { code: string } };
    assert.equal(resForbidden.status, 403);
    assert.equal(bodyForbidden.error.code, "FORBIDDEN");

    // Non-existent interviewId
    const resNotFound = await fetch(`${baseUrl}/api/ai/evaluate-answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-user:user_alice",
      },
      body: JSON.stringify({
        interviewId: "non-existent-id",
        question: "Explain closures in JavaScript.",
        idealAnswer: "A closure retains access to its outer lexical scope even after the outer function returns.",
        userAnswer:
          "Closures allow an inner function to remember variables from its outer scope after execution completes.",
      }),
    });
    const bodyNotFound = (await resNotFound.json()) as { error: { code: string } };
    assert.equal(resNotFound.status, 404);
    assert.equal(bodyNotFound.error.code, "SCENARIO_NOT_FOUND");
  });

  it("6. Handles Gemini API provider failure (502) and timeout (504)", async () => {
    const failing = await startTestServer({
      service: {
        async generateQuestions() {
          throw new AppError(502, "Unable to generate a valid AI response right now.", "AI_PROVIDER_ERROR");
        },
        async evaluateAnswer() {
          throw new AppError(504, "The AI service took too long to respond.", "AI_TIMEOUT");
        },
      },
    });

    try {
      const res502 = await fetch(`${failing.baseUrl}/api/ai/generate-questions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test-user:user_alice",
        },
        body: JSON.stringify({
          position: "Backend Engineer",
          description: "Design distributed Node.js services and REST APIs.",
          experience: 3,
          techStack: "Node.js, Express",
        }),
      });
      const body502 = (await res502.json()) as { error: { code: string } };
      assert.equal(res502.status, 502);
      assert.equal(body502.error.code, "AI_PROVIDER_ERROR");

      const res504 = await fetch(`${failing.baseUrl}/api/ai/evaluate-answer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test-user:user_alice",
        },
        body: JSON.stringify({
          question: "Explain event loop phases.",
          idealAnswer: "Timers, pending callbacks, poll, check, close callbacks.",
          userAnswer:
            "The Node.js event loop processes timers, I/O poll callbacks, setImmediate check callbacks, and microtasks.",
        }),
      });
      const body504 = (await res504.json()) as { error: { code: string } };
      assert.equal(res504.status, 504);
      assert.equal(body504.error.code, "AI_TIMEOUT");
    } finally {
      failing.server.close();
    }
  });

  it("7. Enforces per-user rate limiting (429) without blocking other users", async () => {
    const limited = await startTestServer({ maxRequests: 2, windowMs: 60_000 });
    const payload = JSON.stringify({
      position: "Full Stack Engineer",
      description: "Build React frontends and TypeScript Express backends.",
      experience: 2,
      techStack: "React, Node.js",
    });

    try {
      const r1 = await fetch(`${limited.baseUrl}/api/ai/generate-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-user:user_alice" },
        body: payload,
      });
      const r2 = await fetch(`${limited.baseUrl}/api/ai/generate-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-user:user_alice" },
        body: payload,
      });
      const r3 = await fetch(`${limited.baseUrl}/api/ai/generate-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-user:user_alice" },
        body: payload,
      });

      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);
      assert.ok(Number(r3.headers.get("retry-after")) >= 1);
      const body3 = (await r3.json()) as { error: { code: string } };
      assert.equal(body3.error.code, "RATE_LIMIT_EXCEEDED");

      // Bob should still be allowed (per-user isolation!)
      const rBob = await fetch(`${limited.baseUrl}/api/ai/generate-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-user:user_bob" },
        body: payload,
      });
      assert.equal(rBob.status, 200);
    } finally {
      limited.server.close();
    }
  });
});
