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
 * Normalizes a comma/slash-separated techStack string into deduplicated canonical lowercase tokens.
 */
export function normalizeTechStack(input?: string | string[] | null): string[] {
  if (!input) return [];

  const rawTokens = Array.isArray(input) ? input : input.split(/[,/;|&]+/);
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
 * Generates a unique attempt identifier for immutable answer_attempts records.
 */
export function createAttemptId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `att_${crypto.randomUUID()}`;
  }
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Safely converts a Firestore Timestamp, Date, or ISO string to an ISO-8601 string.
 */
export function toIsoTimestamp(value: unknown): string {
  if (typeof value === "string" && !Number.isNaN(new Date(value).getTime())) {
    return new Date(value).toISOString();
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (value && typeof value === "object" && "toDate" in value) {
    const fn = (value as { toDate?: () => Date }).toDate;
    if (typeof fn === "function") {
      const d = fn();
      if (d instanceof Date && !Number.isNaN(d.getTime())) {
        return d.toISOString();
      }
    }
  }
  return new Date().toISOString();
}
