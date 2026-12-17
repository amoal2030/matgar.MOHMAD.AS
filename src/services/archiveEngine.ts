/**
 * Central Archive Engine — الإقفال | AL EQFAL
 * -------------------------------------------------------------------
 * The SINGLE shared archiving engine invoked by:
 *   1. Manual platform-wide button: «أرشفة المنصة بالكامل» (`manual_platform`)
 *   2. Manual organization-owner trigger (`manual_org`)
 *   3. Automatic post-approval period-close archive (`auto_period_close`)
 *   4. Automatic in-session periodic archive (`auto_periodic`)
 *
 * 7-Step Atomic Integrity Pipeline (per `(org, branch|org, section, period)` chunk):
 *   1. Identify eligible records (via extensible `ArchiveSectionRegistry`).
 *   2. Build canonical deterministic JSON bundle + SHA-256 checksum + sorted `recordIds` + totals.
 *   3. Upload idempotently to THAT organization owner's Google Drive (reuse identical / PATCH slot).
 *   4. Re-read / download uploaded bytes strictly by `fileId`.
 *   5. Verify schema, `orgId`, `branchId`, `sectionId`, `period`, count, `recordIds`, and SHA-256.
 *   6. Persist compact verified index in `archiveIndexes/{indexId}`.
 *   7. Purge verified eligible historical detail docs ONLY IF:
 *        - `purgeVerifiedDetails === true` (explicit opt-in), AND
 *        - `section.purgeEligible && !section.isMasterSnapshot`, AND
 *        - `isPeriodClosed(period, now)` is true, AND
 *        - Step 4–5 verification passed, AND
 *        - Step 6 index was persisted (when `requirePersistedIndexForPurge !== false`), AND
 *        - Firestore rules permit deletion (otherwise recorded as `rules_protected`).
 */

import type { Branch, Organization } from '../types';
import {
  ARCHIVE_SCHEMA_VERSION,
  ArchiveAccessError,
  ArchiveActorContext,
  ArchiveAggregatedReport,
  ArchiveBackgroundCapability,
  ArchiveBundleV1,
  ArchiveChunkResult,
  ArchiveDataPort,
  ArchiveErrorEntry,
  ArchiveFailurePhase,
  ArchiveIndexRecord,
  ArchiveMatchedRecord,
  ArchiveOrgDriveReadiness,
  ArchiveOrgOutcomeStatus,
  ArchiveOrgResult,
  ArchivePlanOrgSummary,
  ArchivePlanSectionSummary,
  ArchivePreRunSummary,
  ArchiveProgressSnapshot,
  ArchiveReportBucketRow,
  ArchiveReportFilter,
  ArchiveRetrievedBundle,
  ArchiveRulesNotDeployedError,
  ArchiveRunRecord,
  ArchiveRunStatus,
  ArchiveSchedulePolicy,
  ArchiveSectionId,
  ArchiveStoragePort,
  ArchiveTriggerMode,
  DEFAULT_ARCHIVE_PERIODIC_INTERVAL_HOURS,
  DEFAULT_ARCHIVE_RETENTION_DAYS,
} from '../types/archive';
import {
  buildArchiveBundle,
  buildArchiveChunkKey,
  buildArchiveRunId,
  canonicalJsonStringify,
  computeRecordIdsSha256,
  getArchiveBackgroundCapability,
  isPeriodClosed,
  round2,
  safeNum,
  verifyArchiveBundleBytes,
} from '../utils/archiveIntegrity';
import {
  firestoreReadCache,
  INVOICE_DETAIL_CACHE_TTL_MS,
  orgCacheScope,
} from '../utils/firestoreReadCache';
import { isVerifiedSuperAdmin } from '../utils/superAdmin';
import { createGoogleDriveArchiveStoragePort } from './archiveDriveAdapter';
import { createFirestoreArchiveDataPort } from './archiveFirestoreAdapter';
import { ArchiveSectionRegistry, defaultArchiveSectionRegistry } from './archiveRegistry';

export interface CentralArchiveEngineDeps {
  dataPort: ArchiveDataPort;
  storagePort: ArchiveStoragePort;
  registry?: ArchiveSectionRegistry;
  nowFn?: () => Date;
  /** Optional RAM bundle cache override (defaults to `firestoreReadCache`). */
  useSharedRamCache?: boolean;
}

export interface ScanArchivePlanParams {
  actor: ArchiveActorContext;
  scope: 'platform' | 'organization';
  orgId?: string;
  trigger: ArchiveTriggerMode;
  retentionDays?: number;
  includeCurrentPeriod?: boolean;
  sectionIds?: ArchiveSectionId[];
  targetPeriods?: string[];
  /** Optional already-loaded orgs to avoid redundant Spark reads. */
  preloadedOrganizations?: Organization[];
  /** Optional already-loaded branches (for single org or all orgs). */
  preloadedBranches?: Branch[];
  onProgress?: (message: string) => void;
}

export interface ExecuteArchiveRunParams extends ScanArchivePlanParams {
  /** Pass the plan already reviewed in the Pre-Run Summary modal to avoid re-scanning Firestore. */
  plan?: ArchivePreRunSummary;
  /** Explicit opt-in to delete verified eligible historical detail docs after verification. Default: false. */
  purgeVerifiedDetails?: boolean;
  /** Default: true — refuses to delete Firestore details unless the `archiveIndexes` doc was persisted. */
  requirePersistedIndexForPurge?: boolean;
  /** Force upload/re-verify even if existing index checksum matches. Default: false. */
  forceReupload?: boolean;
  /** When retrying a prior partial/failed run, only re-attempt chunks that previously failed. */
  onlyFailedFromRun?: ArchiveRunRecord;
  /** Optional abort signal for cancelling cleanly between chunks. */
  abortSignal?: AbortSignal;
  onRunProgress?: (snapshot: ArchiveProgressSnapshot) => void;
}

export interface AutoArchiveCheckParams {
  actor: ArchiveActorContext;
  org: Organization;
  branches: Branch[];
  trigger: 'auto_period_close' | 'auto_periodic';
  /** Optional hint for `auto_period_close` (e.g. `['closings', 'closing_archives']`). */
  sectionIds?: ArchiveSectionId[];
  /** Optional hint for `auto_period_close` (e.g. `['2025-11']`). */
  targetPeriods?: string[];
  /** Optional explicit policy (when omitted, loads from `archiveConfigs/{orgId}`). */
  policy?: ArchiveSchedulePolicy | null;
}

export interface AutoArchiveCheckResult {
  executed: boolean;
  skippedReason?:
    | 'disabled'
    | 'not_due'
    | 'already_running'
    | 'quota_blocked'
    | 'awaiting_owner_drive_auth'
    | 'drive_not_connected'
    | 'unauthorized'
    | 'no_changes';
  run?: ArchiveRunRecord;
}

function getErrCode(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return fallback;
}

function getErrMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err || 'خطأ غير معروف');
}

function createEmptyBucket(key: string, label: string, subLabel?: string): ArchiveReportBucketRow {
  return {
    key,
    label,
    ...(subLabel ? { subLabel } : {}),
    archivesCount: 0,
    recordsCount: 0,
    totalBytes: 0,
    cashSales: 0,
    cardSales: 0,
    totalSales: 0,
    expenses: 0,
    netPeriod: 0,
    purchasesCount: 0,
    purchasesTotal: 0,
    purchasesVat: 0,
    payrollRunsCount: 0,
    payrollNet: 0,
    payrollPaid: 0,
    payrollRemaining: 0,
    workersCount: 0,
    employeesCount: 0,
    closingsCount: 0,
  };
}

