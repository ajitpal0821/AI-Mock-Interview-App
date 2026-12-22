import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RequestHandler } from "express";
import {
  normalizeTechStack,
  hydrateInterviewDoc,
  hydrateAnswerDoc,
  planRetakeWrite,
  selectActiveAnswers,
  getOrderedAttempts,
  type AnswerAttemptRecord,
  type HydratedAnswer,
} from "../schemas/firestore.schemas.js";
import { createApp } from "../app.js";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";

describe("Phase 2 — Additive Firestore Schema, Topic Tags & Retake Attempt History", () => {
  it("1. Normalizes techStack consistently with aliases and deduplication", () => {
    assert.deepEqual(
      normalizeTechStack("ReactJS, TypeScript / Node.js, react.js, Postgres, k8s, JS, ts"),
      ["react", "typescript", "node.js", "postgresql", "kubernetes", "javascript"]
    );
    assert.deepEqual(normalizeTechStack("  NextJS; Express.js | Mongo  "), [
      "next.js",
      "express",
      "mongodb",
    ]);
    assert.deepEqual(normalizeTechStack(""), []);
    assert.deepEqual(normalizeTechStack(undefined), []);
  });

  it("2. Reads legacy pre-Phase-2 interview and answer documents without runtime errors", () => {
    // Legacy interview: NO techStackNormalized, NO question.topic, legacy updateAt key
    const legacyInterview = hydrateInterviewDoc(
      "int_legacy_1",
      {
        userId: "user_alice",
        position: "Frontend Developer",
        description: "Build React web interfaces",
        experience: 2,
        techStack: "React.js, JS, Tailwind",
        questions: [
          {
            question: "What is the Virtual DOM?",
            answer: "An in-memory representation of the real DOM used for efficient diffing.",
          },
        ],
        createdAt: { seconds: 1735689600, nanoseconds: 0 },
        updateAt: { seconds: 1735689600, nanoseconds: 0 },
      },
      "user_alice"
    );

    assert.equal(legacyInterview.techStack, "React.js, JS, Tailwind");
    assert.deepEqual(legacyInterview.techStackNormalized, ["react", "javascript", "tailwind css"]);
    assert.equal(legacyInterview.questions[0].topic, undefined);
    assert.equal(legacyInterview.createdAtIso, "2025-01-01T00:00:00.000Z");

    // Legacy answer: NO topic, NO attemptId, NO attemptNumber, NO isActive, uses legacy createAt
    const legacyAnswer = hydrateAnswerDoc(
      "ans_legacy_1",
      {
        userId: "user_alice",
        mockIdRef: "int_legacy_1",
        question: "What is the Virtual DOM?",
        correctanswer: "An in-memory representation of the real DOM.",
        useranswer: "It is a lightweight copy of the DOM that React diffs before committing updates.",
        aiRating: 6,
        aiFeedback: "Good high-level answer; mention reconciliation and keys.",
        createAt: { seconds: 1735693200, nanoseconds: 0 },
      },
      "user_alice"
    );

    assert.equal(legacyAnswer.isActive, true);
    assert.equal(legacyAnswer.attemptNumber, 1);
    assert.equal(legacyAnswer.topic, undefined);
    assert.equal(legacyAnswer.createdAtIso, "2025-01-01T01:00:00.000Z");
  });

  it("3. Supports new documents with question-level topic tags and techStackNormalized", async () => {
    const mockAuth: RequestHandler = (req: AuthenticatedRequest, _res, next) => {
      req.userId = "user_alice";
      next();
    };

    const app = createApp({
      clerkHandler: (_req, _res, next) => next(),
      aiRoutesDeps: {
        authMiddleware: mockAuth,
        service: {
          async generateQuestions() {
            return [
              {
                topic: "React Hooks",
                question: "When would you use useReducer instead of useState?",
                answer: "When state transitions are complex or depend on previous state across sub-values.",
              },
              {
                topic: "JavaScript Closures",
                question: "Explain how closures can cause stale state inside React hooks.",
                answer: "Callbacks capture variables from the render scope in which they were created.",
              },
              {
                topic: "Node.js Event Loop",
                question: "How do microtasks differ from macrotasks in Node.js?",
                answer: "Microtasks like Promises drain immediately after each phase before the next tick.",
              },
              {
                topic: "Database Indexing",
                question: "When can adding a B-Tree index hurt write performance?",
                answer: "Each INSERT/UPDATE/DELETE must maintain index pages, increasing write amplification.",
              },
              {
                topic: "AWS Networking",
                question: "What is the difference between a Security Group and a NACL in a VPC?",
                answer: "Security Groups are stateful at the ENI level; NACLs are stateless at the subnet level.",
              },
            ];
          },
          async evaluateAnswer() {
            return { ratings: 9, feedback: "Thorough and accurate." };
          },
        },
      },
    });

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const port = (server.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/ai/generate-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          position: "Full Stack Engineer",
          description: "Build React frontends, Node.js APIs, PostgreSQL schemas, and AWS infra.",
          experience: 4,
          techStack: "React, Node.js, PostgreSQL, AWS",
        }),
      });
      const body = (await res.json()) as {
        questions: Array<{ question: string; answer: string; topic?: string }>;
      };

      assert.equal(res.status, 200);
      assert.equal(body.questions.length, 5);
      assert.equal(body.questions[0].topic, "React Hooks");
      assert.equal(body.questions[4].topic, "AWS Networking");

      // Hydrate interview document persisted with those topic-tagged questions
      const hydrated = hydrateInterviewDoc(
        "int_new_1",
        {
          userId: "user_alice",
          position: "Full Stack Engineer",
          description: "Build React frontends and Node.js APIs.",
          experience: 4,
          techStack: "React, Node.js, PostgreSQL, AWS",
          techStackNormalized: normalizeTechStack("React, Node.js, PostgreSQL, AWS"),
          questions: body.questions,
          createdAt: new Date("2026-12-22T05:00:00.000Z"),
          updatedAt: new Date("2026-12-22T05:00:00.000Z"),
        },
        "user_alice"
      );

      assert.deepEqual(hydrated.techStackNormalized, ["react", "node.js", "postgresql", "aws"]);
      assert.equal(hydrated.questions[1].topic, "JavaScript Closures");
    } finally {
      server.close();
    }
  });

  it("4. Preserves legacy attempt via backfill and records subsequent retakes chronologically", () => {
    const attemptStore: AnswerAttemptRecord[] = [];
    const activeAnswers = new Map<string, HydratedAnswer>();

    // Start with a legacy pre-Phase-2 answer (no attemptId)
    const legacyDoc = hydrateAnswerDoc(
      "ans_1",
      {
        userId: "user_alice",
        mockIdRef: "int_1",
        question: "Explain JavaScript Closures.",
        correctanswer: "Functions retain references to their lexical environment.",
        useranswer: "A function inside another function that uses outer variables.",
        aiRating: 5,
        aiFeedback: "Basic understanding; mention lexical environment and garbage collection.",
        createdAt: "2026-11-10T10:00:00.000Z",
      },
      "user_alice"
    );
    activeAnswers.set("ans_1", legacyDoc);

    // Retake #1 (becomes Attempt #2): should backfill Attempt #1 AND append Attempt #2
    const plan2 = planRetakeWrite({
      authenticatedUserId: "user_alice",
      mockIdRef: "int_1",
      answerDocId: "ans_1",
      question: "Explain JavaScript Closures.",
      correctanswer: "Functions retain references to their lexical environment.",
      useranswer:
        "A closure binds a function to its lexical environment, allowing inner functions to access outer scope variables after the outer function returns.",
      aiRating: 8,
      aiFeedback: "Strong explanation of lexical scope; add a real-world memoization example.",
      topic: "JavaScript Closures",
      techStackNormalized: ["javascript", "react"],
      existingAnswer: activeAnswers.get("ans_1"),
      nowIso: "2026-11-25T10:00:00.000Z",
    });

    assert.ok(plan2.backfillAttempt, "Legacy answer must be backfilled before overwriting");
    assert.equal(plan2.backfillAttempt.attemptNumber, 1);
    assert.equal(plan2.backfillAttempt.aiRating, 5);
    assert.equal(plan2.newAttempt.attemptNumber, 2);
    assert.equal(plan2.newAttempt.aiRating, 8);
    assert.ok(plan2.newAttempt.attemptId.startsWith("att_"));

    attemptStore.push(plan2.backfillAttempt, plan2.newAttempt);
    activeAnswers.set(
      "ans_1",
      hydrateAnswerDoc(
        "ans_1",
        { ...plan2.activeAnswerPatch, createdAt: legacyDoc.createdAt, updatedAt: "2026-11-25T10:00:00.000Z" },
        "user_alice"
      )
    );

    // Retake #2 (becomes Attempt #3): existing doc already has attemptId, so NO duplicate backfill
    const plan3 = planRetakeWrite({
      authenticatedUserId: "user_alice",
      mockIdRef: "int_1",
      answerDocId: "ans_1",
      question: "Explain JavaScript Closures.",
      correctanswer: "Functions retain references to their lexical environment.",
      useranswer:
        "Closures retain lexical environment references across async callbacks, module privacy, and memoization, though capturing large objects can retain memory.",
      aiRating: 9.5,
      aiFeedback: "Excellent depth covering practical uses and memory implications.",
      existingAnswer: activeAnswers.get("ans_1"),
      nowIso: "2026-12-10T10:00:00.000Z",
    });

    assert.equal(plan3.backfillAttempt, null, "Must not duplicate backfill on subsequent retakes");
    assert.equal(plan3.newAttempt.attemptNumber, 3);
    assert.equal(plan3.newAttempt.aiRating, 9.5);
    assert.equal(plan3.newAttempt.topic, "JavaScript Closures");

    attemptStore.push(plan3.newAttempt);
    activeAnswers.set(
      "ans_1",
      hydrateAnswerDoc(
        "ans_1",
        { ...plan3.activeAnswerPatch, createdAt: legacyDoc.createdAt, updatedAt: "2026-12-10T10:00:00.000Z" },
        "user_alice"
      )
    );

    // Verify reading current active answer AND full historical progression (5 -> 8 -> 9.5)
    const current = selectActiveAnswers([...activeAnswers.values()], "user_alice");
    assert.equal(current.length, 1);
    assert.equal(current[0].aiRating, 9.5);
    assert.equal(current[0].attemptNumber, 3);

    const history = getOrderedAttempts(attemptStore, "user_alice", "int_1");
    assert.equal(history.length, 3);
    assert.deepEqual(
      history.map((h) => h.aiRating),
      [5, 8, 9.5]
    );
    assert.deepEqual(
      history.map((h) => h.attemptNumber),
      [1, 2, 3]
    );
  });

  it("5. Handles soft-archived Clear & Retake while preserving past attempts", () => {
    const archivedAnswer = hydrateAnswerDoc(
      "ans_archived",
      {
        userId: "user_alice",
        mockIdRef: "int_1",
        question: "Explain Event Loop.",
        correctanswer: "Handles async callbacks via queues.",
        useranswer: "Old attempt answer text that is at least thirty chars.",
        aiRating: 6,
        aiFeedback: "Needs microtask details.",
        attemptId: "att_old_1",
        attemptNumber: 1,
        isActive: false,
        archivedAt: "2026-12-20T00:00:00.000Z",
      },
      "user_alice"
    );

    // Active answers list should be empty right after Clear & Retake
    assert.deepEqual(selectActiveAnswers([archivedAnswer], "user_alice"), []);

    // Recording a new attempt reactivates the answer doc as Attempt #2 while keeping Attempt #1 intact
    const retakePlan = planRetakeWrite({
      authenticatedUserId: "user_alice",
      mockIdRef: "int_1",
      answerDocId: "ans_archived",
      question: "Explain Event Loop.",
      correctanswer: "Handles async callbacks via queues.",
      useranswer: "Microtasks run before macrotasks between each event loop phase in Node.js.",
      aiRating: 9,
      aiFeedback: "Great improvement covering microtask priority.",
      existingAnswer: archivedAnswer,
      nowIso: "2026-12-21T00:00:00.000Z",
    });

    assert.equal(retakePlan.activeAnswerPatch.isActive, true);
    assert.equal(retakePlan.activeAnswerPatch.attemptNumber, 2);
    assert.equal(retakePlan.newAttempt.aiRating, 9);
  });

  it("6. Prevents cross-user access on reads, retakes, and attempt history queries", () => {
    const bobsInterviewRaw = {
      userId: "user_bob",
      position: "Backend Engineer",
      description: "Design scalable APIs",
      experience: 5,
      techStack: "Node.js, PostgreSQL",
      questions: [{ question: "Explain ACID.", answer: "Atomicity, Consistency, Isolation, Durability." }],
    };

    assert.throws(
      () => hydrateInterviewDoc("int_bob", bobsInterviewRaw, "user_alice"),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === "FORBIDDEN"
    );

    const bobsAnswer = hydrateAnswerDoc(
      "ans_bob",
      {
        userId: "user_bob",
        mockIdRef: "int_bob",
        question: "Explain ACID.",
        correctanswer: "Atomicity, Consistency, Isolation, Durability.",
        useranswer: "ACID ensures reliable database transactions even under failures.",
        aiRating: 8,
        aiFeedback: "Good.",
      },
      "user_bob"
    );

    // Alice cannot hydrate Bob's answer
    assert.throws(
      () => hydrateAnswerDoc("ans_bob", bobsAnswer as unknown as Record<string, unknown>, "user_alice"),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );

    // Alice cannot overwrite Bob's answer via retake
    assert.throws(
      () =>
        planRetakeWrite({
          authenticatedUserId: "user_alice",
          mockIdRef: "int_bob",
          answerDocId: "ans_bob",
          question: "Explain ACID.",
          correctanswer: "ACID properties.",
          useranswer: "Attempted cross-user overwrite answer that exceeds thirty characters.",
          aiRating: 10,
          aiFeedback: "Spoofed.",
          existingAnswer: bobsAnswer,
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );

    // Scoped selectors never leak Bob's active answers or historical attempts to Alice
    assert.deepEqual(selectActiveAnswers([bobsAnswer], "user_alice"), []);
    const bobsAttempt: AnswerAttemptRecord = {
      attemptId: "att_bob_1",
      attemptNumber: 1,
      userId: "user_bob",
      mockIdRef: "int_bob",
      answerDocId: "ans_bob",
      question: "Explain ACID.",
      correctanswer: "ACID.",
      useranswer: "ACID properties answer.",
      aiRating: 8,
      aiFeedback: "Good.",
      recordedAtIso: "2026-12-20T10:00:00.000Z",
    };
    assert.deepEqual(getOrderedAttempts([bobsAttempt], "user_alice"), []);
  });
});
