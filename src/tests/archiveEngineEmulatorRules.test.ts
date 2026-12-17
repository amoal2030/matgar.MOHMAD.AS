/**
 * Central Archive Engine — Firestore Candidate Rules Emulator Suite (AL EQFAL)
 * ----------------------------------------------------------------------------
 * Empirically tests `firestore.archive-engine.candidate.rules` against the local
 * Firestore Emulator on the canonical named database:
 *   `ai-studio-aleqfal-cf1d4528-a7af-44d6-b623-8a556a614788`
 *
 * Does NOT modify or deploy production `firestore.rules`.
 *
 * Run locally or in CI (JDK 21+ required):
 *   firebase emulators:exec \
 *     --config firebase.emulator.archive.test.json \
 *     --only firestore \
 *     --project scenic-proton-s3kqt \
 *     "npx tsx src/tests/archiveEngineEmulatorRules.test.ts"
 */
import * as assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeNamedDbTestEnvironment,
  NamedDbRulesTestEnvironment,
  Timestamp,
} from './namedDbEmulatorHarness';
import { buildDefaultPermissionsForRole } from '../utils/permissions';

const VALID_SHA_A = 'a'.repeat(64);
const VALID_SHA_B = 'b'.repeat(64);
const VALID_SLOT_A = `slot_${'1'.repeat(32)}`;
const VALID_SLOT_B = `slot_${'2'.repeat(32)}`;