function accumulateIndexIntoBucket(bucket: ArchiveReportBucketRow, idx: ArchiveIndexRecord): void {
  const t = idx.totals || {};
  bucket.archivesCount += 1;
  bucket.recordsCount += safeNum(idx.recordCount);
  bucket.totalBytes += safeNum(idx.fileSizeBytes);
  if (idx.sectionId === 'closings') {
    bucket.closingsCount += safeNum(t.count ?? idx.recordCount);
    bucket.cashSales = round2(bucket.cashSales + safeNum(t.cashSales));
    bucket.cardSales = round2(bucket.cardSales + safeNum(t.cardSales));
    bucket.totalSales = round2(bucket.totalSales + safeNum(t.totalSales));
    bucket.expenses = round2(bucket.expenses + safeNum(t.expenses));
    bucket.netPeriod = round2(bucket.netPeriod + safeNum(t.netPeriod));
  } else if (idx.sectionId === 'purchases') {
    bucket.purchasesCount += safeNum(t.count ?? idx.recordCount);
    bucket.purchasesTotal = round2(bucket.purchasesTotal + safeNum(t.total));
    bucket.purchasesVat = round2(bucket.purchasesVat + safeNum(t.vat));
  } else if (idx.sectionId === 'payroll') {
    bucket.payrollRunsCount += safeNum(t.runsCount ?? idx.recordCount);
    bucket.payrollNet = round2(bucket.payrollNet + safeNum(t.totalNet));
    bucket.payrollPaid = round2(bucket.payrollPaid + safeNum(t.totalPaid));
    bucket.payrollRemaining = round2(bucket.payrollRemaining + safeNum(t.totalRemaining));
  } else if (idx.sectionId === 'workers') {
    bucket.workersCount += safeNum(t.count ?? idx.recordCount);
  } else if (idx.sectionId === 'employees') {
    bucket.employeesCount += safeNum(t.usersCount ?? t.count ?? idx.recordCount);
  }
}

export function createDefaultArchivePolicy(orgId: string, updatedByUid = ''): ArchiveSchedulePolicy {
  return {
    orgId,
    autoArchiveOnPeriodClose: true,
    autoPeriodicEnabled: true,
    retentionDays: DEFAULT_ARCHIVE_RETENTION_DAYS,
    periodicIntervalHours: DEFAULT_ARCHIVE_PERIODIC_INTERVAL_HOURS,
    purgeVerifiedDetails: false,
    lastAutoRunAt: null,
    lastAutoRunStatus: null,
    updatedAt: new Date().toISOString(),
    updatedByUid,
  };
}

export class CentralArchiveEngine {
  private readonly dataPort: ArchiveDataPort;
  private readonly storagePort: ArchiveStoragePort;
  public readonly registry: ArchiveSectionRegistry;
  private readonly nowFn: () => Date;
  private readonly useSharedRamCache: boolean;
  private readonly localBundleCache = new Map<string, ArchiveBundleV1>();
  private readonly inFlightAutoOrgs = new Set<string>();
  /** RAM-only session fallback when Firestore rules for `archiveRuns`/`archiveIndexes` are not deployed yet. */
  private readonly sessionRuns: ArchiveRunRecord[] = [];
  private readonly sessionIndexes = new Map<string, ArchiveIndexRecord>();

  constructor(deps: CentralArchiveEngineDeps) {
    this.dataPort = deps.dataPort;
    this.storagePort = deps.storagePort;
    this.registry = deps.registry ?? defaultArchiveSectionRegistry;
    this.nowFn = deps.nowFn ?? (() => new Date());
    this.useSharedRamCache = deps.useSharedRamCache ?? true;
  }

  /** Honest declaration of in-session auto-archive vs closed-app background archiving under Firebase Spark + GIS OAuth. */
  getBackgroundCapability(): ArchiveBackgroundCapability {
    return getArchiveBackgroundCapability();
  }

  /** Checks per-organization Google Drive session readiness (RAM-only, ZERO Firestore reads). */
  getOrgDriveReadiness(
    actor: ArchiveActorContext,
    org: Organization
  ): { readiness: ArchiveOrgDriveReadiness; reason: string } {
    return this.storagePort.checkOrgDriveReadiness({ actor, org });
  }

  /** Clears the engine's local RAM caches (call on sign-out or org switch). */
  clearSessionCache(): void {
    this.localBundleCache.clear();
    this.sessionRuns.length = 0;
    this.sessionIndexes.clear();
  }

  /** Enforces RBAC and cross-organization isolation before ANY scan, upload, or retrieval. */
  assertCanRunArchive(
    actor: ArchiveActorContext | null | undefined,
    scope: 'platform' | 'organization',
    targetOrgId?: string,
    targetOrgOwnerId?: string
  ): void {
    if (!actor || !actor.uid) {
      throw new ArchiveAccessError('UNAUTHORIZED', 'يجب تسجيل الدخول أولاً لتنفيذ عمليات الأرشفة.');
    }
    if (!actor.isActive) {
      throw new ArchiveAccessError('INACTIVE_ACCOUNT', 'حسابك معطل ولا يملك صلاحية تنفيذ عمليات الأرشفة.');
    }

    const isSuper = isVerifiedSuperAdmin({
      email: actor.email,
      emailVerified: actor.emailVerified,
    });

    if (scope === 'platform') {
      if (!isSuper) {
        throw new ArchiveAccessError(
          'FORBIDDEN',
          'تشغيل «أرشفة المنصة بالكامل» مقتصر حصراً على مدير المنصة العام الموثق (Super Admin).'
        );
      }
      return;
    }

    if (!targetOrgId || !targetOrgId.trim()) {
      throw new ArchiveAccessError('FORBIDDEN', 'معرّف المؤسسة المستهدفة مطلوب.');
    }

    if (isSuper) return;

    if (actor.orgId !== targetOrgId) {
      throw new ArchiveAccessError(
        'CROSS_ORG_FORBIDDEN',
        'رفض عزل المؤسسات: لا يُسمح بأرشفة أو قراءة أرشيف مؤسسة أخرى.'
      );
    }

    if (actor.role !== 'manager') {
      throw new ArchiveAccessError(
        'FORBIDDEN',
        'عمليات الأرشفة مقتصرة على مالك المؤسسة (المدير العام) ولا يُسمح بها للموظفين أو المشرفين أو مدراء الفروع.'
      );
    }

    if (targetOrgOwnerId && actor.uid !== targetOrgOwnerId) {
      throw new ArchiveAccessError(
        'FORBIDDEN',
        'تنفيذ الأرشفة ورفعها إلى Google Drive محصور بمالك المؤسسة المعتمد (ownerId).'
      );
    }
  }

