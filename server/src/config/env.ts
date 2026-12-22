import "dotenv/config";
import { z } from "zod";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    CLIENT_ORIGIN: z.string().url().default("http://localhost:5173"),

    // Clerk server credentials (NEVER prefix with VITE_)
    CLERK_PUBLISHABLE_KEY: z.string().min(1, "CLERK_PUBLISHABLE_KEY is required"),
    CLERK_SECRET_KEY: z.string().min(1, "CLERK_SECRET_KEY is required"),

    // Gemini server-only API key (NEVER prefix with VITE_)
    GEMINI_API_KEY: z.string().min(1, "GEMINI_API_KEY is required"),
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(25000),

    // Per-user AI rate limiting defaults (20 requests per 15 minutes)
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(15 * 60 * 1000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(20),

    // Firebase Admin credentials:
    // Option A: path to a local gitignored service-account JSON file
    FIREBASE_SERVICE_ACCOUNT_PATH: z.string().optional(),
    // Option B: individual env variables (recommended for cloud deployments)
    FIREBASE_PROJECT_ID: z.string().optional(),
    FIREBASE_CLIENT_EMAIL: z.string().email().optional(),
    FIREBASE_PRIVATE_KEY: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    const hasFilePath = Boolean(data.FIREBASE_SERVICE_ACCOUNT_PATH?.trim());
    const hasInlineCreds = Boolean(
      data.FIREBASE_PROJECT_ID?.trim() &&
        data.FIREBASE_CLIENT_EMAIL?.trim() &&
        data.FIREBASE_PRIVATE_KEY?.trim()
    );

    if (!hasFilePath && !hasInlineCreds) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["FIREBASE_PROJECT_ID"],
        message:
          "Provide either FIREBASE_SERVICE_ACCOUNT_PATH or all three of FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.",
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid backend environment configuration:");
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  // .env files escape newlines as literal "\\n"; restore actual newlines for PEM parsing
  FIREBASE_PRIVATE_KEY: parsed.data.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
};
