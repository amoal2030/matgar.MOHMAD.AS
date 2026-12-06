import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { GITHUB_PAGES_ORIGIN, createApiApp } from '../server.ts';
import type {
  DecodedAuthToken,
  DocRefLike,
  FirestoreAdapter,
  ServiceDeps,
  TransactionLike,
} from '../server/invitationAcceptService.ts';
import { buildInviteUrl, resolveApiUrl } from '../src/utils/apiConfig.ts';

interface InMemoryStore {
  docs: Map<string, Record<string, unknown>>;
}

function createMemoryDeps(
  initialDocs: Record<string, Record<string, unknown>>,
  tokens: Record<string, DecodedAuthToken>,
  fixedNowMs = Date.UTC(2026, 5, 1, 12, 0, 0)
): { deps: ServiceDeps; store: InMemoryStore } {
  const store: InMemoryStore = {
    docs: new Map(
      Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)])
    ),
  };

  const makeAdapter = (workingDocs: Map<string, Record<string, unknown>>): FirestoreAdapter => ({
    doc: (docPath: string): DocRefLike => ({
      id: docPath.split('/').pop() || docPath,
      path: docPath,
    }),
    getDoc: async (ref) => {
      const data = workingDocs.get(ref.path);
      return {
        exists: data !== undefined,
        data: () => (data ? structuredClone(data) : undefined),
      };
    },
    runTransaction: async (fn) => {
      // Snapshot-isolated in-memory transaction
      const staged = new Map(
        Array.from(workingDocs.entries()).map(([k, v]) => [k, structuredClone(v)])
      );
      const tx: TransactionLike = {
        get: async (ref) => {
          const data = staged.get(ref.path);
          return {
            exists: data !== undefined,
            data: () => (data ? structuredClone(data) : undefined),
          };
        },
        update: (ref, patch) => {
          const current = staged.get(ref.path);
          if (!current) {
            throw new Error(`Document missing during update: ${ref.path}`);
          }
          staged.set(ref.path, { ...current, ...patch });
        },
      };

      const res = await fn(tx);
      workingDocs.clear();
      for (const [k, v] of staged.entries()) {
        workingDocs.set(k, v);
      }
      return res;
    },
    serverTimestamp: () => fixedNowMs,
  });

  return {
    store,
    deps: {
      authVerifier: {
        verifyIdToken: async (idToken: string) => {
          const decoded = tokens[idToken];
          if (!decoded) {
            const err = new Error('Invalid or expired token') as Error & { code?: string };
            err.code = 'auth/argument-error';
            throw err;
          }
          return decoded;
        },
      },
      db: makeAdapter(store.docs),
      now: () => fixedNowMs,
    },
  };
}

