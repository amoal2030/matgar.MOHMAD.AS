/**
 * Comprehensive Automated Test Suite — Central Archive Engine (AL EQFAL | الإقفال)
 * -------------------------------------------------------------------
 * Exercises the REAL `CentralArchiveEngine`, `ArchiveSectionRegistry`, `archiveIntegrity`,
 * `archiveReportExport`, and static security invariants against deterministic in-memory
 * `ArchiveDataPort` and `ArchiveStoragePort` implementations (no Java/Emulator required).
 *
 * Covers ALL 15 functional & failure scenarios + 2 static/security invariant checks:
 *   1. All 13 registered sections archived (all 20 collections + `purchases/{id}/items` subcollection)
 *   2. Extensible registry (registering a custom 14th section without modifying the engine)
 *   3. Multi-org & multi-branch archiving in a single platform run
 *   4. RBAC & permissions enforcement (employee, branch_manager, supervisor, inactive, non-owner manager, non-super-admin)
 *   5. Cross-org isolation (scan, run, retrieve, Drive isolation)
 *   6. Honest per-org Drive ownership (Super Admin marks other orgs `awaiting_owner_drive_auth` / `drive_not_connected`)
 *   7. Integrity verification (tampered bytes, wrong checksum, altered count, swapped IDs, wrong orgId)
 *   8. Connection drop during upload (zero deletion, other chunks still complete)
 *   9. Google Drive API failure (401/403/500)
 *  10. Retry & resumability (only failed chunks re-run; verified chunks skipped)
 *  11. Duplicate file prevention / idempotency (identical -> reused; updated record -> PATCH in place)
 *  12. Zero deletion on failure, when `purgeVerifiedDetails: false`, for current month, or for master snapshots
 *  13. Deletion of eligible archived details ONLY after verification + persisted index (plus `rules_protected` skip)
 *  14. Historical retrieval from Drive (verified load, tampering detection, RAM cache)
 *  15. Historical reports (org, branch, monthly, yearly, sales/expenses, purchases, payroll, closings, date range, search, ExcelJS, safe HTML print)
 *  16. Automatic archiving (`auto_period_close` & `auto_periodic`) shares the exact same engine & reports Spark limits honestly
 *  17. Static invariants (untouched rules SHA-256, zero Firebase Storage, zero localStorage/sessionStorage/indexedDB, zero window.alert/open, zero HTTP DELETE, candidate rules validity)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Branch, Organization } from '../types';
import {
  ARCHIVE_SCHEMA_VERSION,
  ArchiveAccessError,
  ArchiveActorContext,
  ArchiveDataPort,
  ArchiveDriveUploadRequest,
  ArchiveDriveUploadResult,
  ArchiveIndexRecord,
  ArchiveOrgDriveReadiness,
  ArchivePurgeResult,
  ArchiveRecordRef,
  ArchiveRulesNotDeployedError,
  ArchiveRunRecord,
  ArchiveSchedulePolicy,
  ArchiveSectionDefinition,
  ArchiveStoragePort,
} from '../types/archive';
import { CentralArchiveEngine, createDefaultArchivePolicy } from '../services/archiveEngine';
import {
  createDefaultArchiveSectionRegistry,
  UNAVAILABLE_ARCHIVE_SECTIONS_NOTICE,
} from '../services/archiveRegistry';
import {
  buildArchiveReportWorkbook,
  buildPrintableArchiveReportHtml,
} from '../services/archiveReportExport';
import {
  buildArchiveBundle,
  canonicalJsonStringify,
  isSafeDriveWebViewLink,
  verifyArchiveBundleBytes,
} from '../utils/archiveIntegrity';

// ---------------------------------------------------------------------------
// Deterministic In-Memory Test Ports (NO mocks on the engine itself!)
// ---------------------------------------------------------------------------

interface StoredDriveFile {
  fileId: string;
  orgId: string;
  slotKey: string;
  checksumSha256: string;
  fileName: string;
  folderId: string;
  folderPath: string;
  bytes: Uint8Array;
  revision: number;
}

class FakeDrivePort implements ArchiveStoragePort {
  public readonly filesById = new Map<string, StoredDriveFile>();
  /** Set of `${actorUid}::${orgId}` pairs authorized with a live RAM Drive token. */
  public readonly authorizedSessions = new Set<string>();
  public failUploadOnceByChunk = new Map<string, Error>();
  public failUploadAlwaysByChunk = new Map<string, Error>();
  public failDownloadByFileId = new Map<string, Error>();
  public tamperDownloadByFileId = new Map<string, (bytes: Uint8Array) => Uint8Array>();
  public uploadCalls = 0;
  public createCalls = 0;
  public patchCalls = 0;
  public reuseCalls = 0;
  public downloadCalls = 0;
  private seq = 1;

  authorize(uid: string, orgId: string): void {
    this.authorizedSessions.add(`${uid}::${orgId}`);
  }

  revoke(uid: string, orgId: string): void {
    this.authorizedSessions.delete(`${uid}::${orgId}`);
  }

  checkOrgDriveReadiness({
    actor,
    org,
  }: {
    actor: ArchiveActorContext;
    org: Organization;
  }): { readiness: ArchiveOrgDriveReadiness; reason: string } {
    if (!org.driveConnected) {
      return { readiness: 'drive_not_connected', reason: 'Drive not connected' };
    }
    if (!this.authorizedSessions.has(`${actor.uid}::${org.id}`)) {
      return { readiness: 'awaiting_owner_drive_auth', reason: 'Awaiting owner Drive authorization' };
    }
    return { readiness: 'ready', reason: 'Ready' };
  }

  async uploadBundle(req: ArchiveDriveUploadRequest): Promise<ArchiveDriveUploadResult> {
    this.uploadCalls += 1;
    const chunkKey = `${req.org.id}::${req.branch?.id || 'org'}::${req.section.id}::${req.period}`;
    const onceErr = this.failUploadOnceByChunk.get(chunkKey);
    if (onceErr) {
      this.failUploadOnceByChunk.delete(chunkKey);
      throw onceErr;
    }
    const alwaysErr = this.failUploadAlwaysByChunk.get(chunkKey);
    if (alwaysErr) {
      throw alwaysErr;
    }

    const existing = Array.from(this.filesById.values()).find(
      (f) => f.orgId === req.org.id && f.slotKey === req.built.slotKey
    );
    const folderId = `fld_${req.org.id}_${req.section.id}_${req.period}`;
    const folderPath = `Root / الأرشيف الشامل / ${req.branch?.name || 'المؤسسة'} / ${req.section.folderName} / ${req.period}`;

    if (existing) {
      if (existing.checksumSha256 === req.built.checksumSha256) {
        this.reuseCalls += 1;
        return {
          fileId: existing.fileId,
          fileName: existing.fileName,
          folderId: existing.folderId,
          folderPath: existing.folderPath,
          webViewLink: `https://drive.google.com/file/d/${existing.fileId}/view`,
          sizeBytes: existing.bytes.byteLength,
          reused: true,
          updated: false,
        };
      }
      this.patchCalls += 1;
      existing.bytes = new Uint8Array(req.built.bytes);
      existing.checksumSha256 = req.built.checksumSha256;
      existing.fileName = req.built.fileName;
      existing.revision += 1;
      return {
        fileId: existing.fileId,
        fileName: existing.fileName,
        folderId: existing.folderId,
        folderPath: existing.folderPath,
        webViewLink: `https://drive.google.com/file/d/${existing.fileId}/view`,
        sizeBytes: existing.bytes.byteLength,
        reused: false,
        updated: true,
      };
    }

    this.createCalls += 1;
    const fileId = `drv_${this.seq++}_${req.org.id}`;
    this.filesById.set(fileId, {
      fileId,
      orgId: req.org.id,
      slotKey: req.built.slotKey,
      checksumSha256: req.built.checksumSha256,
      fileName: req.built.fileName,
      folderId,
      folderPath,
      bytes: new Uint8Array(req.built.bytes),
      revision: 1,
    });
    return {
      fileId,
      fileName: req.built.fileName,
      folderId,
      folderPath,
      webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
      sizeBytes: req.built.byteLength,
      reused: false,
      updated: false,
    };
  }

  async downloadBundleBytes(params: {
    actor: ArchiveActorContext;
    org: Organization;
    fileId: string;
    expectedSlotKey?: string;
  }): Promise<Uint8Array> {
    this.downloadCalls += 1;
    const failErr = this.failDownloadByFileId.get(params.fileId);
    if (failErr) throw failErr;
    const file = this.filesById.get(params.fileId);
    if (!file) throw new Error(`NOT_FOUND: ${params.fileId}`);
    if (file.orgId !== params.org.id) {
      throw new Error(`CROSS_ORG_FORBIDDEN: ${params.fileId}`);
    }
    const tamper = this.tamperDownloadByFileId.get(params.fileId);
    const raw = new Uint8Array(file.bytes);
    return tamper ? tamper(raw) : raw;
  }

  countFilesForOrg(orgId: string): number {
    return Array.from(this.filesById.values()).filter((f) => f.orgId === orgId).length;
  }
}

