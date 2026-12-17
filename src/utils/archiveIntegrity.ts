/**
 * Pure Deterministic Integrity & Utility Helpers for the Central Archive Engine
 * -------------------------------------------------------------------
 * Zero Firebase / DOM / browser-storage dependencies so that identical logic
 * executes in both the React browser runtime and Node.js unit/integration tests.
 */

import {
  ARCHIVE_SCHEMA_VERSION,
  ArchiveBackgroundCapability,
  ArchiveBundleV1,
  ArchiveLanguage,
  ArchiveNumericTotals,
  ArchiveSectionId,
  ArchiveTriggerMode,
  ArchiveVerificationResult,
  BuiltArchiveBundle,
  LocalizedText,
} from '../types/archive';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

/** Picks the right localized string with Arabic fallback. */
export function pickLocalized(text: LocalizedText, lang: ArchiveLanguage): string {
  return text[lang] || text.ar;
}

/** Rounds a numeric amount safely to 2 decimal places (halala precision). */
export function round2(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/** Extracts a finite non-NaN number or returns 0. */
export function safeNum(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
}

/** Converts a Firestore Timestamp, Date, epoch number, or ISO string into a stable ISO-8601 string. */
export function normalizeTimestampToIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed}T00:00:00.000Z`;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : trimmed;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'object') {
    const maybe = value as {
      toDate?: () => Date;
      seconds?: number;
      nanoseconds?: number;
      _seconds?: number;
      _nanoseconds?: number;
    };
    if (typeof maybe.toDate === 'function') {
      try {
        const d = maybe.toDate();
        if (d instanceof Date && Number.isFinite(d.getTime())) return d.toISOString();
      } catch {
        // fall through
      }
    }
    const secs = typeof maybe.seconds === 'number' ? maybe.seconds : maybe._seconds;
    const nanos = typeof maybe.nanoseconds === 'number' ? maybe.nanoseconds : maybe._nanoseconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      const ms = secs * 1000 + Math.floor((typeof nanos === 'number' ? nanos : 0) / 1_000_000);
      return new Date(ms).toISOString();
    }
  }
  return null;
}

/**
 * Recursively normalizes any record into a deterministic JSON-safe value:
 *   - Converts Firestore Timestamps & Dates to ISO strings
 *   - Sorts object keys lexicographically
 *   - Strips `undefined` values & functions
 *   - Replaces non-finite numbers (`NaN`, `Infinity`) with `null`
 */
export function normalizeForCanonicalJson(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return null;
  const t = typeof value;
  if (t === 'boolean' || t === 'string') return value;
  if (t === 'number') return Number.isFinite(value as number) ? value : null;
  if (t === 'bigint') return (value as bigint).toString();
  if (t !== 'object') return null;

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  const maybeTs = value as { toDate?: unknown; seconds?: unknown; _seconds?: unknown };
  if (
    typeof maybeTs.toDate === 'function' ||
    (typeof maybeTs.seconds === 'number' && Object.keys(value as object).length <= 3) ||
    (typeof maybeTs._seconds === 'number' && Object.keys(value as object).length <= 3)
  ) {
    const iso = normalizeTimestampToIso(value);
    if (iso !== null) return iso;
  }

  if (value instanceof Uint8Array) {
    let hex = '';
    for (let i = 0; i < value.length; i += 1) {
      hex += value[i].toString(16).padStart(2, '0');
    }
    return { _bytesHex: hex };
  }

  if (seen.has(value as object)) return '[Circular]';
  seen.add(value as object);

  if (Array.isArray(value)) {
    const out = value.map((item) => normalizeForCanonicalJson(item, seen));
    seen.delete(value as object);
    return out;
  }

  const input = value as Record<string, unknown>;
  const keys = Object.keys(input).sort();
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const v = input[key];
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    out[key] = normalizeForCanonicalJson(v, seen);
  }
  seen.delete(value as object);
  return out;
}

/** Deterministic sorted-key JSON serialization. */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(normalizeForCanonicalJson(value));
}

/** Computes lowercase hex SHA-256 using standard Web Crypto (browser & Node 19+). */
export async function computeSha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('واجهة التشفير الآمن (Web Crypto SHA-256) غير متاحة في بيئة التشغيل الحالية.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/** Defensively strips any sensitive OAuth token fields if ever encountered on a record. */
const FORBIDDEN_TOKEN_KEY_PATTERN = /(access_?token|refresh_?token|id_?token|client_?secret|passwordHash|privateKey)/i;

export function sanitizeRecordForArchive(record: Record<string, unknown>): Record<string, unknown> {
  const normalized = normalizeForCanonicalJson(record) as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(normalized)) {
    if (FORBIDDEN_TOKEN_KEY_PATTERN.test(key)) continue;
    const val = normalized[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      clean[key] = sanitizeRecordForArchive(val as Record<string, unknown>);
    } else if (Array.isArray(val)) {
      clean[key] = val.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeRecordForArchive(item as Record<string, unknown>)
          : item
      );
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

/** Sanitizes a path/ID segment to strict `[a-zA-Z0-9_-]`. */
export function sanitizeIdSegment(raw: string, maxLen = 40): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'x').slice(0, maxLen);
}

/** Deterministic chunk key identifying `(orgId, branchId || 'org', sectionId, period)`. */
export function buildArchiveChunkKey(params: {
  orgId: string;
  branchId: string | null;
  sectionId: ArchiveSectionId;
  period: string;
}): string {
  return `${params.orgId}::${params.branchId || 'org'}::${params.sectionId}::${params.period}`;
}

/**
 * Deterministic slot key (stored in Google Drive `appProperties.archiveSlotKey`).
 * Bounded to <= 40 ASCII chars so Drive `appProperties` (124-byte key+value limit) always passes.
 */
export async function buildArchiveSlotKey(chunkKey: string): Promise<string> {
  const hash = await computeSha256Hex(`al_eqfal:archive_slot:v1:${chunkKey}`);
  return `slot_${hash.slice(0, 32)}`;
}

/**
 * Deterministic Firestore document ID for `archiveIndexes/{indexId}`.
 * Guaranteed to match `^[a-zA-Z0-9_-]{1,128}$` even when IDs contain Unicode or are long.
 */
export async function buildArchiveIndexId(params: {
  orgId: string;
  branchId: string | null;
  sectionId: ArchiveSectionId;
  period: string;
}): Promise<string> {
  const chunkKey = buildArchiveChunkKey(params);
  const hash = await computeSha256Hex(`al_eqfal:archive_idx:v1:${chunkKey}`);
  const orgSeg = sanitizeIdSegment(params.orgId, 20);
  const secSeg = sanitizeIdSegment(params.sectionId, 18);
  const perSeg = sanitizeIdSegment(params.period, 10);
  return `arch_${orgSeg}_${secSeg}_${perSeg}_${hash.slice(0, 16)}`;
}

/** Builds a clean, collision-free, human-readable `.json` filename for Google Drive. */
export function buildArchiveFileName(params: {
  orgId: string;
  branchCodeOrOrg: string;
  sectionId: ArchiveSectionId;
  period: string;
}): string {
  const orgSeg = sanitizeIdSegment(params.orgId, 24);
  const brSeg = sanitizeIdSegment(params.branchCodeOrOrg, 20);
  const secSeg = sanitizeIdSegment(params.sectionId, 24);
  const perSeg = sanitizeIdSegment(params.period, 10);
  return `aleqfal_${orgSeg}_${brSeg}_${secSeg}_${perSeg}.json`;
}

/** Builds a canonical archive bundle, UTF-8 bytes, and deterministic SHA-256 digest. */
export async function buildArchiveBundle(params: {
  orgId: string;
  orgName: string;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  sectionId: ArchiveSectionId;
  collections: readonly string[];
  isMasterSnapshot: boolean;
  period: string;
  trigger: ArchiveTriggerMode;
  records: Record<string, unknown>[];
  totals: ArchiveNumericTotals;
  generatedAt?: string;
}): Promise<BuiltArchiveBundle> {
  const sanitizedRecords = params.records.map((rec, idx) => {
    const clean = sanitizeRecordForArchive(rec);
    if (typeof clean.id !== 'string' || !clean.id.trim()) {
      clean.id = `rec_${idx}`;
    }
    return clean;
  });

  // Sort records deterministically by `id` (then canonical JSON as tiebreaker)
  sanitizedRecords.sort((a, b) => {
    const idA = String(a.id || '');
    const idB = String(b.id || '');
    if (idA !== idB) return idA < idB ? -1 : 1;
    const ja = canonicalJsonStringify(a);
    const jb = canonicalJsonStringify(b);
    return ja < jb ? -1 : ja > jb ? 1 : 0;
  });

  const recordIds = sanitizedRecords.map((r) => String(r.id));
  const chunkKey = buildArchiveChunkKey({
    orgId: params.orgId,
    branchId: params.branchId,
    sectionId: params.sectionId,
    period: params.period,
  });
  const slotKey = await buildArchiveSlotKey(chunkKey);
  const indexId = await buildArchiveIndexId({
    orgId: params.orgId,
    branchId: params.branchId,
    sectionId: params.sectionId,
    period: params.period,
  });

  // Compute content digest independent of `generatedAt` / `trigger` so re-running
  // unchanged data produces an identical checksum and avoids duplicate uploads!
  const contentPayloadForChecksum = {
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    slotKey,
    orgId: params.orgId,
    branchId: params.branchId,
    sectionId: params.sectionId,
    collections: [...params.collections].sort(),
    isMasterSnapshot: params.isMasterSnapshot,
    period: params.period,
    recordCount: sanitizedRecords.length,
    recordIds,
    totals: params.totals,
    records: sanitizedRecords,
  };
  const checksumSha256 = await computeSha256Hex(canonicalJsonStringify(contentPayloadForChecksum));

  const bundle: ArchiveBundleV1 = {
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    bundleId: `${indexId}_${checksumSha256.slice(0, 10)}`,
    slotKey,
    orgId: params.orgId,
    orgName: params.orgName,
    branchId: params.branchId,
    branchName: params.branchName,
    branchCode: params.branchCode,
    sectionId: params.sectionId,
    collections: [...params.collections].sort(),
    isMasterSnapshot: params.isMasterSnapshot,
    period: params.period,
    trigger: params.trigger,
    generatedAt: params.generatedAt || new Date().toISOString(),
    recordCount: sanitizedRecords.length,
    recordIds,
    totals: params.totals,
    records: sanitizedRecords,
  };

  const serialized = canonicalJsonStringify(bundle);
  const bytes = textEncoder.encode(serialized);
  const fileName = buildArchiveFileName({
    orgId: params.orgId,
    branchCodeOrOrg: params.branchCode || params.branchId || 'org',
    sectionId: params.sectionId,
    period: params.period,
  });

  return {
    bundle,
    bytes,
    byteLength: bytes.byteLength,
    checksumSha256,
    slotKey,
    clientUploadKey: `${slotKey}_${checksumSha256.slice(0, 16)}`,
    indexId,
    fileName,
  };
}

/** Computes the SHA-256 fingerprint of a sorted list of record IDs. */
export async function computeRecordIdsSha256(recordIds: readonly string[]): Promise<string> {
  const sorted = [...recordIds].sort();
  return computeSha256Hex(JSON.stringify(sorted));
}

/** Recomputes the content checksum of a parsed `ArchiveBundleV1` (ignoring `generatedAt`/`trigger`). */
export async function computeBundleContentChecksum(bundle: ArchiveBundleV1): Promise<string> {
  const contentPayload = {
    schemaVersion: bundle.schemaVersion,
    slotKey: bundle.slotKey,
    orgId: bundle.orgId,
    branchId: bundle.branchId ?? null,
    sectionId: bundle.sectionId,
    collections: Array.isArray(bundle.collections) ? [...bundle.collections].sort() : [],
    isMasterSnapshot: Boolean(bundle.isMasterSnapshot),
    period: bundle.period,
    recordCount: bundle.recordCount,
    recordIds: Array.isArray(bundle.recordIds) ? bundle.recordIds : [],
    totals: bundle.totals || {},
    records: Array.isArray(bundle.records) ? bundle.records : [],
  };
  return computeSha256Hex(canonicalJsonStringify(contentPayload));
}

/**
 * Mandatory Step 5 integrity verification (and retrieval tampering detection).
 * Checks: valid UTF-8 JSON, schemaVersion, orgId, branchId, sectionId, period,
 * recordCount, exact sorted recordIds (and records[].id consistency), AND SHA-256 checksum.
 */
export async function verifyArchiveBundleBytes(
  downloadedBytes: Uint8Array,
  expected: {
    orgId: string;
    branchId: string | null;
    sectionId: ArchiveSectionId;
    period: string;
    recordCount: number;
    checksumSha256: string;
    recordIds?: readonly string[];
    recordIdsSha256?: string;
  }
): Promise<ArchiveVerificationResult> {
  if (!(downloadedBytes instanceof Uint8Array) || downloadedBytes.byteLength === 0) {
    return {
      valid: false,
      code: 'INVALID_JSON',
      reason: 'الملف المسترجع من Google Drive فارغ أو غير صالح.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(downloadedBytes));
  } catch (err) {
    return {
      valid: false,
      code: 'INVALID_JSON',
      reason: `تعذر تحليل ملف الأرشيف كـ JSON صالح: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      code: 'SCHEMA_MISMATCH',
      reason: 'بنية ملف الأرشيف غير صالحة (ليس كائن JSON).',
    };
  }

  const bundle = parsed as ArchiveBundleV1;
  if (bundle.schemaVersion !== ARCHIVE_SCHEMA_VERSION) {
    return {
      valid: false,
      code: 'SCHEMA_MISMATCH',
      reason: `إصدار مخطط الأرشيف غير مطابق (المتوقع ${ARCHIVE_SCHEMA_VERSION} والمقروء ${String(bundle.schemaVersion)}).`,
    };
  }

  if (bundle.orgId !== expected.orgId) {
    return {
      valid: false,
      code: 'ORG_MISMATCH',
      reason: `رفض عزل المؤسسات: معرّف المؤسسة داخل ملف الأرشيف (${String(bundle.orgId)}) لا يطابق المؤسسة المتوقعة (${expected.orgId}).`,
    };
  }

  if ((bundle.branchId ?? null) !== (expected.branchId ?? null)) {
    return {
      valid: false,
      code: 'BRANCH_MISMATCH',
      reason: `معرّف الفرع داخل ملف الأرشيف (${String(bundle.branchId)}) لا يطابق المتوقع (${String(expected.branchId)}).`,
    };
  }

  if (bundle.sectionId !== expected.sectionId) {
    return {
      valid: false,
      code: 'SECTION_MISMATCH',
      reason: `القسم داخل ملف الأرشيف (${String(bundle.sectionId)}) لا يطابق المتوقع (${expected.sectionId}).`,
    };
  }

  if (bundle.period !== expected.period) {
    return {
      valid: false,
      code: 'PERIOD_MISMATCH',
      reason: `الفترة داخل ملف الأرشيف (${String(bundle.period)}) لا تطابق المتوقع (${expected.period}).`,
    };
  }

  if (
    !Array.isArray(bundle.records) ||
    !Array.isArray(bundle.recordIds) ||
    bundle.recordCount !== expected.recordCount ||
    bundle.records.length !== expected.recordCount ||
    bundle.recordIds.length !== expected.recordCount
  ) {
    return {
      valid: false,
      code: 'COUNT_MISMATCH',
      reason: `عدد السجلات غير مطابق (المتوقع ${expected.recordCount}، داخل الملف ${Array.isArray(bundle.records) ? bundle.records.length : 'غير صالح'}).`,
    };
  }

  const actualRecordIds = bundle.records.map((r) => String((r as Record<string, unknown>)?.id ?? ''));
  for (let i = 0; i < actualRecordIds.length; i += 1) {
    if (actualRecordIds[i] !== bundle.recordIds[i]) {
      return {
        valid: false,
        code: 'RECORD_IDS_MISMATCH',
        reason: `عدم تطابق بين قائمة معرّفات السجلات (recordIds) ومعرّف السجل رقم ${i + 1}.`,
      };
    }
  }

  if (expected.recordIds) {
    if (expected.recordIds.length !== bundle.recordIds.length) {
      return {
        valid: false,
        code: 'RECORD_IDS_MISMATCH',
        reason: 'طول قائمة معرّفات السجلات لا يطابق المتوقع.',
      };
    }
    for (let i = 0; i < expected.recordIds.length; i += 1) {
      if (expected.recordIds[i] !== bundle.recordIds[i]) {
        return {
          valid: false,
          code: 'RECORD_IDS_MISMATCH',
          reason: `تعارض في معرّف السجل عند الموضع ${i + 1} (المتوقع ${expected.recordIds[i]} والمقروء ${bundle.recordIds[i]}).`,
        };
      }
    }
  }

  if (expected.recordIdsSha256) {
    const actualIdsHash = await computeRecordIdsSha256(bundle.recordIds);
    if (actualIdsHash !== expected.recordIdsSha256) {
      return {
        valid: false,
        code: 'RECORD_IDS_MISMATCH',
        reason: 'بصمة قائمة معرّفات السجلات (recordIdsSha256) غير مطابقة للفهرس المعتمد.',
      };
    }
  }

  const computedChecksumSha256 = await computeBundleContentChecksum(bundle);
  if (computedChecksumSha256 !== expected.checksumSha256) {
    return {
      valid: false,
      code: 'CHECKSUM_MISMATCH',
      reason: `فشل التحقق من بصمة SHA-256 (المتوقعة ${expected.checksumSha256.slice(0, 12)}… والمقروءة ${computedChecksumSha256.slice(0, 12)}…). قد يكون الملف تالفاً أو مُعدّلاً.`,
      computedChecksumSha256,
    };
  }

  return {
    valid: true,
    bundle,
    computedChecksumSha256,
    byteLength: downloadedBytes.byteLength,
  };
}