async function withTestServer(
  deps: ServiceDeps,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = createApiApp(deps);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

const NOW_MS = Date.UTC(2026, 5, 1, 12, 0, 0);
const FUTURE_MS = NOW_MS + 7 * 86_400_000;
const PAST_MS = NOW_MS - 60_000;

function seedBaseFixtures() {
  return createMemoryDeps(
    {
      'users/uid_invitee': {
        uid: 'uid_invitee',
        email: 'invitee@metjar.test',
        role: 'customer',
        organizationId: null,
        branchId: null,
        permissions: [],
        status: 'active',
      },
      'users/uid_other': {
        uid: 'uid_other',
        email: 'other@metjar.test',
        role: 'customer',
        organizationId: null,
        branchId: null,
        permissions: [],
        status: 'active',
      },
      'users/uid_existing_mgr': {
        uid: 'uid_existing_mgr',
        email: 'existing@metjar.test',
        role: 'org_manager',
        organizationId: 'org_taken',
        branchId: null,
        permissions: [],
        status: 'active',
      },
      'organizations/org_alpha': {
        id: 'org_alpha',
        name: 'متجر ألفا التجاري',
        slug: 'alpha-mart',
        status: 'active',
        managerUid: null,
      },
      'organizations/org_inactive': {
        id: 'org_inactive',
        name: 'مؤسسة معطلة',
        slug: 'inactive-org',
        status: 'inactive',
        managerUid: null,
      },
      'organizations/org_taken': {
        id: 'org_taken',
        name: 'مؤسسة لها مدير',
        slug: 'taken-org',
        status: 'active',
        managerUid: 'uid_existing_mgr',
      },
      'invitations/MJ_ORG_VALID001': {
        code: 'MJ_ORG_VALID001',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_alpha',
        organizationName: 'متجر ألفا التجاري',
        branchId: null,
        status: 'pending',
        expiresAt: FUTURE_MS,
      },
      'invitations/MJ_ORG_EXPIRED1': {
        code: 'MJ_ORG_EXPIRED1',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_alpha',
        organizationName: 'متجر ألفا التجاري',
        branchId: null,
        status: 'pending',
        expiresAt: PAST_MS,
      },
      'invitations/MJ_ORG_REVOKED1': {
        code: 'MJ_ORG_REVOKED1',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_alpha',
        organizationName: 'متجر ألفا التجاري',
        branchId: null,
        status: 'revoked',
        expiresAt: FUTURE_MS,
      },
      'invitations/MJ_ORG_USED0001': {
        code: 'MJ_ORG_USED0001',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_alpha',
        organizationName: 'متجر ألفا التجاري',
        branchId: null,
        status: 'accepted',
        usedByUid: 'uid_someone',
        expiresAt: FUTURE_MS,
      },
      'invitations/MJ_ORG_MISSINGORG': {
        code: 'MJ_ORG_MISSINGORG',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_does_not_exist',
        organizationName: 'مؤسسة غير موجودة',
        branchId: null,
        status: 'pending',
        expiresAt: FUTURE_MS,
      },
      'invitations/MJ_ORG_INACTIVE1': {
        code: 'MJ_ORG_INACTIVE1',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_inactive',
        organizationName: 'مؤسسة معطلة',
        branchId: null,
        status: 'pending',
        expiresAt: FUTURE_MS,
      },
      'invitations/MJ_ORG_TAKENORG1': {
        code: 'MJ_ORG_TAKENORG1',
        email: 'invitee@metjar.test',
        role: 'org_manager',
        organizationId: 'org_taken',
        organizationName: 'مؤسسة لها مدير',
        branchId: null,
        status: 'pending',
        expiresAt: FUTURE_MS,
      },
    },
    {
      token_invitee: {
        uid: 'uid_invitee',
        email: 'invitee@metjar.test',
        email_verified: true,
      },
      token_other: {
        uid: 'uid_other',
        email: 'other@metjar.test',
        email_verified: true,
      },
      token_unverified: {
        uid: 'uid_invitee',
        email: 'invitee@metjar.test',
        email_verified: false,
      },
      token_existing_mgr: {
        uid: 'uid_existing_mgr',
        email: 'existing@metjar.test',
        email_verified: true,
      },
    },
    NOW_MS
  );
}

test('POST /api/invitations/accept succeeds for matching verified invitee and commits atomically', async () => {
  const { deps, store } = seedBaseFixtures();

  await withTestServer(deps, async (baseUrl) => {
    // 1. Safe inspect returns valid state and verified org name
    const inspectRes = await fetch(`${baseUrl}/api/invitations/inspect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_invitee',
      },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(inspectRes.status, 200);
    const inspectBody = (await inspectRes.json()) as Record<string, unknown>;
    assert.equal(inspectBody.state, 'valid');
    assert.equal(inspectBody.organizationName, 'متجر ألفا التجاري');

    // 2. Accept invitation
    const acceptRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_invitee',
      },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = (await acceptRes.json()) as {
      success: boolean;
      invitation: { status: string; organizationId: string; role: string };
    };
    assert.equal(acceptBody.success, true);
    assert.equal(acceptBody.invitation.status, 'accepted');
    assert.equal(acceptBody.invitation.organizationId, 'org_alpha');
    assert.equal(acceptBody.invitation.role, 'org_manager');

    // 3. Verify atomic Firestore mutations
    const userDoc = store.docs.get('users/uid_invitee');
    const orgDoc = store.docs.get('organizations/org_alpha');
    const invDoc = store.docs.get('invitations/MJ_ORG_VALID001');
    assert.equal(userDoc?.role, 'org_manager');
    assert.equal(userDoc?.organizationId, 'org_alpha');
    assert.equal(userDoc?.branchId, null);
    assert.equal(orgDoc?.managerUid, 'uid_invitee');
    assert.equal(invDoc?.status, 'accepted');
    assert.equal(invDoc?.usedByUid, 'uid_invitee');

    // 4. Prevent double-use / reuse of the same code
    const reuseRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_invitee',
      },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(reuseRes.status, 409);
    const reuseBody = (await reuseRes.json()) as { errorCode: string };
    assert.equal(reuseBody.errorCode, 'invite-already-used');
  });
});

test('Rejects different email and never leaks invitation email or organization name on inspect', async () => {
  const { deps, store } = seedBaseFixtures();

  await withTestServer(deps, async (baseUrl) => {
    const inspectRes = await fetch(`${baseUrl}/api/invitations/inspect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_other',
      },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(inspectRes.status, 200);
    const inspectBody = (await inspectRes.json()) as Record<string, unknown>;
    assert.equal(inspectBody.state, 'email_mismatch');
    assert.equal(inspectBody.invitedEmail, undefined);
    assert.equal(inspectBody.organizationName, undefined);
    assert.equal(inspectBody.organizationId, undefined);

    const acceptRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_other',
      },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(acceptRes.status, 403);
    const acceptBody = (await acceptRes.json()) as { errorCode: string };
    assert.equal(acceptBody.errorCode, 'invite-email-mismatch');
    assert.equal(store.docs.get('users/uid_other')?.role, 'customer');
    assert.equal(store.docs.get('organizations/org_alpha')?.managerUid, null);
  });
});