  /** Step 1–2: Scans target organizations, branches, and registered sections and builds a pre-run summary. */
  async scanAndBuildPlan(params: ScanArchivePlanParams): Promise<ArchivePreRunSummary> {
    this.assertCanRunArchive(params.actor, params.scope, params.orgId);

    if (this.dataPort.isQuotaBlocked?.()) {
      throw new Error(
        'تم إيقاف القراءة مؤقتاً لحماية حصة Firestore اليومية (resource-exhausted). يرجى الانتظار حتى انتهاء فترة التهدئة ثم إعادة المحاولة.'
      );
    }

    const now = this.nowFn();
    const generatedAt = now.toISOString();
    const retentionDays = params.retentionDays ?? DEFAULT_ARCHIVE_RETENTION_DAYS;
    const includeCurrentPeriod = params.includeCurrentPeriod === true;

    let targetOrgs: Organization[] = [];
    if (params.scope === 'platform') {
      params.onProgress?.('جاري فحص جميع المؤسسات المسجلة في المنصة...');
      targetOrgs = params.preloadedOrganizations
        ? [...params.preloadedOrganizations]
        : await this.dataPort.listOrganizations();
    } else {
      const fromPreload = params.preloadedOrganizations?.find((o) => o.id === params.orgId);
      const org = fromPreload ?? (await this.dataPort.getOrganization(params.orgId!));
      if (!org) {
        throw new Error(`المؤسسة المطلوبة (${params.orgId}) غير موجودة.`);
      }
      this.assertCanRunArchive(params.actor, 'organization', org.id, org.ownerId);
      targetOrgs = [org];
    }

    const sections = params.sectionIds && params.sectionIds.length > 0
      ? params.sectionIds
          .map((id) => this.registry.get(id))
          .filter((s): s is NonNullable<typeof s> => Boolean(s))
      : this.registry.list();

    const scanErrors: ArchiveErrorEntry[] = [];
    const orgPlans: ArchivePlanOrgSummary[] = [];
    let rulesNotDeployedForIndexRead = false;

    for (const org of targetOrgs) {
      params.onProgress?.(`جاري فحص المؤسسة: ${org.name}...`);
      const readiness = this.storagePort.checkOrgDriveReadiness({
        actor: params.actor,
        org,
      });

      const isForeignUnreadyPlatformOrg =
        params.scope === 'platform' &&
        readiness.readiness !== 'ready' &&
        org.ownerId !== params.actor.uid;

      let branches: Branch[] = [];
      if (params.preloadedBranches) {
        const filtered = params.preloadedBranches.filter((b) => b.orgId === org.id);
        branches =
          filtered.length > 0 || params.scope === 'organization' || isForeignUnreadyPlatformOrg
            ? filtered
            : await this.dataPort.listBranchesByOrg(org.id);
      } else {
        branches = await this.dataPort.listBranchesByOrg(org.id);
      }

      // In platform mode, never query operational Firestore collections of another owner's organization
      // when its Drive session is not ready: Super Admin cannot upload to that owner's Drive, and
      // Firestore rules isolate customer org operational data from cross-tenant listing.
      if (isForeignUnreadyPlatformOrg) {
        orgPlans.push({
          org,
          branches,
          driveReadiness: readiness.readiness,
          driveReason: readiness.reason,
          totalChunks: 0,
          newOrChangedChunks: 0,
          unchangedChunks: 0,
          totalRecords: 0,
          estimatedBytes: 0,
          sections: [],
          plannedChunks: [],
        });
        continue;
      }

      const existingIndexById = new Map<string, ArchiveIndexRecord>();
      try {
        const existing = await this.dataPort.listArchiveIndexes(org.id);
        for (const idx of existing) existingIndexById.set(idx.id, idx);
      } catch (err) {
        if (err instanceof ArchiveRulesNotDeployedError) {
          rulesNotDeployedForIndexRead = true;
          for (const idx of this.sessionIndexes.values()) {
            if (idx.orgId === org.id) existingIndexById.set(idx.id, idx);
          }
        } else {
          scanErrors.push({
            orgId: org.id,
            orgName: org.name,
            phase: 'scan',
            code: getErrCode(err, 'INDEX_LIST_ERROR'),
            message: getErrMessage(err),
            timestamp: this.nowFn().toISOString(),
          });
        }
      }

      const sectionSummaries: ArchivePlanSectionSummary[] = [];
      const plannedChunks: ArchivePlanOrgSummary['plannedChunks'] = [];

      for (const section of sections) {
        try {
          const collectedList = await section.collectEligibleChunks({
            org,
            branches,
            now,
            retentionDays,
            includeCurrentPeriod,
            targetPeriods: params.targetPeriods,
            dataPort: this.dataPort,
          });

          let secRecords = 0;
          let secBytes = 0;
          let secNewOrChanged = 0;

          for (const collected of collectedList) {
            const totals = section.computeTotals(collected.records);
            const built = await buildArchiveBundle({
              orgId: org.id,
              orgName: org.name,
              branchId: collected.branchId,
              branchName: collected.branchName,
              branchCode: collected.branchCode,
              sectionId: section.id,
              collections: section.collections,
              isMasterSnapshot: section.isMasterSnapshot,
              period: collected.period,
              trigger: params.trigger,
              records: collected.records,
              totals,
              generatedAt,
            });
            const chunkKey = buildArchiveChunkKey({
              orgId: org.id,
              branchId: collected.branchId,
              sectionId: section.id,
              period: collected.period,
            });
            const existingIndex = existingIndexById.get(built.indexId) ?? null;
            const isUnchanged = Boolean(
              existingIndex && existingIndex.checksumSha256 === built.checksumSha256
            );

            secRecords += built.bundle.recordCount;
            secBytes += built.byteLength;
            if (!isUnchanged) secNewOrChanged += 1;

            plannedChunks.push({
              chunkKey,
              section,
              collected,
              built,
              existingIndex,
              isUnchanged,
            });
          }

          if (collectedList.length > 0) {
            sectionSummaries.push({
              sectionId: section.id,
              labels: section.labels,
              chunksCount: collectedList.length,
              newOrChangedChunksCount: secNewOrChanged,
              recordCount: secRecords,
              estimatedBytes: secBytes,
              isMasterSnapshot: section.isMasterSnapshot,
              purgeEligible: section.purgeEligible,
            });
          }
        } catch (err) {
          scanErrors.push({
            orgId: org.id,
            orgName: org.name,
            sectionId: section.id,
            phase: 'scan',
            code: getErrCode(err, 'SECTION_SCAN_ERROR'),
            message: getErrMessage(err),
            timestamp: this.nowFn().toISOString(),
          });
        }
      }

      const newOrChangedChunks = plannedChunks.filter((c) => !c.isUnchanged).length;
      orgPlans.push({
        org,
        branches,
        driveReadiness: readiness.readiness,
        driveReason: readiness.reason,
        totalChunks: plannedChunks.length,
        newOrChangedChunks,
        unchangedChunks: plannedChunks.length - newOrChangedChunks,
        totalRecords: plannedChunks.reduce((s, c) => s + c.built.bundle.recordCount, 0),
        estimatedBytes: plannedChunks.reduce((s, c) => s + c.built.byteLength, 0),
        sections: sectionSummaries,
        plannedChunks,
      });
    }

    return {
      generatedAt,
      scope: params.scope,
      orgsTotal: orgPlans.length,
      orgsReady: orgPlans.filter((o) => o.driveReadiness === 'ready').length,
      orgsAwaitingOwnerAuth: orgPlans.filter((o) => o.driveReadiness === 'awaiting_owner_drive_auth').length,
      orgsDriveNotConnected: orgPlans.filter((o) => o.driveReadiness === 'drive_not_connected').length,
      branchesTotal: orgPlans.reduce((s, o) => s + o.branches.length, 0),
      totalChunks: orgPlans.reduce((s, o) => s + o.totalChunks, 0),
      newOrChangedChunks: orgPlans.reduce((s, o) => s + o.newOrChangedChunks, 0),
      unchangedChunks: orgPlans.reduce((s, o) => s + o.unchangedChunks, 0),
      totalRecords: orgPlans.reduce((s, o) => s + o.totalRecords, 0),
      estimatedBytes: orgPlans.reduce((s, o) => s + o.estimatedBytes, 0),
      rulesNotDeployedForIndexRead,
      orgPlans,
      scanErrors,
    };
  }