/** Returns `YYYY-MM` in UTC for a given Date. */
export function toYearMonth(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** Extracts `YYYY-MM` from an explicit `yearMonth`, ISO date, ISO timestamp, or Firestore Timestamp. */
export function extractYearMonthFromValue(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) return trimmed;
    if (/^\d{4}-(0[1-9]|1[0-2])-\d{2}/.test(trimmed)) return trimmed.slice(0, 7);
  }
  const iso = normalizeTimestampToIso(value);
  if (iso && /^\d{4}-(0[1-9]|1[0-2])/.test(iso)) return iso.slice(0, 7);
  return null;
}

/** Returns true if `yearMonth` (`YYYY-MM`) is strictly earlier than `now`'s `YYYY-MM`. */
export function isPeriodClosed(yearMonth: string, now = new Date()): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) return false;
  return yearMonth < toYearMonth(now);
}

/** Computes cutoff Date = `now - retentionDays`. */
export function resolveArchiveEligibilityCutoff(retentionDays: number, now = new Date()): Date {
  const safeDays = Math.max(0, Math.min(3650, Math.floor(safeNum(retentionDays))));
  return new Date(now.getTime() - safeDays * 86_400_000);
}

/** Returns true if a record's period should be included in the archive run. */
export function isPeriodEligibleForArchive(params: {
  period: string;
  now: Date;
  includeCurrentPeriod: boolean;
  targetPeriods?: string[];
}): boolean {
  const { period, now, includeCurrentPeriod, targetPeriods } = params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return false;
  if (targetPeriods && targetPeriods.length > 0) {
    return targetPeriods.includes(period);
  }
  if (includeCurrentPeriod) return true;
  return isPeriodClosed(period, now);
}