test('Rejects expired, revoked, and already-accepted invitations', async () => {
  const { deps } = seedBaseFixtures();

  await withTestServer(deps, async (baseUrl) => {
    const expiredRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: 'MJ_ORG_EXPIRED1' }),
    });
    assert.equal(expiredRes.status, 410);
    assert.equal(((await expiredRes.json()) as { errorCode: string }).errorCode, 'invite-expired');

    const revokedRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: 'MJ_ORG_REVOKED1' }),
    });
    assert.equal(revokedRes.status, 410);
    assert.equal(((await revokedRes.json()) as { errorCode: string }).errorCode, 'invite-revoked');

    const usedRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: 'MJ_ORG_USED0001' }),
    });
    assert.equal(usedRes.status, 409);
    assert.equal(((await usedRes.json()) as { errorCode: string }).errorCode, 'invite-already-used');
  });
});

test('Rejects missing organization, inactive organization, and organization with existing managerUid', async () => {
  const { deps } = seedBaseFixtures();

  await withTestServer(deps, async (baseUrl) => {
    const missingRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: 'MJ_ORG_MISSINGORG' }),
    });
    assert.equal(missingRes.status, 404);
    assert.equal(((await missingRes.json()) as { errorCode: string }).errorCode, 'org-not-found');

    const inactiveRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: 'MJ_ORG_INACTIVE1' }),
    });
    assert.equal(inactiveRes.status, 409);
    assert.equal(((await inactiveRes.json()) as { errorCode: string }).errorCode, 'org-inactive');

    const takenRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: 'MJ_ORG_TAKENORG1' }),
    });
    assert.equal(takenRes.status, 409);
    assert.equal(
      ((await takenRes.json()) as { errorCode: string }).errorCode,
      'org-manager-already-assigned'
    );
  });
});

test('Rejects unauthenticated, unverified email, invalid code, and browser privilege injection fields', async () => {
  const { deps } = seedBaseFixtures();

  await withTestServer(deps, async (baseUrl) => {
    const unauthRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(unauthRes.status, 401);

    const unverifiedRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_unverified' },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(unverifiedRes.status, 403);
    assert.equal(
      ((await unverifiedRes.json()) as { errorCode: string }).errorCode,
      'email-not-verified'
    );

    const tamperedRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({
        code: 'MJ_ORG_VALID001',
        role: 'platform_admin',
        organizationId: 'org_other',
      }),
    });
    assert.equal(tamperedRes.status, 400);
    assert.equal(
      ((await tamperedRes.json()) as { errorCode: string }).errorCode,
      'forbidden-client-fields'
    );

    const badCodeRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
      body: JSON.stringify({ code: '../bad' }),
    });
    assert.equal(badCodeRes.status, 400);
    assert.equal(
      ((await badCodeRes.json()) as { errorCode: string }).errorCode,
      'invalid-invite-code'
    );
  });
});