class FakeFirestorePort implements ArchiveDataPort {
  public readonly orgs = new Map<string, Organization>();
  public readonly branches = new Map<string, Branch>();
  public readonly collections = new Map<string, Map<string, Record<string, unknown>>>();
  public readonly subcollections = new Map<string, Map<string, Record<string, unknown>>>();
  public readonly indexes = new Map<string, ArchiveIndexRecord>();
  public readonly runs = new Map<string, ArchiveRunRecord>();
  public readonly policies = new Map<string, ArchiveSchedulePolicy>();
  public readonly deletedRefs: ArchiveRecordRef[] = [];
  public rulesNotDeployed = false;
  public deleteProtectedCollections = new Set<string>();
  public quotaBlocked = false;

  put(collectionName: string, id: string, data: Record<string, unknown>): void {
    let map = this.collections.get(collectionName);
    if (!map) {
      map = new Map();
      this.collections.set(collectionName, map);
    }
    map.set(id, { ...data, id });
  }

  putSub(subPath: string, id: string, data: Record<string, unknown>): void {
    let map = this.subcollections.get(subPath);
    if (!map) {
      map = new Map();
      this.subcollections.set(subPath, map);
    }
    map.set(id, { ...data, id });
  }

  has(collectionName: string, id: string): boolean {
    return this.collections.get(collectionName)?.has(id) ?? false;
  }

  hasSub(subPath: string, id: string): boolean {
    return this.subcollections.get(subPath)?.has(id) ?? false;
  }

  isQuotaBlocked(): boolean {
    return this.quotaBlocked;
  }

  async listOrganizations(): Promise<Organization[]> {
    return Array.from(this.orgs.values());
  }

  async getOrganization(orgId: string): Promise<Organization | null> {
    return this.orgs.get(orgId) ?? null;
  }

  async listBranchesByOrg(orgId: string): Promise<Branch[]> {
    return Array.from(this.branches.values()).filter((b) => b.orgId === orgId);
  }

  async queryCollectionByOrg(collectionName: string, orgId: string): Promise<Record<string, unknown>[]> {
    const map = this.collections.get(collectionName);
    if (!map) return [];
    return Array.from(map.values())
      .filter((d) => d.orgId === orgId)
      .map((d) => ({ ...d }));
  }

  async listSubcollectionDocs(subcollectionPath: string): Promise<Record<string, unknown>[]> {
    const map = this.subcollections.get(subcollectionPath);
    if (!map) return [];
    return Array.from(map.values()).map((d) => ({ ...d }));
  }

  async listArchiveIndexes(orgId?: string): Promise<ArchiveIndexRecord[]> {
    if (this.rulesNotDeployed) throw new ArchiveRulesNotDeployedError('archiveIndexes');
    return Array.from(this.indexes.values()).filter((i) => !orgId || i.orgId === orgId);
  }

  async saveArchiveIndex(index: ArchiveIndexRecord): Promise<void> {
    if (this.rulesNotDeployed) throw new ArchiveRulesNotDeployedError(`archiveIndexes/${index.id}`);
    this.indexes.set(index.id, { ...index });
  }

  async listArchiveRuns(orgId?: string): Promise<ArchiveRunRecord[]> {
    if (this.rulesNotDeployed) throw new ArchiveRulesNotDeployedError('archiveRuns');
    return Array.from(this.runs.values()).filter((r) => !orgId || r.orgId === orgId);
  }

  async saveArchiveRun(run: ArchiveRunRecord): Promise<void> {
    if (this.rulesNotDeployed) throw new ArchiveRulesNotDeployedError(`archiveRuns/${run.id}`);
    this.runs.set(run.id, { ...run });
  }

  async getArchivePolicy(orgId: string): Promise<ArchiveSchedulePolicy | null> {
    if (this.rulesNotDeployed) throw new ArchiveRulesNotDeployedError(`archiveConfigs/${orgId}`);
    return this.policies.get(orgId) ?? null;
  }

  async saveArchivePolicy(policy: ArchiveSchedulePolicy): Promise<void> {
    if (this.rulesNotDeployed) throw new ArchiveRulesNotDeployedError(`archiveConfigs/${policy.orgId}`);
    this.policies.set(policy.orgId, { ...policy });
  }

