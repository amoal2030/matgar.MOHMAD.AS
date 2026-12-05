import { FIRESTORE_DATABASE_ID, auth } from '../services/firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
  TRANSACTION = 'transaction',
}

export interface FirestoreDiagnosticMeta {
  operation: OperationType;
  path: string;
  source: string;
  databaseId: string;
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  databaseId: string;
  authInfo: {
    hasAuthenticatedUser: boolean;
    emailVerified: boolean | null;
    isAnonymous: boolean | null;
    tenantId: string | null;
    providerIds: string[];
  };
}

const DIAGNOSTIC_KEY = '__metjarDiagnostic';

export function attachFirestoreDiagnostic(
  error: unknown,
  meta: Omit<FirestoreDiagnosticMeta, 'databaseId'>
): unknown {
  const fullMeta: FirestoreDiagnosticMeta = {
    operation: meta.operation,
    path: meta.path,
    source: meta.source,
    databaseId: FIRESTORE_DATABASE_ID,
  };

  const errObj = error as { code?: string; message?: string; [DIAGNOSTIC_KEY]?: FirestoreDiagnosticMeta };
  const code = errObj?.code || 'unknown';

  console.error(
    `[METJAR][Firestore] code=${code} op=${fullMeta.operation.toUpperCase()} path="${fullMeta.path}" source=${fullMeta.source} db=${fullMeta.databaseId}`
  );

  if (error && typeof error === 'object') {
    try {
      errObj[DIAGNOSTIC_KEY] = fullMeta;
      return error;
    } catch {
      return {
        code,
        message: errObj?.message || String(error),
        [DIAGNOSTIC_KEY]: fullMeta,
      };
    }
  }

  return {
    code: 'unknown',
    message: String(error),
    [DIAGNOSTIC_KEY]: fullMeta,
  };
}

export function extractFirestoreDiagnostic(error: unknown): FirestoreDiagnosticMeta | null {
  if (!error || typeof error !== 'object') return null;
  const candidate = (error as Record<string, unknown>)[DIAGNOSTIC_KEY];
  if (!candidate || typeof candidate !== 'object') return null;
  const meta = candidate as Partial<FirestoreDiagnosticMeta>;
  if (typeof meta.operation === 'string' && typeof meta.path === 'string') {
    return {
      operation: meta.operation as OperationType,
      path: meta.path,
      source: typeof meta.source === 'string' ? meta.source : 'unknown',
      databaseId:
        typeof meta.databaseId === 'string' ? meta.databaseId : FIRESTORE_DATABASE_ID,
    };
  }
  return null;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    databaseId: FIRESTORE_DATABASE_ID,
    authInfo: {
      hasAuthenticatedUser: Boolean(auth.currentUser),
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerIds:
        auth.currentUser?.providerData
          ?.map((provider) => provider.providerId)
          .filter((id): id is string => typeof id === 'string') || [],
    },
    operationType,
    path,
  };
  console.error('[METJAR][FirestoreError]', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