test('Logs do not leak invitation codes or bearer tokens during accept or inspect', async () => {
  const { deps } = seedBaseFixtures();
  const capturedLogs: string[] = [];
  const originalInfo = console.info;
  console.info = (...args: unknown[]) => {
    capturedLogs.push(args.map(String).join(' '));
  };

  try {
    await withTestServer(deps, async (baseUrl) => {
      await fetch(`${baseUrl}/api/invitations/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
        body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
      });
      await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token_invitee' },
        body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
      });
    });

    const combined = capturedLogs.join('\n');
    assert.ok(combined.includes('[invitations/inspect]'));
    assert.ok(combined.includes('[invitations/accept]'));
    assert.equal(combined.includes('MJ_ORG_VALID001'), false);
    assert.equal(combined.includes('token_invitee'), false);
    assert.equal(combined.includes('invitee@metjar.test'), false);
  } finally {
    console.info = originalInfo;
  }
});

test(
  'Firestore Emulator integration: real Admin SDK runTransaction accepts invitation atomically on local emulator',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { getApp, getApps, initializeApp } = await import('firebase-admin/app');
    const { FieldValue, Timestamp, getFirestore } = await import('firebase-admin/firestore');
    const { FIRESTORE_DATABASE_ID } = await import('../server/firebaseAdmin.ts');

    const app =
      getApps().length > 0
        ? getApp()
        : initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-metjar' });
    const adminDb = getFirestore(app, FIRESTORE_DATABASE_ID);

    const orgId = 'org_emu_accept_1';
    const uid = 'uid_emu_invitee_1';
    const code = 'MJ_ORG_EMU_TEST1';
    const email = 'emu_manager@metjar.test';

    await adminDb.doc(`organizations/${orgId}`).set({
      id: orgId,
      name: 'مؤسسة المحاكي الموثوقة',
      slug: 'emu-accept-org',
      status: 'active',
      managerUid: null,
      createdByUid: 'uid_admin',
    });

    await adminDb.doc(`users/${uid}`).set({
      uid,
      email,
      displayName: 'Emu Invitee',
      role: 'customer',
      organizationId: null,
      branchId: null,
      permissions: [],
      status: 'active',
      emailVerified: true,
    });

    await adminDb.doc(`invitations/${code}`).set({
      code,
      email,
      role: 'org_manager',
      organizationId: orgId,
      organizationName: 'مؤسسة المحاكي الموثوقة',
      branchId: null,
      permissions: [],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: 'uid_admin',
    });

    const emuDeps: ServiceDeps = {
      authVerifier: {
        verifyIdToken: async (token) => {
          assert.equal(token, 'emu-verified-token');
          return { uid, email, email_verified: true };
        },
      },
      db: {
        doc: (p) => adminDb.doc(p),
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
      },
    };

    await withTestServer(emuDeps, async (baseUrl) => {
      const acceptRes = await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer emu-verified-token',
        },
        body: JSON.stringify({ code }),
      });
      assert.equal(acceptRes.status, 200);

      const [userSnap, orgSnap, invSnap] = await Promise.all([
        adminDb.doc(`users/${uid}`).get(),
        adminDb.doc(`organizations/${orgId}`).get(),
        adminDb.doc(`invitations/${code}`).get(),
      ]);

      assert.equal(userSnap.data()?.role, 'org_manager');
      assert.equal(userSnap.data()?.organizationId, orgId);
      assert.equal(orgSnap.data()?.managerUid, uid);
      assert.equal(invSnap.data()?.status, 'accepted');
      assert.equal(invSnap.data()?.usedByUid, uid);

      // Replay must fail cleanly with 409
      const secondRes = await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer emu-verified-token',
        },
        body: JSON.stringify({ code }),
      });
      assert.equal(secondRes.status, 409);
    });
  }
);

test('GitHub Pages subpath invite URL and VITE_API_BASE_URL resolver preserve subpath and query', () => {
  const ghUrl = buildInviteUrl('MJ_ORG_A8K2P9Q4R7M2', {
    origin: 'https://amoal2030.github.io',
    basePath: '/matgar.MOHMAD.AS/',
  });
  assert.equal(
    ghUrl,
    'https://amoal2030.github.io/matgar.MOHMAD.AS/?invite=MJ_ORG_A8K2P9Q4R7M2'
  );

  const ghUrlNormalized = buildInviteUrl('MJ_ORG_TEST99', {
    origin: 'https://amoal2030.github.io',
    basePath: 'matgar.MOHMAD.AS',
  });
  assert.equal(
    ghUrlNormalized,
    'https://amoal2030.github.io/matgar.MOHMAD.AS/?invite=MJ_ORG_TEST99'
  );

  assert.equal(
    resolveApiUrl('/api/invitations/accept', 'https://api.metjar.example.com/'),
    'https://api.metjar.example.com/api/invitations/accept'
  );
  assert.equal(resolveApiUrl('/api/invitations/inspect', ''), '/api/invitations/inspect');
  assert.equal(resolveApiUrl('/api/invitations/accept', 'invalid-url'), '/api/invitations/accept');
});

test('CORS allows https://amoal2030.github.io and rejects untrusted origins with 403', async () => {
  const { deps } = seedBaseFixtures();

  await withTestServer(deps, async (baseUrl) => {
    const preflightAllowed = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'OPTIONS',
      headers: {
        Origin: GITHUB_PAGES_ORIGIN,
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(preflightAllowed.status, 204);
    assert.equal(preflightAllowed.headers.get('access-control-allow-origin'), GITHUB_PAGES_ORIGIN);

    const postAllowed = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: {
        Origin: GITHUB_PAGES_ORIGIN,
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_invitee',
      },
      body: JSON.stringify({ code: 'MJ_ORG_VALID001' }),
    });
    assert.equal(postAllowed.status, 200);
    assert.equal(postAllowed.headers.get('access-control-allow-origin'), GITHUB_PAGES_ORIGIN);

    const untrustedRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil-attacker.example.com',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(untrustedRes.status, 403);
    assert.equal(untrustedRes.headers.get('access-control-allow-origin'), null);
  });
});

test('Client invitation inspect and accept return clear message when Backend is unavailable (static 404 HTML or network error)', async () => {
  const { acceptInvitationByCode, inspectInvitationByCode } = await import(
    '../src/services/invitationService.ts'
  );

  const mockUser = {
    uid: 'uid_static_test',
    email: 'invitee@metjar.test',
    emailVerified: true,
    getIdToken: async () => 'fake-client-token',
  } as unknown as import('firebase/auth').User;

  const originalFetch = globalThis.fetch;
  try {
    // 1. Simulate GitHub Pages returning 404 HTML for /api/invitations/*
    globalThis.fetch = async () =>
      new Response('<html><body>404 Not Found</body></html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });

    const inspectStatic = await inspectInvitationByCode('MJ_ORG_STATIC01', mockUser);
    assert.equal(inspectStatic.success, false);
    assert.equal(inspectStatic.errorCode, 'backend-not-configured');
    assert.match(inspectStatic.errorMessage || '', /Backend/);

    const acceptStatic = await acceptInvitationByCode('MJ_ORG_STATIC01', mockUser);
    assert.equal(acceptStatic.success, false);
    assert.equal(acceptStatic.errorCode, 'backend-not-configured');
    assert.match(acceptStatic.errorMessage || '', /Backend/);

    // 2. Simulate network failure when backend host is unreachable
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    const inspectNetErr = await inspectInvitationByCode('MJ_ORG_STATIC01', mockUser);
    assert.equal(inspectNetErr.success, false);
    assert.equal(inspectNetErr.errorCode, 'backend-not-configured');
    assert.ok((inspectNetErr.errorMessage || '').length > 10);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