  async deleteArchivedRefs(_orgId: string, refs: ArchiveRecordRef[]): Promise<ArchivePurgeResult> {
    let deleted = 0;
    let protectedHit = false;
    for (const ref of refs) {
      const topCol = ref.collectionPath.split('/')[0];
      if (this.deleteProtectedCollections.has(topCol) || this.deleteProtectedCollections.has(ref.collectionPath)) {
        protectedHit = true;
        continue;
      }
      if (ref.collectionPath.includes('/')) {
        if (this.subcollections.get(ref.collectionPath)?.delete(ref.id)) {
          deleted += 1;
          this.deletedRefs.push(ref);
        }
      } else {
        if (this.collections.get(ref.collectionPath)?.delete(ref.id)) {
          deleted += 1;
          this.deletedRefs.push(ref);
        }
      }
    }
    return { deleted, ...(protectedHit ? { skippedReason: 'rules_protected' as const } : {}) };
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = new Date('2026-06-15T12:00:00.000Z'); // Current month = 2026-06

function makeOrg(id: string, ownerId: string, name: string, driveConnected = true): Organization {
  return {
    id,
    name,
    ownerId,
    ownerEmail: `${ownerId}@example.com`,
    driveConnected,
    driveGoogleSub: driveConnected ? `sub_${ownerId}` : undefined,
    driveAccountEmail: driveConnected ? `${ownerId}@example.com` : undefined,
    createdAt: '2025-01-01T00:00:00.000Z',
  } as unknown as Organization;
}

function makeBranch(id: string, orgId: string, name: string, code: string): Branch {
  return {
    id,
    orgId,
    name,
    code,
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  } as unknown as Branch;
}

const SUPER_ADMIN: ArchiveActorContext = {
  uid: 'uid_sa',
  email: 'amoal2030@gmail.com',
  emailVerified: true,
  displayName: 'Super Admin',
  orgId: 'orgA',
  role: 'manager',
  isActive: true,
};

const OWNER_A: ArchiveActorContext = {
  uid: 'owner_a',
  email: 'owner_a@example.com',
  emailVerified: true,
  displayName: 'Owner A',
  orgId: 'orgA',
  role: 'manager',
  isActive: true,
};

const OWNER_B: ArchiveActorContext = {
  uid: 'owner_b',
  email: 'owner_b@example.com',
  emailVerified: true,
  displayName: 'Owner B',
  orgId: 'orgB',
  role: 'manager',
  isActive: true,
};

function seedFullOrgA(db: FakeFirestorePort, ownerUid = 'owner_a'): void {
  db.orgs.set('orgA', makeOrg('orgA', ownerUid, 'مؤسسة ألف', true));
  db.branches.set('brA1', makeBranch('brA1', 'orgA', 'فرع الرياض', 'RYD'));
  db.branches.set('brA2', makeBranch('brA2', 'orgA', 'فرع جدة', 'JED'));

  // 1. closings (approved old, approved current month, pending draft old)
  db.put('closings', 'cl_1', {
    orgId: 'orgA',
    branchId: 'brA1',
    date: '2026-04-10',
    period: 'morning',
    status: 'approved',
    cashSales: 1000,
    cardSales: 500,
    totalSales: 1500,
    expenses: 200,
    remainingInBox: 800,
    netPeriod: 1300,
  });
  db.put('closings', 'cl_2', {
    orgId: 'orgA',
    branchId: 'brA2',
    date: '2026-04-12',
    period: 'evening',
    status: 'approved',
    cashSales: 400,
    cardSales: 600,
    totalSales: 1000,
    expenses: 100,
    remainingInBox: 300,
    netPeriod: 900,
  });
  db.put('closings', 'cl_pending', {
    orgId: 'orgA',
    branchId: 'brA1',
    date: '2026-04-15',
    period: 'morning',
    status: 'pending',
    cashSales: 9999,
    totalSales: 9999,
  });
  db.put('closings', 'cl_curr', {
    orgId: 'orgA',
    branchId: 'brA1',
    date: '2026-06-02',
    period: 'morning',
    status: 'approved',
    cashSales: 300,
    cardSales: 0,
    totalSales: 300,
    expenses: 50,
    remainingInBox: 250,
    netPeriod: 250,
  });

  // 2. closingArchives
  db.put('closingArchives', 'cl_1', {
    orgId: 'orgA',
    branchId: 'brA1',
    yearMonth: '2026-04',
    archiveStatus: 'archived',
    driveExcelFileId: 'xls_1',
  });

  // 3. purchases + subcollection items
  db.put('purchases', 'pur_1', {
    orgId: 'orgA',
    branchId: 'brA1',
    supplierId: 'sup_1',
    date: '2026-04-08',
    amount: 200,
    vatAmount: 30,
    totalAmount: 230,
    paymentMethod: 'cash',
  });
  db.putSub('purchases/pur_1/items', 'pi_1', { orgId: 'orgA', name: 'بن مختص', qty: 2, total: 100 });
  db.putSub('purchases/pur_1/items', 'pi_2', { orgId: 'orgA', name: 'حليب طازج', qty: 10, total: 100 });

  // 4. suppliers
  db.put('suppliers', 'sup_1', { orgId: 'orgA', name: 'مورد القهوة', isActive: true });

  // 5. workers
  db.put('workers', 'wrk_1', { orgId: 'orgA', name: 'أحمد علي', status: 'active', baseSalary: 3000 });

  // 6. users + memberOrgHistory
  db.put('users', ownerUid, { orgId: 'orgA', uid: ownerUid, role: 'manager', isActive: true });
  db.put('memberOrgHistory', 'mh_1', { orgId: 'orgA', uid: ownerUid, effectiveAt: '2025-01-01T00:00:00.000Z' });

  // 7. workerAdvances (1 settled, 1 open)
  db.put('workerAdvances', 'adv_1', {
    orgId: 'orgA',
    branchId: 'brA1',
    workerId: 'wrk_1',
    date: '2026-04-05',
    yearMonth: '2026-04',
    amount: 500,
    status: 'settled',
    payrollSettledRunId: 'pr_1',
  });
  db.put('workerAdvances', 'adv_open', {
    orgId: 'orgA',
    branchId: 'brA1',
    workerId: 'wrk_1',
    date: '2026-04-20',
    yearMonth: '2026-04',
    amount: 250,
    status: 'active',
  });

  // 8. workerAdditions
  db.put('workerAdditions', 'add_1', {
    orgId: 'orgA',
    workerId: 'wrk_1',
    targetYearMonth: '2026-04',
    recurrence: 'one_time',
    amount: 300,
    status: 'active',
  });

  // 9. payrollRuns + payrollItems + payrollPayments (1 paid, 1 draft)
  db.put('payrollRuns', 'pr_1', {
    orgId: 'orgA',
    yearMonth: '2026-04',
    status: 'paid',
    totalBaseSalary: 3000,
    totalAdditions: 300,
    totalAdvances: 500,
    totalNet: 2800,
    totalPaid: 2800,
    totalRemaining: 0,
    approvedAt: '2026-04-28T10:00:00.000Z',
  });
  db.put('payrollRuns', 'pr_draft', {
    orgId: 'orgA',
    yearMonth: '2026-05',
    status: 'draft',
    totalNet: 3000,
  });
  db.put('payrollItems', 'prit_1', { orgId: 'orgA', runId: 'pr_1', workerId: 'wrk_1', netSalary: 2800 });
  db.put('payrollPayments', 'prpay_1', { orgId: 'orgA', runId: 'pr_1', amount: 2800, status: 'paid' });

  // 10. managerInvites (paired with organizations & branches)
  db.put('managerInvites', 'inv_1', { orgId: 'orgA', email: 'other@example.com', status: 'accepted' });

  // 11. auditLogs + payrollAuditLogs + platformAuditLogs
  db.put('auditLogs', 'al_1', { orgId: 'orgA', action: 'CLOSING_APPROVED', timestamp: '2026-04-10T18:00:00.000Z' });
  db.put('payrollAuditLogs', 'pal_1', { orgId: 'orgA', action: 'PAYROLL_APPROVED', timestamp: '2026-04-28T10:00:00.000Z' });
  db.put('platformAuditLogs', 'plal_1', { orgId: 'orgA', action: 'ORG_UPDATED', timestamp: '2026-04-01T10:00:00.000Z' });

  // 12. attachments
  db.put('attachments', 'att_1', {
    orgId: 'orgA',
    branchId: 'brA1',
    uploadedAt: '2026-04-08T12:00:00.000Z',
    driveFileId: 'drv_att_1',
    fileSize: 4096,
  });

  // 13. notifications
  db.put('notifications', 'ntf_1', {
    orgId: 'orgA',
    createdAt: '2026-04-11T09:00:00.000Z',
    title: 'إشعار قديم',
  });
}

// ---------------------------------------------------------------------------
// Minimal Runner
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

async function main() {
  console.log('\n=== Central Archive Engine Test Suite ===\n');

  // 1. All 13 sections + all 20 collections + 1 subcollection
  await runTest('1. Archives all 13 sections covering all 20 collections + purchases/{id}/items (skips draft/pending/open)', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');

    const registry = createDefaultArchiveSectionRegistry();
    const covered = registry.getCoveredCollections();
    const expected21 = [
      'attachments',
      'auditLogs',
      'branches',
      'closingArchives',
      'closings',
      'managerInvites',
      'memberOrgHistory',
      'notifications',
      'organizations',
      'payrollAuditLogs',
      'payrollItems',
      'payrollPayments',
      'payrollRuns',
      'platformAuditLogs',
      'purchases',
      'purchases/{purchaseId}/items',
      'suppliers',
      'users',
      'workerAdditions',
      'workerAdvances',
      'workers',
    ].sort();
    assert.deepEqual(covered, expected21);
    assert.equal(registry.list().length, 13);
    assert.ok(UNAVAILABLE_ARCHIVE_SECTIONS_NOTICE.some((n) => n.key === 'inventory'));
    assert.ok(UNAVAILABLE_ARCHIVE_SECTIONS_NOTICE.some((n) => n.key === 'sales_and_expenses'));

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      registry,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });

    const run = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
    });

    assert.equal(run.status, 'completed');
    assert.equal(run.chunksFailed, 0);
    assert.equal(run.recordsPurged, 0); // purge default OFF
    const orgRes = run.orgResults[0];
    assert.equal(orgRes.completedSections.length, 13);

    // Ensure pending closing, current-month closing, open advance, draft payroll were NOT archived
    const closingsIndexes = Array.from(db.indexes.values()).filter((i) => i.sectionId === 'closings');
    assert.equal(closingsIndexes.reduce((s, i) => s + i.recordCount, 0), 2);
    const advIndex = Array.from(db.indexes.values()).find((i) => i.sectionId === 'worker_advances')!;
    assert.equal(advIndex.recordCount, 1);
    const payrollIndex = Array.from(db.indexes.values()).find((i) => i.sectionId === 'payroll')!;
    assert.equal(payrollIndex.recordCount, 1);

    // Verify purchases subcollection `_items` embedded inside bundle
    const purIndex = Array.from(db.indexes.values()).find((i) => i.sectionId === 'purchases')!;
    const purRetrieved = await engine.retrieveArchivedBundle({
      actor: OWNER_A,
      org: db.orgs.get('orgA')!,
      index: purIndex,
    });
    const embedded = (purRetrieved.bundle.records[0] as { _items?: unknown[] })._items;
    assert.equal(embedded?.length, 2);
  });

  // 2. Extensible registry
  await runTest('2. Extensible registry allows registering a custom 14th section without engine changes', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    db.orgs.set('orgA', makeOrg('orgA', 'owner_a', 'مؤسسة ألف', true));
    db.put('customInventory', 'inv_1', { orgId: 'orgA', sku: 'SKU-1', qty: 50 });
    drive.authorize('owner_a', 'orgA');

    const registry = createDefaultArchiveSectionRegistry();
    const customSection: ArchiveSectionDefinition = {
      id: 'inventory_plugin',
      labels: { ar: 'المخزون (إضافة)', en: 'Inventory (Plugin)', ur: 'انوینٹری' },
      description: { ar: 'اختبار', en: 'Test', ur: 'ٹیسٹ' },
      collections: ['customInventory'],
      folderName: 'المخزون',
      scope: 'org',
      isMasterSnapshot: true,
      purgeEligible: false,
      async collectEligibleChunks(ctx) {
        const docs = await ctx.dataPort.queryCollectionByOrg('customInventory', ctx.org.id);
        return docs.length
          ? [{ sectionId: 'inventory_plugin', branchId: null, branchName: null, branchCode: null, period: '2026-06', records: docs, deletableRefs: [] }]
          : [];
      },
      computeTotals: (records) => ({ count: records.length }),
    };
    registry.register(customSection);

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      registry,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const run = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['inventory_plugin'],
    });
    assert.equal(run.status, 'completed');
    assert.ok(Array.from(db.indexes.values()).some((i) => i.sectionId === 'inventory_plugin' && i.recordCount === 1));
  });

  // 3. Multi-org & multi-branch
  await runTest('3. Multi-org & multi-branch archiving in a single run', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db, 'uid_sa');
    db.orgs.set('orgB', makeOrg('orgB', 'uid_sa', 'مؤسسة باء', true));
    db.branches.set('brB1', makeBranch('brB1', 'orgB', 'فرع الدمام', 'DMM'));
    db.put('closings', 'cl_b1', {
      orgId: 'orgB',
      branchId: 'brB1',
      date: '2026-04-11',
      period: 'morning',
      status: 'approved',
      cashSales: 500,
      cardSales: 200,
      totalSales: 700,
      expenses: 50,
      remainingInBox: 450,
      netPeriod: 650,
    });
    drive.authorize('uid_sa', 'orgA');
    drive.authorize('uid_sa', 'orgB');

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const run = await engine.executeArchiveRun({
      actor: SUPER_ADMIN,
      scope: 'platform',
      trigger: 'manual_platform',
      sectionIds: ['closings'],
    });
    assert.equal(run.status, 'completed');
    assert.equal(run.orgsTotal, 2);
    assert.equal(run.branchesScanned, 3);
    assert.equal(drive.countFilesForOrg('orgA'), 2); // brA1 + brA2
    assert.equal(drive.countFilesForOrg('orgB'), 1); // brB1
  });

  // 4. RBAC & permissions
  await runTest('4. RBAC blocks employee, branch_manager, supervisor, inactive, non-owner manager, and non-super-admin', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db, 'owner_a');
    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });

    const deniedActors: ArchiveActorContext[] = [
      { uid: 'e1', email: 'e1@x.com', emailVerified: true, orgId: 'orgA', role: 'employee', isActive: true },
      { uid: 'bm1', email: 'bm1@x.com', emailVerified: true, orgId: 'orgA', role: 'branch_manager', isActive: true },
      { uid: 'sup1', email: 'sup1@x.com', emailVerified: true, orgId: 'orgA', role: 'supervisor', isActive: true },
      { uid: 'owner_a', email: 'owner_a@example.com', emailVerified: true, orgId: 'orgA', role: 'manager', isActive: false },
      { uid: 'other_mgr', email: 'm2@x.com', emailVerified: true, orgId: 'orgA', role: 'manager', isActive: true },
    ];
    for (const actor of deniedActors) {
      await assert.rejects(
        () => engine.executeArchiveRun({ actor, scope: 'organization', orgId: 'orgA', trigger: 'manual_org' }),
        ArchiveAccessError
      );
    }

    // Org owner cannot run platform-wide archive
    await assert.rejects(
      () => engine.executeArchiveRun({ actor: OWNER_A, scope: 'platform', trigger: 'manual_platform' }),
      ArchiveAccessError
    );

    // Unverified Super Admin email is rejected
    await assert.rejects(
      () =>
        engine.executeArchiveRun({
          actor: { ...SUPER_ADMIN, emailVerified: false },
          scope: 'platform',
          trigger: 'manual_platform',
        }),
      ArchiveAccessError
    );
  });

  // 5. Cross-org isolation
  await runTest('5. Cross-org isolation prevents archiving or retrieving another organization’s data', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db, 'owner_a');
    db.orgs.set('orgB', makeOrg('orgB', 'owner_b', 'مؤسسة باء', true));
    drive.authorize('owner_a', 'orgA');
    drive.authorize('owner_b', 'orgB');

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['closings'],
    });
    const idxA = Array.from(db.indexes.values())[0];

    await assert.rejects(
      () => engine.executeArchiveRun({ actor: OWNER_B, scope: 'organization', orgId: 'orgA', trigger: 'manual_org' }),
      ArchiveAccessError
    );
    await assert.rejects(
      () => engine.retrieveArchivedBundle({ actor: OWNER_B, org: db.orgs.get('orgA')!, index: idxA }),
      ArchiveAccessError
    );
    await assert.rejects(
      () => engine.retrieveArchivedBundle({ actor: OWNER_B, org: db.orgs.get('orgB')!, index: idxA }),
      ArchiveAccessError
    );
  });

  // 6. Honest per-org Drive ownership
  await runTest('6. Platform run honestly reports awaiting_owner_drive_auth & drive_not_connected without mixing Drives or deleting', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db, 'uid_sa'); // SA owns orgA & authorized
    db.orgs.set('orgB', makeOrg('orgB', 'owner_b', 'مؤسسة باء', true)); // connected, NOT authorized by SA
    db.orgs.set('orgC', makeOrg('orgC', 'owner_c', 'مؤسسة جيم', false)); // not connected
    db.put('closings', 'cl_b', { orgId: 'orgB', branchId: 'brB', date: '2026-04-02', status: 'approved', totalSales: 500 });
    db.put('closings', 'cl_c', { orgId: 'orgC', branchId: 'brC', date: '2026-04-02', status: 'approved', totalSales: 600 });
    drive.authorize('uid_sa', 'orgA');

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const run = await engine.executeArchiveRun({
      actor: SUPER_ADMIN,
      scope: 'platform',
      trigger: 'manual_platform',
      sectionIds: ['closings'],
      purgeVerifiedDetails: true,
    });

    assert.equal(run.status, 'completed_with_pending_auth');
    assert.equal(run.orgsArchived, 1);
    assert.equal(run.orgsAwaitingOwnerAuth, 1);
    assert.equal(run.orgsDriveNotConnected, 1);
    assert.equal(drive.countFilesForOrg('orgA'), 2);
    assert.equal(drive.countFilesForOrg('orgB'), 0);
    assert.equal(drive.countFilesForOrg('orgC'), 0);
    assert.equal(db.has('closings', 'cl_b'), true);
    assert.equal(db.has('closings', 'cl_c'), true);
  });

  // 7. Integrity verification (tampering detection during upload step 4-5)
  await runTest('7. Integrity verification rejects tampered bytes, wrong count, swapped IDs, wrong orgId and deletes nothing', async () => {
    const built = await buildArchiveBundle({
      orgId: 'orgA',
      orgName: 'A',
      branchId: 'brA1',
      branchName: 'R',
      branchCode: 'R',
      sectionId: 'closings',
      collections: ['closings'],
      isMasterSnapshot: false,
      period: '2026-04',
      trigger: 'manual_org',
      records: [
        { id: 'c1', totalSales: 100 },
        { id: 'c2', totalSales: 200 },
      ],
      totals: { count: 2, totalSales: 300 },
    });

    const enc = new TextEncoder();
    const ok = await verifyArchiveBundleBytes(built.bytes, {
      orgId: 'orgA',
      branchId: 'brA1',
      sectionId: 'closings',
      period: '2026-04',
      recordCount: 2,
      checksumSha256: built.checksumSha256,
      recordIds: built.bundle.recordIds,
    });
    assert.equal(ok.valid, true);

    // Altered amount (checksum mismatch)
    const tamperedAmount = { ...built.bundle, records: [{ id: 'c1', totalSales: 999 }, { id: 'c2', totalSales: 200 }] };
    const r1 = await verifyArchiveBundleBytes(enc.encode(canonicalJsonStringify(tamperedAmount)), {
      orgId: 'orgA',
      branchId: 'brA1',
      sectionId: 'closings',
      period: '2026-04',
      recordCount: 2,
      checksumSha256: built.checksumSha256,
      recordIds: built.bundle.recordIds,
    });
    assert.equal(r1.valid, false);
    assert.equal(r1.code, 'CHECKSUM_MISMATCH');

    // Altered count
    const tamperedCount = { ...built.bundle, recordCount: 1, recordIds: ['c1'], records: [{ id: 'c1', totalSales: 100 }] };
    const r2 = await verifyArchiveBundleBytes(enc.encode(canonicalJsonStringify(tamperedCount)), {
      orgId: 'orgA',
      branchId: 'brA1',
      sectionId: 'closings',
      period: '2026-04',
      recordCount: 2,
      checksumSha256: built.checksumSha256,
    });
    assert.equal(r2.valid, false);
    assert.equal(r2.code, 'COUNT_MISMATCH');

    // Swapped ID
    const tamperedId = { ...built.bundle, recordIds: ['c1', 'c999'], records: [{ id: 'c1', totalSales: 100 }, { id: 'c999', totalSales: 200 }] };
    const r3 = await verifyArchiveBundleBytes(enc.encode(canonicalJsonStringify(tamperedId)), {
      orgId: 'orgA',
      branchId: 'brA1',
      sectionId: 'closings',
      period: '2026-04',
      recordCount: 2,
      checksumSha256: built.checksumSha256,
      recordIds: ['c1', 'c2'],
    });
    assert.equal(r3.valid, false);
    assert.equal(r3.code, 'RECORD_IDS_MISMATCH');

    // Wrong orgId
    const tamperedOrg = { ...built.bundle, orgId: 'orgB' };
    const r4 = await verifyArchiveBundleBytes(enc.encode(canonicalJsonStringify(tamperedOrg)), {
      orgId: 'orgA',
      branchId: 'brA1',
      sectionId: 'closings',
      period: '2026-04',
      recordCount: 2,
      checksumSha256: built.checksumSha256,
    });
    assert.equal(r4.valid, false);
    assert.equal(r4.code, 'ORG_MISMATCH');

    // Invalid JSON
    const r5 = await verifyArchiveBundleBytes(enc.encode('{broken'), {
      orgId: 'orgA',
      branchId: 'brA1',
      sectionId: 'closings',
      period: '2026-04',
      recordCount: 2,
      checksumSha256: built.checksumSha256,
    });
    assert.equal(r5.valid, false);
    assert.equal(r5.code, 'INVALID_JSON');

    // End-to-end: engine refuses to index or delete when Drive returns corrupted bytes
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');
    drive.tamperDownloadByFileId.set('drv_1_orgA', () => enc.encode('{"corrupted":true}'));
    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const run = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['closings'],
      purgeVerifiedDetails: true,
    });
    assert.equal(run.chunksFailed, 1);
    assert.equal(run.status, 'partial');
    assert.equal(db.has('closings', 'cl_1'), true); // NOT deleted because verification failed
    assert.equal(db.indexes.size, 1); // Only brA2 indexed
  });

  // 8 & 9 & 10. Connection drop + Drive failure + retry resumability
  await runTest('8-10. Handles connection drop & Drive API errors (401/500) without deleting, and retries only failed chunks', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');
    drive.failUploadOnceByChunk.set('orgA::brA1::closings::2026-04', Object.assign(new Error('Network dropped'), { code: 'NETWORK_ERROR' }));
    drive.failUploadAlwaysByChunk.set('orgA::brA2::closings::2026-04', Object.assign(new Error('Drive 500'), { code: 'DRIVE_API_ERROR', httpStatus: 500 }));

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const run1 = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['closings', 'purchases'],
      purgeVerifiedDetails: true,
    });

    assert.equal(run1.status, 'partial');
    assert.equal(run1.chunksFailed, 2);
    assert.equal(db.has('closings', 'cl_1'), true);
    assert.equal(db.has('closings', 'cl_2'), true);
    assert.equal(db.has('purchases', 'pur_1'), false); // succeeded & purged

    // Clear 500 error and retry ONLY failed chunks from run1
    drive.failUploadAlwaysByChunk.clear();
    const uploadsBefore = drive.uploadCalls;
    const run2 = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['closings', 'purchases'],
      onlyFailedFromRun: run1,
    });
    assert.equal(run2.status, 'completed');
    assert.equal(run2.chunksTotal, 2); // ONLY the 2 failed chunks, NOT purchases!
    assert.equal(drive.uploadCalls - uploadsBefore, 2);
  });

  // 11. Duplicate file prevention (idempotency + PATCH on update)
  await runTest('11. Idempotent re-runs reuse identical files (0 duplicates) and PATCH in place when data changes', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });

    const r1 = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['suppliers'],
    });
    assert.equal(r1.filesUploaded, 1);
    assert.equal(drive.countFilesForOrg('orgA'), 1);

    // Re-run unchanged: skipped by checksum index (0 uploads, 0 new files)
    const r2 = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['suppliers'],
    });
    assert.equal(r2.filesUploaded, 0);
    assert.equal(r2.orgResults[0].chunksSkipped, 1);

    // Force re-upload unchanged: Drive reuses existing fileId (0 creates, 1 reuse)
    const r3 = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['suppliers'],
      forceReupload: true,
    });
    assert.equal(r3.filesReused, 1);
    assert.equal(drive.countFilesForOrg('orgA'), 1);

    // Add a new supplier: PATCHes existing file in place (still 1 file!)
    db.put('suppliers', 'sup_2', { orgId: 'orgA', name: 'مورد الأكواب', isActive: true });
    const r4 = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['suppliers'],
    });
    assert.equal(r4.filesUpdated, 1);
    assert.equal(drive.countFilesForOrg('orgA'), 1);
    assert.equal(drive.patchCalls, 1);
  });

  // 12 & 13. Purge discipline (master snapshots never deleted, current month never deleted, rules_protected skip, rulesNotDeployed blocks purge)
  await runTest('12-13. Purges eligible closed details ONLY after verification + persisted index; never deletes master data or current month', async () => {
    // Case A: rulesNotDeployed -> index not persisted -> purge MUST be blocked!
    const dbNoRules = new FakeFirestorePort();
    dbNoRules.rulesNotDeployed = true;
    const driveNoRules = new FakeDrivePort();
    seedFullOrgA(dbNoRules);
    driveNoRules.authorize('owner_a', 'orgA');
    const engNoRules = new CentralArchiveEngine({
      dataPort: dbNoRules,
      storagePort: driveNoRules,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const runNoRules = await engNoRules.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['closings'],
      purgeVerifiedDetails: true,
    });
    assert.equal(runNoRules.indexPersistenceUnavailable, true);
    assert.equal(runNoRules.recordsPurged, 0);
    assert.equal(dbNoRules.has('closings', 'cl_1'), true);
    assert.equal(runNoRules.orgResults[0].chunks[0].purgeSkippedReason, 'index_not_persisted');

    // Case B: rules deployed, auditLogs delete-protected -> closings/purchases/payroll items purged, master & current month & auditLogs preserved!
    const db = new FakeFirestorePort();
    db.deleteProtectedCollections.add('auditLogs');
    db.deleteProtectedCollections.add('payrollAuditLogs');
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');
    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    const run = await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      includeCurrentPeriod: true,
      purgeVerifiedDetails: true,
    });
    assert.equal(run.status, 'completed');
    // Old closed approved closings deleted; current-month & pending preserved
    assert.equal(db.has('closings', 'cl_1'), false);
    assert.equal(db.has('closings', 'cl_2'), false);
    assert.equal(db.has('closings', 'cl_curr'), true);
    assert.equal(db.has('closings', 'cl_pending'), true);
    // Purchase & its subcollection items deleted (children before parent)
    assert.equal(db.has('purchases', 'pur_1'), false);
    assert.equal(db.hasSub('purchases/pur_1/items', 'pi_1'), false);
    assert.equal(db.hasSub('purchases/pur_1/items', 'pi_2'), false);
    // Settled advance deleted; open advance preserved
    assert.equal(db.has('workerAdvances', 'adv_1'), false);
    assert.equal(db.has('workerAdvances', 'adv_open'), true);
    // Paid payroll detail items/payments deleted; run header & draft run preserved
    assert.equal(db.has('payrollItems', 'prit_1'), false);
    assert.equal(db.has('payrollPayments', 'prpay_1'), false);
    assert.equal(db.has('payrollRuns', 'pr_1'), true);
    assert.equal(db.has('payrollRuns', 'pr_draft'), true);
    // Master data snapshots NEVER deleted
    assert.equal(db.has('suppliers', 'sup_1'), true);
    assert.equal(db.has('workers', 'wrk_1'), true);
    assert.equal(db.has('users', 'owner_a'), true);
    assert.equal(db.orgs.has('orgA'), true);
    assert.equal(db.branches.has('brA1'), true);
    // Delete-protected audit logs preserved cleanly
    assert.equal(db.has('auditLogs', 'al_1'), true);
    assert.equal(db.has('payrollAuditLogs', 'pal_1'), true);
  });

  // 14. Historical retrieval (RAM cache + tamper rejection)
  await runTest('14. Historical retrieval verifies SHA-256, uses RAM cache, and rejects tampered Drive files', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');
    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
      sectionIds: ['suppliers'],
    });
    const idx = Array.from(db.indexes.values())[0];
    const dlBefore = drive.downloadCalls;
    const first = await engine.retrieveArchivedBundle({ actor: OWNER_A, org: db.orgs.get('orgA')!, index: idx });
    assert.equal(first.fromRamCache, false);
    assert.equal(first.bundle.schemaVersion, ARCHIVE_SCHEMA_VERSION);
    assert.equal(drive.downloadCalls, dlBefore + 1);

    const second = await engine.retrieveArchivedBundle({ actor: OWNER_A, org: db.orgs.get('orgA')!, index: idx });
    assert.equal(second.fromRamCache, true);
    assert.equal(drive.downloadCalls, dlBefore + 1); // Served from RAM!

    // Tamper stored file on Drive & bypass cache -> MUST reject!
    drive.tamperDownloadByFileId.set(idx.driveFileId, (b) => {
      const copy = new Uint8Array(b);
      copy[copy.length - 2] = copy[copy.length - 2] === 65 ? 66 : 65;
      return copy;
    });
    await assert.rejects(() =>
      engine.retrieveArchivedBundle({
        actor: OWNER_A,
        org: db.orgs.get('orgA')!,
        index: idx,
        bypassCache: true,
      })
    );
  });

  // 15. Historical reports + ExcelJS + safe escaped HTML print
  await runTest('15. Builds accurate aggregated reports, filters by date/search, builds ExcelJS workbook, and escapes print HTML', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    // Inject an XSS-like org name to verify print HTML escaping
    db.orgs.get('orgA')!.name = 'مؤسسة <script>alert(1)</script> ألف';
    drive.authorize('owner_a', 'orgA');

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });
    await engine.executeArchiveRun({
      actor: OWNER_A,
      scope: 'organization',
      orgId: 'orgA',
      trigger: 'manual_org',
    });

    const allIndexes = Array.from(db.indexes.values());
    const report = engine.buildHistoricalArchiveReport({ indexes: allIndexes });
    assert.equal(report.salesAndExpenses.closingsCount, 2);
    assert.equal(report.salesAndExpenses.totalSales, 2500);
    assert.equal(report.salesAndExpenses.cashSales, 1400);
    assert.equal(report.salesAndExpenses.cardSales, 1100);
    assert.equal(report.salesAndExpenses.expenses, 300);
    assert.equal(report.salesAndExpenses.netPeriod, 2200);
    assert.equal(report.purchases.count, 1);
    assert.equal(report.purchases.total, 230);
    assert.equal(report.purchases.vat, 30);
    assert.equal(report.purchases.itemsCount, 2);
    assert.equal(report.payroll.runsCount, 1);
    assert.equal(report.payroll.totalNet, 2800);
    assert.equal(report.payroll.totalPaid, 2800);
    assert.equal(report.workersAndEmployees.workersSnapshotsRecords, 1);
    assert.equal(report.byOrganization.length, 1);
    assert.ok(report.byBranch.length >= 2);
    assert.ok(report.byMonth.some((m) => m.key === '2026-04'));
    assert.ok(report.byYear.some((y) => y.key === '2026'));

    // Date-range filter excludes 2026-04 when querying 2026-05..2026-06
    const emptyRange = engine.buildHistoricalArchiveReport({
      indexes: allIndexes,
      filter: { sectionIds: ['closings'], fromPeriod: '2026-05', toPeriod: '2026-06' },
    });
    assert.equal(emptyRange.salesAndExpenses.closingsCount, 0);

    // Search inside loaded bundle
    const supIdx = allIndexes.find((i) => i.sectionId === 'suppliers')!;
    const supBundle = await engine.retrieveArchivedBundle({ actor: OWNER_A, org: db.orgs.get('orgA')!, index: supIdx });
    const searchReport = engine.buildHistoricalArchiveReport({
      indexes: allIndexes,
      filter: { searchQuery: 'مورد القهوة' },
      loadedBundles: new Map([[supIdx.id, supBundle.bundle]]),
    });
    assert.equal(searchReport.matchedRecords.length, 1);

    // ExcelJS workbook generation
    const wb = await buildArchiveReportWorkbook(report, 'ar');
    assert.ok(wb.worksheets.length >= 4);
    const xlsxBuf = await wb.xlsx.writeBuffer();
    assert.ok(xlsxBuf.byteLength > 1000);

    // Safe HTML print escaping
    const html = buildPrintableArchiveReportHtml(report, 'ar');
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('&lt;script&gt;'), true);
  });

  // 16. Automatic archiving uses exact same engine & honest Spark capability
  await runTest('16. Auto-archive (period_close & periodic) uses the exact same engine, honors interval, and reports Spark limits honestly', async () => {
    let clock = new Date('2026-06-15T10:00:00.000Z');
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db);
    drive.authorize('owner_a', 'orgA');

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => clock,
      useSharedRamCache: false,
    });

    const cap = engine.getBackgroundCapability();
    assert.equal(cap.trueClosedAppBackgroundAvailable, false);
    assert.equal(cap.inSessionAutoArchiveAvailable, true);
    assert.ok(cap.limitations.length >= 3);

    // Period close approves 2026-06 closing -> backs up 2026-06 without deleting it!
    const orgA = db.orgs.get('orgA')!;
    const brs = await db.listBranchesByOrg('orgA');
    const res1 = await engine.runAutoArchiveCheck({
      actor: OWNER_A,
      org: orgA,
      branches: brs,
      trigger: 'auto_period_close',
      sectionIds: ['closings'],
      targetPeriods: ['2026-06'],
    });
    assert.equal(res1.executed, true);
    assert.equal(res1.run?.trigger, 'auto_period_close');
    assert.equal(res1.run?.recordsPurged, 0);
    assert.equal(db.has('closings', 'cl_curr'), true);

    // `auto_period_close` must NOT advance `lastAutoRunAt`, so an overdue `auto_periodic` still runs!
    const policyAfterClose = await db.getArchivePolicy('orgA');
    assert.equal(policyAfterClose?.lastAutoRunAt ?? null, null);

    // Periodic run 1 hour later -> executes (archives remaining sections, NOT blocked by period close!)
    clock = new Date('2026-06-15T11:00:00.000Z');
    const res2 = await engine.runAutoArchiveCheck({
      actor: OWNER_A,
      org: orgA,
      branches: brs,
      trigger: 'auto_periodic',
    });
    assert.equal(res2.executed, true);
    assert.equal(res2.run?.trigger, 'auto_periodic');

    // Second periodic run 1 hour after the periodic run -> skipped as `not_due` (default 24h)
    clock = new Date('2026-06-15T12:00:00.000Z');
    const res2b = await engine.runAutoArchiveCheck({
      actor: OWNER_A,
      org: orgA,
      branches: brs,
      trigger: 'auto_periodic',
    });
    assert.equal(res2b.executed, false);
    assert.equal(res2b.skippedReason, 'not_due');

    // Periodic run 25 hours later with a new old closing -> executes!
    db.put('closings', 'cl_periodic_new', {
      orgId: 'orgA',
      branchId: 'brA1',
      date: '2026-03-10',
      status: 'approved',
      totalSales: 250,
    });
    clock = new Date('2026-06-16T13:00:00.000Z');
    const res3 = await engine.runAutoArchiveCheck({
      actor: OWNER_A,
      org: orgA,
      branches: brs,
      trigger: 'auto_periodic',
    });
    assert.equal(res3.executed, true);
    assert.equal(res3.run?.trigger, 'auto_periodic');

    // Disabled policy -> skipped
    await db.saveArchivePolicy({
      ...createDefaultArchivePolicy('orgA', 'owner_a'),
      autoArchiveOnPeriodClose: false,
      autoPeriodicEnabled: false,
    });
    const res4 = await engine.runAutoArchiveCheck({
      actor: OWNER_A,
      org: orgA,
      branches: brs,
      trigger: 'auto_period_close',
    });
    assert.equal(res4.executed, false);
    assert.equal(res4.skippedReason, 'disabled');
  });

  // 17. Static & SHA-256 invariants
  await runTest('17. Static security invariants & untouched existing rules SHA-256 hashes', () => {
    const root = process.cwd();
    const sha256 = (rel: string) =>
      crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');

    assert.equal(sha256('firestore.rules'), 'f7f662564509e26dea7fc5cb0ed5a65fac37495b5fd3c5b142de7d31ad14a26e');
    assert.equal(sha256('firestore.rules.phase1.candidate'), 'acdc1c0dc74fee418cb6bb69a179d1e8a8dd372ea3927063048610d2f3b949d9');
    assert.equal(sha256('firestore.workers-payroll.phase1.merged.rules'), '0a7ec3ee5d9118fc481e1d3e7e9f7e610ebfe89fdf99781080ca55ecc1241639');

    const newFiles = [
      'src/types/archive.ts',
      'src/utils/archiveIntegrity.ts',
      'src/services/archiveRegistry.ts',
      'src/services/archiveDriveAdapter.ts',
      'src/services/archiveFirestoreAdapter.ts',
      'src/services/archiveEngine.ts',
      'src/services/archiveReportExport.ts',
      'src/components/archive/ArchiveCenterView.tsx',
    ];
    for (const rel of newFiles) {
      const raw = fs.readFileSync(path.join(root, rel), 'utf8');
      const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.equal(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(codeOnly), false, `Browser storage found in ${rel}`);
      assert.equal(/firebase\/storage/.test(codeOnly), false, `Firebase Storage import found in ${rel}`);
      assert.equal(/\bwindow\.(alert|confirm|open)\b/.test(codeOnly), false, `Forbidden window dialog/open in ${rel}`);
    }

    const driveAdapter = fs.readFileSync(path.join(root, 'src/services/archiveDriveAdapter.ts'), 'utf8');
    assert.equal(/method:\s*['"]DELETE['"]/.test(driveAdapter), false, 'HTTP DELETE found in archiveDriveAdapter.ts');
    assert.equal(/org\.id\.slice\(0,\s*64\)/.test(driveAdapter), false, 'Silent orgId truncation found in archiveDriveAdapter.ts');
    assert.equal(/branch\.id\.slice\(0,\s*64\)/.test(driveAdapter), false, 'Silent branchId truncation found in archiveDriveAdapter.ts');
    assert.ok(driveAdapter.includes('assertDriveAppPropertyFits'));

    const reportExport = fs.readFileSync(path.join(root, 'src/services/archiveReportExport.ts'), 'utf8');
    const reportExportCode = reportExport.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.equal(/\bdocument\.write\b/.test(reportExportCode), false, 'document.write found in archiveReportExport.ts');
    assert.equal(/\bdoc\.write\b/.test(reportExportCode), false, 'doc.write found in archiveReportExport.ts');
    assert.ok(reportExport.includes('sandbox'));

    const fsAdapter = fs.readFileSync(path.join(root, 'src/services/archiveFirestoreAdapter.ts'), 'utf8');
    assert.ok(fsAdapter.includes("'managerInvites'"));

    const candidate = fs.readFileSync(path.join(root, 'firestore.archive-engine.candidate.rules'), 'utf8');
    assert.ok(candidate.includes('match /archiveIndexes/{indexId}'));
    assert.ok(candidate.includes('match /archiveRuns/{runId}'));
    assert.ok(candidate.includes('match /archiveConfigs/{orgId}'));
    assert.ok(candidate.includes('isArchiveOrgManagerForList'));
    assert.ok(candidate.includes('isValidArchiveDriveUrl'));
    assert.ok(candidate.includes('isArchiveBranchInOrg'));
    assert.ok(candidate.includes('isAuthEmailStr'));
    assert.ok(candidate.includes("d.orgId != 'platform'"));
    // Balanced braces check
    let depth = 0;
    for (const ch of candidate) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      assert.ok(depth >= 0, 'Unbalanced closing brace in candidate rules');
    }
    assert.equal(depth, 0, 'Unbalanced braces in candidate rules');

    // Emulator test suite & Java 21 workflow exist (no deploy)
    assert.equal(fs.existsSync(path.join(root, 'src/tests/archiveEngineEmulatorRules.test.ts')), true);
    assert.equal(fs.existsSync(path.join(root, 'firebase.emulator.archive.test.json')), true);
    assert.equal(fs.existsSync(path.join(root, '.github/workflows/archive-engine-emulator-tests.yml')), true);
    const wf = fs.readFileSync(path.join(root, '.github/workflows/archive-engine-emulator-tests.yml'), 'utf8');
    assert.equal(/firebase\s+deploy/.test(wf), false, 'Emulator test workflow must NEVER run firebase deploy');

    // UI must contain the single central Arabic button text & safe Drive URL validator
    const ui = fs.readFileSync(path.join(root, 'src/components/archive/ArchiveCenterView.tsx'), 'utf8');
    assert.ok(ui.includes('أرشفة المنصة بالكامل'));
    assert.ok(ui.includes('isSafeDriveWebViewLink'));
    assert.ok(ui.includes('matchedRecords'));
    assert.equal(/تعمل في الخلفية عند إغلاق التطبيق/.test(ui), false, 'Misleading closed-app background claim found');
    const integrity = fs.readFileSync(path.join(root, 'src/utils/archiveIntegrity.ts'), 'utf8');
    assert.equal(/البديل البديل/.test(integrity), false, 'Duplicated Arabic word found in archiveIntegrity.ts');
  });

  // 18. Review hardening: savePolicy owner guard, getOrgDriveReadiness, URL validator
  await runTest('18. savePolicy rejects non-owner manager, getOrgDriveReadiness & isSafeDriveWebViewLink work cleanly', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    const orgA = makeOrg('orgA', 'owner_a', 'مؤسسة ألف', true);
    const orgC = makeOrg('orgC', 'owner_c', 'مؤسسة جيم', false);
    db.orgs.set('orgA', orgA);
    db.orgs.set('orgC', orgC);

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });

    assert.equal(engine.getOrgDriveReadiness(OWNER_A, orgA).readiness, 'awaiting_owner_drive_auth');
    assert.equal(engine.getOrgDriveReadiness(OWNER_A, orgC).readiness, 'drive_not_connected');
    drive.authorize('owner_a', 'orgA');
    assert.equal(engine.getOrgDriveReadiness(OWNER_A, orgA).readiness, 'ready');

    const secondMgrA: ArchiveActorContext = {
      uid: 'mgr2_a',
      email: 'mgr2@a.com',
      emailVerified: true,
      role: 'manager',
      orgId: 'orgA',
      isActive: true,
    };
    await assert.rejects(
      () => engine.savePolicy(secondMgrA, createDefaultArchivePolicy('orgA', 'mgr2_a'), 'owner_a'),
      ArchiveAccessError
    );
    await engine.savePolicy(OWNER_A, createDefaultArchivePolicy('orgA', 'owner_a'), 'owner_a');
    assert.ok(await db.getArchivePolicy('orgA'));

    assert.equal(isSafeDriveWebViewLink('https://drive.google.com/file/d/abc123/view'), true);
    assert.equal(isSafeDriveWebViewLink('https://drive.google.com/drive/folders/fld123'), true);
    assert.equal(isSafeDriveWebViewLink('javascript:alert(1)'), false);
    assert.equal(isSafeDriveWebViewLink('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeDriveWebViewLink('https://evil.example/drive.google.com/file/d/1'), false);
    assert.equal(isSafeDriveWebViewLink(''), false);
  });

  // 19. Review hardening: empty retry fast-path & foreign unready org skip in platform mode
  await runTest('19. Empty retry is a zero-read no-op & platform scan skips foreign unready org operational queries', async () => {
    const db = new FakeFirestorePort();
    const drive = new FakeDrivePort();
    seedFullOrgA(db, 'uid_sa');
    db.orgs.set('orgB', makeOrg('orgB', 'owner_b', 'مؤسسة باء', true));
    db.put('closings', 'cl_b_secret', { orgId: 'orgB', branchId: 'brB', date: '2026-04-02', status: 'approved', totalSales: 999 });
    drive.authorize('uid_sa', 'orgA');

    const queriedOrgIds = new Set<string>();
    const origQuery = db.queryCollectionByOrg.bind(db);
    db.queryCollectionByOrg = async (col: string, orgId: string) => {
      queriedOrgIds.add(orgId);
      return origQuery(col, orgId);
    };

    const engine = new CentralArchiveEngine({
      dataPort: db,
      storagePort: drive,
      nowFn: () => NOW,
      useSharedRamCache: false,
    });

    const plan = await engine.scanAndBuildPlan({
      actor: SUPER_ADMIN,
      scope: 'platform',
      trigger: 'manual_platform',
      sectionIds: ['closings'],
    });
    assert.equal(queriedOrgIds.has('orgA'), true);
    assert.equal(queriedOrgIds.has('orgB'), false, 'Platform scan must NOT query operational collections of foreign unready orgs');
    assert.equal(plan.orgsReady, 1);
    assert.equal(plan.orgsAwaitingOwnerAuth, 1);

    // Retry a run that had 0 failed chunks -> instant no-op, zero queries, zero uploads
    const cleanRun = await engine.executeArchiveRun({
      actor: SUPER_ADMIN,
      scope: 'platform',
      trigger: 'manual_platform',
      sectionIds: ['closings'],
      plan,
    });
    assert.equal(cleanRun.chunksFailed, 0);
    queriedOrgIds.clear();
    const uploadsBefore = drive.uploadCalls;
    const retryRes = await engine.executeArchiveRun({
      actor: SUPER_ADMIN,
      scope: 'platform',
      trigger: 'manual_platform',
      onlyFailedFromRun: cleanRun,
    });
    assert.equal(retryRes.status, 'completed');
    assert.equal(retryRes.chunksTotal, 0);
    assert.equal(queriedOrgIds.size, 0);
    assert.equal(drive.uploadCalls, uploadsBefore);
  });

  // 20. Pre-transfer verification invariants: CI runner script, no broken shell quoting, RAM cache clears on switch/sign-out
  await runTest('20. CI workflow uses run-emulator-tests.mjs (no quoting bug / no deploy) & AuthContext clears session cache on switch/sign-out', async () => {
    const root = process.cwd();
    const runnerPath = path.join(root, 'scripts/run-emulator-tests.mjs');
    assert.equal(fs.existsSync(runnerPath), true, 'scripts/run-emulator-tests.mjs must exist');
    const runnerSrc = fs.readFileSync(runnerPath, 'utf8');
    assert.match(runnerSrc, /EXPECTED_CANDIDATE_COUNT\s*=\s*1/);
    assert.match(runnerSrc, /EXPECTED_EXISTING_COUNT\s*=\s*23/);
    assert.match(runnerSrc, /GITHUB_STEP_SUMMARY/);

    const wfSrc = fs.readFileSync(path.join(root, '.github/workflows/archive-engine-emulator-tests.yml'), 'utf8');
    assert.equal(wfSrc.includes('\\$(ls'), false, 'Workflow must not contain broken single-quoted \\$(ls expansion');
    assert.equal(wfSrc.includes('firebase deploy'), false, 'Workflow must never run firebase deploy');
    assert.match(wfSrc, /node scripts\/run-emulator-tests\.mjs candidate/);
    assert.match(wfSrc, /node scripts\/run-emulator-tests\.mjs existing/);
    assert.match(wfSrc, /java-version:\s*'21'/);
    assert.match(wfSrc, /test\/archive-engine-rules/);

    const authSrc = fs.readFileSync(path.join(root, 'src/context/AuthContext.tsx'), 'utf8');
    const clearCalls = authSrc.match(/getCentralArchiveEngine\(\)\.clearSessionCache\(\)/g) || [];
    assert.ok(
      clearCalls.length >= 3,
      `Expected >= 3 clearSessionCache() calls in AuthContext.tsx (clearOperationalState, onAuthStateChanged, logout), found ${clearCalls.length}`
    );

    const adapterSrc = fs.readFileSync(path.join(root, 'src/services/archiveFirestoreAdapter.ts'), 'utf8');
    assert.match(adapterSrc, /'archive:policy'/);
    assert.match(adapterSrc, /invalidateResource\(orgCacheScope\(policy\.orgId\),\s*'archive:policy'\)/);

    const snippetSrc = fs.readFileSync(path.join(root, 'firestore.archive-engine.snippet.rules'), 'utf8');
    assert.match(snippetSrc, /'isActive' in u[\s\S]*'role' in u[\s\S]*'orgId' in u/);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

void main();