  /** Executes the 7-step verified archive pipeline across the scanned plan. */
  async executeArchiveRun(params: ExecuteArchiveRunParams): Promise<ArchiveRunRecord> {
    this.assertCanRunArchive(params.actor, params.scope, params.orgId);

    const startNow = this.nowFn();
    const runId = buildArchiveRunId(startNow);
    const purgeRequested = params.purgeVerifiedDetails === true;
    const requirePersistedIndexForPurge = params.requirePersistedIndexForPurge !== false;
    const forceReupload = params.forceReupload === true;

    let retryChunkKeys: Set<string> | null = null;
    if (params.onlyFailedFromRun) {
      retryChunkKeys = new Set<string>();
      for (const orgRes of params.onlyFailedFromRun.orgResults) {
        for (const ch of orgRes.chunks) {
          if (ch.status === 'failed') retryChunkKeys.add(ch.chunkKey);
        }
      }
      if (retryChunkKeys.size === 0) {
        const doneAt = this.nowFn().toISOString();
        params.onRunProgress?.({
          runId,
          phase: 'done',
          percent: 100,
          completedChunks: 0,
          totalChunks: 0,
          failedChunks: 0,
          recordsArchived: 0,
          bytesArchived: 0,
          message: 'لا توجد أجزاء فاشلة لإعادة محاولتها في هذا التشغيل.',
        });
        return {
          id: runId,
          scope: params.scope,
          orgId: params.scope === 'organization' ? params.orgId! : 'platform',
          trigger: params.trigger,
          status: 'completed',
          actorUid: params.actor.uid,
          actorEmail: params.actor.email,
          startedAt: startNow.toISOString(),
          finishedAt: doneAt,
          purgeRequested,
          includeCurrentPeriod: params.includeCurrentPeriod === true,
          orgsTotal: 0,
          orgsArchived: 0,
          orgsUpToDate: 0,
          orgsAwaitingOwnerAuth: 0,
          orgsDriveNotConnected: 0,
          orgsFailed: 0,
          branchesScanned: 0,
          chunksTotal: 0,
          chunksCompleted: 0,
          chunksFailed: 0,
          recordsArchived: 0,
          filesUploaded: 0,
          filesUpdated: 0,
          filesReused: 0,
          bytesArchived: 0,
          recordsPurged: 0,
          indexPersistenceUnavailable: false,
          rulesNotDeployedNotice: null,
          orgResults: [],
          errors: [],
          persistedToFirestore: false,
        };
      }
    }

    params.onRunProgress?.({
      runId,
      phase: 'scanning',
      percent: 0,
      completedChunks: 0,
      totalChunks: 0,
      failedChunks: 0,
      recordsArchived: 0,
      bytesArchived: 0,
      message: 'جاري تجهيز خطة الأرشفة والتحقق من جاهزية المؤسسات...',
    });

    const plan = params.plan ?? (await this.scanAndBuildPlan(params));
    const errors: ArchiveErrorEntry[] = [...plan.scanErrors];
    let indexPersistenceUnavailable = plan.rulesNotDeployedForIndexRead;
    let rulesNotDeployedNotice: string | null = plan.rulesNotDeployedForIndexRead
      ? 'قواعد Firestore المنشورة لا تتضمن بعد مجموعات archiveIndexes / archiveRuns / archiveConfigs. راجع وانشر ملف firestore.archive-engine.candidate.rules لتثبيت الفهارس والسجلات في قاعدة البيانات.'
      : null;

    // Count actionable chunks for accurate live percentage
    const totalActionableChunks = plan.orgPlans.reduce((sum, op) => {
      if (op.driveReadiness !== 'ready') return sum;
      const relevant = retryChunkKeys
        ? op.plannedChunks.filter((c) => retryChunkKeys!.has(c.chunkKey))
        : op.plannedChunks;
      return sum + relevant.length;
    }, 0);

    let processedChunks = 0;
    let failedChunksTotal = 0;
    let recordsArchivedTotal = 0;
    let bytesArchivedTotal = 0;
    let filesUploadedTotal = 0;
    let filesUpdatedTotal = 0;
    let filesReusedTotal = 0;
    let recordsPurgedTotal = 0;
    let cancelled = false;

    const orgResults: ArchiveOrgResult[] = [];
    const emitProgress = (
      phase: ArchiveProgressSnapshot['phase'],
      message: string,
      extra?: Partial<ArchiveProgressSnapshot>
    ) => {
      const percent =
        totalActionableChunks > 0
          ? Math.min(99, Math.round((processedChunks / totalActionableChunks) * 100))
          : phase === 'done'
            ? 100
            : 50;
      params.onRunProgress?.({
        runId,
        phase,
        percent,
        completedChunks: processedChunks - failedChunksTotal,
        totalChunks: totalActionableChunks,
        failedChunks: failedChunksTotal,
        recordsArchived: recordsArchivedTotal,
        bytesArchived: bytesArchivedTotal,
        message,
        ...extra,
      });
    };

    for (const orgPlan of plan.orgPlans) {
      const { org, branches } = orgPlan;
      const branchById = new Map<string, Branch>(branches.map((b) => [b.id, b]));

      // Re-check Drive readiness immediately before touching Drive for this org
      const liveReadiness = this.storagePort.checkOrgDriveReadiness({
        actor: params.actor,
        org,
      });

      if (liveReadiness.readiness !== 'ready') {
        orgResults.push({
          orgId: org.id,
          orgName: org.name,
          driveReadiness: liveReadiness.readiness,
          status: liveReadiness.readiness,
          branchesCount: branches.length,
          chunksTotal: orgPlan.totalChunks,
          chunksCompleted: 0,
          chunksReused: 0,
          chunksSkipped: orgPlan.unchangedChunks,
          chunksFailed: 0,
          recordsArchived: 0,
          filesUploaded: 0,
          filesUpdated: 0,
          filesReused: 0,
          bytesArchived: 0,
          recordsPurged: 0,
          completedSections: [],
          failedSections: [],
          pendingNote: liveReadiness.reason,
          chunks: [],
        });
        continue;
      }

      const targetChunks = retryChunkKeys
        ? orgPlan.plannedChunks.filter((c) => retryChunkKeys!.has(c.chunkKey))
        : orgPlan.plannedChunks;

      const chunkResults: ArchiveChunkResult[] = [];
      const completedSectionsSet = new Set<ArchiveSectionId>();
      const failedSectionsSet = new Set<ArchiveSectionId>();
      let orgRecordsArchived = 0;
      let orgFilesUploaded = 0;
      let orgFilesUpdated = 0;
      let orgFilesReused = 0;
      let orgChunksSkipped = 0;
      let orgBytesArchived = 0;
      let orgRecordsPurged = 0;

      for (const item of targetChunks) {
        if (params.abortSignal?.aborted) {
          cancelled = true;
          break;
        }

        const { chunkKey, section, collected, built, existingIndex, isUnchanged } = item;
        const branch = collected.branchId ? branchById.get(collected.branchId) ?? null : null;

        if (isUnchanged && !forceReupload && existingIndex) {
          orgChunksSkipped += 1;
          processedChunks += 1;
          completedSectionsSet.add(section.id);
          chunkResults.push({
            chunkKey,
            orgId: org.id,
            branchId: collected.branchId,
            branchName: collected.branchName,
            sectionId: section.id,
            period: collected.period,
            status: 'skipped_unchanged',
            recordCount: built.bundle.recordCount,
            fileSizeBytes: existingIndex.fileSizeBytes,
            driveFileId: existingIndex.driveFileId,
            driveFileName: existingIndex.driveFileName,
            driveWebViewLink: existingIndex.driveWebViewLink,
            checksumSha256: existingIndex.checksumSha256,
            indexPersisted: true,
            purgedCount: 0,
          });
          emitProgress('archiving', `تم تخطي حزمة مطابقة مسبقاً (${org.name} / ${section.labels.ar} / ${collected.period})`, {
            currentOrgName: org.name,
            currentBranchName: collected.branchName,
            currentSectionId: section.id,
            currentPeriod: collected.period,
          });
          continue;
        }

        const recordFailure = (phase: ArchiveFailurePhase, err: unknown, fallbackCode: string) => {
          const code = getErrCode(err, fallbackCode);
          const message = getErrMessage(err);
          failedChunksTotal += 1;
          processedChunks += 1;
          failedSectionsSet.add(section.id);
          errors.push({
            orgId: org.id,
            orgName: org.name,
            branchId: collected.branchId,
            sectionId: section.id,
            period: collected.period,
            chunkKey,
            phase,
            code,
            message,
            timestamp: this.nowFn().toISOString(),
          });
          chunkResults.push({
            chunkKey,
            orgId: org.id,
            branchId: collected.branchId,
            branchName: collected.branchName,
            sectionId: section.id,
            period: collected.period,
            status: 'failed',
            recordCount: built.bundle.recordCount,
            fileSizeBytes: 0,
            indexPersisted: false,
            purgedCount: 0,
            errorPhase: phase,
            errorCode: code,
            errorMessage: message,
          });
        };

        // STEP 3: Upload idempotently to organization owner's Google Drive
        emitProgress('archiving', `رفع ${org.name} / ${section.labels.ar} (${collected.period}) إلى Google Drive...`, {
          currentOrgName: org.name,
          currentBranchName: collected.branchName,
          currentSectionId: section.id,
          currentPeriod: collected.period,
        });

        let uploadRes;
        try {
          uploadRes = await this.storagePort.uploadBundle({
            org,
            branch,
            section,
            period: collected.period,
            built,
            actor: params.actor,
          });
        } catch (err) {
          recordFailure('upload', err, 'UPLOAD_FAILED');
          continue;
        }

        // STEP 4: Mandatory re-read / download from Google Drive
        emitProgress('verifying', `إعادة قراءة والتحقق من بصمة SHA-256 (${section.labels.ar} / ${collected.period})...`, {
          currentOrgName: org.name,
          currentBranchName: collected.branchName,
          currentSectionId: section.id,
          currentPeriod: collected.period,
        });

        let downloadedBytes: Uint8Array;
        try {
          downloadedBytes = await this.storagePort.downloadBundleBytes({
            actor: params.actor,
            org,
            fileId: uploadRes.fileId,
            expectedSlotKey: built.slotKey,
          });
        } catch (err) {
          recordFailure('download_verify', err, 'DOWNLOAD_VERIFY_FAILED');
          continue;
        }

        // STEP 5: Strict integrity verification (schema, orgId, branchId, sectionId, period, count, recordIds, SHA-256)
        const recordIdsSha256 = await computeRecordIdsSha256(built.bundle.recordIds);
        const verification = await verifyArchiveBundleBytes(downloadedBytes, {
          orgId: org.id,
          branchId: collected.branchId,
          sectionId: section.id,
          period: collected.period,
          recordCount: built.bundle.recordCount,
          checksumSha256: built.checksumSha256,
          recordIds: built.bundle.recordIds,
          recordIdsSha256,
        });

        if (!verification.valid) {
          recordFailure(
            'integrity_mismatch',
            Object.assign(new Error(verification.reason), { code: verification.code }),
            verification.code
          );
          continue;
        }

        // STEP 6: Persist compact verified index in Firestore `archiveIndexes`
        emitProgress('indexing', `حفظ فهرس الأرشيف الموثق (${section.labels.ar} / ${collected.period})...`, {
          currentOrgName: org.name,
          currentBranchName: collected.branchName,
          currentSectionId: section.id,
          currentPeriod: collected.period,
        });

        const verifiedAt = this.nowFn().toISOString();
        const indexRecord: ArchiveIndexRecord = {
          id: built.indexId,
          orgId: org.id,
          orgName: org.name,
          branchId: collected.branchId,
          branchName: collected.branchName,
          sectionId: section.id,
          collections: [...section.collections],
          isMasterSnapshot: section.isMasterSnapshot,
          period: collected.period,
          slotKey: built.slotKey,
          driveFileId: uploadRes.fileId,
          driveFileName: uploadRes.fileName,
          driveFolderId: uploadRes.folderId,
          driveFolderPath: uploadRes.folderPath,
          driveWebViewLink: uploadRes.webViewLink,
          status: 'verified',
          recordCount: built.bundle.recordCount,
          recordIdsSha256,
          checksumSha256: built.checksumSha256,
          fileSizeBytes: verification.byteLength,
          totals: built.bundle.totals,
          schemaVersion: ARCHIVE_SCHEMA_VERSION,
          trigger: params.trigger,
          lastRunId: runId,
          verifiedAt,
          verifiedByUid: params.actor.uid,
          purgedCount: existingIndex?.purgedCount ?? 0,
          purgedAt: existingIndex?.purgedAt ?? null,
          purgeSkippedReason: null,
          createdAt: existingIndex?.createdAt ?? verifiedAt,
          updatedAt: verifiedAt,
        };

        let indexPersisted = false;
        try {
          await this.dataPort.saveArchiveIndex(indexRecord);
          indexPersisted = true;
          this.sessionIndexes.set(indexRecord.id, indexRecord);
        } catch (err) {
          if (err instanceof ArchiveRulesNotDeployedError) {
            indexPersistenceUnavailable = true;
            rulesNotDeployedNotice = err.message;
            // Drive upload IS verified; keep in RAM session map & forbid purging until index persists!
            this.sessionIndexes.set(indexRecord.id, indexRecord);
          } else {
            recordFailure('index_write', err, 'INDEX_WRITE_FAILED');
            continue;
          }
        }

        // STEP 7: Delete eligible historical detail docs ONLY after full verification + opt-in + persisted index
        let purgedCount = 0;
        let purgeSkippedReason: string | undefined;
        const canAttemptPurge =
          purgeRequested &&
          section.purgeEligible &&
          !section.isMasterSnapshot &&
          isPeriodClosed(collected.period, startNow) &&
          collected.deletableRefs.length > 0;

        if (canAttemptPurge) {
          if (requirePersistedIndexForPurge && !indexPersisted) {
            purgeSkippedReason = 'index_not_persisted';
          } else {
            emitProgress('purging', `تنظيف السجلات التفصيلية المؤرشفة والموثقة (${section.labels.ar} / ${collected.period})...`, {
              currentOrgName: org.name,
              currentBranchName: collected.branchName,
              currentSectionId: section.id,
              currentPeriod: collected.period,
            });
            try {
              const purgeRes = await this.dataPort.deleteArchivedRefs(org.id, collected.deletableRefs);
              purgedCount = purgeRes.deleted;
              purgeSkippedReason = purgeRes.skippedReason;
              if (purgedCount > 0 || purgeSkippedReason) {
                const updatedIndex: ArchiveIndexRecord = {
                  ...indexRecord,
                  purgedCount: indexRecord.purgedCount + purgedCount,
                  purgedAt: purgedCount > 0 ? this.nowFn().toISOString() : indexRecord.purgedAt,
                  purgeSkippedReason: purgeSkippedReason ?? null,
                  updatedAt: this.nowFn().toISOString(),
                };
                this.sessionIndexes.set(updatedIndex.id, updatedIndex);
                if (indexPersisted) {
                  await this.dataPort.saveArchiveIndex(updatedIndex).catch(() => undefined);
                }
              }
            } catch (err) {
              errors.push({
                orgId: org.id,
                orgName: org.name,
                branchId: collected.branchId,
                sectionId: section.id,
                period: collected.period,
                chunkKey,
                phase: 'purge',
                code: getErrCode(err, 'PURGE_FAILED'),
                message: getErrMessage(err),
                timestamp: this.nowFn().toISOString(),
              });
              purgeSkippedReason = 'purge_error';
            }
          }
        }

        const chunkStatus: ArchiveChunkResult['status'] = uploadRes.reused
          ? 'reused_verified'
          : uploadRes.updated
            ? 'updated_verified'
            : 'uploaded_verified';

        processedChunks += 1;
        orgRecordsArchived += built.bundle.recordCount;
        orgBytesArchived += verification.byteLength;
        orgRecordsPurged += purgedCount;
        recordsArchivedTotal += built.bundle.recordCount;
        bytesArchivedTotal += verification.byteLength;
        recordsPurgedTotal += purgedCount;
        if (uploadRes.reused) {
          orgFilesReused += 1;
          filesReusedTotal += 1;
        } else if (uploadRes.updated) {
          orgFilesUpdated += 1;
          filesUpdatedTotal += 1;
        } else {
          orgFilesUploaded += 1;
          filesUploadedTotal += 1;
        }
        completedSectionsSet.add(section.id);

        chunkResults.push({
          chunkKey,
          orgId: org.id,
          branchId: collected.branchId,
          branchName: collected.branchName,
          sectionId: section.id,
          period: collected.period,
          status: chunkStatus,
          recordCount: built.bundle.recordCount,
          fileSizeBytes: verification.byteLength,
          driveFileId: uploadRes.fileId,
          driveFileName: uploadRes.fileName,
          driveWebViewLink: uploadRes.webViewLink,
          checksumSha256: built.checksumSha256,
          indexPersisted,
          purgedCount,
          ...(purgeSkippedReason ? { purgeSkippedReason } : {}),
        });
      }

      if (orgFilesUploaded > 0 || orgFilesUpdated > 0 || orgRecordsPurged > 0) {
        this.dataPort.invalidateOrgCache?.(org.id);
      }

      const orgFailed = chunkResults.filter((c) => c.status === 'failed').length;
      const orgCompleted = chunkResults.length - orgFailed;
      let orgStatus: ArchiveOrgOutcomeStatus;
      if (orgFailed > 0 && orgCompleted === 0) orgStatus = 'failed';
      else if (orgFailed > 0) orgStatus = 'partial';
      else if (orgFilesUploaded === 0 && orgFilesUpdated === 0 && orgFilesReused === 0) orgStatus = 'up_to_date';
      else orgStatus = 'archived';

      orgResults.push({
        orgId: org.id,
        orgName: org.name,
        driveReadiness: 'ready',
        status: orgStatus,
        branchesCount: branches.length,
        chunksTotal: targetChunks.length,
        chunksCompleted: orgCompleted,
        chunksReused: orgFilesReused,
        chunksSkipped: orgChunksSkipped,
        chunksFailed: orgFailed,
        recordsArchived: orgRecordsArchived,
        filesUploaded: orgFilesUploaded,
        filesUpdated: orgFilesUpdated,
        filesReused: orgFilesReused,
        bytesArchived: orgBytesArchived,
        recordsPurged: orgRecordsPurged,
        completedSections: Array.from(completedSectionsSet),
        failedSections: Array.from(failedSectionsSet),
        chunks: chunkResults,
      });

      if (cancelled) break;
    }

    const orgsArchived = orgResults.filter((o) => o.status === 'archived').length;
    const orgsUpToDate = orgResults.filter((o) => o.status === 'up_to_date').length;
    const orgsAwaitingOwnerAuth = orgResults.filter((o) => o.status === 'awaiting_owner_drive_auth').length;
    const orgsDriveNotConnected = orgResults.filter((o) => o.status === 'drive_not_connected').length;
    const orgsPartial = orgResults.filter((o) => o.status === 'partial').length;
    const orgsFullyFailed = orgResults.filter((o) => o.status === 'failed').length;
    const orgsFailed = orgsFullyFailed + orgsPartial;

    let runStatus: ArchiveRunStatus;
    if (cancelled) {
      runStatus = 'cancelled';
    } else if (
      orgsFullyFailed > 0 &&
      orgsPartial === 0 &&
      orgsArchived === 0 &&
      orgsUpToDate === 0 &&
      orgsAwaitingOwnerAuth === 0
    ) {
      runStatus = 'failed';
    } else if (orgsFailed > 0 || errors.length > 0) {
      runStatus = 'partial';
    } else if (orgsAwaitingOwnerAuth > 0 || orgsDriveNotConnected > 0) {
      runStatus = 'completed_with_pending_auth';
    } else {
      runStatus = 'completed';
    }

    const runRecord: ArchiveRunRecord = {
      id: runId,
      scope: params.scope,
      orgId: params.scope === 'organization' ? params.orgId! : 'platform',
      trigger: params.trigger,
      status: runStatus,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      startedAt: startNow.toISOString(),
      finishedAt: this.nowFn().toISOString(),
      purgeRequested,
      includeCurrentPeriod: params.includeCurrentPeriod === true,
      orgsTotal: orgResults.length,
      orgsArchived,
      orgsUpToDate,
      orgsAwaitingOwnerAuth,
      orgsDriveNotConnected,
      orgsFailed,
      branchesScanned: orgResults.reduce((s, o) => s + o.branchesCount, 0),
      chunksTotal: totalActionableChunks,
      chunksCompleted: processedChunks - failedChunksTotal,
      chunksFailed: failedChunksTotal,
      recordsArchived: recordsArchivedTotal,
      filesUploaded: filesUploadedTotal,
      filesUpdated: filesUpdatedTotal,
      filesReused: filesReusedTotal,
      bytesArchived: bytesArchivedTotal,
      recordsPurged: recordsPurgedTotal,
      indexPersistenceUnavailable,
      rulesNotDeployedNotice,
      orgResults,
      errors,
      persistedToFirestore: false,
    };

    try {
      await this.dataPort.saveArchiveRun(runRecord);
      runRecord.persistedToFirestore = true;
    } catch (err) {
      if (err instanceof ArchiveRulesNotDeployedError) {
        runRecord.indexPersistenceUnavailable = true;
        runRecord.rulesNotDeployedNotice = err.message;
      } else {
        runRecord.errors.push({
          orgId: runRecord.orgId,
          orgName: runRecord.scope === 'platform' ? 'المنصة' : orgResults[0]?.orgName || runRecord.orgId,
          phase: 'index_write',
          code: getErrCode(err, 'RUN_SAVE_FAILED'),
          message: getErrMessage(err),
          timestamp: this.nowFn().toISOString(),
        });
      }
    }

    this.sessionRuns.unshift(runRecord);
    if (this.sessionRuns.length > 50) this.sessionRuns.length = 50;

    params.onRunProgress?.({
      runId,
      phase: 'done',
      percent: 100,
      completedChunks: runRecord.chunksCompleted,
      totalChunks: runRecord.chunksTotal,
      failedChunks: runRecord.chunksFailed,
      recordsArchived: runRecord.recordsArchived,
      bytesArchived: runRecord.bytesArchived,
      message: 'اكتملت عملية الأرشفة.',
    });

    return runRecord;
  }