/**
 * Returns true if a historical detail record is safe to purge from Firestore
 * (strictly earlier than current month AND older than the retention cutoff).
 */
export function isRecordPastPurgeCutoff(params: {
  period: string;
  recordDateIso?: string | null;
  retentionDays: number;
  now: Date;
}): boolean {
  if (!isPeriodClosed(params.period, params.now)) return false;
  const cutoff = resolveArchiveEligibilityCutoff(params.retentionDays, params.now);
  if (params.recordDateIso) {
    const parsed = Date.parse(params.recordDateIso);
    if (Number.isFinite(parsed)) {
      return parsed <= cutoff.getTime();
    }
  }
  // Fallback: end of `period` month must be <= cutoff
  const [yStr, mStr] = params.period.split('-');
  const endOfMonthMs = Date.UTC(Number(yStr), Number(mStr), 0, 23, 59, 59, 999);
  return endOfMonthMs <= cutoff.getTime();
}

/** Formats byte counts cleanly for `ar` / `en` / `ur`. */
export function formatBytes(bytes: number, lang: ArchiveLanguage = 'ar'): string {
  const safe = Math.max(0, safeNum(bytes));
  const units: Record<ArchiveLanguage, string[]> = {
    ar: ['بايت', 'ك.ب', 'م.ب', 'ج.ب'],
    en: ['B', 'KB', 'MB', 'GB'],
    ur: ['بائٹس', 'KB', 'MB', 'GB'],
  };
  const labels = units[lang] || units.ar;
  if (safe < 1024) return `${Math.round(safe)} ${labels[0]}`;
  let val = safe / 1024;
  let idx = 1;
  while (val >= 1024 && idx < labels.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${labels[idx]}`;
}

/** Generates a compact, Firestore-safe unique run ID sorted naturally with timestamp prefix. */
export function buildArchiveRunId(now = new Date()): string {
  const ts = now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  let rand = '';
  if (globalThis.crypto?.getRandomValues) {
    const buf = new Uint8Array(5);
    globalThis.crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length; i += 1) {
      rand += buf[i].toString(16).padStart(2, '0');
    }
  } else {
    rand = Math.random().toString(16).slice(2, 12).padEnd(10, '0');
  }
  return `run_${ts}_${rand}`;
}

/**
 * Honest capability descriptor describing Firebase Spark + GIS OAuth constraints
 * for background archiving and cross-organization Drive uploads.
 */
export function getArchiveBackgroundCapability(): ArchiveBackgroundCapability {
  return {
    trueClosedAppBackgroundAvailable: false,
    inSessionAutoArchiveAvailable: true,
    platformPlan: 'Firebase Spark (Free)',
    summary: {
      ar: 'تعمل الأرشفة التلقائية حالياً أثناء فتح جلسة مالك المؤسسة (عند اعتماد الإقفالات/الرواتب أو دورياً عند انتهاء الفاصل الزمني مع تفويض Google Drive النشط في الذاكرة). أما الأرشفة الخلفية الحقيقية والتطبيق مغلق تماماً فلا تتوفر في باقة Firebase Spark المجانية.',
      en: 'Automatic archiving currently runs while the organization owner has an active session (on period approval or periodically when due, with an active in-memory Google Drive authorization). True background archiving while the app is completely closed is not supported on the free Firebase Spark plan.',
      ur: 'خودکار آرکائیونگ فی الحال صرف اس وقت چلتی ہے جب ادارے کے مالک کا سیشن کھلا ہو (مدت کی منظوری پر یا مقررہ وقفے کے بعد فعال میموری Google Drive اجازت کے ساتھ)۔ ایپ مکمل بند ہونے پر پس منظر میں حقیقی آرکائیونگ مفت Firebase Spark پلان پر دستیاب نہیں ہے۔',
    },
    limitations: [
      {
        ar: 'باقة Firebase Spark لا تدعم تشغيل الدوال السحابية المجدولة (Cloud Scheduler / onSchedule) أو حفظ رموز التحديث في Secret Manager أو الاتصالات الصادرة إلى Google APIs.',
        en: 'Firebase Spark does not support scheduled Cloud Functions (Cloud Scheduler / onSchedule), Secret Manager token storage, or outbound networking to Google APIs.',
        ur: 'Firebase Spark شیڈولڈ کلاؤڈ فنکشنز (onSchedule)، Secret Manager، یا بیرونی Google API کالز کی سہولت نہیں دیتا۔',
      },
      {
        ar: 'يعتمد ربط Google Drive الحالي على تفويض المتصفح GIS (بنطاق drive.file) المحفوظ في الذاكرة العشوائية RAM فقط دون رموز تحديث (Refresh Tokens) في Firestore لحماية خصوصية كل مالك مؤسسة.',
        en: 'Google Drive uses browser GIS OAuth (drive.file scope) held strictly in RAM with no refresh tokens stored in Firestore, protecting every organization owner’s privacy.',
        ur: 'موجودہ Google Drive کنکشن براؤزر GIS OAuth (drive.file) استعمال کرتا ہے جو صرف RAM میں رہتا ہے اور Firestore میں کوئی ریفریش ٹوکن محفوظ نہیں کیا جاتا۔',
      },
      {
        ar: 'لا يملك مدير المنصة العام (Super Admin) رموز دخول لـ Google Drive الخاص بملاك المؤسسات الأخرى؛ لذا عند ضغط «أرشفة المنصة بالكامل» تُؤرشف فوراً المؤسسات المملوكة للجلسة المفوّضة، وتُصنّف بقية المؤسسات بصدق كـ «بانتظار تفويض المالك» دون أي رفع وهمي أو رفع إلى حساب آخر أو حذف للبيانات.',
        en: 'The Super Admin does not hold Drive OAuth tokens for other organization owners. Running "Archive Entire Platform" immediately archives organizations authorized in the active session and honestly marks others as "Awaiting Owner Drive Auth" without faking uploads, mixing Drives, or deleting data.',
        ur: 'سپر ایڈمن کے پاس دیگر اداروں کے مالکان کے Google Drive ٹوکنز نہیں ہوتے۔ «پورا پلیٹ فارم آرکائیو کریں» چلانے پر فعال سیشن سے مجاز ادارے فوراً آرکائیو ہوتے ہیں اور باقی کو ایمانداری سے «مالک کی Drive اجازت کے منتظر» دکھایا جاتا ہے۔',
      },
    ],
    recommendedLowCostSolution: {
      ar: 'أقل حل آمن وتكلفة لتفعيل الأرشفة الخلفية والتطبيق مغلق: الترقية لاحقاً إلى باقة Firebase Blaze (الدفع حسب الاستخدام مع بقاء نفس الحصة المجانية — غالباً 0 إلى 2 دولار شهرياً للمؤسسات الصغيرة) + دالة Cloud Functions v2 مجدولة (onSchedule) + مسار OAuth Authorization Code خادمي مع تشفير رموز تحديث كل مالك داخل Google Cloud Secret Manager (KMS). البديل الأقل تكلفة: GitHub Actions مجانية مجدولة تستدعي خدمة Cloud Run مصغّرة مع Secret Manager.',
      en: 'Lowest-cost safe option for true closed-app background archiving: later upgrading to Firebase Blaze (pay-as-you-go with the same free tier — typically $0–$2/month for small orgs) + a scheduled Cloud Functions v2 job (onSchedule) + server-side OAuth Authorization Code flow storing each owner’s encrypted refresh token in Google Cloud Secret Manager (KMS). Alternative: free-tier scheduled GitHub Actions invoking a minimal Cloud Run worker with Secret Manager.',
      ur: 'ایپ بند ہونے پر محفوظ اور کم خرچ پس منظر آرکائیونگ کا بہترین حل: بعد میں Firebase Blaze پلان (استعمال کے مطابق ادائیگی، عموماً 0 تا 2 ڈالر ماہانہ) + شیڈولڈ Cloud Functions v2 (onSchedule) + سرور سائیڈ OAuth Authorization Code فلو جس میں ہر مالک کا انکرپٹڈ ریفریش ٹوکن Google Cloud Secret Manager (KMS) میں محفوظ ہو۔',
    },
  };
}

/** Strict HTML escaping for safe hidden-iframe printing (zero raw HTML injection). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Validates that a Google Drive link uses strict HTTPS drive.google.com file/folder paths (blocks javascript:/data:/phishing URLs). */
export function isSafeDriveWebViewLink(url?: string | null): boolean {
  if (!url || typeof url !== 'string' || url.length > 500) return false;
  return /^https:\/\/drive\.google\.com\/(file\/d\/|drive\/folders\/|drive\/u\/\d+\/folders\/|open\?id=)/.test(
    url
  );
}

/** Formats a currency/number cleanly for reports. */
export function formatAmount(value: number, lang: ArchiveLanguage = 'ar'): string {
  const safe = round2(value);
  const locale = lang === 'ar' ? 'ar-SA' : lang === 'ur' ? 'ur-PK' : 'en-US';
  return safe.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
