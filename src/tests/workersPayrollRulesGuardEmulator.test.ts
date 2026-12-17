/**
 * Workers & Payroll — Post-Activation Firestore Security Rules Guard (Firestore Emulator)
 * الإقفال | AL EQFAL
 *
 * Empirically verifies against the REAL `firestore.rules` on the canonical isolated
 * named-database Firestore Emulator that all 7 Workers & Payroll collections:
 *   - workers
 *   - workerAdvances
 *   - workerAdditions
 *   - payrollRuns
 *   - payrollItems
 *   - payrollPayments
 *   - payrollAuditLogs
 * enforce strict role-based access control, schema integrity, branch scoping,
 * cross-organization tenant isolation, subscription expiry locks, no hard-deletes,
 * and strict immutability of `payrollAuditLogs`.
 */
import {
  assertFails,
  assertSucceeds,
  initializeNamedDbTestEnvironment,
  NamedDbRulesTestEnvironment,
  Timestamp,
} from './namedDbEmulatorHarness';
import { buildDefaultPermissionsForRole } from '../utils/permissions';
import { WORKERS_PAYROLL_COLLECTIONS } from '../services/workersPayrollService';

async function main() {
  console.log('========================================================================');
  console.log('   WORKERS & PAYROLL — FIRESTORE.RULES SECURITY GUARD VERIFICATION      ');
  console.log('========================================================================');

  const testEnv: NamedDbRulesTestEnvironment = await initializeNamedDbTestEnvironment();

  const ORG_A = 'org_workers_guard_a';
  const ORG_B = 'org_workers_guard_b';
  const ORG_EXP = 'org_workers_guard_exp';

  const BR_A1 = 'br_workers_guard_a1';
  const BR_A2 = 'br_workers_guard_a2';
  const BR_B1 = 'br_workers_guard_b1';
  const BR_EXP1 = 'br_workers_guard_exp1';

  const MGR_A_UID = 'mgr_workers_guard_a';
  const BM_A1_UID = 'bm_workers_guard_a1';
  const SUP_A_UID = 'sup_workers_guard_a';
  const EMP_A1_UID = 'emp_workers_guard_a1';
  const INACTIVE_MGR_A_UID = 'inactive_mgr_workers_guard_a';

  const MGR_B_UID = 'mgr_workers_guard_b';
  const BM_B1_UID = 'bm_workers_guard_b1';
  const MGR_EXP_UID = 'mgr_workers_guard_exp';
  const PURE_SA_UID = 'pure_sa_workers_guard';

  const allCollections = Object.entries(WORKERS_PAYROLL_COLLECTIONS);
  const managerOnlyCollections = allCollections.filter(
    ([key]) => key !== 'workers' && key !== 'workerAdvances'
  );

  const seedDocIds: Record<string, string> = {
    workers: 'wrk_guard_a1',
    workerAdvances: 'wadv_guard_a1',
    workerAdditions: 'wadd_guard_a1',
    payrollRuns: `prun_${ORG_A}_2026-11`,
    payrollItems: `pitem_${ORG_A}_2026-11_wrkguarda1`,
    payrollPayments: 'ppay_guard_a1',
    payrollAuditLogs: 'plog_guard_a1',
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
    const nowMs = Date.now();
    const nowIso = new Date().toISOString();

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore();

      const seedOrg = async (id: string, ownerId: string, ownerEmail: string, active: boolean) => {
        await adminDb.collection('organizations').doc(id).set({
          id,
          name: `مؤسسة ${id}`,
          activityType: 'تجارة',
          currency: 'SAR',
          ownerId,
          ownerName: `المدير ${id}`,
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

      await seedOrg(ORG_A, MGR_A_UID, 'mgr.a@guard.test', true);
      await seedOrg(ORG_B, MGR_B_UID, 'mgr.b@guard.test', true);
      await seedOrg(ORG_EXP, MGR_EXP_UID, 'mgr.exp@guard.test', false);

      await adminDb.collection('branches').doc(BR_A1).set({
        id: BR_A1,
        orgId: ORG_A,
        name: 'فرع أ1',
        code: 'A1',
        isActive: true,
        createdAt: nowIso,
      });
      await adminDb.collection('branches').doc(BR_A2).set({
        id: BR_A2,
        orgId: ORG_A,
        name: 'فرع أ2',
        code: 'A2',
        isActive: true,
        createdAt: nowIso,
      });
      await adminDb.collection('branches').doc(BR_B1).set({
        id: BR_B1,
        orgId: ORG_B,
        name: 'فرع ب1',
        code: 'B1',
        isActive: true,
        createdAt: nowIso,
      });
      await adminDb.collection('branches').doc(BR_EXP1).set({
        id: BR_EXP1,
        orgId: ORG_EXP,
        name: 'فرع منتهي',
        code: 'EXP1',
        isActive: true,
        createdAt: nowIso,
      });

      await adminDb.collection('users').doc(MGR_A_UID).set({
        uid: MGR_A_UID,
        orgId: ORG_A,
        email: 'mgr.a@guard.test',
        displayName: 'مدير المؤسسة أ',
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(BM_A1_UID).set({
        uid: BM_A1_UID,
        orgId: ORG_A,
        email: 'bm.a1@guard.test',
        displayName: 'مسؤول فرع أ1',
        role: 'branch_manager',
        branchId: BR_A1,
        branchIds: [BR_A1],
        isActive: true,
        permissions: buildDefaultPermissionsForRole('branch_manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(SUP_A_UID).set({
        uid: SUP_A_UID,
        orgId: ORG_A,
        email: 'sup.a@guard.test',
        displayName: 'مشرف المؤسسة أ',
        role: 'supervisor',
        isActive: true,
        permissions: {
          ...buildDefaultPermissionsForRole('supervisor'),
          canCreateClosing: true,
          canViewAllClosings: true,
          canApproveClosings: true,
          canExportReports: true,
          canManagePurchases: true,
          canManageSuppliers: true,
          canViewSuppliers: true,
          canViewFinancialReports: true,
        },
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(EMP_A1_UID).set({
        uid: EMP_A1_UID,
        orgId: ORG_A,
        email: 'emp.a1@guard.test',
        displayName: 'موظف أ1',
        role: 'employee',
        branchId: BR_A1,
        branchIds: [BR_A1],
        isActive: true,
        permissions: buildDefaultPermissionsForRole('employee'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(INACTIVE_MGR_A_UID).set({
        uid: INACTIVE_MGR_A_UID,
        orgId: ORG_A,
        email: 'inactive.mgr@guard.test',
        displayName: 'مدير معطل',
        role: 'manager',
        isActive: false,
        permissions: buildDefaultPermissionsForRole('manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(MGR_B_UID).set({
        uid: MGR_B_UID,
        orgId: ORG_B,
        email: 'mgr.b@guard.test',
        displayName: 'مدير المؤسسة ب',
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(BM_B1_UID).set({
        uid: BM_B1_UID,
        orgId: ORG_B,
        email: 'bm.b1@guard.test',
        displayName: 'مسؤول فرع ب1',
        role: 'branch_manager',
        branchId: BR_B1,
        branchIds: [BR_B1],
        isActive: true,
        permissions: buildDefaultPermissionsForRole('branch_manager'),
        createdAt: nowIso,
      });
      await adminDb.collection('users').doc(MGR_EXP_UID).set({
        uid: MGR_EXP_UID,
        orgId: ORG_EXP,
        email: 'mgr.exp@guard.test',
        displayName: 'مدير منتهي الاشتراك',
        role: 'manager',
        isActive: true,
        permissions: buildDefaultPermissionsForRole('manager'),
        createdAt: nowIso,
      });

      // Seed valid sample docs in ORG_A across all 7 collections + BR_A2 docs for branch-isolation checks
      await adminDb.collection(WORKERS_PAYROLL_COLLECTIONS.workers).doc(seedDocIds.workers).set({
        id: seedDocIds.workers,
        orgId: ORG_A,
        fullName: 'عامل فرع أ1',
        employeeNumber: 'W-101',
        monthlySalary: 3000,
        monthlySalaryHalalas: 300000,
        currentBranchId: BR_A1,
        currentBranchName: 'فرع أ1',
        hireDate: '2026-01-01',
        status: 'active',
        createdBy: MGR_A_UID,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await adminDb.collection(WORKERS_PAYROLL_COLLECTIONS.workers).doc('wrk_guard_a2').set({
        id: 'wrk_guard_a2',
        orgId: ORG_A,
        fullName: 'عامل فرع أ2',
        employeeNumber: 'W-102',
        monthlySalary: 3200,
        monthlySalaryHalalas: 320000,
        currentBranchId: BR_A2,
        currentBranchName: 'فرع أ2',
        hireDate: '2026-01-01',
        status: 'active',
        createdBy: MGR_A_UID,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.workerAdvances)
        .doc(seedDocIds.workerAdvances)
        .set({
          id: seedDocIds.workerAdvances,
          orgId: ORG_A,
          workerId: seedDocIds.workers,
          workerNameSnapshot: 'عامل فرع أ1',
          branchId: BR_A1,
          branchNameSnapshot: 'فرع أ1',
          amount: 500,
          amountHalalas: 50000,
          date: '2026-11-10',
          yearMonth: '2026-11',
          paymentMethod: 'cash',
          reason: 'سلفة شخصية',
          status: 'active',
          createdBy: MGR_A_UID,
          createdByName: 'مدير المؤسسة أ',
          createdByRole: 'manager',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.workerAdvances)
        .doc('wadv_guard_a2')
        .set({
          id: 'wadv_guard_a2',
          orgId: ORG_A,
          workerId: 'wrk_guard_a2',
          workerNameSnapshot: 'عامل فرع أ2',
          branchId: BR_A2,
          branchNameSnapshot: 'فرع أ2',
          amount: 300,
          amountHalalas: 30000,
          date: '2026-11-10',
          yearMonth: '2026-11',
          paymentMethod: 'cash',
          reason: 'سلفة فرع أ2',
          status: 'active',
          createdBy: MGR_A_UID,
          createdByName: 'مدير المؤسسة أ',
          createdByRole: 'manager',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.workerAdditions)
        .doc(seedDocIds.workerAdditions)
        .set({
          id: seedDocIds.workerAdditions,
          orgId: ORG_A,
          workerId: seedDocIds.workers,
          category: 'transport_allowance',
          label: 'بدل نقل',
          recurrence: 'monthly_recurring',
          amount: 200,
          amountHalalas: 20000,
          startYearMonth: '2026-11',
          status: 'active',
          createdBy: MGR_A_UID,
          createdByName: 'مدير المؤسسة أ',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.payrollRuns)
        .doc(seedDocIds.payrollRuns)
        .set({
          id: seedDocIds.payrollRuns,
          orgId: ORG_A,
          yearMonth: '2026-11',
          status: 'draft',
          workersCount: 1,
          createdBy: MGR_A_UID,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.payrollItems)
        .doc(seedDocIds.payrollItems)
        .set({
          id: seedDocIds.payrollItems,
          runId: seedDocIds.payrollRuns,
          orgId: ORG_A,
          yearMonth: '2026-11',
          workerId: seedDocIds.workers,
          status: 'draft',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.payrollPayments)
        .doc(seedDocIds.payrollPayments)
        .set({
          id: seedDocIds.payrollPayments,
          orgId: ORG_A,
          runId: seedDocIds.payrollRuns,
          payrollItemId: seedDocIds.payrollItems,
          yearMonth: '2026-11',
          workerId: seedDocIds.workers,
          amount: 1000,
          amountHalalas: 100000,
          status: 'recorded',
          recordedBy: MGR_A_UID,
          recordedAt: nowIso,
        });
      await adminDb
        .collection(WORKERS_PAYROLL_COLLECTIONS.payrollAuditLogs)
        .doc(seedDocIds.payrollAuditLogs)
        .set({
          id: seedDocIds.payrollAuditLogs,
          orgId: ORG_A,
          actorId: MGR_A_UID,
          actorName: 'مدير المؤسسة أ',
          actorRole: 'manager',
          action: 'WORKER_CREATED',
          targetType: 'worker',
          targetId: seedDocIds.workers,
          details: 'إضافة عامل تجريبي للتحقق',
          timestamp: nowIso,
        });

      // Seed one sample doc in ORG_EXP to verify expired-org read denial
      await adminDb.collection(WORKERS_PAYROLL_COLLECTIONS.workers).doc('wrk_guard_exp1').set({
        id: 'wrk_guard_exp1',
        orgId: ORG_EXP,
        fullName: 'عامل مؤسسة منتهية',
        employeeNumber: 'W-EXP1',
        monthlySalary: 2500,
        monthlySalaryHalalas: 250000,
        currentBranchId: BR_EXP1,
        currentBranchName: 'فرع منتهي',
        hireDate: '2026-01-01',
        status: 'active',
        createdBy: MGR_EXP_UID,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    });

    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const mgrADb = testEnv.authenticatedContext(MGR_A_UID, {
      email: 'mgr.a@guard.test',
      email_verified: true,
    }).firestore();
    const bmA1Db = testEnv.authenticatedContext(BM_A1_UID, {
      email: 'bm.a1@guard.test',
      email_verified: true,
    }).firestore();
    const supADb = testEnv.authenticatedContext(SUP_A_UID, {
      email: 'sup.a@guard.test',
      email_verified: true,
    }).firestore();
    const empA1Db = testEnv.authenticatedContext(EMP_A1_UID, {
      email: 'emp.a1@guard.test',
      email_verified: true,
    }).firestore();
    const inactiveMgrADb = testEnv.authenticatedContext(INACTIVE_MGR_A_UID, {
      email: 'inactive.mgr@guard.test',
      email_verified: true,
    }).firestore();
    const mgrBDb = testEnv.authenticatedContext(MGR_B_UID, {
      email: 'mgr.b@guard.test',
      email_verified: true,
    }).firestore();
    const bmB1Db = testEnv.authenticatedContext(BM_B1_UID, {
      email: 'bm.b1@guard.test',
      email_verified: true,
    }).firestore();
    const mgrExpDb = testEnv.authenticatedContext(MGR_EXP_UID, {
      email: 'mgr.exp@guard.test',
      email_verified: true,
    }).firestore();
    const pureSaDb = testEnv.authenticatedContext(PURE_SA_UID, {
      email: 'amoal2030@gmail.com',
      email_verified: true,
    }).firestore();

    // 1. Authorized Org Manager reads own org across all 7 collections, while malformed/incomplete writes & hard deletes stay denied
    for (const [key, collName] of allCollections) {
      await runCase(
        `Authorized Manager reads own org '${collName}' (${key}) while malformed write & hard delete remain strictly denied`,
        async () => {
          const existingId = seedDocIds[key];
          await assertSucceeds(mgrADb.collection(collName).doc(existingId).get());
          await assertSucceeds(mgrADb.collection(collName).where('orgId', '==', ORG_A).get());

          // Minimal/incomplete write missing mandatory schema & Halala fields must still fail
          await assertFails(
            mgrADb.collection(collName).doc(`bad_${key}_1`).set({
              id: `bad_${key}_1`,
              orgId: ORG_A,
              createdAt: nowIso,
            })
          );

          // Hard delete must be strictly denied even for Org Manager
          await assertFails(mgrADb.collection(collName).doc(existingId).delete());
        }
      );
    }

    // 2. Branch Manager A1: scoped reads on own branch only; denied on BR_A2, malformed advance write, worker writes, & all 5 manager-only collections
    await runCase(
      'Branch Manager A1 reads ONLY assigned branch active workers & advances, and is denied other-branch, malformed write, and worker mutations',
      async () => {
        await assertSucceeds(
          mgrADb.collection(WORKERS_PAYROLL_COLLECTIONS.workers).doc('wrk_guard_a2').get()
        );
        await assertSucceeds(
          bmA1Db
            .collection(WORKERS_PAYROLL_COLLECTIONS.workers)
            .where('orgId', '==', ORG_A)
            .where('currentBranchId', '==', BR_A1)
            .where('status', '==', 'active')
            .get()
        );
        await assertSucceeds(
          bmA1Db
            .collection(WORKERS_PAYROLL_COLLECTIONS.workerAdvances)
            .where('orgId', '==', ORG_A)
            .where('branchId', '==', BR_A1)
            .get()
        );

        // Cross-branch within same org strictly denied
        await assertFails(
          bmA1Db.collection(WORKERS_PAYROLL_COLLECTIONS.workers).doc('wrk_guard_a2').get()
        );
        await assertFails(
          bmA1Db.collection(WORKERS_PAYROLL_COLLECTIONS.workerAdvances).doc('wadv_guard_a2').get()
        );

        // Incomplete/unvalidated advance write and worker mutations denied
        await assertFails(
          bmA1Db.collection(WORKERS_PAYROLL_COLLECTIONS.workerAdvances).doc('wadv_bm_bad').set({
            id: 'wadv_bm_bad',
            orgId: ORG_A,
            branchId: BR_A1,
            workerId: seedDocIds.workers,
            amount: 500,
            createdAt: nowIso,
          })
        );
        await assertFails(
          bmA1Db
            .collection(WORKERS_PAYROLL_COLLECTIONS.workers)
            .doc(seedDocIds.workers)
            .update({ monthlySalary: 9999, monthlySalaryHalalas: 999900, updatedAt: nowIso })
        );
      }
    );

    await runCase(
      'Branch Manager A1 is strictly denied read & write on all 5 manager-only collections',
      async () => {
        for (const [key, collName] of managerOnlyCollections) {
          const existingId = seedDocIds[key];
          await assertFails(bmA1Db.collection(collName).doc(existingId).get());
          await assertFails(bmA1Db.collection(collName).where('orgId', '==', ORG_A).get());
          await assertFails(
            bmA1Db.collection(collName).doc(`bm_forged_${key}`).set({
              id: `bm_forged_${key}`,
              orgId: ORG_A,
              createdAt: nowIso,
            })
          );
        }
      }
    );

    // 3. Unauthorized actors strictly denied on ALL 7 collections (Unauthenticated, Supervisor, Employee, Inactive Manager, Pure Super Admin)
    const deniedActors: Array<{ label: string; db: ReturnType<typeof mgrADb.collection> extends never ? never : typeof unauthDb }> = [
      { label: 'Unauthenticated user', db: unauthDb },
      { label: 'Supervisor (even with all optional permissions)', db: supADb },
      { label: 'Employee', db: empA1Db },
      { label: 'Inactive Org Manager (isActive: false)', db: inactiveMgrADb },
      { label: 'Pure Super Admin (amoal2030@gmail.com without org membership)', db: pureSaDb },
    ];

    for (const actor of deniedActors) {
      await runCase(
        `${actor.label} is strictly DENIED get, list, create, update, and delete on ALL 7 collections`,
        async () => {
          for (const [key, collName] of allCollections) {
            const existingId = seedDocIds[key];
            await assertFails(actor.db.collection(collName).doc(existingId).get());
            await assertFails(actor.db.collection(collName).where('orgId', '==', ORG_A).get());
            await assertFails(
              actor.db.collection(collName).doc(`unauth_${key}`).set({
                id: `unauth_${key}`,
                orgId: ORG_A,
                createdAt: nowIso,
              })
            );
            await assertFails(
              actor.db.collection(collName).doc(existingId).update({ updatedAt: nowIso })
            );
            await assertFails(actor.db.collection(collName).doc(existingId).delete());
          }
        }
      );
    }

    // 4. Cross-organization tenant isolation (ORG_B Manager & Branch Manager blocked from ORG_A across all 7 collections)
    await runCase(
      'Cross-organization isolation: Org B Manager and Branch Manager B1 are strictly DENIED ORG_A across ALL 7 collections',
      async () => {
        for (const [key, collName] of allCollections) {
          const existingId = seedDocIds[key];
          for (const foreignDb of [mgrBDb, bmB1Db]) {
            await assertFails(foreignDb.collection(collName).doc(existingId).get());
            await assertFails(foreignDb.collection(collName).where('orgId', '==', ORG_A).get());
            await assertFails(
              foreignDb.collection(collName).doc(`xorg_${key}`).set({
                id: `xorg_${key}`,
                orgId: ORG_A,
                createdAt: nowIso,
              })
            );
            await assertFails(
              foreignDb.collection(collName).doc(existingId).update({ updatedAt: nowIso })
            );
            await assertFails(foreignDb.collection(collName).doc(existingId).delete());
          }
        }
      }
    );

    // 5. Expired organization subscription lock
    await runCase(
      'Expired organization subscription strictly blocks Org Manager get, list, and create across ALL 7 collections',
      async () => {
        await assertFails(
          mgrExpDb.collection(WORKERS_PAYROLL_COLLECTIONS.workers).doc('wrk_guard_exp1').get()
        );
        for (const [key, collName] of allCollections) {
          await assertFails(mgrExpDb.collection(collName).where('orgId', '==', ORG_EXP).get());
          await assertFails(
            mgrExpDb.collection(collName).doc(`exp_${key}`).set({
              id: `exp_${key}`,
              orgId: ORG_EXP,
              createdAt: nowIso,
            })
          );
        }
      }
    );

    // 6. Strict immutability of payrollAuditLogs (no update or delete even for Org Manager or Super Admin)
    await runCase(
      'Strict immutability: payrollAuditLogs denies update and delete for Org Manager and Super Admin',
      async () => {
        await assertFails(
          mgrADb
            .collection(WORKERS_PAYROLL_COLLECTIONS.payrollAuditLogs)
            .doc(seedDocIds.payrollAuditLogs)
            .update({ details: 'محاولة تعديل السجل' })
        );
        await assertFails(
          mgrADb
            .collection(WORKERS_PAYROLL_COLLECTIONS.payrollAuditLogs)
            .doc(seedDocIds.payrollAuditLogs)
            .delete()
        );
        await assertFails(
          pureSaDb
            .collection(WORKERS_PAYROLL_COLLECTIONS.payrollAuditLogs)
            .doc(seedDocIds.payrollAuditLogs)
            .update({ details: 'محاولة تعديل السجل من السوبر أدمن' })
        );
        await assertFails(
          pureSaDb
            .collection(WORKERS_PAYROLL_COLLECTIONS.payrollAuditLogs)
            .doc(seedDocIds.payrollAuditLogs)
            .delete()
        );
      }
    );
  } finally {
    await testEnv.cleanup();
  }

  console.log('========================================================================');
  console.log(`RULES GUARD EMULATOR SUMMARY: ${passed} passed, ${failed} failed.`);
  console.log('========================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal emulator guard error:', err);
  process.exit(1);
});