  /**
   * Automatic archiving trigger (period-close approval or in-session periodic check).
   * Shares the EXACT same `scanAndBuildPlan` + `executeArchiveRun` pipeline as manual runs.
   * Performs ZERO operational collection reads if the owner has no active Drive session or policy is disabled.
   */
  async runAutoArchiveCheck(params: AutoArchiveCheckParams): Promise<AutoArchiveCheckResult> {
    const { actor, org, branches, trigger } = params;

    try {
      this.assertCanRunArchive(actor, 'organization', org.id, org.ownerId);
    } catch {
      return { executed: false, skippedReason: 'unauthorized' };
    }

    if (this.inFlightAutoOrgs.has(org.id)) {
      return { executed: false, skippedReason: 'already_running' };
    }

    if (this.dataPort.isQuotaBlocked?.()) {
      return { executed: false, skippedReason: 'quota_blocked' };
    }

    const readiness = this.storagePort.checkOrgDriveReadiness({ actor, org });
    if (readiness.readiness !== 'ready') {
      return { executed: false, skippedReason: readiness.readiness };
    }

    this.inFlightAutoOrgs.add(org.id);
    try {
      let policy: ArchiveSchedulePolicy | null | undefined = params.policy;
      let policyRulesAvailable = true;
      if (policy === undefined) {
        try {
          policy = await this.dataPort.getArchivePolicy(org.id);
        } catch (err) {
          if (err instanceof ArchiveRulesNotDeployedError) {
            policyRulesAvailable = false;
            policy = createDefaultArchivePolicy(org.id, actor.uid);
          } else {
            throw err;
          }
        }
      }
      const effectivePolicy = policy ?? createDefaultArchivePolicy(org.id, actor.uid);

      if (trigger === 'auto_period_close' && !effectivePolicy.autoArchiveOnPeriodClose) {
        return { executed: false, skippedReason: 'disabled' };
      }
      if (trigger === 'auto_periodic' && !effectivePolicy.autoPeriodicEnabled) {
        return { executed: false, skippedReason: 'disabled' };
      }

      const now = this.nowFn();
      if (trigger === 'auto_periodic' && effectivePolicy.lastAutoRunAt) {
        const lastMs = Date.parse(effectivePolicy.lastAutoRunAt);
        const intervalMs =
          Math.max(1, effectivePolicy.periodicIntervalHours || DEFAULT_ARCHIVE_PERIODIC_INTERVAL_HOURS) *
          3_600_000;
        if (Number.isFinite(lastMs) && now.getTime() - lastMs < intervalMs) {
          return { executed: false, skippedReason: 'not_due' };
        }
      }

      const plan = await this.scanAndBuildPlan({
        actor,
        scope: 'organization',
        orgId: org.id,
        trigger,
        retentionDays: effectivePolicy.retentionDays,
        includeCurrentPeriod: trigger === 'auto_period_close',
        sectionIds: params.sectionIds,
        targetPeriods: params.targetPeriods,
        preloadedOrganizations: [org],
        preloadedBranches: branches,
      });

      if (plan.newOrChangedChunks === 0) {
        if (trigger === 'auto_periodic' && policyRulesAvailable) {
          await this.dataPort
            .saveArchivePolicy({
              ...effectivePolicy,
              lastAutoRunAt: now.toISOString(),
              lastAutoRunStatus: 'completed',
              updatedAt: now.toISOString(),
              updatedByUid: actor.uid,
            })
            .catch(() => undefined);
        }
        return { executed: false, skippedReason: 'no_changes' };
      }

      const run = await this.executeArchiveRun({
        actor,
        scope: 'organization',
        orgId: org.id,
        trigger,
        plan,
        includeCurrentPeriod: trigger === 'auto_period_close',
        // Never purge on auto_period_close (current period safety); honor policy only on periodic closed-period run
        purgeVerifiedDetails: trigger === 'auto_periodic' && effectivePolicy.purgeVerifiedDetails === true,
      });

      if (policyRulesAvailable) {
        const savedAt = this.nowFn().toISOString();
        await this.dataPort
          .saveArchivePolicy({
            ...effectivePolicy,
            // Only advance the periodic timer on an actual `auto_periodic` run so approving a single
            // closing (`auto_period_close`) does not suppress the 24h periodic scan of other sections.
            lastAutoRunAt: trigger === 'auto_periodic' ? savedAt : effectivePolicy.lastAutoRunAt,
            lastAutoRunStatus: run.status,
            updatedAt: savedAt,
            updatedByUid: actor.uid,
          })
          .catch(() => undefined);
      }

      return { executed: true, run };
    } finally {
      this.inFlightAutoOrgs.delete(org.id);
    }
  }

