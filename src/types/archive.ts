/**
 * Central Archive Engine Domain Types — الإقفال | AL EQFAL
 * -------------------------------------------------------------------
 * Single canonical contract shared by:
 *   - Manual platform-wide archive («أرشفة المنصة بالكامل»)
 *   - Manual organization-owner archive
 *   - Automatic period-close archive & in-session periodic archive
 *   - Integrity verification, idempotent Drive storage, compact Firestore indexes,
 *     historical retrieval, and aggregated/detailed reporting.
 *
 * Security & Spark constraints:
 *   - Per-organization owner Google Drive ONLY (RAM OAuth token, `drive.file`).
 *   - Zero Firebase Storage, zero OAuth tokens persisted anywhere.
 *   - Zero IndexedDB / localStorage / sessionStorage for Firestore data.
 *   - Named Firestore database: `ai-studio-aleqfal-cf1d4528-a7af-44d6-b623-8a556a614788`.
 */

import type { Branch, Organization, UserRole } from './index';

export type ArchiveLanguage = 'ar' | 'en' | 'ur';

export interface LocalizedText {
  ar: string;
  en: string;
  ur: string;
}

export const ARCHIVE_SCHEMA_VERSION = '1.0' as const;
export const ARCHIVE_ROOT_FOLDER_NAME = 'الأرشيف الشامل';
export const ARCHIVE_ORG_LEVEL_FOLDER_NAME = 'المؤسسة';
export const ARCHIVE_INDEXES_COLLECTION = 'archiveIndexes';
export const ARCHIVE_RUNS_COLLECTION = 'archiveRuns';
export const ARCHIVE_CONFIGS_COLLECTION = 'archiveConfigs';

export const DEFAULT_ARCHIVE_RETENTION_DAYS = 30;
export const DEFAULT_ARCHIVE_PERIODIC_INTERVAL_HOURS = 24;

export const BUILTIN_ARCHIVE_SECTION_IDS = [
  'closings',
  'closing_archives',
  'purchases',
  'suppliers',
  'workers',
  'employees',
  'worker_advances',
  'worker_additions',
  'payroll',
  'branches_org',
  'audit_logs',
  'attachments',
  'notifications',
] as const;

export type BuiltinArchiveSectionId = (typeof BUILTIN_ARCHIVE_SECTION_IDS)[number];

/** Extensible section ID: all built-in sections plus future registered plugin sections. */
export type ArchiveSectionId = BuiltinArchiveSectionId | (string & {});

export type ArchiveTriggerMode =
  | 'manual_platform'
  | 'manual_org'
  | 'auto_period_close'
  | 'auto_periodic';

export type ArchiveRunStatus =
  | 'running'
  | 'completed'
  | 'completed_with_pending_auth'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type ArchiveOrgDriveReadiness =
  | 'ready'
  | 'awaiting_owner_drive_auth'
  | 'drive_not_connected';

export type ArchiveOrgOutcomeStatus =
  | 'archived'
  | 'up_to_date'
  | 'awaiting_owner_drive_auth'
  | 'drive_not_connected'
  | 'partial'
  | 'failed';

export type ArchiveChunkStatus =
  | 'uploaded_verified'
  | 'updated_verified'
  | 'reused_verified'
  | 'skipped_unchanged'
  | 'failed';

export type ArchiveFailurePhase =
  | 'authorization'
  | 'scan'
  | 'build'
  | 'upload'
  | 'download_verify'
  | 'integrity_mismatch'
  | 'index_write'
  | 'purge';

export interface ArchiveActorContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
  orgId?: string;
  role?: UserRole;
  isActive: boolean;
  googleUid?: string;
}

export interface ArchiveRecordRef {
  /** Firestore collection path (e.g. `closings` or `purchases/p1/items`). */
  collectionPath: string;
  /** Document ID inside `collectionPath`. */
  id: string;
}

export interface ArchiveCollectedChunk {
  sectionId: ArchiveSectionId;
  /** `null` for org-level sections; branch ID for branch-scoped sections. */
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  /** `YYYY-MM` period key. */
  period: string;
  /** Deterministic, sanitized record objects stored inside the bundle. */
  records: Record<string, unknown>[];
  /** Firestore document refs eligible for purge ONLY after full verification + opt-in. */
  deletableRefs: ArchiveRecordRef[];
}

export interface ArchiveSectionCollectContext {
  org: Organization;
  branches: Branch[];
  now: Date;
  retentionDays: number;
  includeCurrentPeriod: boolean;
  targetPeriods?: string[];
  dataPort: ArchiveDataPort;
}

