import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const FIREBASE_PROJECT_ID = 'metjar-platform';
export const FIRESTORE_DATABASE_ID = 'ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463';

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

/**
 * Initializes Firebase Admin SDK strictly using Application Default Credentials (ADC)
 * and binds Firestore to the designated named database without ever loading local key files.
 */
export function getAdminApp(): App {
  if (cachedApp) return cachedApp;

  const projectId =
    process.env.FIRESTORE_EMULATOR_HOST && process.env.GCLOUD_PROJECT
      ? process.env.GCLOUD_PROJECT
      : FIREBASE_PROJECT_ID;

  cachedApp = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return cachedApp;
}

export function getAdminAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  cachedAuth = getAuth(getAdminApp());
  return cachedAuth;
}

export function getAdminDb(): Firestore {
  if (cachedDb) return cachedDb;
  cachedDb = getFirestore(getAdminApp(), FIRESTORE_DATABASE_ID);
  return cachedDb;
}