  /** Lists archive indexes merged with any RAM session-only indexes (when rules aren't deployed yet). */
  async listIndexes(
    actor: ArchiveActorContext,
    orgId?: string
  ): Promise<{ indexes: ArchiveIndexRecord[]; rulesNotDeployed: boolean }> {
    this.assertCanRunArchive(actor, orgId ? 'organization' : 'platform', orgId);
    const merged = new Map<string, ArchiveIndexRecord>();
    let rulesNotDeployed = false;

    try {
      const fromDb = await this.dataPort.listArchiveIndexes(orgId);
      for (const idx of fromDb) merged.set(idx.id, idx);
    } catch (err) {
      if (err instanceof ArchiveRulesNotDeployedError) {
        rulesNotDeployed = true;
      } else {
        throw err;
      }
    }

    for (const idx of this.sessionIndexes.values()) {
      if (!orgId || idx.orgId === orgId) {
        if (!merged.has(idx.id)) merged.set(idx.id, idx);
      }
    }

    const list = Array.from(merged.values()).sort((a, b) =>
      a.verifiedAt < b.verifiedAt ? 1 : a.verifiedAt > b.verifiedAt ? -1 : 0
    );
    return { indexes: list, rulesNotDeployed };
  }

  /** Lists archive runs merged with any RAM session-only runs. */
  async listRuns(
    actor: ArchiveActorContext,
    orgId?: string
  ): Promise<{ runs: ArchiveRunRecord[]; rulesNotDeployed: boolean }> {
    this.assertCanRunArchive(actor, orgId ? 'organization' : 'platform', orgId);
    const merged = new Map<string, ArchiveRunRecord>();
    let rulesNotDeployed = false;

    try {
      const fromDb = await this.dataPort.listArchiveRuns(orgId);
      for (const r of fromDb) merged.set(r.id, r);
    } catch (err) {
      if (err instanceof ArchiveRulesNotDeployedError) {
        rulesNotDeployed = true;
      } else {
        throw err;
      }
    }

    for (const r of this.sessionRuns) {
      if (!orgId || r.orgId === orgId || r.orgResults.some((o) => o.orgId === orgId)) {
        if (!merged.has(r.id)) merged.set(r.id, r);
      }
    }

    const list = Array.from(merged.values()).sort((a, b) =>
      a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0
    );
    return { runs: list, rulesNotDeployed };
  }