export type ArchiveNumericTotals = Record<string, number>;

export interface ArchiveSectionDefinition {
  id: ArchiveSectionId;
  labels: LocalizedText;
  description: LocalizedText;
  /** Actual Firestore collection/subcollection paths covered by this section. */
  collections: readonly string[];
  /** Folder segment created under `<Org Root> / الأرشيف الشامل / <Branch | المؤسسة> / <folderName>`. */
  folderName: string;
  scope: 'branch' | 'org';
  /** True for master-data/identity snapshots (suppliers, workers, employees, branches_org). */
  isMasterSnapshot: boolean;
  /** True ONLY if historical detail records may ever be purged after full Drive verification + opt-in. */
  purgeEligible: boolean;
  /** Collects eligible chunks (grouped by branchId + period) for a single organization. */
  collectEligibleChunks: (ctx: ArchiveSectionCollectContext) => Promise<ArchiveCollectedChunk[]>;
  /** Computes compact numeric aggregates stored in both the bundle manifest and compact Firestore index. */
  computeTotals: (records: Record<string, unknown>[]) => ArchiveNumericTotals;
}

export interface ArchiveUnavailableSectionNotice {
  key: string;
  labels: LocalizedText;
  reason: LocalizedText;
}

export interface ArchiveBundleV1 {
  schemaVersion: typeof ARCHIVE_SCHEMA_VERSION;
  bundleId: string;
  slotKey: string;
  orgId: string;
  orgName: string;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  sectionId: ArchiveSectionId;
  collections: string[];
  isMasterSnapshot: boolean;
  period: string;
  trigger: ArchiveTriggerMode;
  generatedAt: string;
  recordCount: number;
  /** Sorted canonical list of record IDs inside `records`. */
  recordIds: string[];
  totals: ArchiveNumericTotals;
  records: Record<string, unknown>[];
}

export interface BuiltArchiveBundle {
  bundle: ArchiveBundleV1;
  /** Canonical UTF-8 JSON bytes of `bundle`. */
  bytes: Uint8Array;
  byteLength: number;
  /** Lowercase hex SHA-256 of `bytes`. */
  checksumSha256: string;
  /** Deterministic slot key for `(orgId, branchId || 'org', sectionId, period)`. */
  slotKey: string;
  /** Deterministic client upload key tied to slot + checksum. */
  clientUploadKey: string;
  /** Deterministic Firestore index ID. */
  indexId: string;
  /** Canonical human-readable `.json` filename. */
  fileName: string;
}

export type ArchiveVerificationFailureCode =
  | 'INVALID_JSON'
  | 'SCHEMA_MISMATCH'
  | 'CHECKSUM_MISMATCH'
  | 'ORG_MISMATCH'
  | 'BRANCH_MISMATCH'
  | 'SECTION_MISMATCH'
  | 'PERIOD_MISMATCH'
  | 'COUNT_MISMATCH'
  | 'RECORD_IDS_MISMATCH';

export type ArchiveVerificationResult =
  | {
      valid: true;
      bundle: ArchiveBundleV1;
      computedChecksumSha256: string;
      byteLength: number;
    }
  | {
      valid: false;
      code: ArchiveVerificationFailureCode;
      reason: string;
      computedChecksumSha256?: string;
    };

