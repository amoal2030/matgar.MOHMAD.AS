import express, { type Express, type Request, type Response } from 'express';
import { FieldValue } from 'firebase-admin/firestore';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  getAdminAuth,
  getAdminDb,
} from './server/firebaseAdmin.ts';
import {
  acceptInvitationForUser,
  extractBearerToken,
  inspectInvitationForUser,
  type FirestoreAdapter,
  type ServiceDeps,
} from './server/invitationAcceptService.ts';

const PORT = 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createFirebaseServiceDeps(): ServiceDeps {
  const adminAuth = getAdminAuth();
  const adminDb = getAdminDb();

  const dbAdapter: FirestoreAdapter = {
    doc: (docPath: string) => adminDb.doc(docPath),
    getDoc: async (ref) => {
      const snap = await adminDb.doc(ref.path).get();
      return {
        exists: snap.exists,
        data: () => snap.data() as Record<string, unknown> | undefined,
      };
    },
    runTransaction: async (fn) =>
      adminDb.runTransaction(async (tx) =>
        fn({
          get: async (ref) => {
            const snap = await tx.get(adminDb.doc(ref.path));
            return {
              exists: snap.exists,
              data: () => snap.data() as Record<string, unknown> | undefined,
            };
          },
          update: (ref, data) => tx.update(adminDb.doc(ref.path), data),
        })
      ),
    serverTimestamp: () => FieldValue.serverTimestamp(),
  };

  return {
    authVerifier: {
      verifyIdToken: async (idToken: string, checkRevoked = true) => {
        const decoded = await adminAuth.verifyIdToken(idToken, checkRevoked);
        return {
          uid: decoded.uid,
          email: decoded.email,
          email_verified: decoded.email_verified,
        };
      },
    },
    db: dbAdapter,
  };
}

export function createApiApp(customDeps?: ServiceDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  const resolveDeps = (): ServiceDeps => customDeps ?? createFirebaseServiceDeps();

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIRESTORE_DATABASE_ID,
    });
  });

  app.post('/api/invitations/inspect', async (req: Request, res: Response) => {
    const idToken = extractBearerToken(req.headers.authorization);
    const rawCode =
      req.body && typeof req.body === 'object' && typeof (req.body as { code?: unknown }).code === 'string'
        ? (req.body as { code: string }).code
        : '';

    const result = await inspectInvitationForUser(resolveDeps(), {
      idToken,
      code: rawCode,
    });

    const { httpStatus, ...payload } = result;
    console.info(
      `[invitations/inspect] status=${httpStatus} state=${result.state ?? result.errorCode ?? 'error'}`
    );
    res.status(httpStatus).json(payload);
  });

  app.post('/api/invitations/accept', async (req: Request, res: Response) => {
    const idToken = extractBearerToken(req.headers.authorization);
    const result = await acceptInvitationForUser(resolveDeps(), {
      idToken,
      body: req.body,
    });

    const { httpStatus, ...payload } = result;
    // Safe structured audit log: never emit invitation codes, tokens, or emails
    console.info(
      `[invitations/accept] status=${httpStatus} outcome=${
        result.success ? `accepted:org=${result.invitation?.organizationId ?? 'unknown'}` : result.errorCode
      }`
    );
    res.status(httpStatus).json(payload);
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      errorCode: 'api-route-not-found',
      errorMessage: 'نقطة النهاية المطلوبة غير موجودة.',
    });
  });

  return app;
}

export async function startServer(): Promise<void> {
  const app = createApiApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexPath)) {
        res.status(503).send('Application build not found.');
        return;
      }
      res.sendFile(indexPath);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.info(
      `[metjar-server] listening on http://0.0.0.0:${PORT} (mode=${
        isProd ? 'production' : 'development'
      }, project=${FIREBASE_PROJECT_ID})`
    );
  });
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  startServer().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Unknown startup error';
    console.error(`[metjar-server] failed to start: ${message}`);
    process.exit(1);
  });
}
