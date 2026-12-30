import express, { type RequestHandler } from "express";
import cors from "cors";
import { clerkMiddleware } from "@clerk/express";
import { env } from "./config/env.js";
import systemRoutes from "./routes/system.routes.js";
import { createAiRouter, type AiRoutesDeps } from "./routes/ai.routes.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { createAnalystRouter, type AnalystRoutesDeps } from "./routes/analyst.routes.js";
import analyticsRoutes from "./routes/analytics.routes.js";
export interface CreateAppOptions {
  clerkHandler?: RequestHandler;
  aiRoutesDeps?: AiRoutesDeps;
  analystRoutesDeps?: AnalystRoutesDeps;
}

export const createApp = (options: CreateAppOptions = {}) => {
  const app = express();

  // 1. CORS — restrict browser requests to the configured frontend origin
  app.use(
    cors({
      origin: env.CLIENT_ORIGIN,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );

  // 2. JSON body parsing with a safe size limit
  app.use(express.json({ limit: "1mb" }));

  // 3. Clerk authentication middleware — verifies JWTs from Authorization: Bearer <token>
  app.use(
    options.clerkHandler ??
    clerkMiddleware({
      publishableKey: env.CLERK_PUBLISHABLE_KEY,
      secretKey: env.CLERK_SECRET_KEY,
    })
  );
  app.use("/api/analytics", analyticsRoutes);
  // 4. API routes
  app.use("/api/ai", createAiRouter(options.aiRoutesDeps));
  app.use("/api/analyst", createAnalystRouter(options.analystRoutesDeps));
  app.use("/api", systemRoutes);

  // 5. 404 & centralized error handling (must be registered last)
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
