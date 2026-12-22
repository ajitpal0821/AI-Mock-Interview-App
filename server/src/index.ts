// Load and validate environment variables first
import { env } from "./config/env.js";
// Initialize Firebase Admin SDK on startup so misconfiguration fails fast
import "./config/firebase-admin.js";
import { createApp } from "./app.js";

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`[MockAI Backend] Running on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  console.log(`[MockAI Backend] Allowed CORS origin: ${env.CLIENT_ORIGIN}`);
});
