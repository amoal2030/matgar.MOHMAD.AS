/**
 * Workers & Payroll — Comprehensive Firestore Security Rules Emulator Test Suite
 * الإقفال | AL EQFAL
 *
 * Tests all 7 Workers & Payroll collections against the REAL `firestore.rules`
 * on the canonical isolated local named-database Firestore Emulator:
 *   - workers
 *   - workerAdvances
 *   - workerAdditions
 *   - payrollRuns
 *   - payrollItems
 *   - payrollPayments
 *   - payrollAuditLogs
 *
 * Coverage:
 * 1. End-to-end real `workersPayrollService.ts` lifecycle (create, edit, transfer, status,
 *    advances by Manager & Branch Manager, additions, draft generation & refresh, 25-worker
 *    batch budget test, atomic payroll approval + advance settlement, partial/full payments,
 *    payment reversal, documented admin correction, Drive proof metadata sync/trash).
 * 2. Full 5-role RBAC verification: Super Admin (`amoal2030@gmail.com`), Organization Manager,
 *    Branch Manager, Supervisor (even with all optional perms), Employee.
 * 3. Cross-organization tenant isolation (`org_wp_a` vs `org_wp_b`) on read, list, create, update, delete.
 * 4. Strict immutability of `payrollAuditLogs` (update/delete denied for ALL roles including Manager & Super Admin)
 *    and hard-delete prohibition on all 7 collections.
 * 5. Red-team tamper tests: shadow fields, Halala/math forgery, immutable field mutation,
 *    terminal state regression, post-transfer branch-manager advance lock, inactive user,
 *    and expired organization subscription.
 */
import assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeNamedDbTestEnvironment,
  NamedDbRulesTestEnvironment,
  Timestamp,
} from './namedDbEmulatorHarness';
import { buildDefaultPermissionsForRole } from '../utils/permissions';
import type { Branch, UserProfile } from '../types';
import {
  adminCorrectApprovedPayrollItem,
  approveMonthlyPayrollRun,
  buildPendingProofAttachmentRef,
  cancelWorkerAdvance,
  changeWorkerAdditionStatus,
  createWorker,
  createWorkerAddition,
  editWorkerAdvance,
  fetchBranchActiveWorkers,
  fetchBranchWorkerAdvances,
  fetchOrgPayrollAuditLogs,
  fetchOrgPayrollItems,
  fetchOrgPayrollPayments,
  fetchOrgPayrollRuns,
  fetchOrgWorkerAdditions,
  fetchOrgWorkerAdvances,
  fetchOrgWorkers,
  generateDraftMonthlyPayrollRun,
  recordPayrollPayment,
  recordWorkerAdvance,
  reversePayrollPayment,
  transferWorkerBranch,
  updateWorkerAddition,
  updateWorkerDetails,
  updateWorkerStatus,
  WORKERS_PAYROLL_COLLECTIONS,
} from '../services/workersPayrollService';