/** Compact Firestore index document stored in `archiveIndexes/{indexId}`. */
export interface ArchiveIndexRecord {
  id: string;
  orgId: string;
  orgName: string;
  branchId: string | null;
  branchName: string | null;
  sectionId: ArchiveSectionId;
  collections: string[];
  isMasterSnapshot: boolean;
  period: string;
  slotKey: string;
  driveFileId: string;
  driveFileName: string;
  driveFolderId: string;
  driveFolderPath: string;
  driveWebViewLink: string;
  status: 'verified';
  recordCount: number;
  recordIdsSha256: string;
  checksumSha256: string;
  fileSizeBytes: number;
  totals: ArchiveNumericTotals;
  schemaVersion: typeof ARCHIVE_SCHEMA_VERSION;
  trigger: ArchiveTriggerMode;
  lastRunId: string;
  verifiedAt: string;
  verifiedByUid: string;
  purgedCount: number;
  purgedAt?: string | null;
  purgeSkippedReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveErrorEntry {
  orgId: string;
  orgName: string;
  branchId?: string | null;
  sectionId?: ArchiveSectionId;
  period?: string;
  chunkKey?: string;
  phase: ArchiveFailurePhase;
  code: string;
  message: string;
  timestamp: string;
}

export interface ArchiveChunkResult {
  chunkKey: string;
  orgId: string;
  branchId: string | null;
  branchName: string | null;
  sectionId: ArchiveSectionId;
  period: string;
  status: ArchiveChunkStatus;
  recordCount: number;
  fileSizeBytes: number;
  driveFileId?: string;
  driveFileName?: string;
  driveWebViewLink?: string;
  checksumSha256?: string;
  indexPersisted: boolean;
  purgedCount: number;
  purgeSkippedReason?: string;
  errorPhase?: ArchiveFailurePhase;
  errorCode?: string;
  errorMessage?: string;
}

export interface ArchiveOrgResult {
  orgId: string;
  orgName: string;
  driveReadiness: ArchiveOrgDriveReadiness;
  status: ArchiveOrgOutcomeStatus;
  branchesCount: number;
  chunksTotal: number;
  chunksCompleted: number;
  chunksReused: number;
  chunksSkipped: number;
  chunksFailed: number;
  recordsArchived: number;
  filesUploaded: number;
  filesUpdated: number;
  filesReused: number;
  bytesArchived: number;
  recordsPurged: number;
  completedSections: ArchiveSectionId[];
  failedSections: ArchiveSectionId[];
  pendingNote?: string;
  chunks: ArchiveChunkResult[];
}

/** Compact Firestore run document stored in `archiveRuns/{runId}`. */
export interface ArchiveRunRecord {
  id: string;
  scope: 'platform' | 'organization';
  /** For `organization` runs, stores `orgId`; for `platform` runs, stores `'platform'`. */
  orgId: string;
  trigger: ArchiveTriggerMode;
  status: ArchiveRunStatus;
  actorUid: string;
  actorEmail: string;
  startedAt: string;
  finishedAt: string;
  purgeRequested: boolean;
  includeCurrentPeriod: boolean;
  orgsTotal: number;
  orgsArchived: number;
  orgsUpToDate: number;
  orgsAwaitingOwnerAuth: number;
  orgsDriveNotConnected: number;
  orgsFailed: number;
  branchesScanned: number;
  chunksTotal: number;
  chunksCompleted: number;
  chunksFailed: number;
  recordsArchived: number;
  filesUploaded: number;
  filesUpdated: number;
  filesReused: number;
  bytesArchived: number;
  recordsPurged: number;
  indexPersistenceUnavailable: boolean;
  rulesNotDeployedNotice?: string | null;
  orgResults: ArchiveOrgResult[];
  errors: ArchiveErrorEntry[];
  /** True when the run log itself was saved to Firestore `archiveRuns`. */
  persistedToFirestore?: boolean;
}

export interface ArchiveSchedulePolicy {
  orgId: string;
  autoArchiveOnPeriodClose: boolean;
  autoPeriodicEnabled: boolean;
  retentionDays: number;
  periodicIntervalHours: number;
  purgeVerifiedDetails: boolean;
  lastAutoRunAt: string | null;
  lastAutoRunStatus: ArchiveRunStatus | null;
  updatedAt: string;
  updatedByUid: string;
}

export interface ArchiveBackgroundCapability {
  trueClosedAppBackgroundAvailable: false;
  inSessionAutoArchiveAvailable: true;
  platformPlan: 'Firebase Spark (Free)';
  summary: LocalizedText;
  limitations: LocalizedText[];
  recommendedLowCostSolution: LocalizedText;
}

export interface ArchivePlanSectionSummary {
  sectionId: ArchiveSectionId;
  labels: LocalizedText;
  chunksCount: number;
  newOrChangedChunksCount: number;
  recordCount: number;
  estimatedBytes: number;
  isMasterSnapshot: boolean;
  purgeEligible: boolean;
}

export interface ArchivePlanOrgSummary {
  org: Organization;
  branches: Branch[];
  driveReadiness: ArchiveOrgDriveReadiness;
  driveReason: string;
  totalChunks: number;
  newOrChangedChunks: number;
  unchangedChunks: number;
  totalRecords: number;
  estimatedBytes: number;
  sections: ArchivePlanSectionSummary[];
  /** Built-ready bundles for chunks that need upload/update (skipped if already identical). */
  plannedChunks: Array<{
    chunkKey: string;
    section: ArchiveSectionDefinition;
    collected: ArchiveCollectedChunk;
    built: BuiltArchiveBundle;
    existingIndex: ArchiveIndexRecord | null;
    isUnchanged: boolean;
  }>;
}

export interface ArchivePreRunSummary {
  generatedAt: string;
  scope: 'platform' | 'organization';
  orgsTotal: number;
  orgsReady: number;
  orgsAwaitingOwnerAuth: number;
  orgsDriveNotConnected: number;
  branchesTotal: number;
  totalChunks: number;
  newOrChangedChunks: number;
  unchangedChunks: number;
  totalRecords: number;
  estimatedBytes: number;
  rulesNotDeployedForIndexRead: boolean;
  orgPlans: ArchivePlanOrgSummary[];
  scanErrors: ArchiveErrorEntry[];
}

export interface ArchiveProgressSnapshot {
  runId: string;
  phase: 'scanning' | 'archiving' | 'verifying' | 'indexing' | 'purging' | 'finalizing' | 'done';
  percent: number;
  completedChunks: number;
  totalChunks: number;
  failedChunks: number;
  currentOrgName?: string;
  currentBranchName?: string | null;
  currentSectionId?: ArchiveSectionId;
  currentPeriod?: string;
  recordsArchived: number;
  bytesArchived: number;
  message: string;
}

export interface ArchiveDriveUploadRequest {
  org: Organization;
  branch: Branch | null;
  section: ArchiveSectionDefinition;
  period: string;
  built: BuiltArchiveBundle;
  actor: ArchiveActorContext;
}

export interface ArchiveDriveUploadResult {
  fileId: string;
  fileName: string;
  folderId: string;
  folderPath: string;
  webViewLink: string;
  sizeBytes: number;
  /** True if an existing file with the exact same `slotKey` AND `checksumSha256` was reused. */
  reused: boolean;
  /** True if an existing file with the same `slotKey` was updated in place via PATCH (no duplicate). */
  updated: boolean;
}

export interface ArchiveStoragePort {
  /** Evaluates whether the current session holds a verified RAM Drive token for `org`'s owner. */
  checkOrgDriveReadiness: (params: {
    actor: ArchiveActorContext;
    org: Organization;
  }) => { readiness: ArchiveOrgDriveReadiness; reason: string };
  /** Uploads or idempotently reuses/updates the archive bundle in `org` owner's Google Drive. NEVER uses HTTP DELETE. */
  uploadBundle: (req: ArchiveDriveUploadRequest) => Promise<ArchiveDriveUploadResult>;
  /** Downloads raw bytes from `org` owner's Google Drive strictly by `fileId` for verification or retrieval. */
  downloadBundleBytes: (params: {
    actor: ArchiveActorContext;
    org: Organization;
    fileId: string;
    expectedSlotKey?: string;
  }) => Promise<Uint8Array>;
}

export interface ArchivePurgeResult {
  deleted: number;
  skippedReason?: 'rules_protected' | 'quota_blocked' | 'empty';
}

export interface ArchiveDataPort {
  /** Reads all target organizations (for platform scan). */
  listOrganizations: () => Promise<Organization[]>;
  /** Reads a single organization by ID. */
  getOrganization: (orgId: string) => Promise<Organization | null>;
  /** Reads all branches belonging to `orgId`. */
  listBranchesByOrg: (orgId: string) => Promise<Branch[]>;
  /** Reads all documents in a top-level collection where `orgId == targetOrgId`. */
  queryCollectionByOrg: (
    collectionName: string,
    orgId: string
  ) => Promise<Record<string, unknown>[]>;
  /** Reads a subcollection under a specific parent document (e.g. `purchases/p1/items`). */
  listSubcollectionDocs: (subcollectionPath: string) => Promise<Record<string, unknown>[]>;
  /** Lists compact archive indexes (optionally filtered by `orgId`). */
  listArchiveIndexes: (orgId?: string) => Promise<ArchiveIndexRecord[]>;
  /** Upserts a compact archive index document. Throws `ArchiveRulesNotDeployedError` on permission-denied. */
  saveArchiveIndex: (index: ArchiveIndexRecord) => Promise<void>;
  /** Lists recent compact archive runs (optionally filtered by `orgId`). */
  listArchiveRuns: (orgId?: string) => Promise<ArchiveRunRecord[]>;
  /** Saves a compact archive run log document. */
  saveArchiveRun: (run: ArchiveRunRecord) => Promise<void>;
  /** Loads per-org auto-archive policy (returns null if missing). */
  getArchivePolicy: (orgId: string) => Promise<ArchiveSchedulePolicy | null>;
  /** Saves per-org auto-archive policy. */
  saveArchivePolicy: (policy: ArchiveSchedulePolicy) => Promise<void>;
  /** Deletes verified eligible historical records. Must return `rules_protected` if Firestore rules forbid delete. */
  deleteArchivedRefs: (orgId: string, refs: ArchiveRecordRef[]) => Promise<ArchivePurgeResult>;
  /** Optional hook to invalidate RAM read caches after archival/purge. */
  invalidateOrgCache?: (orgId: string) => void;
  /** Optional quota guard check (returns true if currently in cooldown). */
  isQuotaBlocked?: () => boolean;
}

export class ArchiveRulesNotDeployedError extends Error {
  public readonly code = 'ARCHIVE_RULES_NOT_DEPLOYED';
  public readonly path: string;