  async getPolicy(
    actor: ArchiveActorContext,
    orgId: string
  ): Promise<{ policy: ArchiveSchedulePolicy; rulesNotDeployed: boolean }> {
    this.assertCanRunArchive(actor, 'organization', orgId);
    try {
      const saved = await this.dataPort.getArchivePolicy(orgId);
      return { policy: saved ?? createDefaultArchivePolicy(orgId, actor.uid), rulesNotDeployed: false };
    } catch (err) {
      if (err instanceof ArchiveRulesNotDeployedError) {
        return { policy: createDefaultArchivePolicy(orgId, actor.uid), rulesNotDeployed: true };
      }
      throw err;
    }
  }

  async savePolicy(
    actor: ArchiveActorContext,
    policy: ArchiveSchedulePolicy,
    orgOwnerId?: string
  ): Promise<void> {
    this.assertCanRunArchive(actor, 'organization', policy.orgId, orgOwnerId);
    const sanitized: ArchiveSchedulePolicy = {
      ...policy,
      retentionDays: Math.max(0, Math.min(3650, Math.floor(safeNum(policy.retentionDays)))),
      periodicIntervalHours: Math.max(1, Math.min(720, Math.floor(safeNum(policy.periodicIntervalHours)))),
      updatedAt: this.nowFn().toISOString(),
      updatedByUid: actor.uid,
    };
    await this.dataPort.saveArchivePolicy(sanitized);
  }

  /**
   * Retrieves an archived JSON bundle from Google Drive strictly for its owning organization,
   * re-verifies SHA-256 + recordIds + count + orgId on load, and caches verified bundles in RAM only.
   */
  async retrieveArchivedBundle(params: {
    actor: ArchiveActorContext;
    org: Organization;
    index: ArchiveIndexRecord;
    bypassCache?: boolean;
  }): Promise<ArchiveRetrievedBundle> {
    const { actor, org, index, bypassCache } = params;

    if (!actor || !actor.uid || !actor.isActive) {
      throw new ArchiveAccessError('UNAUTHORIZED', 'مطلوب حساب نشط لاسترجاع ملفات الأرشيف.');
    }
    if (index.orgId !== org.id) {
      throw new ArchiveAccessError(
        'CROSS_ORG_FORBIDDEN',
        'رفض عزل المؤسسات: فهرس الأرشيف المطلوب يتبع لمؤسسة أخرى.'
      );
    }
    if (actor.orgId !== org.id || actor.role !== 'manager' || actor.uid !== org.ownerId) {
      throw new ArchiveAccessError(
        'CROSS_ORG_FORBIDDEN',
        'استرجاع محتوى ملفات الأرشيف من Google Drive محصور بمالك المؤسسة المعتمد داخل نفس المؤسسة.'
      );
    }

    const cacheKey = `${org.id}::${index.id}::${index.checksumSha256}`;
    if (!bypassCache) {
      const cached = this.useSharedRamCache
        ? firestoreReadCache.get<ArchiveBundleV1>(orgCacheScope(org.id), `archive:bundle:${cacheKey}`)
        : this.localBundleCache.get(cacheKey);
      if (cached) {
        return {
          index,
          bundle: cached,
          verifiedAt: this.nowFn().toISOString(),
          fromRamCache: true,
        };
      }
    }

    const bytes = await this.storagePort.downloadBundleBytes({
      actor,
      org,
      fileId: index.driveFileId,
      expectedSlotKey: index.slotKey,
    });

    const verification = await verifyArchiveBundleBytes(bytes, {
      orgId: org.id,
      branchId: index.branchId,
      sectionId: index.sectionId,
      period: index.period,
      recordCount: index.recordCount,
      checksumSha256: index.checksumSha256,
      recordIdsSha256: index.recordIdsSha256,
    });

    if (!verification.valid) {
      throw new Error(`فشل التحقق من سلامة ملف الأرشيف المسترجع: ${verification.reason}`);
    }

    if (this.useSharedRamCache) {
      firestoreReadCache.set(
        orgCacheScope(org.id),
        `archive:bundle:${cacheKey}`,
        verification.bundle,
        INVOICE_DETAIL_CACHE_TTL_MS
      );
    } else {
      this.localBundleCache.set(cacheKey, verification.bundle);
    }

    return {
      index,
      bundle: verification.bundle,
      verifiedAt: this.nowFn().toISOString(),
      fromRamCache: false,
    };
  }

