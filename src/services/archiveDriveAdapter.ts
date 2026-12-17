/**
 * Per-Organization Owner Google Drive Adapter — الإقفال | AL EQFAL
 * -------------------------------------------------------------------
 * Implements `ArchiveStoragePort` directly on top of the existing GIS OAuth
 * (`drive.file`, RAM-only) and Unified Drive primitives without modifying any
 * legacy or v3 daily folder hierarchy.
 *
 * Archive folder hierarchy inside EACH organization owner's Google Drive:
 *   <Org Root>
 *     └── الأرشيف الشامل
 *           └── <Branch Name - Code | المؤسسة>
 *                 └── <Section Folder Name>
 *                       └── <YYYY>
 *                             └── <MM>
 *                                   └── aleqfal_<org>_<branch>_<section>_<YYYY-MM>.json
 *
 * Security invariants:
 *   - ZERO HTTP deletion verbs (never removes any Drive file or folder).
 *   - ZERO OAuth tokens stored in Firestore, localStorage, sessionStorage, or IndexedDB.
 *   - Strictly restricted to the active organization owner (`role === 'manager'`,
 *     `uid === org.ownerId`, `actor.orgId === org.id`, verified RAM session).
 *   - Cross-organization uploads or downloads are unconditionally rejected.
 *   - Idempotent uploads keyed by `archiveSlotKey` + `checksumSha256`:
 *       * Exact match (same slotKey + checksumSha256) -> REUSE existing file (0 duplicates).
 *       * Same slotKey, updated checksumSha256 -> PATCH existing file in place (0 duplicates).
 *       * No match -> POST new file.
 */

import type { Branch, Organization } from '../types';
import {
  ARCHIVE_ORG_LEVEL_FOLDER_NAME,
  ARCHIVE_ROOT_FOLDER_NAME,
  ArchiveAccessError,
  ArchiveActorContext,
  ArchiveDriveUploadRequest,
  ArchiveDriveUploadResult,
  ArchiveOrgDriveReadiness,
  ArchiveStoragePort,
} from '../types/archive';
import { UnifiedDriveActorContext, UnifiedDriveError } from '../types/unifiedDrive';
import {
  assertDriveSessionMatchesAccount,
  DriveTokenSession,
  ensureDriveFolder,
  getActiveDriveSession,
} from './driveService';
import {
  assertUnifiedDriveAccess,
  buildUnifiedBranchFolderName,
  downloadUnifiedDriveFile,
  ensureUnifiedOrgRootFolder,
} from './unifiedDriveService';
import { isSafeDriveWebViewLink } from '../utils/archiveIntegrity';

const DRIVE_FILES_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const ARCHIVE_FILE_FIELDS = 'id,name,mimeType,size,trashed,parents,webViewLink,appProperties';
const DEFAULT_DRIVE_TIMEOUT_MS = 45_000;

export interface ArchiveDriveHttpError extends Error {
  code: string;
  httpStatus?: number;
}

function makeDriveError(code: string, message: string, httpStatus?: number): ArchiveDriveHttpError {
  const err = new Error(message) as ArchiveDriveHttpError;
  err.name = 'ArchiveDriveError';
  err.code = code;
  err.httpStatus = httpStatus;
  return err;
}