async function main() {
  console.log('========================================================================');
  console.log('   WORKERS & PAYROLL — COMPREHENSIVE FIRESTORE RULES EMULATOR SUITE     ');
  console.log('========================================================================');

  const testEnv: NamedDbRulesTestEnvironment = await initializeNamedDbTestEnvironment();

  const ORG_A = 'org_wp_alpha';
  const ORG_B = 'org_wp_beta';
  const ORG_EXPIRED = 'org_wp_expired';
  const ORG_SA_OWN = 'org_wp_sa_own';

  const BR_A1 = 'br_wp_a1';
  const BR_A2 = 'br_wp_a2';
  const BR_B1 = 'br_wp_b1';
  const BR_EXP1 = 'br_wp_exp1';
  const BR_SA1 = 'br_wp_sa1';

  const UID_MGR_A = 'uid_wp_mgr_a';
  const UID_BM_A1 = 'uid_wp_bm_a1';
  const UID_BM_A2 = 'uid_wp_bm_a2';
  const UID_SUP_A = 'uid_wp_sup_a';
  const UID_EMP_A1 = 'uid_wp_emp_a1';
  const UID_INACTIVE_MGR_A = 'uid_wp_inactive_mgr_a';

  const UID_MGR_B = 'uid_wp_mgr_b';
  const UID_BM_B1 = 'uid_wp_bm_b1';
  const UID_MGR_EXP = 'uid_wp_mgr_exp';

  const UID_SA_PURE = 'uid_wp_sa_pure';
  const UID_SA_OWNER = 'uid_wp_sa_owner';

  const nowMs = Date.now();
  const nowIso = new Date().toISOString();

  const branchA1: Branch = {
    id: BR_A1,
    orgId: ORG_A,
    name: 'فرع الرياض الرئيسي',
    code: 'RUH-01',
    isActive: true,
    createdAt: nowIso,
  };
  const branchA2: Branch = {
    id: BR_A2,
    orgId: ORG_A,
    name: 'فرع جدة',
    code: 'JED-02',
    isActive: true,
    createdAt: nowIso,
  };
  const branchB1: Branch = {
    id: BR_B1,
    orgId: ORG_B,
    name: 'فرع المؤسسة الأخرى',
    code: 'BETA-01',
    isActive: true,
    createdAt: nowIso,
  };
  const branchSa1: Branch = {
    id: BR_SA1,
    orgId: ORG_SA_OWN,
    name: 'فرع مالك المنصة',
    code: 'SA-01',
    isActive: true,
    createdAt: nowIso,
  };

  const mgrAProfile: UserProfile = {
    uid: UID_MGR_A,
    orgId: ORG_A,
    email: 'mgr.a@aleqfal.test',
    displayName: 'مدير المؤسسة أ',
    role: 'manager',
    isActive: true,
    permissions: buildDefaultPermissionsForRole('manager'),
    createdAt: nowIso,
  };
  const bmA1Profile: UserProfile = {
    uid: UID_BM_A1,
    orgId: ORG_A,
    email: 'bm.a1@aleqfal.test',
    displayName: 'مسؤول فرع الرياض',
    role: 'branch_manager',
    branchId: BR_A1,
    branchIds: [BR_A1],
    isActive: true,
    permissions: buildDefaultPermissionsForRole('branch_manager'),
    createdAt: nowIso,
  };
  const bmA2Profile: UserProfile = {
    uid: UID_BM_A2,
    orgId: ORG_A,
    email: 'bm.a2@aleqfal.test',
    displayName: 'مسؤول فرع جدة',
    role: 'branch_manager',
    branchId: BR_A2,
    branchIds: [BR_A2],
    isActive: true,
    permissions: buildDefaultPermissionsForRole('branch_manager'),
    createdAt: nowIso,
  };
  const supAProfile: UserProfile = {
    uid: UID_SUP_A,
    orgId: ORG_A,
    email: 'sup.a@aleqfal.test',
    displayName: 'المشرف أ',
    role: 'supervisor',
    isActive: true,
    permissions: buildDefaultPermissionsForRole('supervisor', {
      canCreateClosing: true,
      canViewAllClosings: true,
      canApproveClosings: true,
      canManagePurchases: true,
      canManageSuppliers: true,
      canViewSuppliers: true,
      canViewFinancialReports: true,
      canExportReports: true,
    }),
    createdAt: nowIso,
  };
  const empA1Profile: UserProfile = {
    uid: UID_EMP_A1,
    orgId: ORG_A,
    email: 'emp.a1@aleqfal.test',
    displayName: 'الموظف أ1',
    role: 'employee',
    branchId: BR_A1,
    branchIds: [BR_A1],
    isActive: true,
    permissions: buildDefaultPermissionsForRole('employee'),
    createdAt: nowIso,
  };
  const mgrBProfile: UserProfile = {
    uid: UID_MGR_B,
    orgId: ORG_B,
    email: 'mgr.b@aleqfal.test',
    displayName: 'مدير المؤسسة ب',
    role: 'manager',
    isActive: true,
    permissions: buildDefaultPermissionsForRole('manager'),
    createdAt: nowIso,
  };
  const saOwnerProfile: UserProfile = {
    uid: UID_SA_OWNER,
    orgId: ORG_SA_OWN,
    email: 'amoal2030@gmail.com',
    displayName: 'المالك العام',
    role: 'manager',
    isActive: true,
    permissions: buildDefaultPermissionsForRole('manager'),
    createdAt: nowIso,
  };

  let passed = 0;
  let failed = 0;

  const runCase = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  ✅ PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAIL: ${name} -> ${err instanceof Error ? err.message : err}`);
      failed++;
    }
  };

  try {
    await testEnv.clearFirestore();

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore();
      const seedOrg = async (id: string, ownerId: string, ownerEmail: string, active: boolean) => {
        await adminDb.collection('organizations').doc(id).set({
          id,
          name: `Org ${id}`,
          activityType: 'retail',
          currency: 'SAR',
          ownerId,
          ownerName: `Owner ${id}`,
          ownerEmail,
          driveConnected: false,
          isActive: active,
          subscriptionPlan: '1m',
          subscriptionStatus: active ? 'active' : 'expired',
          subscriptionStartAt: Timestamp.fromMillis(nowMs - 40 * 86_400_000),
          subscriptionEndAt: Timestamp.fromMillis(
            active ? nowMs + 30 * 86_400_000 : nowMs - 2 * 86_400_000
          ),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      };

      await seedOrg(ORG_A, UID_MGR_A, mgrAProfile.email, true);
      await seedOrg(ORG_B, UID_MGR_B, mgrBProfile.email, true);
      await seedOrg(ORG_EXPIRED, UID_MGR_EXP, 'mgr.exp@aleqfal.test', false);
      await seedOrg(ORG_SA_OWN, UID_SA_OWNER, 'amoal2030@gmail.com', true);

      await adminDb.collection('branches').doc(BR_A1).set(branchA1);
      await adminDb.collection('branches').doc(BR_A2).set(branchA2);
      await adminDb.collection('branches').doc(BR_B1).set(branchB1);
      await adminDb.collection('branches').doc(BR_EXP1).set({
        id: BR_EXP1,
        orgId: ORG_EXPIRED,
        name: 'فرع منتهي',
        code: 'EXP-1',
        isActive: true,
        createdAt: nowIso,
      });
      await adminDb.collection('branches').doc(BR_SA1).set(branchSa1);

      await adminDb.collection('users').doc(UID_MGR_A).set(mgrAProfile);
      await adminDb.collection('users').doc(UID_BM_A1).set(bmA1Profile);
      await adminDb.collection('users').doc(UID_BM_A2).set(bmA2Profile);
      await adminDb.collection('users').doc(UID_SUP_A).set(supAProfile);
      await adminDb.collection('users').doc(UID_EMP_A1).set(empA1Profile);
      await adminDb.collection('users').doc(UID_INACTIVE_MGR_A).set({
        ...mgrAProfile,
        uid: UID_INACTIVE_MGR_A,
        email: 'inactive.mgr@aleqfal.test',
        isActive: false,
      });
      await adminDb.collection('users').doc(UID_MGR_B).set(mgrBProfile);
      await adminDb.collection('users').doc(UID_BM_B1).set({
        uid: UID_BM_B1,
        orgId: ORG_B,
        email: 'bm.b1@aleqfal.test',
        displayName: 'مسؤول فرع ب1',
        role: 'branch_manager',
        branchId: BR_B1,
        branchIds: [BR_B1],
        isActive: true,
        permissions: buildDefaultPermissionsForRole('branch_manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(UID_MGR_EXP).set({
        uid: UID_MGR_EXP,
        orgId: ORG_EXPIRED,
        email: 'mgr.exp@aleqfal.test',
        displayName: 'مدير اشتراك منتهي',
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(UID_SA_OWNER).set(saOwnerProfile);
    });

    const mgrADb = testEnv.authenticatedContext(UID_MGR_A, { email: mgrAProfile.email, email_verified: true }).firestore();
    const bmA1Db = testEnv.authenticatedContext(UID_BM_A1, { email: bmA1Profile.email, email_verified: true }).firestore();
    const bmA2Db = testEnv.authenticatedContext(UID_BM_A2, { email: bmA2Profile.email, email_verified: true }).firestore();
    const supADb = testEnv.authenticatedContext(UID_SUP_A, { email: supAProfile.email, email_verified: true }).firestore();
    const empA1Db = testEnv.authenticatedContext(UID_EMP_A1, { email: empA1Profile.email, email_verified: true }).firestore();
    const inactiveMgrADb = testEnv.authenticatedContext(UID_INACTIVE_MGR_A, { email: 'inactive.mgr@aleqfal.test', email_verified: true }).firestore();
    const mgrBDb = testEnv.authenticatedContext(UID_MGR_B, { email: mgrBProfile.email, email_verified: true }).firestore();
    const bmB1Db = testEnv.authenticatedContext(UID_BM_B1, { email: 'bm.b1@aleqfal.test', email_verified: true }).firestore();
    const mgrExpDb = testEnv.authenticatedContext(UID_MGR_EXP, { email: 'mgr.exp@aleqfal.test', email_verified: true }).firestore();
    const saPureDb = testEnv.authenticatedContext(UID_SA_PURE, { email: 'amoal2030@gmail.com', email_verified: true }).firestore();
    const saOwnerDb = testEnv.authenticatedContext(UID_SA_OWNER, { email: 'amoal2030@gmail.com', email_verified: true }).firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    // =========================================================================
    // SECTION 1: End-to-End Real Service Layer Workflows (Org A)
    // =========================================================================
    let worker1Id = '';
    let worker2Id = '';
    let workerSuspendedId = '';
    let advByMgrId = '';
    let advByBmId = '';
    let advCancelledId = '';
    let additionId = '';
    let runId = '';
    let item1Id = '';
    let payment1Id = '';
    let payment2Id = '';
    let sampleAuditLogId = '';

    await runCase('1.1 Manager creates workers via real workersPayrollService + atomic payrollAuditLogs', async () => {
      const w1 = await assertSucceeds(
        createWorker({
          actor: mgrAProfile,
          orgId: ORG_A,
          branch: branchA1,
          input: {
            fullName: 'أحمد محمد العتيبي',
            employeeNumber: 'EMP-1001',
            phone: '0501112233',
            monthlySalary: 4000,
            branchId: BR_A1,
            hireDate: '2026-01-01',
            notes: 'عامل فرع الرياض',
          },
          firestore: mgrADb._modularDb,
        })
      );
      worker1Id = w1.id;

      const w2 = await assertSucceeds(
        createWorker({
          actor: mgrAProfile,
          orgId: ORG_A,
          branch: branchA2,
          input: {
            fullName: 'خالد سعيد الغامدي',
            employeeNumber: 'EMP-1002',
            monthlySalary: 3500,
            branchId: BR_A2,
            hireDate: '2026-02-01',
          },
          firestore: mgrADb._modularDb,
        })
      );
      worker2Id = w2.id;

      const w3 = await assertSucceeds(
        createWorker({
          actor: mgrAProfile,
          orgId: ORG_A,
          branch: branchA1,
          input: {
            fullName: 'سالم عبدالله الموقوف',
            employeeNumber: 'EMP-1003',
            monthlySalary: 3000,
            branchId: BR_A1,
            hireDate: '2026-01-15',
          },
          firestore: mgrADb._modularDb,
        })
      );
      workerSuspendedId = w3.id;
      await assertSucceeds(
        updateWorkerStatus({
          actor: mgrAProfile,
          workerId: workerSuspendedId,
          nextStatus: 'suspended',
          reason: 'إجازة بدون راتب',
          firestore: mgrADb._modularDb,
        })
      );

      const allOrgWorkers = await assertSucceeds(
        fetchOrgWorkers({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })
      );
      assert.equal(allOrgWorkers.length, 3);
    });

    await runCase('1.2 Manager edits worker details (including clearing optional notes/phone)', async () => {
      const updated = await assertSucceeds(
        updateWorkerDetails({
          actor: mgrAProfile,
          workerId: worker1Id,
          updates: { monthlySalary: 4200, notes: '' },
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(updated.monthlySalaryHalalas, 420000);
      assert.equal(updated.notes, undefined);
    });

    await runCase('1.3 Branch Manager A1 lists ONLY active workers in Branch A1 and records advance with pending proof', async () => {
      const visible = await assertSucceeds(
        fetchBranchActiveWorkers({
          actor: bmA1Profile,
          orgId: ORG_A,
          branchId: BR_A1,
          firestore: bmA1Db._modularDb,
        })
      );
      assert.equal(visible.length, 1);
      assert.equal(visible[0].id, worker1Id);

      // Branch Manager A1 CANNOT get suspended worker in A1 or active worker in A2
      await assertFails(bmA1Db.collection('workers').doc(workerSuspendedId).get());
      await assertFails(bmA1Db.collection('workers').doc(worker2Id).get());
      await assertFails(bmA1Db.collection('workers').where('orgId', '==', ORG_A).get());

      const pendingProof = buildPendingProofAttachmentRef({
        fileName: 'receipt.jpg',
        mimeType: 'image/jpeg',
        fileSize: 24500,
        clientUploadKey: 'adv_proof_bm_1',
        syncStatus: 'pending_drive_sync',
      });

      const advBm = await assertSucceeds(
        recordWorkerAdvance({
          actor: bmA1Profile,
          workerId: worker1Id,
          branch: branchA1,
          input: {
            amount: 500,
            date: '2026-10-10',
            paymentMethod: 'cash',
            reason: 'سلفة منتصف الشهر',
            proofAttachment: pendingProof,
          },
          firestore: bmA1Db._modularDb,
        })
      );
      advByBmId = advBm.id;

      const branchAdvs = await assertSucceeds(
        fetchBranchWorkerAdvances({
          actor: bmA1Profile,
          orgId: ORG_A,
          branchId: BR_A1,
          firestore: bmA1Db._modularDb,
        })
      );
      assert.equal(branchAdvs.length, 1);
      assert.equal(branchAdvs[0].id, advByBmId);
    });

    await runCase('1.4 Manager records, edits, cancels advances & syncs/trashes Drive proof metadata', async () => {
      const advMgr = await assertSucceeds(
        recordWorkerAdvance({
          actor: mgrAProfile,
          workerId: worker1Id,
          branch: branchA1,
          input: {
            amount: 300,
            date: '2026-10-15',
            paymentMethod: 'bank_transfer',
            reason: 'سلفة طارئة',
          },
          firestore: mgrADb._modularDb,
        })
      );
      advByMgrId = advMgr.id;

      const edited = await assertSucceeds(
        editWorkerAdvance({
          actor: mgrAProfile,
          advanceId: advByMgrId,
          updates: { amount: 350, reason: 'سلفة طارئة معدلة' },
          auditReason: 'تصحيح المبلغ بعد مراجعة الإيصال',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(edited.amountHalalas, 35000);

      // Sync Drive proof metadata (uploaded -> trashed) as Manager
      await assertSucceeds(
        mgrADb.collection('workerAdvances').doc(advByBmId).update({
          proofAttachment: {
            fileName: 'receipt.jpg',
            mimeType: 'image/jpeg',
            fileSize: 24500,
            clientUploadKey: 'adv_proof_bm_1',
            syncStatus: 'uploaded',
            driveFileId: 'drive_file_adv_001',
            driveWebViewLink: 'https://drive.google.com/file/d/drive_file_adv_001/view',
            driveFolderPath: 'AL EQFAL/الفروع/فرع الرياض - RUH-01/2026/10/10/سلف وسحبيات العمال',
            uploadedAt: nowIso,
            uploadedBy: UID_MGR_A,
          },
          attachmentIds: ['drive_file_adv_001'],
          updatedAt: nowIso,
        })
      );
      await assertSucceeds(
        mgrADb.collection('workerAdvances').doc(advByBmId).update({
          proofAttachment: {
            fileName: 'receipt.jpg',
            mimeType: 'image/jpeg',
            fileSize: 24500,
            clientUploadKey: 'adv_proof_bm_1',
            syncStatus: 'trashed',
            driveFileId: 'drive_file_adv_001',
            driveWebViewLink: 'https://drive.google.com/file/d/drive_file_adv_001/view',
            trashedAt: nowIso,
            trashedBy: UID_MGR_A,
            trashedByName: mgrAProfile.displayName,
            trashReason: 'مرفق مكرر',
          },
          updatedAt: nowIso,
        })
      );

      // Create & soft-cancel an advance
      const advToCancel = await assertSucceeds(
        recordWorkerAdvance({
          actor: mgrAProfile,
          workerId: worker2Id,
          branch: branchA2,
          input: {
            amount: 200,
            date: '2026-10-16',
            paymentMethod: 'cash',
            reason: 'سلفة تجريبية للإلغاء',
          },
          firestore: mgrADb._modularDb,
        })
      );
      advCancelledId = advToCancel.id;

      const cancelled = await assertSucceeds(
        cancelWorkerAdvance({
          actor: mgrAProfile,
          advanceId: advCancelledId,
          cancellationReason: 'تسجيل مكرر بالخطأ',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(cancelled.status, 'cancelled');

      const allAdvs = await assertSucceeds(
        fetchOrgWorkerAdvances({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })
      );
      assert.equal(allAdvs.length, 3);
    });

    await runCase('1.5 Manager transfers Worker 1 from A1 -> A2; old BM A1 immediately blocked from new advances', async () => {
      const transferred = await assertSucceeds(
        transferWorkerBranch({
          actor: mgrAProfile,
          workerId: worker1Id,
          targetBranch: branchA2,
          reason: 'تغطية فرع جدة',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(transferred.currentBranchId, BR_A2);
      assert.equal(transferred.branchTransferHistory?.length, 1);

      // BM A1 can no longer read Worker 1 or create a new advance for Worker 1
      await assertFails(bmA1Db.collection('workers').doc(worker1Id).get());
      await assertFails(
        bmA1Db.collection('workerAdvances').doc('wadv_post_transfer_attack').set({
          id: 'wadv_post_transfer_attack',
          orgId: ORG_A,
          workerId: worker1Id,
          workerNameSnapshot: transferred.fullName,
          branchId: BR_A1,
          branchNameSnapshot: branchA1.name,
          amount: 100,
          amountHalalas: 10000,
          date: '2026-10-20',
          yearMonth: '2026-10',
          paymentMethod: 'cash',
          reason: 'محاولة سلفة بعد النقل',
          attachmentIds: [],
          status: 'active',
          payrollSettledRunId: null,
          payrollSettledYearMonth: null,
          createdBy: UID_BM_A1,
          createdByName: bmA1Profile.displayName,
          createdByRole: 'branch_manager',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );

      // BM A2 CAN now read Worker 1 and record a new advance in Branch A2
      await assertSucceeds(bmA2Db.collection('workers').doc(worker1Id).get());
      await assertSucceeds(
        recordWorkerAdvance({
          actor: bmA2Profile,
          workerId: worker1Id,
          branch: branchA2,
          input: {
            amount: 150,
            date: '2026-10-21',
            paymentMethod: 'cash',
            reason: 'سلفة بعد النقل لفرع جدة',
          },
          firestore: bmA2Db._modularDb,
        })
      );
    });

    await runCase('1.6 Manager creates, updates, and stops Worker Additions via real service', async () => {
      const orgWorkers = await fetchOrgWorkers({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb });
      const w1 = orgWorkers.find((w) => w.id === worker1Id)!;

      const added = await assertSucceeds(
        createWorkerAddition({
          actor: mgrAProfile,
          worker: w1,
          input: {
            category: 'transport_allowance',
            recurrence: 'monthly_recurring',
            amount: 400,
            startYearMonth: '2026-10',
            notes: 'بدل مواصلات',
          },
          firestore: mgrADb._modularDb,
        })
      );
      additionId = added.id;

      const updated = await assertSucceeds(
        updateWorkerAddition({
          actor: mgrAProfile,
          additionId,
          updates: { amount: 450, label: 'بدل مواصلات معدل' },
          reason: 'زيادة البدل',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(updated.amountHalalas, 45000);

      const stopped = await assertSucceeds(
        changeWorkerAdditionStatus({
          actor: mgrAProfile,
          additionId,
          nextStatus: 'stopped',
          endYearMonth: '2026-10',
          reason: 'إيقاف البدل بعد أكتوبر',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(stopped.status, 'stopped');

      const listAdds = await assertSucceeds(
        fetchOrgWorkerAdditions({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })
      );
      assert.equal(listAdds.length, 1);
    });

    await runCase('1.7 Manager generates draft payroll, refreshes draft, approves atomically, records & reverses payments, and executes documented admin correction', async () => {
      // Initial draft generation
      const draft1 = await assertSucceeds(
        generateDraftMonthlyPayrollRun({
          actor: mgrAProfile,
          orgId: ORG_A,
          yearMonth: '2026-10',
          firestore: mgrADb._modularDb,
        })
      );
      runId = draft1.run.id;
      assert.equal(draft1.items.length, 2);

      // Refresh draft (must succeed even though items already exist in draft!)
      const draft2 = await assertSucceeds(
        generateDraftMonthlyPayrollRun({
          actor: mgrAProfile,
          orgId: ORG_A,
          yearMonth: '2026-10',
          firestore: mgrADb._modularDb,
        })
      );
      const item1 = draft2.items.find((i) => i.workerId === worker1Id)!;
      item1Id = item1.id;

      // Approve payroll run atomically (stamps advances with payrollSettledRunId)
      const approvedRun = await assertSucceeds(
        approveMonthlyPayrollRun({
          actor: mgrAProfile,
          orgId: ORG_A,
          yearMonth: '2026-10',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(approvedRun.status, 'approved');

      // Partial payment #1
      const pay1 = await assertSucceeds(
        recordPayrollPayment({
          actor: mgrAProfile,
          payrollItemId: item1Id,
          input: {
            amount: 1000,
            paymentDate: '2026-10-30',
            paymentMethod: 'bank_transfer',
            notes: 'دفعة أولى',
            clientRequestKey: 'req_pay_1',
          },
          firestore: mgrADb._modularDb,
        })
      );
      payment1Id = pay1.payment.id;
      assert.equal(pay1.updatedItem.disbursementStatus, 'partially_paid');

      // Proof metadata update on payment1
      await assertSucceeds(
        mgrADb.collection('payrollPayments').doc(payment1Id).update({
          proofAttachment: {
            fileName: 'transfer.pdf',
            mimeType: 'application/pdf',
            fileSize: 12000,
            clientUploadKey: 'pay_proof_1',
            syncStatus: 'uploaded',
            driveFileId: 'drive_file_pay_001',
            driveWebViewLink: 'https://drive.google.com/file/d/drive_file_pay_001/view',
            uploadedAt: nowIso,
            uploadedBy: UID_MGR_A,
          },
          attachmentIds: ['drive_file_pay_001'],
        })
      );

      // Partial payment #2 + reversal
      const pay2 = await assertSucceeds(
        recordPayrollPayment({
          actor: mgrAProfile,
          payrollItemId: item1Id,
          input: {
            amount: 500,
            paymentDate: '2026-10-31',
            paymentMethod: 'cash',
            clientRequestKey: 'req_pay_2',
          },
          firestore: mgrADb._modularDb,
        })
      );
      payment2Id = pay2.payment.id;

      const rev2 = await assertSucceeds(
        reversePayrollPayment({
          actor: mgrAProfile,
          paymentId: payment2Id,
          reversalReason: 'خطأ في الصرف النقدي المكرر',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(rev2.reversedPayment.status, 'reversed');

      // Documented administrative correction on approved item1
      const corrected = await assertSucceeds(
        adminCorrectApprovedPayrollItem({
          actor: mgrAProfile,
          payrollItemId: item1Id,
          additionsTotal: 550,
          correctionReason: 'اعتماد بدل إضافي متأخر بقرار الإدارة',
          firestore: mgrADb._modularDb,
        })
      );
      assert.equal(corrected.isAdminCorrected, true);
      assert.equal(corrected.correctionCount, 1);

      // Verify all Org Manager list queries succeed
      const [runs, items, payments, logs] = await Promise.all([
        assertSucceeds(fetchOrgPayrollRuns({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })),
        assertSucceeds(fetchOrgPayrollItems({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })),
        assertSucceeds(fetchOrgPayrollPayments({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })),
        assertSucceeds(fetchOrgPayrollAuditLogs({ actor: mgrAProfile, orgId: ORG_A, firestore: mgrADb._modularDb })),
      ]);
      assert.equal(runs.length, 1);
      assert.equal(items.length, 2);
      assert.equal(payments.length, 2);
      assert.ok(logs.length >= 10);
      sampleAuditLogId = logs[0].id;
    });

    await runCase('1.8 Scale & Rules-Read Budget Proof: 25-worker batch payroll draft & approval stay under Firestore 20-read limit', async () => {
      // Seed 25 workers in ORG_B directly (bypassing individual creates) and run real service draft + approve!
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = ctx.firestore();
        const batch = adminDb.batch();
        for (let i = 1; i <= 25; i++) {
          const wId = `wrk_scale_${i}`;
          batch.set(adminDb.collection('workers').doc(wId), {
            id: wId,
            orgId: ORG_B,
            fullName: `عامل اختبار ${i}`,
            employeeNumber: `SC-${String(i).padStart(3, '0')}`,
            monthlySalary: 3000,
            monthlySalaryHalalas: 300000,
            currentBranchId: BR_B1,
            currentBranchName: branchB1.name,
            hireDate: '2026-01-01',
            status: 'active',
            branchTransferHistory: [],
            createdBy: UID_MGR_B,
            createdByName: mgrBProfile.displayName,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        await batch.commit();
      });

      const scaleDraft = await assertSucceeds(
        generateDraftMonthlyPayrollRun({
          actor: mgrBProfile,
          orgId: ORG_B,
          yearMonth: '2026-10',
          firestore: mgrBDb._modularDb,
        })
      );
      assert.equal(scaleDraft.items.length, 25);

      const scaleApproved = await assertSucceeds(
        approveMonthlyPayrollRun({
          actor: mgrBProfile,
          orgId: ORG_B,
          yearMonth: '2026-10',
          firestore: mgrBDb._modularDb,
        })
      );
      assert.equal(scaleApproved.status, 'approved');
      assert.equal(scaleApproved.workersCount, 25);
    });

    // =========================================================================
    // SECTION 2: Role-by-Role Isolation (Super Admin, Branch Manager, Supervisor, Employee, Unauth)
    // =========================================================================
    const orgADocRefs = {
      workers: worker1Id,
      workerAdvances: advByMgrId,
      workerAdditions: additionId,
      payrollRuns: runId,
      payrollItems: item1Id,
      payrollPayments: payment1Id,
      payrollAuditLogs: sampleAuditLogId,
    } as const;

    const assertZeroAccessAcrossAll7 = async (label: string, clientDb: typeof supADb) => {
      await runCase(`${label} is strictly DENIED get, list, create, update, delete on ALL 7 collections`, async () => {
        for (const [collName, docId] of Object.entries(orgADocRefs)) {
          await assertFails(clientDb.collection(collName).doc(docId).get());
          await assertFails(clientDb.collection(collName).where('orgId', '==', ORG_A).get());
          await assertFails(clientDb.collection(collName).get());
          await assertFails(
            clientDb.collection(collName).doc(`atk_${collName}_new`).set({
              id: `atk_${collName}_new`,
              orgId: ORG_A,
              createdAt: nowIso,
            })
          );
          await assertFails(clientDb.collection(collName).doc(docId).update({ updatedAt: nowIso }));
          await assertFails(clientDb.collection(collName).doc(docId).delete());
        }
      });
    };

    await assertZeroAccessAcrossAll7('2.1 Pure Super Admin (amoal2030@gmail.com without Org A membership)', saPureDb);
    await assertZeroAccessAcrossAll7('2.2 Supervisor (even with ALL optional permissions enabled)', supADb);
    await assertZeroAccessAcrossAll7('2.3 Employee', empA1Db);
    await assertZeroAccessAcrossAll7('2.4 Unauthenticated user', unauthDb);
    await assertZeroAccessAcrossAll7('2.5 Inactive Organization Manager (isActive: false)', inactiveMgrADb);

    await runCase('2.6 Super Admin owning their OWN org (org_wp_sa_own) accesses ONLY own org and is DENIED Org A', async () => {
      const ownWorker = await assertSucceeds(
        createWorker({
          actor: saOwnerProfile,
          orgId: ORG_SA_OWN,
          branch: branchSa1,
          input: {
            fullName: 'عامل مؤسسة المالك',
            employeeNumber: 'SA-001',
            monthlySalary: 3200,
            branchId: BR_SA1,
            hireDate: '2026-01-01',
          },
          firestore: saOwnerDb._modularDb,
        })
      );
      assert.equal(ownWorker.orgId, ORG_SA_OWN);
      // Still strictly blocked from Org A's workers/payroll!
      await assertFails(saOwnerDb.collection('workers').doc(worker1Id).get());
      await assertFails(saOwnerDb.collection('payrollRuns').doc(runId).get());
      await assertFails(saOwnerDb.collection('payrollAuditLogs').doc(sampleAuditLogId).get());
    });

    await runCase('2.7 Branch Manager A1 is strictly DENIED worker writes, advance edits/cancels, additions, payrolls, and audit reads/forgeries', async () => {
      // Cannot create/update/delete workers
      await assertFails(
        bmA1Db.collection('workers').doc('wrk_bm_forged').set({
          id: 'wrk_bm_forged',
          orgId: ORG_A,
          fullName: 'عامل مزور',
          employeeNumber: 'BAD-1',
          monthlySalary: 2000,
          monthlySalaryHalalas: 200000,
          currentBranchId: BR_A1,
          currentBranchName: branchA1.name,
          hireDate: '2026-01-01',
          status: 'active',
          createdBy: UID_BM_A1,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
      await assertFails(bmA1Db.collection('workers').doc(worker1Id).update({ monthlySalary: 5000, monthlySalaryHalalas: 500000, updatedAt: nowIso }));
      await assertFails(bmA1Db.collection('workers').doc(worker1Id).delete());

      // Cannot edit, cancel, or delete even an advance they created themselves
      await assertFails(bmA1Db.collection('workerAdvances').doc(advByBmId).update({ amount: 999, amountHalalas: 99900, updatedAt: nowIso }));
      await assertFails(bmA1Db.collection('workerAdvances').doc(advByBmId).update({ status: 'cancelled', updatedAt: nowIso }));
      await assertFails(bmA1Db.collection('workerAdvances').doc(advByBmId).delete());

      // Cannot spoof Drive file fields on advance create (even for an active worker in own branch)
      const wA1 = await createWorker({
        actor: mgrAProfile,
        orgId: ORG_A,
        branch: branchA1,
        input: {
          fullName: 'عامل فرع أ1 نشط',
          employeeNumber: 'EMP-A1-ACTIVE',
          monthlySalary: 3000,
          branchId: BR_A1,
          hireDate: '2026-01-01',
        },
        firestore: mgrADb._modularDb,
      });
      await assertFails(
        bmA1Db.collection('workerAdvances').doc('wadv_bm_spoof_drive').set({
          id: 'wadv_bm_spoof_drive',
          orgId: ORG_A,
          workerId: wA1.id,
          workerNameSnapshot: wA1.fullName,
          branchId: BR_A1,
          branchNameSnapshot: branchA1.name,
          amount: 100,
          amountHalalas: 10000,
          date: '2026-10-22',
          yearMonth: '2026-10',
          paymentMethod: 'cash',
          reason: 'محاولة حقن رابط درايف',
          attachmentIds: ['fake_drive_id'],
          proofAttachment: {
            fileName: 'fake.jpg',
            mimeType: 'image/jpeg',
            fileSize: 100,
            clientUploadKey: 'k_1',
            syncStatus: 'uploaded',
            driveFileId: 'fake_drive_id',
          },
          status: 'active',
          payrollSettledRunId: null,
          payrollSettledYearMonth: null,
          createdBy: UID_BM_A1,
          createdByName: bmA1Profile.displayName,
          createdByRole: 'branch_manager',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );

      // Cannot access additions, payrollRuns, payrollItems, payrollPayments, or read/forge payrollAuditLogs
      for (const coll of ['workerAdditions', 'payrollRuns', 'payrollItems', 'payrollPayments', 'payrollAuditLogs'] as const) {
        const targetId = orgADocRefs[coll];
        await assertFails(bmA1Db.collection(coll).doc(targetId).get());
        await assertFails(bmA1Db.collection(coll).where('orgId', '==', ORG_A).get());
        await assertFails(bmA1Db.collection(coll).doc(targetId).update({ updatedAt: nowIso }));
        await assertFails(bmA1Db.collection(coll).doc(targetId).delete());
      }
      // Cannot forge a standalone payrollAuditLog without atomic advance creation
      await assertFails(
        bmA1Db.collection('payrollAuditLogs').doc('plog_bm_forged_1').set({
          id: 'plog_bm_forged_1',
          orgId: ORG_A,
          actorId: UID_BM_A1,
          actorName: bmA1Profile.displayName,
          actorRole: 'branch_manager',
          action: 'WORKER_ADVANCE_RECORDED',
          targetType: 'worker_advance',
          targetId: 'wadv_nonexistent',
          branchId: BR_A1,
          details: 'سجل مزور بدون عملية سلفة',
          timestamp: nowIso,
        })
      );
    });

    // =========================================================================
    // SECTION 3: Cross-Organization Isolation (Org B -> Org A)
    // =========================================================================
    await runCase('3.1 Manager B & Branch Manager B1 are strictly DENIED read, list, create, update, delete on Org A records across all 7 collections', async () => {
      for (const [collName, docId] of Object.entries(orgADocRefs)) {
        await assertFails(mgrBDb.collection(collName).doc(docId).get());
        await assertFails(mgrBDb.collection(collName).where('orgId', '==', ORG_A).get());
        await assertFails(
          mgrBDb.collection(collName).doc(`xorg_${collName}`).set({
            id: `xorg_${collName}`,
            orgId: ORG_A,
            createdAt: nowIso,
          })
        );
        await assertFails(mgrBDb.collection(collName).doc(docId).update({ updatedAt: nowIso }));
        await assertFails(mgrBDb.collection(collName).doc(docId).delete());
      }
      await assertFails(bmB1Db.collection('workers').doc(worker1Id).get());
      await assertFails(bmB1Db.collection('workers').where('orgId', '==', ORG_A).where('currentBranchId', '==', BR_A1).where('status', '==', 'active').get());
      await assertFails(bmB1Db.collection('workerAdvances').doc(advByBmId).get());
    });

    await runCase('3.2 Cross-org reference injection blocked (Org A Manager cannot bind Org B branch or Org B worker)', async () => {
      await assertFails(
        mgrADb.collection('workers').doc('wrk_xorg_branch').set({
          id: 'wrk_xorg_branch',
          orgId: ORG_A,
          fullName: 'عامل فرع أجنبي',
          employeeNumber: 'XORG-1',
          monthlySalary: 3000,
          monthlySalaryHalalas: 300000,
          currentBranchId: BR_B1, // Belongs to ORG_B!
          currentBranchName: branchB1.name,
          hireDate: '2026-01-01',
          status: 'active',
          branchTransferHistory: [],
          createdBy: UID_MGR_A,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
      await assertFails(
        mgrADb.collection('workerAdditions').doc('wadd_xorg_worker').set({
          id: 'wadd_xorg_worker',
          orgId: ORG_A,
          workerId: 'wrk_scale_1', // Belongs to ORG_B!
          workerNameSnapshot: 'عامل أجنبي',
          category: 'performance_bonus',
          label: 'مكافأة',
          recurrence: 'one_time',
          amount: 200,
          amountHalalas: 20000,
          targetYearMonth: '2026-10',
          startYearMonth: null,
          endYearMonth: null,
          status: 'active',
          createdBy: UID_MGR_A,
          createdByName: mgrAProfile.displayName,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
    });

    // =========================================================================
    // SECTION 4: Audit Log Immutability, Hard-Delete Prohibition & Red-Team Tamper Tests
    // =========================================================================
    await runCase('4.1 payrollAuditLogs strictly DENIES update & delete for ALL roles (including Org Manager & Super Admin)', async () => {
      for (const client of [mgrADb, bmA1Db, supADb, empA1Db, saPureDb, saOwnerDb]) {
        await assertFails(client.collection('payrollAuditLogs').doc(sampleAuditLogId).update({ details: 'تعديل مزور للسجل' }));
        await assertFails(client.collection('payrollAuditLogs').doc(sampleAuditLogId).delete());
      }
    });

    await runCase('4.2 Hard delete is DENIED on ALL 7 collections even for Org Manager', async () => {
      for (const [collName, docId] of Object.entries(orgADocRefs)) {
        await assertFails(mgrADb.collection(collName).doc(docId).delete());
      }
    });

    await runCase('4.3 Immutable identity fields (orgId, id, workerId, branchId, createdBy, amount on payment) cannot be tampered by Manager', async () => {
      await assertFails(mgrADb.collection('workers').doc(worker1Id).update({ orgId: ORG_B, updatedAt: nowIso }));
      await assertFails(mgrADb.collection('workerAdvances').doc(advByBmId).update({ branchId: BR_A2, updatedAt: nowIso }));
      await assertFails(mgrADb.collection('workerAdditions').doc(additionId).update({ workerId: worker2Id, updatedAt: nowIso, updatedBy: UID_MGR_A }));
      await assertFails(mgrADb.collection('payrollRuns').doc(runId).update({ yearMonth: '2026-11', updatedAt: nowIso }));
      await assertFails(mgrADb.collection('payrollItems').doc(item1Id).update({ workerId: worker2Id, updatedAt: nowIso }));
      await assertFails(mgrADb.collection('payrollPayments').doc(payment1Id).update({ amount: 9999, amountHalalas: 999900 }));
    });

    await runCase('4.4 Terminal state & settlement locks enforced (settled advance, cancelled advance, approved run/item, reversed payment)', async () => {
      // Settled advance cannot be edited or cancelled
      await assertFails(
        mgrADb.collection('workerAdvances').doc(advByBmId).update({
          amount: 100,
          amountHalalas: 10000,
          editedBy: UID_MGR_A,
          editedAt: nowIso,
          editReason: 'محاولة تعديل سلفة معتمدة',
          updatedAt: nowIso,
        })
      );
      await assertFails(
        mgrADb.collection('workerAdvances').doc(advByBmId).update({
          status: 'cancelled',
          cancelledBy: UID_MGR_A,
          cancelledAt: nowIso,
          cancellationReason: 'محاولة إلغاء سلفة معتمدة',
          updatedAt: nowIso,
        })
      );
      // Cancelled advance cannot be reactivated
      await assertFails(
        mgrADb.collection('workerAdvances').doc(advCancelledId).update({
          status: 'active',
          updatedAt: nowIso,
        })
      );
      // Approved payroll run cannot revert to draft
      await assertFails(
        mgrADb.collection('payrollRuns').doc(runId).update({
          status: 'draft',
          updatedAt: nowIso,
        })
      );
      // Approved payroll item cannot revert to draft or be silently edited without admin correction fields
      await assertFails(
        mgrADb.collection('payrollItems').doc(item1Id).update({
          status: 'draft',
          updatedAt: nowIso,
        })
      );
      await assertFails(
        mgrADb.collection('payrollItems').doc(item1Id).update({
          baseSalary: 9999,
          baseSalaryHalalas: 999900,
          updatedAt: nowIso,
        })
      );
      // Reversed payment cannot revert to recorded
      await assertFails(
        mgrADb.collection('payrollPayments').doc(payment2Id).update({
          status: 'recorded',
        })
      );
    });

    await runCase('4.5 Red-Team schema & math guards: shadow fields, Halala mismatch, and standalone phantom payment rejected', async () => {
      // Shadow/ghost field injection on worker
      await assertFails(
        mgrADb.collection('workers').doc('wrk_ghost_field').set({
          id: 'wrk_ghost_field',
          orgId: ORG_A,
          fullName: 'عامل بحقل شبح',
          employeeNumber: 'GH-01',
          monthlySalary: 3000,
          monthlySalaryHalalas: 300000,
          currentBranchId: BR_A1,
          currentBranchName: branchA1.name,
          hireDate: '2026-01-01',
          status: 'active',
          createdBy: UID_MGR_A,
          createdAt: nowIso,
          updatedAt: nowIso,
          isAdmin: true, // Ghost field!
        })
      );
      // Halalas mismatch on worker
      await assertFails(
        mgrADb.collection('workers').doc('wrk_bad_halalas').set({
          id: 'wrk_bad_halalas',
          orgId: ORG_A,
          fullName: 'عامل هللات خاطئة',
          employeeNumber: 'HL-01',
          monthlySalary: 3000,
          monthlySalaryHalalas: 999999, // Mismatch!
          currentBranchId: BR_A1,
          currentBranchName: branchA1.name,
          hireDate: '2026-01-01',
          status: 'active',
          createdBy: UID_MGR_A,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
      // Standalone phantom payrollPayment without updating payrollItems.paidAmountHalalas atomically
      await assertFails(
        mgrADb.collection('payrollPayments').doc('ppay_phantom_1').set({
          id: 'ppay_phantom_1',
          orgId: ORG_A,
          runId,
          payrollItemId: item1Id,
          yearMonth: '2026-10',
          workerId: worker1Id,
          workerNameSnapshot: 'أحمد محمد العتيبي',
          branchIdSnapshot: BR_A2,
          branchNameSnapshot: branchA2.name,
          amount: 100,
          amountHalalas: 10000,
          paymentDate: '2026-10-31',
          paymentMethod: 'cash',
          attachmentIds: [],
          status: 'recorded',
          recordedBy: UID_MGR_A,
          recordedByName: mgrAProfile.displayName,
          recordedAt: nowIso,
        })
      );
      // Wrong actorId spoofing on payrollAuditLogs
      await assertFails(
        mgrADb.collection('payrollAuditLogs').doc('plog_spoof_actor').set({
          id: 'plog_spoof_actor',
          orgId: ORG_A,
          actorId: UID_BM_A1, // Spoofed!
          actorName: 'مزور',
          actorRole: 'manager',
          action: 'WORKER_UPDATED',
          targetType: 'worker',
          targetId: worker1Id,
          details: 'محاولة انتحال هوية',
          timestamp: nowIso,
        })
      );
    });

    await runCase('4.6 Expired organization subscription strictly blocks reads & writes across Workers & Payroll', async () => {
      await assertFails(mgrExpDb.collection('workers').where('orgId', '==', ORG_EXPIRED).get());
      await assertFails(
        mgrExpDb.collection('workers').doc('wrk_exp_1').set({
          id: 'wrk_exp_1',
          orgId: ORG_EXPIRED,
          fullName: 'عامل اشتراك منتهي',
          employeeNumber: 'EXP-01',
          monthlySalary: 3000,
          monthlySalaryHalalas: 300000,
          currentBranchId: BR_EXP1,
          currentBranchName: 'فرع منتهي',
          hireDate: '2026-01-01',
          status: 'active',
          createdBy: UID_MGR_EXP,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
      await assertFails(mgrExpDb.collection(WORKERS_PAYROLL_COLLECTIONS.payrollAuditLogs).where('orgId', '==', ORG_EXPIRED).get());
    });
  } finally {
    await testEnv.cleanup();
  }

  console.log('========================================================================');
  console.log(`WORKERS & PAYROLL EMULATOR SUITE SUMMARY: ${passed} passed, ${failed} failed.`);
  console.log('========================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal Workers & Payroll emulator test error:', err);
  process.exit(1);
});