  /**
   * Aggregates historical reports across compact `archiveIndexes` (ZERO Google Drive reads!)
   * and optionally searches inside already-loaded `ArchiveBundleV1` payloads.
   */
  buildHistoricalArchiveReport(params: {
    indexes: readonly ArchiveIndexRecord[];
    filter?: ArchiveReportFilter;
    loadedBundles?: ReadonlyMap<string, ArchiveBundleV1>;
  }): ArchiveAggregatedReport {
    const filter = params.filter || {};
    const sectionSet =
      filter.sectionIds && filter.sectionIds.length > 0 ? new Set(filter.sectionIds) : null;
    const queryLower = (filter.searchQuery || '').trim().toLowerCase();

    const matchedIndexes = params.indexes.filter((idx) => {
      if (filter.orgId && idx.orgId !== filter.orgId) return false;
      if (filter.branchId) {
        if (filter.branchId === '__org__') {
          if (idx.branchId !== null) return false;
        } else if (idx.branchId !== filter.branchId) {
          return false;
        }
      }
      if (sectionSet && !sectionSet.has(idx.sectionId)) return false;
      if (filter.fromPeriod && idx.period < filter.fromPeriod) return false;
      if (filter.toPeriod && idx.period > filter.toPeriod) return false;
      if (queryLower) {
        const metaHaystack = [
          idx.orgName,
          idx.branchName || '',
          idx.sectionId,
          idx.period,
          idx.driveFileName,
        ]
          .join(' ')
          .toLowerCase();
        const loaded = params.loadedBundles?.get(idx.id);
        const hasLoadedMatch =
          loaded?.records.some((r) => canonicalJsonStringify(r).toLowerCase().includes(queryLower)) ??
          false;
        if (!metaHaystack.includes(queryLower) && !hasLoadedMatch) return false;
      }
      return true;
    });

    const orgMap = new Map<string, ArchiveReportBucketRow>();
    const branchMap = new Map<string, ArchiveReportBucketRow>();
    const monthMap = new Map<string, ArchiveReportBucketRow>();
    const yearMap = new Map<string, ArchiveReportBucketRow>();

    const salesAndExpenses = {
      closingsCount: 0,
      morningCount: 0,
      eveningCount: 0,
      cashSales: 0,
      cardSales: 0,
      totalSales: 0,
      expenses: 0,
      remainingInBox: 0,
      netPeriod: 0,
    };

    const purchases = {
      count: 0,
      subtotal: 0,
      vat: 0,
      total: 0,
      itemsCount: 0,
      cashTotal: 0,
      cardTotal: 0,
      bankTransferTotal: 0,
      creditTotal: 0,
    };

    const payroll = {
      runsCount: 0,
      itemsCount: 0,
      paymentsCount: 0,
      totalBaseSalary: 0,
      totalAdditions: 0,
      totalAdvances: 0,
      totalNet: 0,
      totalPaid: 0,
      totalRemaining: 0,
    };

    const workersAndEmployees = {
      workersSnapshotsRecords: 0,
      employeesSnapshotsRecords: 0,
      suppliersSnapshotsRecords: 0,
      advancesCount: 0,
      advancesAmount: 0,
      additionsCount: 0,
    };

    let totalRecords = 0;
    let totalBytes = 0;
    let totalPurgedRecords = 0;
    const matchedRecords: ArchiveMatchedRecord[] = [];

    for (const idx of matchedIndexes) {
      totalRecords += safeNum(idx.recordCount);
      totalBytes += safeNum(idx.fileSizeBytes);
      totalPurgedRecords += safeNum(idx.purgedCount);

      const t = idx.totals || {};
      if (idx.sectionId === 'closings') {
        salesAndExpenses.closingsCount += safeNum(t.count ?? idx.recordCount);
        salesAndExpenses.morningCount += safeNum(t.morningCount);
        salesAndExpenses.eveningCount += safeNum(t.eveningCount);
        salesAndExpenses.cashSales = round2(salesAndExpenses.cashSales + safeNum(t.cashSales));
        salesAndExpenses.cardSales = round2(salesAndExpenses.cardSales + safeNum(t.cardSales));
        salesAndExpenses.totalSales = round2(salesAndExpenses.totalSales + safeNum(t.totalSales));
        salesAndExpenses.expenses = round2(salesAndExpenses.expenses + safeNum(t.expenses));
        salesAndExpenses.remainingInBox = round2(
          salesAndExpenses.remainingInBox + safeNum(t.remainingInBox)
        );
        salesAndExpenses.netPeriod = round2(salesAndExpenses.netPeriod + safeNum(t.netPeriod));
      } else if (idx.sectionId === 'purchases') {
        purchases.count += safeNum(t.count ?? idx.recordCount);
        purchases.subtotal = round2(purchases.subtotal + safeNum(t.subtotal));
        purchases.vat = round2(purchases.vat + safeNum(t.vat));
        purchases.total = round2(purchases.total + safeNum(t.total));
        purchases.itemsCount += safeNum(t.itemsCount);
        purchases.cashTotal = round2(purchases.cashTotal + safeNum(t.cashTotal));
        purchases.cardTotal = round2(purchases.cardTotal + safeNum(t.cardTotal));
        purchases.bankTransferTotal = round2(
          purchases.bankTransferTotal + safeNum(t.bankTransferTotal)
        );
        purchases.creditTotal = round2(purchases.creditTotal + safeNum(t.creditTotal));
      } else if (idx.sectionId === 'payroll') {
        payroll.runsCount += safeNum(t.runsCount ?? idx.recordCount);
        payroll.itemsCount += safeNum(t.itemsCount);
        payroll.paymentsCount += safeNum(t.paymentsCount);
        payroll.totalBaseSalary = round2(payroll.totalBaseSalary + safeNum(t.totalBaseSalary));
        payroll.totalAdditions = round2(payroll.totalAdditions + safeNum(t.totalAdditions));
        payroll.totalAdvances = round2(payroll.totalAdvances + safeNum(t.totalAdvances));
        payroll.totalNet = round2(payroll.totalNet + safeNum(t.totalNet));
        payroll.totalPaid = round2(payroll.totalPaid + safeNum(t.totalPaid));
        payroll.totalRemaining = round2(payroll.totalRemaining + safeNum(t.totalRemaining));
      } else if (idx.sectionId === 'workers') {
        workersAndEmployees.workersSnapshotsRecords += safeNum(t.count ?? idx.recordCount);
      } else if (idx.sectionId === 'employees') {
        workersAndEmployees.employeesSnapshotsRecords += safeNum(t.usersCount ?? t.count ?? idx.recordCount);
      } else if (idx.sectionId === 'suppliers') {
        workersAndEmployees.suppliersSnapshotsRecords += safeNum(t.count ?? idx.recordCount);
      } else if (idx.sectionId === 'worker_advances') {
        workersAndEmployees.advancesCount += safeNum(t.count ?? idx.recordCount);
        workersAndEmployees.advancesAmount = round2(
          workersAndEmployees.advancesAmount + safeNum(t.amount)
        );
      } else if (idx.sectionId === 'worker_additions') {
        workersAndEmployees.additionsCount += safeNum(t.count ?? idx.recordCount);
      }

      // Buckets
      const orgBucket = orgMap.get(idx.orgId) ?? createEmptyBucket(idx.orgId, idx.orgName);
      accumulateIndexIntoBucket(orgBucket, idx);
      orgMap.set(idx.orgId, orgBucket);

      const brKey = idx.branchId ? `${idx.orgId}::${idx.branchId}` : `${idx.orgId}::__org__`;
      const brLabel = idx.branchName || 'على مستوى المؤسسة';
      const brBucket = branchMap.get(brKey) ?? createEmptyBucket(brKey, brLabel, idx.orgName);
      accumulateIndexIntoBucket(brBucket, idx);
      branchMap.set(brKey, brBucket);

      const mBucket = monthMap.get(idx.period) ?? createEmptyBucket(idx.period, idx.period);
      accumulateIndexIntoBucket(mBucket, idx);
      monthMap.set(idx.period, mBucket);

      const yearKey = idx.period.slice(0, 4);
      const yBucket = yearMap.get(yearKey) ?? createEmptyBucket(yearKey, yearKey);
      accumulateIndexIntoBucket(yBucket, idx);
      yearMap.set(yearKey, yBucket);

      if (queryLower && params.loadedBundles) {
        const bundle = params.loadedBundles.get(idx.id);
        if (bundle) {
          for (const rec of bundle.records) {
            if (matchedRecords.length >= 250) break;
            if (canonicalJsonStringify(rec).toLowerCase().includes(queryLower)) {
              matchedRecords.push({
                indexId: idx.id,
                orgId: idx.orgId,
                orgName: idx.orgName,
                branchId: idx.branchId,
                branchName: idx.branchName,
                sectionId: idx.sectionId,
                period: idx.period,
                recordId: String(rec.id || ''),
                record: rec,
              });
            }
          }
        }
      }
    }

    const sortAsc = (a: ArchiveReportBucketRow, b: ArchiveReportBucketRow) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    const sortDesc = (a: ArchiveReportBucketRow, b: ArchiveReportBucketRow) =>
      a.key < b.key ? 1 : a.key > b.key ? -1 : 0;

    return {
      generatedAt: this.nowFn().toISOString(),
      filter,
      matchedIndexesCount: matchedIndexes.length,
      totalRecords,
      totalBytes,
      totalPurgedRecords,
      salesAndExpenses,
      purchases,
      payroll,
      workersAndEmployees,
      byOrganization: Array.from(orgMap.values()).sort(sortAsc),
      byBranch: Array.from(branchMap.values()).sort(sortAsc),
      byMonth: Array.from(monthMap.values()).sort(sortDesc),
      byYear: Array.from(yearMap.values()).sort(sortDesc),
      matchedRecords,
    };
  }
}

let sharedEngineInstance: CentralArchiveEngine | null = null;

/** Returns the singleton CentralArchiveEngine wired to Firestore + per-owner Google Drive. */
export function getCentralArchiveEngine(): CentralArchiveEngine {
  if (!sharedEngineInstance) {
    sharedEngineInstance = new CentralArchiveEngine({
      dataPort: createFirestoreArchiveDataPort(),
      storagePort: createGoogleDriveArchiveStoragePort(),
      registry: defaultArchiveSectionRegistry,
      useSharedRamCache: true,
    });
  }
  return sharedEngineInstance;
}
