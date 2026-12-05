import { getApp, getApps, initializeApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';

export const FIREBASE_PROJECT_ID = 'metjar-platform';
export const FIRESTORE_DATABASE_ID = 'ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463';

const firebaseConfig: FirebaseOptions = {
  apiKey: 'AIzaSyA_KZ8F11qQfz9lVb9evR7faMUy0cPPs_A',
  authDomain: 'metjar-platform.firebaseapp.com',
  projectId: 'metjar-platform',
  storageBucket: 'metjar-platform.firebasestorage.app',
  messagingSenderId: '548497491931',
  appId: '1:548497491931:web:ed6a69defd8f75836a89fe',
  measurementId: 'G-5MCDPKHJMX',
};

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Bound strictly to the named Firestore database (never the default database)
export const db = getFirestore(app, FIRESTORE_DATABASE_ID);

export interface ConnectionCheckResult {
  reachable: boolean;
  authenticatedReadAllowed: boolean;
  code?: string;
  message: string;
}

/**
 * Safe read-only check against the named Firestore database.
 * Performs no writes and modifies no data.
 */
export async function verifyFirestoreConnection(): Promise<ConnectionCheckResult> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return {
      reachable: true,
      authenticatedReadAllowed: true,
      message: 'تم الاتصال بقاعدة البيانات المحددة وقراءة المستند بنجاح.',
    };
  } catch (error: unknown) {
    const firebaseErr = error as { code?: string; message?: string };
    const code = firebaseErr?.code ?? 'unknown';
    const rawMessage = firebaseErr?.message ?? String(error);

    if (code === 'permission-denied') {
      return {
        reachable: true,
        authenticatedReadAllowed: false,
        code,
        message:
          'تم الوصول إلى خادم قاعدة البيانات المحددة بنجاح، ولكن قواعد الأمان الحالية ترفض القراءة غير المصرح بها (permission-denied).',
      };
    }

    return {
      reachable: false,
      authenticatedReadAllowed: false,
      code,
      message: `تعذر الوصول إلى قاعدة البيانات المحددة (${code}): ${rawMessage}`,
    };
  }
}

export default app;