async function main() {
  console.log('========================================================================');
  console.log('   AL EQFAL — CENTRAL ARCHIVE ENGINE CANDIDATE RULES EMULATOR SUITE     ');
  console.log('========================================================================');

  const testEnv: NamedDbRulesTestEnvironment = await initializeNamedDbTestEnvironment({
    rulesPath: 'firestore.archive-engine.candidate.rules',
  });

  const nowMs = Date.now();
  const dayMs = 86_400_000;
  const tsPast = Timestamp.fromMillis(nowMs - 2 * dayMs);
  const tsFuture = Timestamp.fromMillis(nowMs + 30 * dayMs);
  const tsExpired = Timestamp.fromMillis(nowMs - 5 * dayMs);
  const nowIso = '2026-06-15T10:00:00.000Z';
  const laterIso = '2026-06-15T10:05:00.000Z';
  const earlierIso = '2026-06-15T09:00:00.000Z';

  const SA_UID = 'uid_sa_archive';
  const SA_EMAIL = 'amoal2030@gmail.com';
  const ORG_A = 'org_archive_a';
  const BR_A = 'br_archive_a1';

  const OWNER_B = 'uid_owner_b_archive';
  const OWNER_B_EMAIL = 'owner.b@example.com';
  const SECOND_MGR_B = 'uid_mgr2_b_archive';
  const SECOND_MGR_B_EMAIL = 'mgr2.b@example.com';
  const BM_B = 'uid_bm_b_archive';
  const EMP_B = 'uid_emp_b_archive';
  const ORG_B = 'org_archive_b';
  const BR_B = 'br_archive_b1';

  const OWNER_C = 'uid_owner_c_expired';
  const ORG_C = 'org_archive_c_expired';

  let passed = 0;
  let failed = 0;

  const runCase = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  PASS: ${name}`);
      passed += 1;
    } catch (err) {
      console.error(`  FAIL: ${name} -> ${err instanceof Error ? err.message : err}`);
      failed += 1;
    }
  };

  const makeIndex = (overrides: Record<string, unknown> = {}) => ({
    id: 'idx_b_closings_2026_04',
    orgId: ORG_B,
    orgName: 'مؤسسة باء',
    branchId: BR_B,
    branchName: 'الفرع الرئيسي',
    sectionId: 'closings',
    collections: ['closings'],
    isMasterSnapshot: false,
    period: '2026-04',
    slotKey: VALID_SLOT_A,
    driveFileId: 'drv_file_001',
    driveFileName: 'aleqfal_org_b_br1_closings_2026-04.json',
    driveFolderId: 'drv_fld_001',
    driveFolderPath: 'Org B / الأرشيف الشامل / الفرع الرئيسي / الإقفالات / 2026 / 04',
    driveWebViewLink: 'https://drive.google.com/file/d/drv_file_001/view',
    status: 'verified',
    recordCount: 12,
    recordIdsSha256: VALID_SHA_A,
    checksumSha256: VALID_SHA_B,
    fileSizeBytes: 4096,
    totals: { count: 12, totalSales: 15000 },
    schemaVersion: '1.0',
    trigger: 'manual_org',
    lastRunId: 'run_20260615100000_001',
    verifiedAt: nowIso,
    verifiedByUid: OWNER_B,
    purgedCount: 0,
    purgedAt: null,
    purgeSkippedReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  });

  const makeRun = (overrides: Record<string, unknown> = {}) => ({
    id: 'run_20260615100000_001',
    scope: 'organization',
    orgId: ORG_B,
    trigger: 'manual_org',
    status: 'completed',
    actorUid: OWNER_B,
    actorEmail: OWNER_B_EMAIL,
    startedAt: nowIso,
    finishedAt: laterIso,
    purgeRequested: false,
    includeCurrentPeriod: false,
    orgsTotal: 1,
    orgsArchived: 1,
    orgsUpToDate: 0,
    orgsAwaitingOwnerAuth: 0,
    orgsDriveNotConnected: 0,
    orgsFailed: 0,
    branchesScanned: 1,
    chunksTotal: 1,
    chunksCompleted: 1,
    chunksFailed: 0,
    recordsArchived: 12,
    filesUploaded: 1,
    filesUpdated: 0,
    filesReused: 0,
    bytesArchived: 4096,
    recordsPurged: 0,
    indexPersistenceUnavailable: false,
    rulesNotDeployedNotice: null,
    orgResults: [{ orgId: ORG_B, status: 'archived' }],
    errors: [],
    persistedToFirestore: true,
    ...overrides,
  });

  const makeConfig = (overrides: Record<string, unknown> = {}) => ({
    orgId: ORG_B,
    autoArchiveOnPeriodClose: true,
    autoPeriodicEnabled: true,
    retentionDays: 30,
    periodicIntervalHours: 24,
    purgeVerifiedDetails: false,
    lastAutoRunAt: null,
    lastAutoRunStatus: null,
    updatedAt: nowIso,
    updatedByUid: OWNER_B,
    ...overrides,
  });

  try {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc(`organizations/${ORG_A}`).set({
        id: ORG_A,
        name: 'مؤسسة ألف',
        ownerId: SA_UID,
        ownerEmail: SA_EMAIL,
        isActive: true,
        subscriptionStatus: 'active',
        subscriptionPlan: '1y',
        subscriptionStartAt: tsPast,
        subscriptionEndAt: tsFuture,
        createdAt: nowIso,
      });
      await db.doc(`branches/${BR_A}`).set({
        id: BR_A,
        orgId: ORG_A,
        name: 'فرع ألف',
        code: 'A1',
        isActive: true,
      });
      await db.doc(`users/${SA_UID}`).set({
        uid: SA_UID,
        orgId: ORG_A,
        email: SA_EMAIL,
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
      });

      await db.doc(`organizations/${ORG_B}`).set({
        id: ORG_B,
        name: 'مؤسسة باء',
        ownerId: OWNER_B,
        ownerEmail: OWNER_B_EMAIL,
        isActive: true,
        subscriptionStatus: 'active',
        subscriptionPlan: '1m',
        subscriptionStartAt: tsPast,
        subscriptionEndAt: tsFuture,
        createdAt: nowIso,
      });
      await db.doc(`branches/${BR_B}`).set({
        id: BR_B,
        orgId: ORG_B,
        name: 'الفرع الرئيسي',
        code: 'B1',
        isActive: true,
      });
      await db.doc(`users/${OWNER_B}`).set({
        uid: OWNER_B,
        orgId: ORG_B,
        email: OWNER_B_EMAIL,
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
      });
      await db.doc(`users/${SECOND_MGR_B}`).set({
        uid: SECOND_MGR_B,
        orgId: ORG_B,
        email: SECOND_MGR_B_EMAIL,
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
      });
      await db.doc(`users/${BM_B}`).set({
        uid: BM_B,
        orgId: ORG_B,
        email: 'bm.b@example.com',
        role: 'branch_manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('branch_manager'),
      });
      await db.doc(`users/${EMP_B}`).set({
        uid: EMP_B,
        orgId: ORG_B,
        email: 'emp.b@example.com',
        role: 'employee',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('employee'),
      });

      await db.doc(`organizations/${ORG_C}`).set({
        id: ORG_C,
        name: 'مؤسسة جيم منتهية',
        ownerId: OWNER_C,
        ownerEmail: 'owner.c@example.com',
        isActive: true,
        subscriptionStatus: 'active',
        subscriptionPlan: '1m',
        subscriptionStartAt: Timestamp.fromMillis(nowMs - 40 * dayMs),
        subscriptionEndAt: tsExpired,
        createdAt: nowIso,
      });
      await db.doc(`users/${OWNER_C}`).set({
        uid: OWNER_C,
        orgId: ORG_C,
        email: 'owner.c@example.com',
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
      });
    });

    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const saDb = testEnv.authenticatedContext(SA_UID, { email: SA_EMAIL, email_verified: true }).firestore();
    const saUnverifiedDb = testEnv
      .authenticatedContext('uid_sa_fake', { email: SA_EMAIL, email_verified: false })
      .firestore();
    const ownerBDb = testEnv
      .authenticatedContext(OWNER_B, { email: OWNER_B_EMAIL, email_verified: true })
      .firestore();
    const mgr2BDb = testEnv
      .authenticatedContext(SECOND_MGR_B, { email: SECOND_MGR_B_EMAIL, email_verified: true })
      .firestore();
    const bmBDb = testEnv
      .authenticatedContext(BM_B, { email: 'bm.b@example.com', email_verified: true })
      .firestore();
    const empBDb = testEnv
      .authenticatedContext(EMP_B, { email: 'emp.b@example.com', email_verified: true })
      .firestore();
    const ownerCDb = testEnv
      .authenticatedContext(OWNER_C, { email: 'owner.c@example.com', email_verified: true })
      .firestore();

    // --- Valid flows ---
    await runCase('1. Owner B creates, gets, lists (single where orgId), and updates own archiveIndex', async () => {
      await assertSucceeds(ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').set(makeIndex()));
      await assertSucceeds(ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').get());
      const snap = await assertSucceeds(
        ownerBDb.collection('archiveIndexes').where('orgId', '==', ORG_B).get()
      );
      assert.equal(snap.size, 1);
      await assertSucceeds(
        ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').set(
          makeIndex({
            purgedCount: 5,
            purgedAt: laterIso,
            verifiedAt: laterIso,
            updatedAt: laterIso,
          })
        )
      );
    });

    await runCase('2. Owner B creates & lists archiveRuns with single where(orgId == ORG_B) (no composite index)', async () => {
      await assertSucceeds(ownerBDb.doc('archiveRuns/run_20260615100000_001').set(makeRun()));
      const snap = await assertSucceeds(
        ownerBDb.collection('archiveRuns').where('orgId', '==', ORG_B).get()
      );
      assert.equal(snap.size, 1);
    });

    await runCase('3. Owner B creates, reads, and updates own archiveConfigs', async () => {
      await assertSucceeds(ownerBDb.doc(`archiveConfigs/${ORG_B}`).set(makeConfig()));
      await assertSucceeds(ownerBDb.doc(`archiveConfigs/${ORG_B}`).get());
      await assertSucceeds(
        ownerBDb.doc(`archiveConfigs/${ORG_B}`).set(makeConfig({ retentionDays: 60, updatedAt: laterIso }))
      );
    });

    await runCase('4. Super Admin creates platform run & lists all runs/indexes', async () => {
      await assertSucceeds(
        saDb.doc('archiveRuns/run_platform_001').set(
          makeRun({
            id: 'run_platform_001',
            scope: 'platform',
            orgId: 'platform',
            trigger: 'manual_platform',
            actorUid: SA_UID,
            actorEmail: SA_EMAIL,
          })
        )
      );
      const runs = await assertSucceeds(saDb.collection('archiveRuns').get());
      assert.ok(runs.size >= 2);
      const idxs = await assertSucceeds(saDb.collection('archiveIndexes').get());
      assert.ok(idxs.size >= 1);
    });

    await runCase('5. Non-owner manager can read-only list own org indexes & runs, cannot write', async () => {
      await assertSucceeds(mgr2BDb.collection('archiveIndexes').where('orgId', '==', ORG_B).get());
      await assertSucceeds(mgr2BDb.collection('archiveRuns').where('orgId', '==', ORG_B).get());
      await assertFails(
        mgr2BDb.doc('archiveIndexes/idx_mgr2').set(makeIndex({ id: 'idx_mgr2', verifiedByUid: SECOND_MGR_B }))
      );
      await assertFails(
        mgr2BDb.doc(`archiveConfigs/${ORG_B}`).set(makeConfig({ updatedByUid: SECOND_MGR_B }))
      );
    });

    // --- Adversarial payloads ---
    await runCase('6. Unauthenticated reads/writes denied', async () => {
      await assertFails(unauthDb.collection('archiveIndexes').where('orgId', '==', ORG_B).get());
      await assertFails(unauthDb.doc('archiveIndexes/idx_unauth').set(makeIndex({ id: 'idx_unauth' })));
    });

    await runCase('7. Shadow field injection (refreshToken) rejected', async () => {
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_shadow').set(makeIndex({ id: 'idx_shadow', refreshToken: 'ya29.evil' }))
      );
    });

    await runCase('8. Cross-org write, cross-org list, and platform list denied for Owner B', async () => {
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_cross').set(makeIndex({ id: 'idx_cross', orgId: ORG_A, branchId: BR_A }))
      );
      await assertFails(ownerBDb.collection('archiveIndexes').get());
      await assertFails(ownerBDb.collection('archiveIndexes').where('orgId', '==', ORG_A).get());
      await assertFails(ownerBDb.collection('archiveRuns').get());
      await assertFails(ownerBDb.collection('archiveRuns').where('orgId', '==', 'platform').get());
      await assertFails(ownerBDb.doc('archiveRuns/run_platform_001').get());
    });

    await runCase('9. Cross-org branchId reference inside own org index rejected', async () => {
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_bad_branch').set(makeIndex({ id: 'idx_bad_branch', orgId: ORG_B, branchId: BR_A }))
      );
    });

    await runCase('10. Malicious driveWebViewLink (javascript: / phishing) rejected', async () => {
      await assertFails(
        ownerBDb
          .doc('archiveIndexes/idx_xss_url')
          .set(makeIndex({ id: 'idx_xss_url', driveWebViewLink: 'javascript:alert(1)' }))
      );
      await assertFails(
        ownerBDb
          .doc('archiveIndexes/idx_evil_url')
          .set(makeIndex({ id: 'idx_evil_url', driveWebViewLink: 'https://evil.example/file' }))
      );
    });

    await runCase('11. branch_manager & employee escalation rejected', async () => {
      await assertFails(bmBDb.doc(`archiveConfigs/${ORG_B}`).set(makeConfig({ updatedByUid: BM_B })));
      await assertFails(empBDb.doc('archiveIndexes/idx_emp').set(makeIndex({ id: 'idx_emp', verifiedByUid: EMP_B })));
      await assertFails(empBDb.collection('archiveIndexes').where('orgId', '==', ORG_B).get());
    });

    await runCase('12. Identity spoofing (verifiedByUid / actorEmail) rejected', async () => {
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_spoof_uid').set(makeIndex({ id: 'idx_spoof_uid', verifiedByUid: SA_UID }))
      );
      await assertFails(
        ownerBDb
          .doc('archiveRuns/run_spoof_email')
          .set(makeRun({ id: 'run_spoof_email', actorEmail: 'amoal2030@gmail.com' }))
      );
    });

    await runCase('13. Unverified Super Admin email spoof rejected', async () => {
      await assertFails(saUnverifiedDb.collection('archiveRuns').get());
      await assertFails(saUnverifiedDb.collection('archiveIndexes').get());
    });

    await runCase('14. Malformed SHA-256 & invalid slotKey rejected', async () => {
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_bad_sha').set(makeIndex({ id: 'idx_bad_sha', checksumSha256: 'not-a-sha256' }))
      );
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_bad_slot').set(makeIndex({ id: 'idx_bad_slot', slotKey: 'bad_slot' }))
      );
    });

    await runCase('15. Immutable slot re-binding & decreasing purgedCount rejected', async () => {
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').set(makeIndex({ slotKey: VALID_SLOT_B }))
      );
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').set(makeIndex({ isMasterSnapshot: true, purgedCount: 5, verifiedAt: laterIso }))
      );
      await assertFails(
        ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').set(makeIndex({ purgedCount: 2, verifiedAt: laterIso }))
      );
    });

    await runCase('16. Platform run spoof, trigger mismatch, reversed timestamps, and oversized errors rejected', async () => {
      await assertFails(
        ownerBDb
          .doc('archiveRuns/run_plat_spoof')
          .set(makeRun({ id: 'run_plat_spoof', scope: 'platform', orgId: 'platform', trigger: 'manual_platform' }))
      );
      await assertFails(
        ownerBDb
          .doc('archiveRuns/run_bad_trig')
          .set(makeRun({ id: 'run_bad_trig', trigger: 'manual_platform' }))
      );
      await assertFails(
        ownerBDb
          .doc('archiveRuns/run_rev_ts')
          .set(makeRun({ id: 'run_rev_ts', startedAt: laterIso, finishedAt: earlierIso }))
      );
      await assertFails(
        ownerBDb
          .doc('archiveRuns/run_huge_err')
          .set(makeRun({ id: 'run_huge_err', errors: Array.from({ length: 101 }, () => ({ code: 'E' })) }))
      );
      const longId = 'r'.repeat(160);
      await assertFails(ownerBDb.doc(`archiveRuns/${longId}`).set(makeRun({ id: longId })));
    });

    await runCase('17. Run tampering/deletion, index deletion, and expired org write rejected', async () => {
      await assertFails(ownerBDb.doc('archiveRuns/run_20260615100000_001').update({ status: 'failed' }));
      await assertFails(ownerBDb.doc('archiveRuns/run_20260615100000_001').delete());
      await assertFails(ownerBDb.doc('archiveIndexes/idx_b_closings_2026_04').delete());
      await assertFails(ownerBDb.doc(`archiveConfigs/${ORG_B}`).delete());
      await assertFails(
        ownerCDb
          .doc('archiveIndexes/idx_expired_c')
          .set(makeIndex({ id: 'idx_expired_c', orgId: ORG_C, branchId: null, branchName: null, verifiedByUid: OWNER_C }))
      );
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await testEnv.cleanup();
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
