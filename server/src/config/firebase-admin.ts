import { readFileSync } from "node:fs";
import path from "node:path";
import { cert, getApp, getApps, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { env } from "./env.js";

function loadServiceAccount(): ServiceAccount {
  if (env.FIREBASE_SERVICE_ACCOUNT_PATH) {
    const resolvedPath = path.resolve(process.cwd(), env.FIREBASE_SERVICE_ACCOUNT_PATH);
    const raw = readFileSync(resolvedPath, "utf-8");
    return JSON.parse(raw) as ServiceAccount;
  }

  return {
    projectId: env.FIREBASE_PROJECT_ID!,
    clientEmail: env.FIREBASE_CLIENT_EMAIL!,
    privateKey: env.FIREBASE_PRIVATE_KEY!,
  };
}

const adminApp =
  getApps().length > 0
    ? getApp()
    : initializeApp({
        credential: cert(loadServiceAccount()),
      });

export const adminDb = getFirestore(adminApp);

export const isFirebaseAdminReady = (): boolean => getApps().length > 0;