function escapeDriveQueryValue(raw: string): string {
  return String(raw || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Google Drive API v3 enforces a 124-byte UTF-8 limit for `key + value` inside `appProperties`.
 * Never silently truncate tenant/branch identifiers because truncation breaks exact cross-org matching.
 */
function assertDriveAppPropertyFits(key: string, value: string): string {
  const trimmed = String(value || '').trim();
  const byteLength = new TextEncoder().encode(`${key}${trimmed}`).byteLength;
  if (!trimmed || byteLength > 124) {
    throw makeDriveError(
      'INVALID_INPUT',
      `معرّف (${key}) غير صالح أو يتجاوز الحد المسموح به في خصائص Google Drive (124 بايت).`
    );
  }
  return trimmed;
}

function toUnifiedActor(actor: ArchiveActorContext): UnifiedDriveActorContext {
  if (!actor.role || !actor.orgId) {
    throw new ArchiveAccessError(
      'FORBIDDEN',
      'عمليات Google Drive للأرشفة محصورة بحساب مالك المؤسسة النشط المرتبط بنفس المؤسسة.'
    );
  }
  return {
    uid: actor.uid,
    orgId: actor.orgId,
    role: actor.role,
    isActive: actor.isActive,
    displayName: actor.displayName,
    email: actor.email,
    googleUid: actor.googleUid,
  };
}

function buildMultipartBody(params: {
  metadata: Record<string, unknown>;
  contentBytes: Uint8Array;
  mimeType: string;
}): { boundary: string; body: Uint8Array } {
  const boundary = `aleqfal_arch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(params.metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${params.mimeType}\r\n\r\n`
  );
  const tail = enc.encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.byteLength + params.contentBytes.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(params.contentBytes, head.byteLength);
  body.set(tail, head.byteLength + params.contentBytes.byteLength);
  return { boundary, body };
}

async function driveFetch(params: {
  url: string;
  method: 'GET' | 'POST' | 'PATCH';
  token: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  timeoutMs?: number;
}): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => controller.abort(), params.timeoutMs ?? DEFAULT_DRIVE_TIMEOUT_MS)
      : null;

  try {
    const res = await fetch(params.url, {
      method: params.method,
      headers: {
        Authorization: `Bearer ${params.token}`,
        ...(params.headers || {}),
      },
      body: params.body,
      signal: controller?.signal,
    });
    if (!res.ok) {
      let detail = '';
      try {
        const text = await res.text();
        detail = text.slice(0, 300);
      } catch {
        // ignore body read error
      }
      if (res.status === 401) {
        throw makeDriveError(
          'OAUTH_EXPIRED_OR_INVALID',
          'انتهت صلاحية تفويض Google Drive المؤقت في الجلسة. يرجى إعادة تفويض حساب مالك المؤسسة والمحاولة مجدداً.',
          401
        );
      }
      if (res.status === 403) {
        throw makeDriveError(
          'OAUTH_SCOPE_OR_PERMISSION_DENIED',
          `رفض Google Drive الطلب (403). تأكد من أن الحساب المفوّض هو مالك المؤسسة بنطاق drive.file. ${detail}`,
          403
        );
      }
      throw makeDriveError(
        'DRIVE_API_ERROR',
        `فشل اتصال Google Drive (${res.status}). ${detail}`,
        res.status
      );
    }
    return res;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as ArchiveDriveHttpError).name === 'ArchiveDriveError') {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw makeDriveError('NETWORK_TIMEOUT', 'انتهت مهلة الاتصال بـ Google Drive أثناء عملية الأرشفة.');
    }
    throw makeDriveError(
      'NETWORK_ERROR',
      `انقطع الاتصال أو تعذر الوصول إلى Google Drive: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

interface RawDriveArchiveFile {
  id: string;
  name: string;
  size: number;
  trashed: boolean;
  parents: string[];
  webViewLink: string;
  appProperties: Record<string, string>;
}

function parseRawDriveFile(raw: unknown): RawDriveArchiveFile {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = String(obj.id || '').trim();
  const propsRaw = obj.appProperties;
  const appProperties: Record<string, string> = {};
  if (propsRaw && typeof propsRaw === 'object') {
    for (const [k, v] of Object.entries(propsRaw as Record<string, unknown>)) {
      if (typeof v === 'string') appProperties[k] = v;
    }
  }
  return {
    id,
    name: String(obj.name || ''),
    size: Number.isFinite(Number(obj.size)) ? Number(obj.size) : 0,
    trashed: obj.trashed === true,
    parents: Array.isArray(obj.parents) ? obj.parents.map((p) => String(p)) : [],
    webViewLink:
      typeof obj.webViewLink === 'string' && isSafeDriveWebViewLink(obj.webViewLink)
        ? obj.webViewLink
        : id
          ? `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`
          : '',
    appProperties,
  };
}

/** Resolves a verified RAM Drive session strictly matching the organization owner. */
function resolveVerifiedOwnerSession(params: {
  actor: ArchiveActorContext;
  org: Organization;
}):
  | { ok: true; session: DriveTokenSession; unifiedActor: UnifiedDriveActorContext }
  | { ok: false; readiness: Exclude<ArchiveOrgDriveReadiness, 'ready'>; reason: string } {
  const { actor, org } = params;

  if (!org.driveConnected) {
    return {
      ok: false,
      readiness: 'drive_not_connected',
      reason: 'لم يقم مالك المؤسسة بربط Google Drive بعد في إعدادات المؤسسة.',
    };
  }

  if (
    !actor.isActive ||
    actor.role !== 'manager' ||
    actor.orgId !== org.id ||
    actor.uid !== org.ownerId
  ) {
    return {
      ok: false,
      readiness: 'awaiting_owner_drive_auth',
      reason:
        'تتطلب الأرشفة تفويض Google Drive المباشر من جلسة مالك هذه المؤسسة (لا تُحفظ رموز التحديث ولا يُسمح بالرفع لحساب آخر).',
    };
  }

  let session = getActiveDriveSession(org.id);
  if (!session || !session.accessToken) {
    return {
      ok: false,
      readiness: 'awaiting_owner_drive_auth',
      reason:
        'انتهت جلسة تفويض Google Drive المؤقتة في الذاكرة. يرجى من مالك المؤسسة الضغط على «تفويض Google Drive» ثم إعادة المحاولة.',
    };
  }

  if (actor.googleUid && actor.email) {
    try {
      session = assertDriveSessionMatchesAccount(session, {
        orgId: org.id,
        googleUid: actor.googleUid,
        email: actor.email,
        linkedSub: org.driveGoogleSub,
        linkedEmail: org.driveAccountEmail,
      });
    } catch {
      return {
        ok: false,
        readiness: 'awaiting_owner_drive_auth',
        reason: 'جلسة Google Drive النشطة لا تطابق حساب Google المرتبط بمالك المؤسسة.',
      };
    }
  } else if (org.driveGoogleSub && session.sub && session.sub !== org.driveGoogleSub) {
    return {
      ok: false,
      readiness: 'awaiting_owner_drive_auth',
      reason: 'معرّف حساب Google المفوّض لا يطابق حساب مالك المؤسسة المرتبط.',
    };
  }

  return { ok: true, session, unifiedActor: toUnifiedActor(actor) };
}

/**
 * Ensures the archive folder hierarchy inside `<Org Root> / الأرشيف الشامل / <Branch | المؤسسة> / <Section> / <YYYY> / <MM>`.
 */
async function ensureArchiveTargetFolder(params: {
  token: string;
  actor: UnifiedDriveActorContext;
  org: Organization;
  branch: Branch | null;
  sectionId: string;
  sectionFolderName: string;
  period: string;
  folderCache: Map<string, { folderId: string; folderPath: string }>;
}): Promise<{ folderId: string; folderPath: string }> {
  const { token, actor, org, branch, sectionId, sectionFolderName, period, folderCache } = params;
  const [year, month] = period.split('-');
  const scopeKey = branch ? `br:${branch.id}` : 'org';
  const cacheKey = `${org.id}|${scopeKey}|${sectionId}|${year}|${month}`;
  const cached = folderCache.get(cacheKey);
  if (cached) return cached;

  const safeOrgId = assertDriveAppPropertyFits('orgId', org.id);
  const safeSectionId = assertDriveAppPropertyFits('sectionId', sectionId);
  const safeBranchId = branch ? assertDriveAppPropertyFits('branchId', branch.id) : null;

  const orgRoot = await ensureUnifiedOrgRootFolder({ token, actor, org });

  const archiveRoot = await ensureDriveFolder({
    token,
    folderName: ARCHIVE_ROOT_FOLDER_NAME,
    folderRoleLabel: 'مجلد الأرشيف الشامل',
    parentId: orgRoot.folderId,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'central_archive_root',
      orgId: safeOrgId,
    },
  });

  const scopeFolderName = branch
    ? buildUnifiedBranchFolderName({ name: branch.name, code: branch.code })
    : ARCHIVE_ORG_LEVEL_FOLDER_NAME;

  const scopeFolder = await ensureDriveFolder({
    token,
    folderName: scopeFolderName,
    folderRoleLabel: branch ? 'مجلد أرشيف الفرع' : 'مجلد أرشيف المؤسسة',
    parentId: archiveRoot.folderId,
    appProperties: {
      systemId: 'al_eqfal',
      role: branch ? 'central_archive_branch' : 'central_archive_org_scope',
      orgId: safeOrgId,
      ...(safeBranchId ? { branchId: safeBranchId } : {}),
    },
  });

  const sectionFolder = await ensureDriveFolder({
    token,
    folderName: sectionFolderName,
    folderRoleLabel: `مجلد قسم ${sectionFolderName}`,
    parentId: scopeFolder.folderId,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'central_archive_section',
      orgId: safeOrgId,
      sectionId: safeSectionId,
      ...(safeBranchId ? { branchId: safeBranchId } : {}),
    },
  });

  const yearFolder = await ensureDriveFolder({
    token,
    folderName: year,
    folderRoleLabel: `مجلد سنة ${year}`,
    parentId: sectionFolder.folderId,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'central_archive_year',
      orgId: safeOrgId,
      sectionId: safeSectionId,
      year,
    },
  });

  const monthFolder = await ensureDriveFolder({
    token,
    folderName: month,
    folderRoleLabel: `مجلد شهر ${month}`,
    parentId: yearFolder.folderId,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'central_archive_month',
      orgId: safeOrgId,
      sectionId: safeSectionId,
      period,
    },
  });

  const resolved = {
    folderId: monthFolder.folderId,
    folderPath: [
      orgRoot.folderName,
      archiveRoot.folderName,
      scopeFolder.folderName,
      sectionFolder.folderName,
      year,
      month,
    ].join(' / '),
  };
  folderCache.set(cacheKey, resolved);
  return resolved;
}

async function findArchiveFileBySlotKey(params: {
  token: string;
  orgId: string;
  parentFolderId: string;
  slotKey: string;
}): Promise<RawDriveArchiveFile[]> {
  const safeOrgId = assertDriveAppPropertyFits('orgId', params.orgId);
  const q = [
    `trashed = false`,
    `appProperties has { key='systemId' and value='al_eqfal' }`,
    `appProperties has { key='role' and value='central_archive' }`,
    `appProperties has { key='orgId' and value='${escapeDriveQueryValue(safeOrgId)}' }`,
    `appProperties has { key='archiveSlotKey' and value='${escapeDriveQueryValue(params.slotKey)}' }`,
    `'${escapeDriveQueryValue(params.parentFolderId)}' in parents`,
  ].join(' and ');

  const url = new URL(DRIVE_FILES_API_BASE);
  url.searchParams.set('q', q);
  url.searchParams.set('fields', `files(${ARCHIVE_FILE_FIELDS})`);
  url.searchParams.set('spaces', 'drive');
  url.searchParams.set('includeItemsFromAllDrives', 'false');
  url.searchParams.set('supportsAllDrives', 'false');
  url.searchParams.set('pageSize', '10');

  const res = await driveFetch({ url: url.toString(), method: 'GET', token: params.token });
  const data = (await res.json()) as { files?: unknown[] };
  if (!Array.isArray(data.files)) return [];
  return data.files
    .map(parseRawDriveFile)
    .filter(
      (f) =>
        !f.trashed &&
        f.id &&
        f.appProperties.orgId === safeOrgId &&
        f.appProperties.archiveSlotKey === params.slotKey
    );
}

/** Creates the production Google Drive adapter bound to the active RAM OAuth session map. */
export function createGoogleDriveArchiveStoragePort(): ArchiveStoragePort {
  const folderCache = new Map<string, { folderId: string; folderPath: string }>();

  return {
    checkOrgDriveReadiness({ actor, org }) {
      const resolved = resolveVerifiedOwnerSession({ actor, org });
      if (!resolved.ok) {
        return { readiness: resolved.readiness, reason: resolved.reason };
      }
      return { readiness: 'ready', reason: 'تفويض Google Drive نشط ومتحقق لمالك المؤسسة.' };
    },

    async uploadBundle(req: ArchiveDriveUploadRequest): Promise<ArchiveDriveUploadResult> {
      const resolved = resolveVerifiedOwnerSession({ actor: req.actor, org: req.org });
      if (!resolved.ok) {
        throw makeDriveError(resolved.readiness.toUpperCase(), resolved.reason, 401);
      }

      const { session, unifiedActor } = resolved;
      // Strict Unified Drive RBAC + tenant isolation check
      assertUnifiedDriveAccess({
        actor: unifiedActor,
        org: req.org,
        branch: req.branch,
        recordOrgId: req.org.id,
        operation: `central_archive_upload:${req.section.id}`,
      });

      const target = await ensureArchiveTargetFolder({
        token: session.accessToken,
        actor: unifiedActor,
        org: req.org,
        branch: req.branch,
        sectionId: req.section.id,
        sectionFolderName: req.section.folderName,
        period: req.period,
        folderCache,
      });

      const existingMatches = await findArchiveFileBySlotKey({
        token: session.accessToken,
        orgId: req.org.id,
        parentFolderId: target.folderId,
        slotKey: req.built.slotKey,
      });

      if (existingMatches.length > 1) {
        throw makeDriveError(
          'DUPLICATE_CONFLICT',
          `تم العثور على (${existingMatches.length}) ملفات أرشيف مكررة لنفس المفتاح (${req.built.slotKey}). تم إيقاف الرفع لمنع التضارب.`
        );
      }

      const existing = existingMatches.length === 1 ? existingMatches[0] : null;
      if (existing && existing.appProperties.checksumSha256 === req.built.checksumSha256) {
        return {
          fileId: existing.id,
          fileName: existing.name || req.built.fileName,
          folderId: target.folderId,
          folderPath: target.folderPath,
          webViewLink: existing.webViewLink,
          sizeBytes: existing.size > 0 ? existing.size : req.built.byteLength,
          reused: true,
          updated: false,
        };
      }

      const safeOrgId = assertDriveAppPropertyFits('orgId', req.org.id);
      const safeSectionId = assertDriveAppPropertyFits('sectionId', req.section.id);
      const safeBranchId = req.branch ? assertDriveAppPropertyFits('branchId', req.branch.id) : null;

      const appProperties: Record<string, string> = {
        systemId: 'al_eqfal',
        role: 'central_archive',
        orgId: safeOrgId,
        sectionId: safeSectionId,
        period: req.period,
        archiveSlotKey: req.built.slotKey,
        recordId: req.built.slotKey,
        checksumSha256: req.built.checksumSha256,
        ...(safeBranchId ? { branchId: safeBranchId } : {}),
      };

      const metadata: Record<string, unknown> = {
        name: req.built.fileName,
        mimeType: 'application/json',
        appProperties,
        ...(existing ? {} : { parents: [target.folderId] }),
      };

      const { boundary, body } = buildMultipartBody({
        metadata,
        contentBytes: req.built.bytes,
        mimeType: 'application/json; charset=UTF-8',
      });

      const uploadUrl = existing
        ? `${DRIVE_UPLOAD_API_BASE}/${encodeURIComponent(existing.id)}?uploadType=multipart&fields=${encodeURIComponent(ARCHIVE_FILE_FIELDS)}`
        : `${DRIVE_UPLOAD_API_BASE}?uploadType=multipart&fields=${encodeURIComponent(ARCHIVE_FILE_FIELDS)}`;

      const res = await driveFetch({
        url: uploadUrl,
        method: existing ? 'PATCH' : 'POST',
        token: session.accessToken,
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: body as BodyInit,
      });

      const saved = parseRawDriveFile(await res.json());
      if (!saved.id) {
        throw makeDriveError('DRIVE_API_ERROR', 'لم يُرجع Google Drive معرّف ملف صالحاً بعد الرفع.');
      }

      return {
        fileId: saved.id,
        fileName: saved.name || req.built.fileName,
        folderId: saved.parents[0] || target.folderId,
        folderPath: target.folderPath,
        webViewLink: saved.webViewLink,
        sizeBytes: saved.size > 0 ? saved.size : req.built.byteLength,
        reused: false,
        updated: Boolean(existing),
      };
    },

    async downloadBundleBytes({ actor, org, fileId, expectedSlotKey }): Promise<Uint8Array> {
      const resolved = resolveVerifiedOwnerSession({ actor, org });
      if (!resolved.ok) {
        throw makeDriveError(resolved.readiness.toUpperCase(), resolved.reason, 401);
      }

      try {
        const result = await downloadUnifiedDriveFile({
          token: resolved.session.accessToken,
          actor: resolved.unifiedActor,
          org,
          fileId,
          expectedRecordId: expectedSlotKey,
        });
        if (
          result.metadata.appProperties.orgId !== org.id ||
          result.metadata.appProperties.role !== 'central_archive'
        ) {
          throw makeDriveError(
            'CROSS_ORG_OR_INVALID_FILE',
            'رفض أمني: الملف المسترجع من Google Drive لا يحمل وسم الأرشيف المركزي المطابق لهذه المؤسسة.',
            403
          );
        }
        return result.bytes;
      } catch (err) {
        if (err instanceof UnifiedDriveError) {
          throw makeDriveError(err.code, err.message, err.httpStatus);
        }
        throw err;
      }
    },
  };
}