  constructor(path: string, message?: string) {
    super(
      message ||
        `قواعد Firestore المنشورة لا تسمح بعد بالوصول إلى المسار (${path}). يرجى مراجعة ونشر ملف firestore.archive-engine.candidate.rules أولاً.`
    );
    this.name = 'ArchiveRulesNotDeployedError';
    this.path = path;
  }
}

export class ArchiveAccessError extends Error {
  public readonly code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'CROSS_ORG_FORBIDDEN' | 'INACTIVE_ACCOUNT';

  constructor(
    code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'CROSS_ORG_FORBIDDEN' | 'INACTIVE_ACCOUNT',
    message: string
  ) {
    super(message);
    this.name = 'ArchiveAccessError';
    this.code = code;
  }
}

export interface ArchiveRetrievedBundle {
  index: ArchiveIndexRecord;
  bundle: ArchiveBundleV1;
  verifiedAt: string;
  fromRamCache: boolean;
}

export type ArchiveReportMode =
  | 'overview'
  | 'organizations'
  | 'branches'
  | 'monthly'
  | 'yearly'
  | 'sales_expenses'
  | 'purchases'
  | 'payroll'
  | 'closings'
  | 'workers_employees';

export interface ArchiveReportFilter {
  orgId?: string;
  branchId?: string;
  sectionIds?: ArchiveSectionId[];
  /** Inclusive `YYYY-MM`. */
  fromPeriod?: string;
  /** Inclusive `YYYY-MM`. */
  toPeriod?: string;
  /** Free-text search matched against names, periods, and loaded bundle records. */
  searchQuery?: string;
}

export interface ArchiveReportBucketRow {
  key: string;
  label: string;
  subLabel?: string;
  archivesCount: number;
  recordsCount: number;
  totalBytes: number;
  cashSales: number;
  cardSales: number;
  totalSales: number;
  expenses: number;
  netPeriod: number;
  purchasesCount: number;
  purchasesTotal: number;
  purchasesVat: number;
  payrollRunsCount: number;
  payrollNet: number;
  payrollPaid: number;
  payrollRemaining: number;
  workersCount: number;
  employeesCount: number;
  closingsCount: number;
}

export interface ArchiveMatchedRecord {
  indexId: string;
  orgId: string;
  orgName: string;
  branchId: string | null;
  branchName: string | null;
  sectionId: ArchiveSectionId;
  period: string;
  recordId: string;
  record: Record<string, unknown>;
}

export interface ArchiveAggregatedReport {
  generatedAt: string;
  filter: ArchiveReportFilter;
  matchedIndexesCount: number;
  totalRecords: number;
  totalBytes: number;
  totalPurgedRecords: number;
  salesAndExpenses: {
    closingsCount: number;
    morningCount: number;
    eveningCount: number;
    cashSales: number;
    cardSales: number;
    totalSales: number;
    expenses: number;
    remainingInBox: number;
    netPeriod: number;
  };
  purchases: {
    count: number;
    subtotal: number;
    vat: number;
    total: number;
    itemsCount: number;
    cashTotal: number;
    cardTotal: number;
    bankTransferTotal: number;
    creditTotal: number;
  };
  payroll: {
    runsCount: number;
    itemsCount: number;
    paymentsCount: number;
    totalBaseSalary: number;
    totalAdditions: number;
    totalAdvances: number;
    totalNet: number;
    totalPaid: number;
    totalRemaining: number;
  };
  workersAndEmployees: {
    workersSnapshotsRecords: number;
    employeesSnapshotsRecords: number;
    suppliersSnapshotsRecords: number;
    advancesCount: number;
    advancesAmount: number;
    additionsCount: number;
  };
  byOrganization: ArchiveReportBucketRow[];
  byBranch: ArchiveReportBucketRow[];
  byMonth: ArchiveReportBucketRow[];
  byYear: ArchiveReportBucketRow[];
  matchedRecords: ArchiveMatchedRecord[];
}
