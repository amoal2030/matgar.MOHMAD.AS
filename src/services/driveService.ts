/**
 * Google Drive Integration Service — الإقفال | AL EQFAL
 * Decentralized Per-Organization Owner Drive Architecture
 *
 * Security & Compliance Guarantees:
 * - Google Identity Services (GIS) Token Model
 * - Minimum Scopes: openid, email, https://www.googleapis.com/auth/drive.file
 * - Access Token lives strictly in browser RAM (never Firestore, localStorage, or sessionStorage)
 * - Dynamic expires_in calculation with 120s safety margin
 * - Strict Identity Verification: Matches Google UserInfo sub, email, and email_verified === true
 *   against the Firebase Google Provider of the verified organization owner
 * - No Client Secret in browser code
 * - Strict folder verification via files.get (existence, non-trashed, folder mimeType,
 *   exact name, matching appProperties, and real parent folder ID for branch/month folders)
 * - Bounded retry on transient post-create 404 propagation delay; explicit 401/403/404 diagnostics
 * - Halts on conflict or non-matching stored folders without deleting/moving/renaming Drive items
 */

import {
  Branch,
  ClosingArchiveRecord,
  DriveMonthFolderRef,
  Organization,
  ShiftClosing,
  UserProfile,
} from '../types';
import {
  CLOSING_XLSX_MIME,
  GeneratedClosingExcel,
  verifyDownloadedClosingExcel,
  verifyOriginalArchivedExcelFromDrive,
} from './excelReportService';
import type { UnifiedDriveActorContext } from '../types/unifiedDrive';
import {
  assertUnifiedDriveAccess,
  clearUnifiedDriveFolderCache,
  ensureUnifiedDailyFolderPath,
  ensureUnifiedOrganizationBaseHierarchy,
} from './unifiedDriveService';

export interface DriveTokenSession {
  orgId: string;
  accessToken: string;
  expiresIn: number;
  obtainedAt: number;
  expiresAt: number;
  email: string;
  name: string;
  sub: string;
  verified: boolean;
}

export interface DriveFolderRef {
  folderId: string;
  folderName: string;
  webViewLink: string;
  parents?: string[];
  reused: boolean;
  verifiedViaGet: boolean;
}

export interface BranchDriveProvisionResult {
  branchId: string;
  branchName: string;
  branchFolder: DriveFolderRef;
  /** Retained as optional for backward compatibility; unified provisioning no longer pre-creates legacy YYYY-MM folders */
  monthFolder?: DriveMonthFolderRef;
}

export interface OrgDriveProvisionResult {
  orgFolder: DriveFolderRef;
  branchesContainerFolder: DriveFolderRef;
  branchResults: BranchDriveProvisionResult[];
  /** Read-only copy of existing org.driveMonthFolderIds (legacy entries preserved untouched) */
  monthFolderMap: Record<string, DriveMonthFolderRef>;
  verifiedCount: number;
}

// In-Memory token sessions ONLY for the active browser tab, strictly keyed by orgId
const activeSessionsByOrg = new Map<string, DriveTokenSession>();

const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Builds a Google Drive folder URL targeting the specific linked Google account (authuser)
 * so multi-account browser sessions open the correct owner Drive.
 */
export const buildGoogleDriveFolderUrl = (
  webViewLink: string | undefined,
  folderId: string,
  accountEmail?: string
): string => {
  const fallbackUrl = `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
  const rawUrl = webViewLink?.trim() || fallbackUrl;
  if (!accountEmail?.trim()) {
    return rawUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.set('authuser', accountEmail.trim());
    return parsed.toString();
  } catch {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}authuser=${encodeURIComponent(accountEmail.trim())}`;
  }
};

/**
 * Resolves the configured Google OAuth Web Client ID strictly from VITE_GOOGLE_DRIVE_CLIENT_ID.
 * Never falls back to AI Studio preview OAuth or invents any Client ID.
 */
export const getDriveOAuthClientConfig = (): {
  clientId: string;
  source: 'vite_env' | 'missing';
} => {
  const viteEnvClientId = (import.meta as any).env?.VITE_GOOGLE_DRIVE_CLIENT_ID?.trim();
  const nodeEnvClientId =
    typeof process !== 'undefined' ? process.env?.VITE_GOOGLE_DRIVE_CLIENT_ID?.trim() : '';
  const envClientId = viteEnvClientId || nodeEnvClientId;
  if (envClientId) {
    return { clientId: envClientId, source: 'vite_env' };
  }
  return { clientId: '', source: 'missing' };
};

/**
 * Dynamically loads the Google Identity Services script
 */
export const loadGoogleIdentityScript = (): Promise<void> => {
  return new Promise((resolve, reject) => {
    if (typeof window !== 'undefined' && (window as any).google?.accounts?.oauth2) {
      return resolve();
    }
    const existingScript = document.getElementById('google-gis-script') as HTMLScriptElement | null;
    if (existingScript) {
      if (existingScript.dataset.gisStatus === 'loaded') {
        if ((window as any).google?.accounts?.oauth2) {
          return resolve();
        }
        return reject(new Error('تم تحميل مكتبة Google Identity Services ولكن واجهة OAuth غير متاحة.'));
      }
      if (existingScript.dataset.gisStatus === 'error') {
        existingScript.remove();
      } else {
        existingScript.addEventListener('load', () => resolve(), { once: true });
        existingScript.addEventListener(
          'error',
          () => reject(new Error('فشل تحميل مكتبة Google Identity Services. يرجى التحقق من الاتصال.')),
          { once: true }
        );
        return;
      }
    }
    const script = document.createElement('script');
    script.id = 'google-gis-script';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      script.dataset.gisStatus = 'loaded';
      resolve();
    };
    script.onerror = () => {
      script.dataset.gisStatus = 'error';
      reject(new Error('فشل تحميل مكتبة مصادقة Google Identity Services. يرجى التحقق من اتصال الإنترنت.'));
    };
    document.head.appendChild(script);
  });
};

/**
 * Validates that the signed-in user is strictly authorized to link/operate Google Drive
 * for the target organization (active owner manager with matching org & Google identity).
 */
export const assertOrgDriveAuthorizationEligibility = (params: {
  currentUserUid?: string | null;
  userProfile?: UserProfile | null;
  org?: Organization | null;
  googleUid?: string | null;
  ownerEmail?: string | null;
}): {
  orgId: string;
  googleUid: string;
  ownerEmail: string;
  linkedAccount?: { linkedSub?: string; linkedEmail?: string };
} => {
  const { currentUserUid, userProfile, org, googleUid, ownerEmail } = params;

  if (!currentUserUid || !org || !userProfile) {
    throw new Error('يجب تسجيل الدخول بحساب مالك المؤسسة لتفويض وربط Google Drive.');
  }
  if (!userProfile.isActive) {
    throw new Error('حساب المستخدم معطل ولا يملك صلاحية ربط أو استخدام Google Drive.');
  }
  if (userProfile.role !== 'manager') {
    throw new Error('لا يُسمح للموظفين بربط أو تعديل إعدادات Google Drive؛ الصلاحية محصورة بمالك المؤسسة.');
  }
  if (userProfile.orgId !== org.id) {
    throw new Error('لا يمكن تفويض أو ربط Google Drive لمؤسسة أخرى غير المؤسسة الحالية.');
  }
  if (currentUserUid !== org.ownerId) {
    throw new Error('ربط Google Drive وتفويضه مقتصر حصراً على مالك المؤسسة المعتمد.');
  }
  if (!googleUid || !ownerEmail || !ownerEmail.trim()) {
    throw new Error('حساب المالك الحالي غير مرتبط بمزود Google لتفويض Google Drive.');
  }

  const normalizedOwnerEmail = ownerEmail.trim();
  if (org.driveConnected) {
    if (org.driveGoogleSub && org.driveGoogleSub !== googleUid) {
      throw new Error(
        `حساب Google المسجل دخولاً به (${normalizedOwnerEmail}) لا يطابق حساب Google المرتبط بالمؤسسة (${
          org.driveAccountEmail || org.driveGoogleSub
        }). يرجى تسجيل الدخول بالحساب المرتبط أو فصل الربط أولاً.`
      );
    }
    if (
      org.driveAccountEmail &&
      org.driveAccountEmail.toLowerCase().trim() !== normalizedOwnerEmail.toLowerCase()
    ) {
      throw new Error(
        `البريد الإلكتروني الحالي (${normalizedOwnerEmail}) لا يطابق بريد Google المرتبط بالمؤسسة (${org.driveAccountEmail}). تم إيقاف العملية لحماية مجلدات المؤسسة.`
      );
    }
  }

  return {
    orgId: org.id,
    googleUid,
    ownerEmail: normalizedOwnerEmail,
    linkedAccount: org.driveConnected
      ? {
          linkedSub: org.driveGoogleSub,
          linkedEmail: org.driveAccountEmail,
        }
      : undefined,
  };
};

/**
 * Distinguishes transient OAuth popup cancellations, browser blockers, account-picker misclicks,
 * or missing build config from actual Drive API / folder / write-read failures so a cancelled
 * popup never marks an already-verified organization as failed or blocks shift closings.
 */
export const isOAuthCancellationOrConfigError = (err: unknown): boolean => {
  const msg = typeof err === 'string' ? err : (err as any)?.message || '';
  if (!msg) return false;
  return (
    msg.includes('تم إلغاء التفويض') ||
    msg.includes('تم إغلاق نافذة تفويض Google') ||
    msg.includes('حظر المتصفح فتح نافذة تفويض Google') ||
    msg.includes('VITE_GOOGLE_DRIVE_CLIENT_ID') ||
    msg.includes('واجهة Google Identity Services غير جاهزة') ||
    msg.includes('فشل تحميل مكتبة') ||
    msg.includes('فشل تهيئة عميل Google OAuth') ||
    msg.includes('الحساب المختار') ||
    msg.includes('البريد الإلكتروني للحساب المختار') ||
    msg.includes('بريد حساب Google غير موثق')
  );
};

/**
 * Verifies that an active Drive session strictly matches the target organization AND
 * the organization owner's Firebase Google Provider AND (when already linked) the linked account.
 */
export const assertDriveSessionMatchesAccount = (
  session: DriveTokenSession | null,
  expected: {
    orgId: string;
    googleUid: string;
    email: string;
    linkedSub?: string;
    linkedEmail?: string;
  }
): DriveTokenSession => {
  if (!expected.orgId || !expected.orgId.trim()) {
    throw new Error('معرّف المؤسسة المستهدفة مفقود للتحقق من جلسة Google Drive.');
  }
  if (!session || !session.accessToken || !session.verified) {
    clearDriveSession(expected.orgId);
    throw new Error('لا توجد جلسة تفويض Google Drive نشطة وموثقة في الذاكرة.');
  }
  if (session.orgId !== expected.orgId) {
    clearDriveSession(expected.orgId);
    throw new Error(
      'جلسة تفويض Google Drive النشطة تابعة لمؤسسة أخرى ولا تخص المؤسسة الحالية. تم إيقاف العملية وعزل الجلسة.'
    );
  }
  if (Date.now() >= session.expiresAt) {
    clearDriveSession(expected.orgId);
    throw new Error('انتهت صلاحية جلسة تفويض Google Drive المؤقتة (401). يرجى إعادة التفويض.');
  }
  if (!expected.googleUid || !expected.email) {
    throw new Error('بيانات مزود Google لحساب مالك المؤسسة غير مكتملة.');
  }
  if (session.sub !== expected.googleUid) {
    clearDriveSession(expected.orgId);
    throw new Error(
      `حساب Google النشط (${session.email}) لا يطابق هوية Google المسجلة للمالك في Firebase. تم إيقاف المزامنة وإسقاط الجلسة.`
    );
  }
  if (session.email.toLowerCase().trim() !== expected.email.toLowerCase().trim()) {
    clearDriveSession(expected.orgId);
    throw new Error(
      `البريد الإلكتروني للجلسة النشطة (${session.email}) لا يطابق بريد مالك المؤسسة (${expected.email}). تم إيقاف المزامنة.`
    );
  }
  if (expected.linkedSub && session.sub !== expected.linkedSub) {
    clearDriveSession(expected.orgId);
    throw new Error(
      `الحساب المفوض حالياً (${session.email}) يختلف عن حساب Google المرتبط مسبقاً بالمؤسسة (${expected.linkedEmail || expected.linkedSub}). تم إيقاف العملية دون تعديل المجلدات.`
    );
  }
  if (
    expected.linkedEmail &&
    session.email.toLowerCase().trim() !== expected.linkedEmail.toLowerCase().trim()
  ) {
    clearDriveSession(expected.orgId);
    throw new Error(
      `بريد جلسة Google Drive الحالية (${session.email}) يختلف عن البريد المرتبط بالمؤسسة (${expected.linkedEmail}). تم إيقاف العملية لحماية المجلدات.`
    );
  }
  return session;
};

/**
 * Requests OAuth access token via GIS, binds it strictly to `orgId` in RAM only,
 * and validates Google identity against the organization owner's Firebase Google Provider.
 */
export const requestDriveAuthorization = async (params: {
  orgId: string;
  googleUid: string;
  email: string;
  linkedAccount?: { linkedSub?: string; linkedEmail?: string };
}): Promise<DriveTokenSession> => {
  const { orgId, googleUid: expectedGoogleUid, email: expectedEmail, linkedAccount } = params;

  if (!orgId || !orgId.trim()) {
    throw new Error('معرّف المؤسسة مطلوب لبدء تفويض Google Drive.');
  }
  if (!expectedGoogleUid || !expectedEmail || !expectedEmail.trim()) {
    throw new Error('بيانات مزود Google لحساب المالك غير مكتملة في الجلسة الحالية.');
  }

  if (linkedAccount?.linkedSub && linkedAccount.linkedSub !== expectedGoogleUid) {
    throw new Error(
      `حساب Google المسجل دخولاً به (${expectedEmail}) لا يطابق الحساب المرتبط بالمؤسسة (${linkedAccount.linkedEmail || linkedAccount.linkedSub}). يرجى الدخول بحساب المالك المرتبط أو فصل الربط أولاً.`
    );
  }
  if (
    linkedAccount?.linkedEmail &&
    linkedAccount.linkedEmail.toLowerCase().trim() !== expectedEmail.toLowerCase().trim()
  ) {
    throw new Error(
      `البريد الإلكتروني المسجل دخولاً به (${expectedEmail}) لا يطابق البريد المرتبط بالمؤسسة (${linkedAccount.linkedEmail}). يرجى الدخول بحساب المالك المرتبط أو فصل الربط أولاً.`
    );
  }

  await loadGoogleIdentityScript();

  const { clientId } = getDriveOAuthClientConfig();
  if (!clientId) {
    throw new Error(
      'متغير البيئة VITE_GOOGLE_DRIVE_CLIENT_ID غير متاح في بيئة التشغيل الحالية. يرجى ضبطه بمعرّف OAuth 2.0 Web Client ID المخصص للنطاق المنشور.'
    );
  }

  return new Promise((resolve, reject) => {
    try {
      const oauth2 = (window as any).google?.accounts?.oauth2;
      if (!oauth2?.initTokenClient) {
        return reject(new Error('واجهة Google Identity Services غير جاهزة في المتصفح الحالي.'));
      }

      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: 'openid email https://www.googleapis.com/auth/drive.file',
        login_hint: linkedAccount?.linkedEmail || expectedEmail,
        callback: async (tokenResponse: any) => {
          if (tokenResponse?.error) {
            activeSessionsByOrg.delete(orgId);
            const desc = tokenResponse.error_description || tokenResponse.error;
            if (tokenResponse.error === 'access_denied') {
              return reject(new Error('تم إلغاء التفويض أو رفض منح الصلاحية من نافذة Google.'));
            }
            return reject(new Error(`خطأ تفويض Google OAuth: ${desc}`));
          }

          if (!tokenResponse?.access_token) {
            activeSessionsByOrg.delete(orgId);
            return reject(new Error('لم يُرجع خادم Google رمز وصول (Access Token) صالحاً.'));
          }

          const rawExpiresIn = Number(tokenResponse.expires_in);
          if (isNaN(rawExpiresIn) || rawExpiresIn <= 0) {
            activeSessionsByOrg.delete(orgId);
            return reject(new Error('لم ترجع استجابة Google مدة صلاحية صالحة (expires_in).'));
          }

          const obtainedAt = Date.now();
          const safetyMarginMs = Math.min(120 * 1000, Math.floor((rawExpiresIn * 1000) / 4));
          const expiresAt = obtainedAt + rawExpiresIn * 1000 - safetyMarginMs;
          const token: string = tokenResponse.access_token;

          try {
            const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
              headers: { Authorization: `Bearer ${token}` },
            });

            if (!userInfoRes.ok) {
              activeSessionsByOrg.delete(orgId);
              return reject(
                new Error(
                  `تعذر التحقق من هوية حساب Google عبر نقطة UserInfo (رمز: ${userInfoRes.status}). تم إسقاط الرمز من الذاكرة.`
                )
              );
            }

            const userInfo = await userInfoRes.json();

            if (userInfo.email_verified !== true) {
              activeSessionsByOrg.delete(orgId);
              return reject(new Error('بريد حساب Google غير موثق (email_verified !== true). تم رفض الربط.'));
            }

            if (!userInfo.sub || userInfo.sub !== expectedGoogleUid) {
              activeSessionsByOrg.delete(orgId);
              return reject(
                new Error(
                  `الحساب المختار (${userInfo.email || 'غير معروف'}) لا يطابق هوية Google المسجلة لمالك المؤسسة. تم رفض الربط والتخلص من رمز الوصول من الذاكرة دون استدعاء revoke.`
                )
              );
            }

            if (
              !userInfo.email ||
              userInfo.email.toLowerCase().trim() !== expectedEmail.toLowerCase().trim()
            ) {
              activeSessionsByOrg.delete(orgId);
              return reject(
                new Error(
                  `البريد الإلكتروني للحساب المختار (${userInfo.email || 'غير معروف'}) لا يطابق بريد مالك المؤسسة المعتمد (${expectedEmail}). تم رفض الربط.`
                )
              );
            }

            if (linkedAccount?.linkedSub && userInfo.sub !== linkedAccount.linkedSub) {
              activeSessionsByOrg.delete(orgId);
              return reject(
                new Error(
                  `الحساب المختار (${userInfo.email}) لا يطابق حساب Google المرتبط بالمؤسسة (${linkedAccount.linkedEmail || linkedAccount.linkedSub}). تم رفض العملية.`
                )
              );
            }

            const session: DriveTokenSession = {
              orgId,
              accessToken: token,
              expiresIn: rawExpiresIn,
              obtainedAt,
              expiresAt,
              email: userInfo.email,
              name: userInfo.name || expectedEmail,
              sub: userInfo.sub,
              verified: true,
            };

            activeSessionsByOrg.set(orgId, session);
            resolve(session);
          } catch (verifyErr: any) {
            activeSessionsByOrg.delete(orgId);
            reject(new Error(`فشل التحقق من هوية Google: ${verifyErr?.message || verifyErr}`));
          }
        },
        error_callback: (err: any) => {
          activeSessionsByOrg.delete(orgId);
          const errType = err?.type || 'oauth_error';
          if (errType === 'popup_closed') {
            reject(new Error('تم إغلاق نافذة تفويض Google قبل إتمام العملية.'));
          } else if (errType === 'popup_failed_to_open') {
            reject(new Error('حظر المتصفح فتح نافذة تفويض Google المنبثقة. يرجى السماح بالنوافذ المنبثقة للموقع.'));
          } else {
            reject(
              new Error(`تعذر إتمام تفويض Google (${errType}). تأكد من إضافة النطاق في Authorized JavaScript origins.`)
            );
          }
        },
      });

      client.requestAccessToken({ prompt: 'select_account' });
    } catch (err: any) {
      activeSessionsByOrg.delete(orgId);
      reject(new Error(`فشل تهيئة عميل Google OAuth: ${err?.message || err}`));
    }
  });
};

/**
 * Returns active in-memory session ONLY for the specified `orgId` if valid and unexpired.
 * Never returns a session from another organization or when `orgId` is omitted.
 */
export const getActiveDriveSession = (orgId?: string | null): DriveTokenSession | null => {
  if (!orgId || !orgId.trim()) return null;
  const session = activeSessionsByOrg.get(orgId);
  if (!session) return null;
  if (session.orgId !== orgId || !session.accessToken || !session.verified) {
    clearDriveSession(orgId);
    return null;
  }
  if (Date.now() >= session.expiresAt) {
    clearDriveSession(orgId);
    return null;
  }
  return session;
};

/**
 * Clears in-memory Drive session AND unified folder cache for a specific organization,
 * or all organizations when omitted.
 */
export const clearDriveSession = (orgId?: string | null): void => {
  const normalizedOrgId = orgId && orgId.trim() ? orgId.trim() : undefined;
  if (normalizedOrgId) {
    activeSessionsByOrg.delete(normalizedOrgId);
    clearUnifiedDriveFolderCache(normalizedOrgId);
  } else {
    activeSessionsByOrg.clear();
    clearUnifiedDriveFolderCache();
  }
};

/**
 * Returns true strictly when a branch is active and eligible to link/update a Google Drive folder.
 * Suspended/inactive/purged branches MUST NOT receive new or updated Drive folder links.
 */
export const isBranchActiveForDriveLink = (
  branch: Pick<Branch, 'isActive' | 'lifecycleStatus'>
): boolean => {
  return (
    branch.isActive === true &&
    (!branch.lifecycleStatus || branch.lifecycleStatus === 'active')
  );
};

/**
 * Selects all organization branches (both active and inactive/suspended) that still carry
 * legacy Google Drive folder metadata so disconnect clears them cleanly without failing.
 */
export const selectBranchesForDriveDisconnect = (
  branches: Branch[],
  orgId: string
): Branch[] => {
  return branches.filter(
    (branch) =>
      branch.orgId === orgId &&
      Boolean(branch.driveFolderId || branch.driveFolderName || branch.driveFolderLink)
  );
};

/**
 * Builds the strict 14-field organization Drive disconnect update payload matching
 * `canOrgOwnerUpdateDriveMetadata` in `firestore.rules`.
 */
export const buildOrgDriveDisconnectPayload = <TDeleteSentinel>(
  nowIso: string,
  createDeleteField: () => TDeleteSentinel
): Record<string, unknown> => ({
  driveConnected: false,
  driveWriteVerified: false,
  driveLastHealthStatus: 'disconnected',
  driveWriteVerifiedAt: createDeleteField(),
  driveHealthError: createDeleteField(),
  driveFolderId: createDeleteField(),
  driveFolderName: createDeleteField(),
  driveFolderLink: createDeleteField(),
  driveAccountEmail: createDeleteField(),
  driveAccountName: createDeleteField(),
  driveGoogleSub: createDeleteField(),
  driveLinkedAt: createDeleteField(),
  driveMonthFolderIds: createDeleteField(),
  updatedAt: nowIso,
});

/**
 * Builds the strict 3-field branch Drive disconnect update payload matching
 * `canOrgOwnerSyncBranchDriveFolder` in `firestore.rules`.
 */
export const buildBranchDriveDisconnectPayload = <TDeleteSentinel>(
  createDeleteField: () => TDeleteSentinel
): Record<string, unknown> => ({
  driveFolderId: createDeleteField(),
  driveFolderName: createDeleteField(),
  driveFolderLink: createDeleteField(),
});

/**
 * Builds the strict 3-field branch Drive folder sync update payload matching
 * `canOrgOwnerSyncBranchDriveFolder` in `firestore.rules`, ONLY when:
 * - The branch is active (`isBranchActiveForDriveLink(branch)`), AND
 * - `verifiedBranchFolder` carries a valid `folderId`, AND
 * - At least one of `driveFolderId`, `driveFolderName`, `driveFolderLink` differs from the branch doc.
 *
 * Returns `null` when the branch is inactive/suspended or already synced (no redundant write).
 */
export const buildBranchDriveFolderSyncUpdateIfNeeded = (
  branch: Pick<
    Branch,
    'isActive' | 'lifecycleStatus' | 'driveFolderId' | 'driveFolderName' | 'driveFolderLink'
  >,
  verifiedBranchFolder?: Pick<DriveFolderRef, 'folderId' | 'folderName' | 'webViewLink'> | null
): {
  driveFolderId: string;
  driveFolderName: string;
  driveFolderLink: string;
} | null => {
  if (!isBranchActiveForDriveLink(branch)) return null;
  const folderId = verifiedBranchFolder?.folderId?.trim();
  if (!folderId) return null;
  const folderName = (verifiedBranchFolder?.folderName || '').trim();
  const folderLink =
    (verifiedBranchFolder?.webViewLink || '').trim() ||
    `https://drive.google.com/drive/folders/${folderId}`;

  if (
    branch.driveFolderId === folderId &&
    (branch.driveFolderName || '') === folderName &&
    (branch.driveFolderLink || '') === folderLink
  ) {
    return null;
  }

  return {
    driveFolderId: folderId,
    driveFolderName: folderName,
    driveFolderLink: folderLink,
  };
};

/**
 * Executes the Google Drive disconnect commit sequence safely:
 * - Commits Firestore updates FIRST (`commitDisconnectBatch`).
 * - Clears in-memory Drive OAuth session AND unified Drive folder cache ONLY AFTER commit succeeds.
 * - On any commit error, preserves existing OAuth session and folder cache untouched and rethrows.
 */
export const executeOrgDriveDisconnect = async (params: {
  orgId: string;
  commitDisconnectBatch: () => Promise<void>;
  clearFolderCache: (orgId: string) => void;
  clearSession?: (orgId: string) => void;
}): Promise<void> => {
  await params.commitDisconnectBatch();
  (params.clearSession ?? clearDriveSession)(params.orgId);
  params.clearFolderCache(params.orgId);
};

/**
 * Escapes single quotes and backslashes for Google Drive v3 search query syntax
 */
function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Formats clear Arabic Drive API errors specifying folder role, folder name, HTTP status, and root cause.
 */
function formatDriveHttpError(params: {
  status: number;
  apiMessage?: string;
  folderRoleLabel: string;
  folderName: string;
  operation: 'search' | 'get' | 'create';
  folderId?: string;
  parentId?: string;
  orgId?: string;
}): Error {
  const { status, apiMessage, folderRoleLabel, folderName, operation, folderId, parentId, orgId } = params;
  const opLabel =
    operation === 'search'
      ? 'البحث عن'
      : operation === 'get'
      ? 'التحقق من'
      : 'إنشاء';
  const targetDesc = `${folderRoleLabel} "${folderName}"`;
  const idHint = folderId ? ` (المعرّف: ${folderId})` : '';
  const detailSuffix = apiMessage ? ` — تفاصيل Google API: ${apiMessage}` : '';

  if (status === 401) {
    clearDriveSession(orgId);
    return new Error(
      `[401] انتهت صلاحية رمز تفويض Google Drive أو رُفض أثناء ${opLabel} ${targetDesc}. يرجى إعادة التفويض.${detailSuffix}`
    );
  }
  if (status === 403) {
    return new Error(
      `[403] تم رفض الصلاحية أثناء ${opLabel} ${targetDesc}${idHint}. تأكد من تفعيل Google Drive API ومنح نطاق drive.file لنفس معرّف العميل ولنفس حساب المالك.${detailSuffix}`
    );
  }
  if (status === 404) {
    const parentHint = parentId ? ` (المجلد الأب: ${parentId})` : '';
    return new Error(
      `[404] تعذر العثور على ${targetDesc}${idHint}${parentHint} في Google Drive أو يتعذر الوصول إليه بصلاحية drive.file الحالية.${detailSuffix}`
    );
  }
  return new Error(
    `[${status}] فشل ${opLabel} ${targetDesc}${idHint}.${detailSuffix}`
  );
}

/**
 * Checks whether actual Drive appProperties contain every required key/value pair.
 */
function findAppPropertiesMismatch(
  actual: Record<string, any> | undefined,
  expected: Record<string, string>
): string | null {
  if (!actual || typeof actual !== 'object') {
    return 'خصائص التطبيق (appProperties) مفقودة في بيانات المجلد';
  }
  for (const [key, expectedValue] of Object.entries(expected)) {
    const actualValue = actual[key];
    if (actualValue !== expectedValue) {
      return `تعارض الخاصية (${key}): المتوقع "${expectedValue}" والفعلي "${actualValue ?? 'غير موجود'}"`;
    }
  }
  return null;
}

/**
 * Strictly verifies a folder in Google Drive via files.get:
 * - Exists in Drive (supports bounded retry ONLY on transient post-create 404)
 * - Not trashed
 * - mimeType === application/vnd.google-apps.folder
 * - Exact name match
 * - Exact appProperties match (systemId, role, orgId, and branchId/yearMonth when specified)
 * - When expectedParentId is provided (branch/month folders), parents MUST include expectedParentId.
 * - When expectedParentId is omitted (organization folder in My Drive), does NOT treat mere presence
 *   of parents as proof of root placement.
 */
async function verifyFolderViaGet(params: {
  token: string;
  folderId: string;
  expectedName: string;
  expectedParentId?: string;
  expectedAppProperties: Record<string, string>;
  folderRoleLabel: string;
  retryDelaysMsOn404?: number[];
}): Promise<DriveFolderRef> {
  const {
    token,
    folderId,
    expectedName,
    expectedParentId,
    expectedAppProperties,
    folderRoleLabel,
    retryDelaysMsOn404 = [],
  } = params;

  const maxAttempts = 1 + retryDelaysMsOn404.length;
  let last404Message: string | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await sleep(retryDelaysMsOn404[attempt - 1]);
    }

    let res: Response;
    try {
      res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          folderId
        )}?fields=id,name,mimeType,webViewLink,trashed,parents,appProperties`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
    } catch (networkErr: any) {
      throw new Error(
        `فشل الاتصال أثناء التحقق عبر files.get من ${folderRoleLabel} "${expectedName}" (${folderId}): ${
          networkErr?.message || networkErr
        }`
      );
    }

    if (res.status === 404) {
      const errJson = await res.json().catch(() => ({}));
      last404Message = errJson?.error?.message;
      if (attempt < maxAttempts - 1) {
        continue;
      }
      throw formatDriveHttpError({
        status: 404,
        apiMessage: last404Message,
        folderRoleLabel,
        folderName: expectedName,
        operation: 'get',
        folderId,
        parentId: expectedParentId,
        orgId: expectedAppProperties.orgId,
      });
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw formatDriveHttpError({
        status: res.status,
        apiMessage: errJson?.error?.message,
        folderRoleLabel,
        folderName: expectedName,
        operation: 'get',
        folderId,
        parentId: expectedParentId,
        orgId: expectedAppProperties.orgId,
      });
    }

    const data = await res.json();

    if (!data?.id || data.id !== folderId) {
      throw new Error(
        `تعارض في التحقق من ${folderRoleLabel} "${expectedName}": المعرّف العائد (${data?.id || 'فارغ'}) لا يطابق (${folderId}).`
      );
    }

    if (data.trashed === true) {
      throw new Error(
        `المجلد المرتبط لـ ${folderRoleLabel} "${expectedName}" (المعرّف: ${folderId}) موجود حالياً في سلة مهملات Google Drive. يرجى استعادته أو فصل الربط وإعادة الربط دون إنشاء نسخ مكررة.`
      );
    }

    if (data.mimeType !== DRIVE_FOLDER_MIME) {
      throw new Error(
        `العنصر المرتبط لـ ${folderRoleLabel} "${expectedName}" (المعرّف: ${folderId}) ليس مجلداً (mimeType: ${data.mimeType || 'غير معروف'}). تم إيقاف العملية.`
      );
    }

    if (data.name !== expectedName) {
      throw new Error(
        `تعارض اسم ${folderRoleLabel}: الاسم المتوقع "${expectedName}" بينما الاسم الفعلي في Google Drive هو "${data.name || ''}" (المعرّف: ${folderId}). تم إيقاف العملية دون تعديل تلقائي.`
      );
    }

    const appPropsError = findAppPropertiesMismatch(data.appProperties, expectedAppProperties);
    if (appPropsError) {
      throw new Error(
        `المجلد المرتبط لـ ${folderRoleLabel} "${expectedName}" (المعرّف: ${folderId}) لا يطابق هوية النظام أو المؤسسة: ${appPropsError}. تم إيقاف العملية دون تعديل Firestore أو إنشاء نسخة بديلة.`
      );
    }

    const actualParentsList: string[] = Array.isArray(data.parents) ? data.parents : [];

    if (expectedParentId) {
      if (!actualParentsList.includes(expectedParentId)) {
        const actualParents = actualParentsList.length > 0 ? actualParentsList.join(', ') : 'لا يوجد أب';
        throw new Error(
          `تعارض المجلد الأب لـ ${folderRoleLabel} "${expectedName}" (المعرّف: ${folderId}): المتوقع داخل (${expectedParentId}) لكن الفعلي (${actualParents}). تم إيقاف العملية دون نقل تلقائي.`
        );
      }
    }

    return {
      folderId: data.id,
      folderName: data.name,
      webViewLink: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`,
      parents: actualParentsList,
      reused: true,
      verifiedViaGet: true,
    };
  }

  throw formatDriveHttpError({
    status: 404,
    apiMessage: last404Message,
    folderRoleLabel,
    folderName: expectedName,
    operation: 'get',
    folderId,
    parentId: expectedParentId,
    orgId: expectedAppProperties.orgId,
  });
}

/**
 * Searches all pages in My Drive for folders matching:
 * - exact folder name
 * - mimeType === application/vnd.google-apps.folder
 * - trashed = false
 * - appProperties (systemId, role, orgId, and branchId/yearMonth when specified)
 * - concrete parentId in parents ONLY when parentId is provided (branch/month folders)
 * Never uses 'root' in parents.
 */
async function listMatchingDriveFolders(params: {
  token: string;
  folderName: string;
  parentId?: string;
  expectedAppProperties: Record<string, string>;
  folderRoleLabel: string;
}): Promise<any[]> {
  const { token, folderName, parentId, expectedAppProperties, folderRoleLabel } = params;
  const escapedName = escapeDriveQueryValue(folderName);
  const queryParts: string[] = [
    `name = '${escapedName}'`,
    `mimeType = '${DRIVE_FOLDER_MIME}'`,
    `trashed = false`,
  ];

  for (const [key, value] of Object.entries(expectedAppProperties)) {
    queryParts.push(
      `appProperties has { key='${escapeDriveQueryValue(key)}' and value='${escapeDriveQueryValue(value)}' }`
    );
  }

  if (parentId) {
    queryParts.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  }

  const queryFilter = queryParts.join(' and ');

  let rawFolders: any[] = [];
  let pageToken: string | undefined = undefined;

  do {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('q', queryFilter);
    url.searchParams.set(
      'fields',
      'nextPageToken, files(id, name, mimeType, appProperties, webViewLink, trashed, parents)'
    );
    url.searchParams.set('spaces', 'drive');
    url.searchParams.set('includeItemsFromAllDrives', 'false');
    url.searchParams.set('supportsAllDrives', 'false');
    url.searchParams.set('pageSize', '50');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (networkErr: any) {
      throw new Error(
        `فشل الاتصال أثناء البحث عن ${folderRoleLabel} "${folderName}": ${networkErr?.message || networkErr}`
      );
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw formatDriveHttpError({
        status: res.status,
        apiMessage: errJson?.error?.message,
        folderRoleLabel,
        folderName,
        operation: 'search',
        parentId,
        orgId: expectedAppProperties.orgId,
      });
    }

    const data = await res.json();
    if (Array.isArray(data.files)) {
      rawFolders = rawFolders.concat(data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return rawFolders.filter((file) => {
    if (!file || typeof file.id !== 'string') return false;
    if (file.trashed === true) return false;
    if (file.mimeType !== DRIVE_FOLDER_MIME) return false;
    if (file.name !== folderName) return false;
    if (findAppPropertiesMismatch(file.appProperties, expectedAppProperties) !== null) return false;
    if (parentId && (!Array.isArray(file.parents) || !file.parents.includes(parentId))) return false;
    return true;
  });
}

/**
 * Idempotently locates or creates a folder in Google Drive (compatible with drive.file scope):
 * 1. If existingFolderId is stored in Firestore, strictly verifies it via files.get (name, mimeType,
 *    trashed=false, appProperties, and parentId when concrete) without deleting/replacing Firestore.
 * 2. Searches all pages (nextPageToken) via files.list matching name, mimeType, trashed=false, appProperties,
 *    and parentId (for branch/month folders only — never 'root' in parents).
 * 3. Halts cleanly on >1 match without deleting, moving, renaming, or creating duplicates.
 * 4. Verifies single match strictly via files.get before reusing.
 * 5. On 0 matches, calls files.create (omitting parents completely for org folder; sending parents: [parentId]
 *    for branch/month folders), validates created payload, then verifies via files.get (bounded 404 retry).
 */
export async function ensureDriveFolder(params: {
  token: string;
  folderName: string;
  folderRoleLabel?: string;
  parentId?: string;
  appProperties: Record<string, string>;
  existingFolderId?: string;
}): Promise<DriveFolderRef> {
  const {
    token,
    folderName,
    folderRoleLabel = 'المجلد',
    parentId,
    appProperties,
    existingFolderId,
  } = params;

  // 1. If a folderId is already recorded in Firestore, verify it strictly via files.get
  if (existingFolderId) {
    const verifiedExisting = await verifyFolderViaGet({
      token,
      folderId: existingFolderId,
      expectedName: folderName,
      expectedParentId: parentId,
      expectedAppProperties: appProperties,
      folderRoleLabel,
    });

    const matchingStored = await listMatchingDriveFolders({
      token,
      folderName,
      parentId,
      expectedAppProperties: appProperties,
      folderRoleLabel,
    });

    if (matchingStored.length > 1) {
      const idsList = matchingStored.map((f) => f.id).join(' , ');
      throw new Error(
        `تم العثور على (${matchingStored.length}) مجلدات متطابقة لـ ${folderRoleLabel} "${folderName}" في Drive (المعرفات: ${idsList}). تم إيقاف العملية لمنع التكرار والتضارب.`
      );
    }

    if (matchingStored.length === 1 && matchingStored[0].id !== existingFolderId) {
      throw new Error(
        `تعارض في المعرّف المسجل لـ ${folderRoleLabel} "${folderName}": المعرّف المخزن (${existingFolderId}) يختلف عن المجلد المطابق في Drive (${matchingStored[0].id}). تم إيقاف العملية دون تعديل تلقائي.`
      );
    }

    return verifiedExisting;
  }

  // 2. Search across all pages in My Drive using name, mimeType, trashed=false, appProperties (and parentId if concrete)
  const matchingFolders = await listMatchingDriveFolders({
    token,
    folderName,
    parentId,
    expectedAppProperties: appProperties,
    folderRoleLabel,
  });

  // 3. Multiple matches -> halt cleanly without creating duplicates or guessing
  if (matchingFolders.length > 1) {
    const idsList = matchingFolders.map((f) => f.id).join(' , ');
    throw new Error(
      `تم العثور على (${matchingFolders.length}) مجلدات متطابقة لـ ${folderRoleLabel} "${folderName}" في Drive (المعرفات: ${idsList}). تم إيقاف العملية لمنع التكرار والتضارب؛ يرجى مراجعة المجلدات في Google Drive أولاً.`
    );
  }

  // 4. Single match -> verify strictly via files.get before reusing
  if (matchingFolders.length === 1) {
    const found = matchingFolders[0];
    return verifyFolderViaGet({
      token,
      folderId: found.id,
      expectedName: folderName,
      expectedParentId: parentId,
      expectedAppProperties: appProperties,
      folderRoleLabel,
    });
  }

  // 5. Zero matches -> create folder via files.create (omit parents completely for root-level org folder)
  const createPayload: {
    name: string;
    mimeType: string;
    appProperties: Record<string, string>;
    parents?: string[];
  } = {
    name: folderName,
    mimeType: DRIVE_FOLDER_MIME,
    appProperties,
  };

  if (parentId) {
    createPayload.parents = [parentId];
  }

  let createRes: Response;
  try {
    createRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink,parents,trashed,appProperties',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(createPayload),
      }
    );
  } catch (networkErr: any) {
    throw new Error(
      `فشل الاتصال أثناء إنشاء ${folderRoleLabel} "${folderName}": ${networkErr?.message || networkErr}`
    );
  }

  if (!createRes.ok) {
    const errJson = await createRes.json().catch(() => ({}));
    throw formatDriveHttpError({
      status: createRes.status,
      apiMessage: errJson?.error?.message,
      folderRoleLabel,
      folderName,
      operation: 'create',
      parentId,
      orgId: appProperties.orgId,
    });
  }

  const created = await createRes.json();

  if (!created?.id || typeof created.id !== 'string') {
    throw new Error(
      `استجابة files.create لـ ${folderRoleLabel} "${folderName}" لم تُرجع معرّف مجلد (id) صالحاً.`
    );
  }
  if (created.mimeType && created.mimeType !== DRIVE_FOLDER_MIME) {
    throw new Error(
      `استجابة files.create لـ ${folderRoleLabel} "${folderName}" أرجعت نوعاً غير صالح (${created.mimeType}).`
    );
  }
  if (created.name && created.name !== folderName) {
    throw new Error(
      `استجابة files.create لـ ${folderRoleLabel} أرجعت اسماً غير مطابق (${created.name}) بدلاً من "${folderName}".`
    );
  }
  if (created.appProperties) {
    const createdPropsMismatch = findAppPropertiesMismatch(created.appProperties, appProperties);
    if (createdPropsMismatch) {
      throw new Error(
        `استجابة files.create لـ ${folderRoleLabel} "${folderName}" أرجعت appProperties غير مطابقة: ${createdPropsMismatch}.`
      );
    }
  }
  if (parentId && Array.isArray(created.parents) && !created.parents.includes(parentId)) {
    throw new Error(
      `استجابة files.create لـ ${folderRoleLabel} "${folderName}" أرجعت أباً غير مطابق (${created.parents.join(', ')}) بدلاً من (${parentId}).`
    );
  }

  // 6. Mandatory post-create files.get verification (with bounded 404 retry for Drive indexing latency)
  const postVerified = await verifyFolderViaGet({
    token,
    folderId: created.id,
    expectedName: folderName,
    expectedParentId: parentId,
    expectedAppProperties: appProperties,
    folderRoleLabel,
    retryDelaysMsOn404: [500, 1000],
  });

  return {
    ...postVerified,
    reused: false,
  };
}

/**
 * Provisions and strictly verifies the approved Unified base hierarchy in the owner's Google Drive:
 *   My Drive (created without parents field; matched via appProperties / ID / exact name)
 *     └── AL EQFAL - [Organization Name] - [OrgID]
 *           └── الفروع
 *                 └── [Branch Name] - [Branch Code]
 *
 * Guarantees:
 * - Does NOT create legacy direct branch folders under `<Org Root>`.
 * - Does NOT create legacy `<YYYY-MM>` folders.
 * - Does NOT pre-create empty year/month/day/operation category folders (created lazily on actual archive/upload).
 * - Preserves any pre-existing legacy Drive folders and `org.driveMonthFolderIds` entries untouched.
 */
export async function provisionOrganizationDriveHierarchy(params: {
  token: string;
  org: Organization;
  branches: Branch[];
  /** Accepted for backward signature compatibility only; ignored by unified base provisioning */
  yearMonth?: string;
  actor: UnifiedDriveActorContext;
}): Promise<OrgDriveProvisionResult> {
  const { token, org, branches, actor } = params;

  if (!org?.id) {
    throw new Error('بيانات المؤسسة غير مكتملة لتهيئة مجلدات Google Drive.');
  }

  assertUnifiedDriveAccess({
    actor,
    org,
    operation: 'provision_org_drive_hierarchy',
  });

  for (const b of branches) {
    if (b.orgId !== org.id) {
      throw new Error(
        `رفض عزل المؤسسات: الفرع "${b.name}" (${b.id}) يتبع لمؤسسة أخرى (${b.orgId}) ولا يتبع للمؤسسة (${org.id}).`
      );
    }
  }

  const base = await ensureUnifiedOrganizationBaseHierarchy({
    token,
    actor,
    org,
    branches,
    bypassCache: true,
  });

  const orgFolder: DriveFolderRef = {
    folderId: base.orgFolder.folderId,
    folderName: base.orgFolder.folderName,
    webViewLink: base.orgFolder.webViewLink,
    parents: base.orgFolder.parents,
    reused: base.orgFolder.reused,
    verifiedViaGet: base.orgFolder.verifiedViaGet,
  };

  const branchesContainerFolder: DriveFolderRef = {
    folderId: base.branchesContainerFolder.folderId,
    folderName: base.branchesContainerFolder.folderName,
    webViewLink: base.branchesContainerFolder.webViewLink,
    parents: base.branchesContainerFolder.parents,
    reused: base.branchesContainerFolder.reused,
    verifiedViaGet: base.branchesContainerFolder.verifiedViaGet,
  };

  const branchResults: BranchDriveProvisionResult[] = base.branchFolders.map((bf) => ({
    branchId: bf.branchId,
    branchName: bf.branchName,
    branchFolder: {
      folderId: bf.branchFolder.folderId,
      folderName: bf.branchFolder.folderName,
      webViewLink: bf.branchFolder.webViewLink,
      parents: bf.branchFolder.parents,
      reused: bf.branchFolder.reused,
      verifiedViaGet: bf.branchFolder.verifiedViaGet,
    },
  }));

  // Preserve existing map entries untouched (never delete legacy refs, never add legacy YYYY-MM refs)
  const monthFolderMap: Record<string, DriveMonthFolderRef> = {
    ...(org.driveMonthFolderIds || {}),
  };

  // Final strict completeness check before returning
  if (!orgFolder.folderId || !orgFolder.verifiedViaGet) {
    throw new Error(`تعذر إتمام التحقق الفعلي من مجلد المؤسسة "${orgFolder.folderName}".`);
  }
  if (!branchesContainerFolder.folderId || !branchesContainerFolder.verifiedViaGet) {
    throw new Error('تعذر إتمام التحقق الفعلي من مجلد حاوية «الفروع» في Google Drive.');
  }
  if (branchResults.length !== branches.length) {
    throw new Error(
      `عدم اكتمال مزامنة الفروع: تم التحقق من (${branchResults.length}) من أصل (${branches.length}) فرع.`
    );
  }
  for (const br of branchResults) {
    if (!br.branchFolder.folderId || !br.branchFolder.verifiedViaGet) {
      throw new Error(`تعذر التحقق الفعلي من مجلد الفرع "${br.branchName}".`);
    }
  }

  return {
    orgFolder,
    branchesContainerFolder,
    branchResults,
    monthFolderMap,
    verifiedCount: 2 + branchResults.length,
  };
}

/**
 * @deprecated Legacy v1 helper (`<Org Root>/<Branch>/<YYYY-MM>`).
 * Retained strictly for backward-compatibility verification tests only.
 * New production flows MUST use `ensureUnifiedOrganizationBaseHierarchy` / `ensureUnifiedDailyFolderPath`.
 */
export async function ensureBranchMonthDriveFolder(params: {
  token: string;
  org: Organization;
  branch: Branch;
  yearMonth: string;
}): Promise<{
  orgFolder: DriveFolderRef;
  branchFolder: DriveFolderRef;
  monthFolder: DriveMonthFolderRef;
}> {
  const { token, org, branch, yearMonth } = params;
  if (!org?.id || !branch?.id) {
    throw new Error('بيانات المؤسسة أو الفرع غير مكتملة للوصول إلى مجلد Google Drive.');
  }
  if (branch.orgId !== org.id) {
    throw new Error(
      `رفض عزل المؤسسات: الفرع (${branch.id}) يتبع للمؤسسة (${branch.orgId}) وليس للمؤسسة (${org.id}).`
    );
  }
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
    throw new Error('صيغة الشهر غير صحيحة. يجب أن تكون بصيغة YYYY-MM (مثل 2026-11).');
  }

  const orgFolderName = `AL EQFAL - ${org.name.trim()} - ${org.id}`;
  const orgFolder = await ensureDriveFolder({
    token,
    folderName: orgFolderName,
    folderRoleLabel: 'مجلد المؤسسة',
    existingFolderId: org.driveFolderId || undefined,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'org_root',
      orgId: org.id,
    },
  });

  const branchFolderName = `${branch.name.trim()} - ${branch.code.trim()}`;
  const branchFolder = await ensureDriveFolder({
    token,
    folderName: branchFolderName,
    folderRoleLabel: `مجلد الفرع (${branch.name.trim()})`,
    parentId: orgFolder.folderId,
    existingFolderId: branch.driveFolderId || undefined,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'branch_folder',
      orgId: org.id,
      branchId: branch.id,
    },
  });

  const monthKey = `${branch.id}_${yearMonth}`;
  const existingMonthRef = org.driveMonthFolderIds?.[monthKey];
  const createdMonth = await ensureDriveFolder({
    token,
    folderName: yearMonth,
    folderRoleLabel: `مجلد الشهر (${yearMonth}) للفرع (${branch.name.trim()})`,
    parentId: branchFolder.folderId,
    existingFolderId: existingMonthRef?.folderId || undefined,
    appProperties: {
      systemId: 'al_eqfal',
      role: 'month_folder',
      orgId: org.id,
      branchId: branch.id,
      yearMonth,
    },
  });

  return {
    orgFolder,
    branchFolder,
    monthFolder: {
      folderId: createdMonth.folderId,
      folderName: createdMonth.folderName,
      webViewLink: createdMonth.webViewLink,
      branchId: branch.id,
      yearMonth,
      updatedAt: new Date().toISOString(),
    },
  };
}

export const DRIVE_NOT_READY_MESSAGE =
  'يجب على مدير المؤسسة ربط Google Drive والتحقق من جاهزيته قبل استخدام النظام.';

export interface OrgDriveReadinessResult {
  isReady: boolean;
  reasonCode:
    | 'ready'
    | 'not_connected'
    | 'missing_org_folder'
    | 'health_failed'
    | 'write_not_verified'
    | 'missing_branch_folder';
  message: string;
  detail?: string;
}

/**
 * Single source of truth evaluating whether an organization (and optional target branch)
 * has a linked Google Drive verified for actual write and read-back operations.
 */
export function evaluateOrgDriveReadiness(
  org: Organization | null | undefined,
  branch?: Branch | null
): OrgDriveReadinessResult {
  if (!org || org.driveConnected !== true) {
    return {
      isReady: false,
      reasonCode: 'not_connected',
      message: DRIVE_NOT_READY_MESSAGE,
      detail: 'لم يتم ربط Google Drive للمؤسسة حتى الآن.',
    };
  }

  if (!org.driveFolderId || !org.driveFolderId.trim()) {
    return {
      isReady: false,
      reasonCode: 'missing_org_folder',
      message: DRIVE_NOT_READY_MESSAGE,
      detail: 'معرّف مجلد المؤسسة في Google Drive مفقود.',
    };
  }

  if (org.driveLastHealthStatus === 'failed') {
    return {
      isReady: false,
      reasonCode: 'health_failed',
      message: DRIVE_NOT_READY_MESSAGE,
      detail: org.driveHealthError || 'فشل آخر اختبار جاهزية للكتابة والقراءة في Google Drive.',
    };
  }

  if (org.driveWriteVerified !== true) {
    return {
      isReady: false,
      reasonCode: 'write_not_verified',
      message: DRIVE_NOT_READY_MESSAGE,
      detail: 'مجلدات Google Drive مرتبطة ولكن لم يُتحقق بعد من صلاحية الكتابة والقراءة الفعلية.',
    };
  }

  if (branch && (!branch.driveFolderId || !branch.driveFolderId.trim())) {
    return {
      isReady: false,
      reasonCode: 'missing_branch_folder',
      message: DRIVE_NOT_READY_MESSAGE,
      detail: `مجلد الفرع (${branch.name}) غير مزامن في Google Drive بعد. يرجى تنفيذ مزامنة المجلدات من إعدادات المدير.`,
    };
  }

  return {
    isReady: true,
    reasonCode: 'ready',
    message: 'Google Drive مرتبط وجاهز للكتابة والقراءة.',
  };
}

export interface DriveWriteReadTestResult {
  verified: true;
  verifiedAt: string;
  testFileId: string;
  testFileName: string;
  cleanedUp: boolean;
  cleanupMessage: string;
}

/**
 * Performs a real end-to-end write, metadata read-back (files.get), content read-back
 * (files.get?alt=media), and best-effort cleanup (files.delete) inside the organization's
 * Drive folder using strictly the existing drive.file OAuth scope.
 * Never persists any token. Throws clear Arabic errors on 401/403/404 or mismatch.
 */
export async function verifyDriveWriteReadCapability(params: {
  token: string;
  org: Organization;
  orgFolderId: string;
}): Promise<DriveWriteReadTestResult> {
  const { token, org, orgFolderId } = params;

  if (!token || !token.trim()) {
    throw new Error('رمز تفويض Google Drive غير متاح لتنفيذ اختبار الكتابة والقراءة.');
  }
  if (!orgFolderId || !orgFolderId.trim()) {
    throw new Error('معرّف مجلد المؤسسة غير متاح لتنفيذ اختبار الكتابة والقراءة في Google Drive.');
  }

  const checkedAt = new Date().toISOString();
  const nonce = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const testFileName = `.al_eqfal_health_check_${org.id}_${nonce}.json`;

  const expectedAppProperties: Record<string, string> = {
    systemId: 'al_eqfal',
    role: 'health_check',
    orgId: org.id,
    nonce,
  };

  const payloadObject = {
    systemId: 'al_eqfal',
    purpose: 'drive_write_read_health_check',
    orgId: org.id,
    orgFolderId,
    nonce,
    checkedAt,
  };
  const payloadText = JSON.stringify(payloadObject);

  const metadata = {
    name: testFileName,
    mimeType: 'application/json',
    parents: [orgFolderId],
    appProperties: expectedAppProperties,
  };

  const boundary = `al_eqfal_boundary_${nonce}`;
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${payloadText}\r\n` +
    `--${boundary}--`;

  let createdFileId: string | null = null;

  const bestEffortTrashCleanup = async (fileId: string): Promise<{ deleted: boolean; note: string }> => {
    try {
      const trashRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,trashed`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ trashed: true }),
        }
      );
      if (trashRes.ok || trashRes.status === 404) {
        return { deleted: true, note: 'تم التحقق ونقل ملف الاختبار المؤقت إلى سلة المهملات بأمان.' };
      }
      return {
        deleted: false,
        note: `تم التحقق بنجاح والاحتفاظ بملف التحقق (${testFileName}) لعدم إمكانية نقله لسلة المهملات (رمز: ${trashRes.status}).`,
      };
    } catch {
      return {
        deleted: false,
        note: `تم التحقق بنجاح والاحتفاظ بملف التحقق (${testFileName}).`,
      };
    }
  };

  try {
    // 1. Write test file via multipart upload
    let createRes: Response;
    try {
      createRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,parents,appProperties,size,trashed',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        }
      );
    } catch (networkErr: any) {
      throw new Error(
        `فشل الاتصال أثناء اختبار الكتابة في Google Drive: ${networkErr?.message || networkErr}`
      );
    }

    if (!createRes.ok) {
      const errJson = await createRes.json().catch(() => ({}));
      throw formatDriveHttpError({
        status: createRes.status,
        apiMessage: errJson?.error?.message,
        folderRoleLabel: 'ملف اختبار الجاهزية',
        folderName: testFileName,
        operation: 'create',
        parentId: orgFolderId,
        orgId: org.id,
      });
    }

    const created = await createRes.json();
    if (!created?.id || typeof created.id !== 'string') {
      throw new Error('استجابة اختبار الكتابة في Google Drive لم تُرجع معرّف ملف صالحاً.');
    }
    const fileId: string = created.id;
    createdFileId = fileId;

    if (created.appProperties) {
      const createPropsErr = findAppPropertiesMismatch(created.appProperties, expectedAppProperties);
      if (createPropsErr) {
        throw new Error(`تعارض خصائص ملف اختبار الكتابة بعد الإنشاء: ${createPropsErr}`);
      }
    }
    if (Array.isArray(created.parents) && !created.parents.includes(orgFolderId)) {
      throw new Error(
        `تم إنشاء ملف الاختبار خارج مجلد المؤسسة المحدد (${orgFolderId}).`
      );
    }

    // 2. Metadata read-back verification via files.get (bounded retry on transient 404)
    const retryDelays = [400, 800];
    let metaDataVerified = false;
    let last404Msg: string | undefined;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      if (attempt > 0) {
        await sleep(retryDelays[attempt - 1]);
      }

      let metaRes: Response;
      try {
        metaRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            fileId
          )}?fields=id,name,mimeType,parents,appProperties,size,trashed`,
          {
            headers: { Authorization: `Bearer ${token}` },
          }
        );
      } catch (networkErr: any) {
        throw new Error(
          `فشل الاتصال أثناء قراءة بيانات ملف الاختبار من Google Drive: ${
            networkErr?.message || networkErr
          }`
        );
      }

      if (metaRes.status === 404) {
        const errJson = await metaRes.json().catch(() => ({}));
        last404Msg = errJson?.error?.message;
        if (attempt < retryDelays.length) {
          continue;
        }
        throw formatDriveHttpError({
          status: 404,
          apiMessage: last404Msg,
          folderRoleLabel: 'ملف اختبار الجاهزية',
          folderName: testFileName,
          operation: 'get',
          folderId: fileId,
          parentId: orgFolderId,
          orgId: org.id,
        });
      }

      if (!metaRes.ok) {
        const errJson = await metaRes.json().catch(() => ({}));
        throw formatDriveHttpError({
          status: metaRes.status,
          apiMessage: errJson?.error?.message,
          folderRoleLabel: 'ملف اختبار الجاهزية',
          folderName: testFileName,
          operation: 'get',
          folderId: fileId,
          parentId: orgFolderId,
          orgId: org.id,
        });
      }

      const meta = await metaRes.json();
      if (meta.id !== fileId || meta.trashed === true) {
        throw new Error('تعذر التحقق من سلامة ملف الاختبار عبر files.get بعد إنشائه.');
      }
      if (meta.name !== testFileName) {
        throw new Error(`اسم ملف الاختبار المقروء (${meta.name}) لا يطابق الاسم المنشأ (${testFileName}).`);
      }
      const metaPropsErr = findAppPropertiesMismatch(meta.appProperties, expectedAppProperties);
      if (metaPropsErr) {
        throw new Error(`خصائص ملف الاختبار المقروءة لا تطابق المتوقع: ${metaPropsErr}`);
      }
      if (!Array.isArray(meta.parents) || !meta.parents.includes(orgFolderId)) {
        throw new Error('مسار المجلد الأب لملف الاختبار المقروء لا يطابق مجلد المؤسسة.');
      }

      metaDataVerified = true;
      break;
    }

    if (!metaDataVerified) {
      throw formatDriveHttpError({
        status: 404,
        apiMessage: last404Msg,
        folderRoleLabel: 'ملف اختبار الجاهزية',
        folderName: testFileName,
        operation: 'get',
        folderId: fileId,
        parentId: orgFolderId,
        orgId: org.id,
      });
    }

    // 3. Content read-back verification via files.get?alt=media
    let mediaRes: Response;
    try {
      mediaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
    } catch (networkErr: any) {
      throw new Error(
        `فشل الاتصال أثناء قراءة محتوى ملف الاختبار من Google Drive: ${
          networkErr?.message || networkErr
        }`
      );
    }

    if (!mediaRes.ok) {
      const errJson = await mediaRes.json().catch(() => ({}));
      throw formatDriveHttpError({
        status: mediaRes.status,
        apiMessage: errJson?.error?.message,
        folderRoleLabel: 'محتوى ملف اختبار الجاهزية',
        folderName: testFileName,
        operation: 'get',
        folderId: fileId,
        parentId: orgFolderId,
        orgId: org.id,
      });
    }

    const readContentText = await mediaRes.text();
    let parsedContent: any;
    try {
      parsedContent = JSON.parse(readContentText);
    } catch {
      throw new Error('محتوى ملف الاختبار المقروء من Google Drive غير صالح أو تالف.');
    }

    if (
      parsedContent?.systemId !== 'al_eqfal' ||
      parsedContent?.purpose !== 'drive_write_read_health_check' ||
      parsedContent?.orgId !== org.id ||
      parsedContent?.orgFolderId !== orgFolderId ||
      parsedContent?.nonce !== nonce ||
      parsedContent?.checkedAt !== checkedAt
    ) {
      throw new Error(
        'فشلت مطابقة محتوى ملف الاختبار المقروء من Google Drive مع البيانات المكتوبة.'
      );
    }

    // 4. Safely move temporary test file to Google Drive Trash (never HTTP DELETE)
    const cleanup = await bestEffortTrashCleanup(fileId);

    return {
      verified: true,
      verifiedAt: checkedAt,
      testFileId: fileId,
      testFileName,
      cleanedUp: cleanup.deleted,
      cleanupMessage: cleanup.note,
    };
  } catch (err) {
    if (createdFileId) {
      await bestEffortTrashCleanup(createdFileId);
    }
    throw err;
  }
}

export interface ClosingExcelDriveUploadResult {
  fileId: string;
  fileName: string;
  webViewLink: string;
  monthFolder: DriveMonthFolderRef;
  orgFolder: DriveFolderRef;
  branchFolder: DriveFolderRef;
  dayFolderId?: string;
  categoryFolderId?: string;
  categoryFolderName?: string;
  unifiedDisplayPath?: string;
  payloadHash: string;
  revision: number;
  updatedExisting: boolean;
  verifiedAt: string;
}

/**
 * Searches inside a concrete month folder for existing closing Excel files matching
 * systemId, role, orgId, branchId, closingId, and target revision.
 */
async function listMatchingClosingExcelFiles(params: {
  token: string;
  monthFolderId: string;
  expectedAppProperties: Record<string, string>;
  fileNameForErrors: string;
}): Promise<any[]> {
  const { token, monthFolderId, expectedAppProperties, fileNameForErrors } = params;

  const queryParts: string[] = [
    `mimeType = '${CLOSING_XLSX_MIME}'`,
    `trashed = false`,
    `'${escapeDriveQueryValue(monthFolderId)}' in parents`,
  ];

  for (const [key, value] of Object.entries(expectedAppProperties)) {
    queryParts.push(
      `appProperties has { key='${escapeDriveQueryValue(key)}' and value='${escapeDriveQueryValue(value)}' }`
    );
  }

  const queryFilter = queryParts.join(' and ');
  let rawFiles: any[] = [];
  let pageToken: string | undefined = undefined;

  do {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('q', queryFilter);
    url.searchParams.set(
      'fields',
      'nextPageToken, files(id, name, mimeType, appProperties, webViewLink, trashed, parents, size)'
    );
    url.searchParams.set('spaces', 'drive');
    url.searchParams.set('includeItemsFromAllDrives', 'false');
    url.searchParams.set('supportsAllDrives', 'false');
    url.searchParams.set('pageSize', '50');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (networkErr: any) {
      throw new Error(
        `فشل الاتصال أثناء البحث عن ملف الإقفال في Google Drive (${fileNameForErrors}): ${
          networkErr?.message || networkErr
        }`
      );
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw formatDriveHttpError({
        status: res.status,
        apiMessage: errJson?.error?.message,
        folderRoleLabel: 'ملف إقفال Excel',
        folderName: fileNameForErrors,
        operation: 'search',
        parentId: monthFolderId,
        orgId: expectedAppProperties.orgId,
      });
    }

    const data = await res.json();
    if (Array.isArray(data.files)) {
      rawFiles = rawFiles.concat(data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return rawFiles.filter((file) => {
    if (!file || typeof file.id !== 'string') return false;
    if (file.trashed === true) return false;
    if (file.mimeType !== CLOSING_XLSX_MIME) return false;
    if (!Array.isArray(file.parents) || !file.parents.includes(monthFolderId)) return false;
    if (findAppPropertiesMismatch(file.appProperties, expectedAppProperties) !== null) return false;
    return true;
  });
}

/**
 * Uploads an approved closing's .xlsx workbook to Google Drive under the approved Unified Hierarchy:
 *   AL EQFAL - {org.name} - {org.id} / الفروع / {branch.name} - {branch.code} / {YYYY} / {MM} / {DD} / {الإقفال الصباحي | الإقفال المسائي}
 * Prevents duplicates per (closingId, revision) via appProperties search + PATCH on retry,
 * strictly enforces new Drive file ID when re-archiving after admin correction,
 * and reads the file back via files.get + files.get?alt=media + exceljs verification
 * before returning success.
 */
export async function uploadAndVerifyClosingExcelToDrive(params: {
  token: string;
  org: Organization;
  branch: Branch;
  closing: ShiftClosing;
  revision: number;
  excelPayload: GeneratedClosingExcel;
  forbiddenPreviousFileId?: string;
  folderStrategy?: 'unified_daily' | 'legacy_month';
  actor: UnifiedDriveActorContext;
}): Promise<ClosingExcelDriveUploadResult> {
  const {
    token,
    org,
    branch,
    closing,
    revision,
    excelPayload,
    forbiddenPreviousFileId,
    folderStrategy = 'unified_daily',
    actor,
  } = params;

  if (!token || !token.trim()) {
    throw new Error('رمز تفويض Google Drive غير متاح لرفع ملف الإقفال.');
  }
  if (!org?.id || !branch?.id || !closing?.id) {
    throw new Error('بيانات المؤسسة أو الفرع أو الإقفال غير مكتملة للرفع إلى Google Drive.');
  }
  if (branch.orgId !== org.id || closing.orgId !== org.id) {
    throw new Error(
      `رفض عزل المؤسسات: لا يمكن رفع إقفال (${closing.orgId}) أو فرع (${branch.orgId}) ضمن مجلد المؤسسة (${org.id}).`
    );
  }
  if (closing.branchId !== branch.id) {
    throw new Error('تعارض بيانات الفرع: الإقفال المحدد لا يتبع للفرع الممرر.');
  }
  if (!Number.isInteger(revision) || revision < 1) {
    throw new Error('رقم إصدار الأرشفة غير صالح.');
  }

  assertUnifiedDriveAccess({
    actor,
    org,
    branch,
    recordOrgId: closing.orgId,
    operation: 'upload_closing_excel',
  });

  const documentType = closing.period === 'morning' ? 'closing_morning' : 'closing_evening';

  // 1. Resolve target folder hierarchy:
  //    - 'unified_daily' (default): <Org Root> / الفروع / <Branch - Code> / <YYYY> / <MM> / <DD> / <الإقفال الصباحي | الإقفال المسائي>
  //    - 'legacy_month' (explicit legacy test compat only): <Org Root> / <Branch - Code> / <YYYY-MM>
  let orgFolder: DriveFolderRef;
  let branchFolder: DriveFolderRef;
  let monthFolder: DriveMonthFolderRef;
  let targetParentFolderId: string;
  let dayFolderId: string | undefined;
  let categoryFolderId: string | undefined;
  let categoryFolderName: string | undefined;
  let unifiedDisplayPath: string | undefined;

  if (folderStrategy === 'unified_daily') {
    const unified = await ensureUnifiedDailyFolderPath({
      token,
      actor,
      org,
      branch,
      date: closing.date,
      documentType,
    });
    orgFolder = {
      folderId: unified.orgFolder.folderId,
      folderName: unified.orgFolder.folderName,
      webViewLink: unified.orgFolder.webViewLink,
      parents: unified.orgFolder.parents,
      reused: unified.orgFolder.reused,
      verifiedViaGet: unified.orgFolder.verifiedViaGet,
    };
    branchFolder = {
      folderId: unified.branchFolder.folderId,
      folderName: unified.branchFolder.folderName,
      webViewLink: unified.branchFolder.webViewLink,
      parents: unified.branchFolder.parents,
      reused: unified.branchFolder.reused,
      verifiedViaGet: unified.branchFolder.verifiedViaGet,
    };
    monthFolder = {
      folderId: unified.monthFolder.folderId,
      folderName: unified.monthFolder.folderName,
      webViewLink: unified.monthFolder.webViewLink,
      branchId: branch.id,
      yearMonth: unified.yearMonth,
      updatedAt: new Date().toISOString(),
      hierarchyVersion: 'unified_v3',
    };
    targetParentFolderId = unified.targetFolder.folderId;
    dayFolderId = unified.dayFolder.folderId;
    categoryFolderId = unified.categoryFolder?.folderId;
    categoryFolderName = unified.categoryFolder?.folderName;
    unifiedDisplayPath = unified.displayPath;
  } else {
    const legacy = await ensureBranchMonthDriveFolder({
      token,
      org,
      branch,
      yearMonth: excelPayload.yearMonth,
    });
    orgFolder = legacy.orgFolder;
    branchFolder = legacy.branchFolder;
    monthFolder = legacy.monthFolder;
    targetParentFolderId = legacy.monthFolder.folderId;
  }

  // 2. Search inside target folder for existing file matching (closingId, revision) to prevent duplicates on retry
  const searchAppProperties: Record<string, string> = {
    systemId: 'al_eqfal',
    role: 'closing_excel',
    orgId: org.id,
    branchId: branch.id,
    closingId: closing.id,
    revision: String(revision),
  };

  const fullAppProperties: Record<string, string> = {
    ...searchAppProperties,
    recordId: closing.id,
    documentType,
    documentDate: closing.date,
    yearMonth: excelPayload.yearMonth,
    payloadHash: excelPayload.payloadHash,
  };

  const existingMatches = await listMatchingClosingExcelFiles({
    token,
    monthFolderId: targetParentFolderId,
    expectedAppProperties: searchAppProperties,
    fileNameForErrors: excelPayload.fileName,
  });

  if (existingMatches.length > 1) {
    const idsList = existingMatches.map((f) => f.id).join(' , ');
    throw new Error(
      `تم العثور على (${existingMatches.length}) ملفات مكررة للإصدار v${revision} من هذا الإقفال داخل Drive (${idsList}). تم إيقاف الرفع لمنع التضارب.`
    );
  }

  const targetFileIdToPatch: string | undefined =
    existingMatches.length === 1 ? existingMatches[0].id : undefined;

  if (targetFileIdToPatch && forbiddenPreviousFileId && targetFileIdToPatch === forbiddenPreviousFileId) {
    throw new Error(
      `تعارض معرّف ملف الإصدار الجديد مع معرّف الإصدار السابق (${forbiddenPreviousFileId}). يجب حفظ الإصدار المصحح في ملف مستقل.`
    );
  }

  // 3. Build binary-safe multipart/related body
  const boundary = `al_eqfal_xlsx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const metadataPayload: Record<string, any> = {
    name: excelPayload.fileName,
    mimeType: CLOSING_XLSX_MIME,
    appProperties: fullAppProperties,
  };
  if (!targetFileIdToPatch) {
    metadataPayload.parents = [targetParentFolderId];
  }

  const encoder = new TextEncoder();
  const headerPart = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadataPayload)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${CLOSING_XLSX_MIME}\r\n\r\n`
  );
  const footerPart = encoder.encode(`\r\n--${boundary}--`);

  const multipartBytes = new Uint8Array(
    headerPart.byteLength + excelPayload.bytes.byteLength + footerPart.byteLength
  );
  multipartBytes.set(headerPart, 0);
  multipartBytes.set(excelPayload.bytes, headerPart.byteLength);
  multipartBytes.set(footerPart, headerPart.byteLength + excelPayload.bytes.byteLength);

  const uploadUrl = targetFileIdToPatch
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        targetFileIdToPatch
      )}?uploadType=multipart&fields=id,name,mimeType,webViewLink,parents,trashed,appProperties,size`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink,parents,trashed,appProperties,size';

  let uploadRes: Response;
  try {
    uploadRes = await fetch(uploadUrl, {
      method: targetFileIdToPatch ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBytes,
    });
  } catch (networkErr: any) {
    throw new Error(
      `فشل الاتصال أثناء رفع ملف Excel (${excelPayload.fileName}) إلى Google Drive: ${
        networkErr?.message || networkErr
      }`
    );
  }

  if (!uploadRes.ok) {
    const errJson = await uploadRes.json().catch(() => ({}));
    throw formatDriveHttpError({
      status: uploadRes.status,
      apiMessage: errJson?.error?.message,
      folderRoleLabel: 'ملف إقفال Excel',
      folderName: excelPayload.fileName,
      operation: 'create',
      folderId: targetFileIdToPatch,
      parentId: targetParentFolderId,
      orgId: org.id,
    });
  }

  const uploaded = await uploadRes.json();
  if (!uploaded?.id || typeof uploaded.id !== 'string') {
    throw new Error('استجابة رفع ملف Excel لم تُرجع معرّف ملف (id) صالحاً من Google Drive.');
  }

  const fileId: string = uploaded.id;
  if (forbiddenPreviousFileId && fileId === forbiddenPreviousFileId) {
    throw new Error(
      `معرّف ملف Excel المرفوع (${fileId}) يطابق معرّف الإصدار السابق؛ يلزم ملف مستقل للإصدار المصحح.`
    );
  }

  // 4. Strict metadata read-back via files.get (bounded 404 retry for Drive indexing latency)
  const retryDelays = [400, 800];
  let verifiedMeta: any = null;
  let last404Msg: string | undefined;

  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    if (attempt > 0) {
      await sleep(retryDelays[attempt - 1]);
    }

    let metaRes: Response;
    try {
      metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          fileId
        )}?fields=id,name,mimeType,webViewLink,parents,trashed,appProperties,size`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
    } catch (networkErr: any) {
      throw new Error(
        `فشل الاتصال أثناء التحقق من بيانات ملف Excel في Drive: ${networkErr?.message || networkErr}`
      );
    }

    if (metaRes.status === 404) {
      const errJson = await metaRes.json().catch(() => ({}));
      last404Msg = errJson?.error?.message;
      if (attempt < retryDelays.length) {
        continue;
      }
      throw formatDriveHttpError({
        status: 404,
        apiMessage: last404Msg,
        folderRoleLabel: 'ملف إقفال Excel',
        folderName: excelPayload.fileName,
        operation: 'get',
        folderId: fileId,
        parentId: targetParentFolderId,
        orgId: org.id,
      });
    }

    if (!metaRes.ok) {
      const errJson = await metaRes.json().catch(() => ({}));
      throw formatDriveHttpError({
        status: metaRes.status,
        apiMessage: errJson?.error?.message,
        folderRoleLabel: 'ملف إقفال Excel',
        folderName: excelPayload.fileName,
        operation: 'get',
        folderId: fileId,
        parentId: targetParentFolderId,
        orgId: org.id,
      });
    }

    verifiedMeta = await metaRes.json();
    break;
  }

  if (!verifiedMeta) {
    throw formatDriveHttpError({
      status: 404,
      apiMessage: last404Msg,
      folderRoleLabel: 'ملف إقفال Excel',
      folderName: excelPayload.fileName,
      operation: 'get',
      folderId: fileId,
      parentId: targetParentFolderId,
      orgId: org.id,
    });
  }

  if (verifiedMeta.id !== fileId || verifiedMeta.trashed === true) {
    throw new Error(`ملف Excel (${fileId}) غير متاح أو موجود في سلة مهملات Google Drive.`);
  }
  if (verifiedMeta.mimeType !== CLOSING_XLSX_MIME) {
    throw new Error(
      `نوع ملف Excel المقروء من Google Drive غير صحيح (${verifiedMeta.mimeType || 'غير معروف'}).`
    );
  }
  if (verifiedMeta.name !== excelPayload.fileName) {
    throw new Error(
      `اسم ملف Excel المقروء (${verifiedMeta.name}) لا يطابق الاسم المتوقع (${excelPayload.fileName}).`
    );
  }
  if (!Array.isArray(verifiedMeta.parents) || !verifiedMeta.parents.includes(targetParentFolderId)) {
    throw new Error(
      `ملف Excel المرفوع لا يقع داخل المجلد المستهدف الصحيح (${targetParentFolderId}).`
    );
  }
  const propsErr = findAppPropertiesMismatch(verifiedMeta.appProperties, fullAppProperties);
  if (propsErr) {
    throw new Error(`خصائص التحقق (appProperties) لملف Excel لا تطابق المتوقع: ${propsErr}`);
  }
  if (Number(verifiedMeta.size) !== excelPayload.byteLength) {
    throw new Error(
      `حجم ملف Excel في Drive (${verifiedMeta.size}) لا يطابق الحجم المرفوع (${excelPayload.byteLength}).`
    );
  }

  // 5. Mandatory binary download + SHA-256 + exceljs content verification via files.get?alt=media
  let mediaRes: Response;
  try {
    mediaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
  } catch (networkErr: any) {
    throw new Error(
      `فشل الاتصال أثناء إعادة قراءة محتوى ملف Excel من Google Drive: ${
        networkErr?.message || networkErr
      }`
    );
  }

  if (!mediaRes.ok) {
    const errJson = await mediaRes.json().catch(() => ({}));
    throw formatDriveHttpError({
      status: mediaRes.status,
      apiMessage: errJson?.error?.message,
      folderRoleLabel: 'محتوى ملف إقفال Excel',
      folderName: excelPayload.fileName,
      operation: 'get',
      folderId: fileId,
      parentId: targetParentFolderId,
      orgId: org.id,
    });
  }

  const downloadedBuffer = await mediaRes.arrayBuffer();
  await verifyDownloadedClosingExcel({
    fileBytes: downloadedBuffer,
    expectedFileSha256: excelPayload.fileSha256,
    expectedClosing: closing,
    expectedOrg: org,
    expectedPayloadHash: excelPayload.payloadHash,
    expectedRevision: revision,
  });

  const rawWebViewLink =
    typeof verifiedMeta.webViewLink === 'string' &&
    /^https:\/\/[a-zA-Z0-9.-]+\/.*$/.test(verifiedMeta.webViewLink) &&
    verifiedMeta.webViewLink.length >= 12 &&
    verifiedMeta.webViewLink.length <= 512
      ? verifiedMeta.webViewLink
      : `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;

  return {
    fileId,
    fileName: excelPayload.fileName,
    webViewLink: rawWebViewLink,
    monthFolder,
    orgFolder,
    branchFolder,
    ...(dayFolderId ? { dayFolderId } : {}),
    ...(categoryFolderId ? { categoryFolderId } : {}),
    ...(categoryFolderName ? { categoryFolderName } : {}),
    ...(unifiedDisplayPath ? { unifiedDisplayPath } : {}),
    payloadHash: excelPayload.payloadHash,
    revision,
    updatedExisting: Boolean(targetFileIdToPatch),
    verifiedAt: new Date().toISOString(),
  };
}

export interface DownloadedOriginalDriveExcel {
  bytes: Uint8Array;
  fileName: string;
  fileId: string;
  revision: number;
  verified: true;
}

/**
 * Downloads the original archived Excel (.xlsx) file directly from Google Drive
 * using its stored Drive File ID and `alt=media`, after strict metadata, ownership,
 * and exceljs content verification.
 */
export async function downloadOriginalClosingExcelFromDrive(params: {
  token: string;
  org: Organization;
  closing: ShiftClosing;
  archiveRecord: ClosingArchiveRecord;
}): Promise<DownloadedOriginalDriveExcel> {
  const { token, org, closing, archiveRecord } = params;

  if (!token || !token.trim()) {
    throw new Error('رمز تفويض Google Drive غير متاح لتنزيل الملف الأصلي.');
  }
  if (!archiveRecord?.driveExcelFileId) {
    throw new Error('لا يوجد معرّف ملف Google Drive مؤرشف لهذا الإقفال حتى الآن.');
  }
  if (closing.orgId !== org.id || archiveRecord.orgId !== org.id || archiveRecord.closingId !== closing.id) {
    throw new Error('بيانات سجل الأرشفة لا تطابق المؤسسة أو الإقفال المحدد.');
  }

  const fileId = archiveRecord.driveExcelFileId;
  const fallbackName = archiveRecord.driveExcelFileName || `${closing.id}.xlsx`;

  // 1. Verify file metadata in Drive via files.get
  let metaRes: Response;
  try {
    metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        fileId
      )}?fields=id,name,mimeType,parents,trashed,appProperties,size`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
  } catch (networkErr: any) {
    throw new Error(
      `فشل الاتصال أثناء التحقق من بيانات ملف Excel في Google Drive: ${networkErr?.message || networkErr}`
    );
  }

  if (!metaRes.ok) {
    const errJson = await metaRes.json().catch(() => ({}));
    throw formatDriveHttpError({
      status: metaRes.status,
      apiMessage: errJson?.error?.message,
      folderRoleLabel: 'ملف إقفال Excel المؤرشف',
      folderName: fallbackName,
      operation: 'get',
      folderId: fileId,
      parentId: archiveRecord.driveMonthFolderId,
      orgId: org.id,
    });
  }

  const meta = await metaRes.json();
  if (!meta?.id || meta.id !== fileId || meta.trashed === true) {
    throw new Error(`الملف المؤرشف (${fileId}) غير متاح أو محذوف في سلة مهملات Google Drive.`);
  }
  if (meta.mimeType !== CLOSING_XLSX_MIME) {
    throw new Error(
      `نوع الملف المسترجع من Google Drive (${meta.mimeType || 'غير معروف'}) ليس ملف Excel (.xlsx) صالحاً.`
    );
  }
  // Canonical `fileId` resolution: do NOT break access if the file was safely moved
  // into the unified daily folder (`الفروع / <Branch> / YYYY / MM / DD`) or renamed.
  // Ownership & integrity are strictly enforced via `appProperties` + SHA-256 + exceljs below.

  const expectedProps: Record<string, string> = {
    systemId: 'al_eqfal',
    role: 'closing_excel',
    orgId: org.id,
    branchId: closing.branchId,
    closingId: closing.id,
  };
  if (typeof archiveRecord.driveRevision === 'number') {
    expectedProps.revision = String(archiveRecord.driveRevision);
  }
  if (archiveRecord.drivePayloadHash) {
    expectedProps.payloadHash = archiveRecord.drivePayloadHash;
  }

  const propsErr = findAppPropertiesMismatch(meta.appProperties, expectedProps);
  if (propsErr) {
    throw new Error(`تعارض خصائص الملف المخزن في Google Drive: ${propsErr}`);
  }

  // 2. Download original binary bytes directly via files.get?alt=media
  let mediaRes: Response;
  try {
    mediaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
  } catch (networkErr: any) {
    throw new Error(
      `فشل الاتصال أثناء تنزيل ملف Excel الأصلي من Google Drive: ${networkErr?.message || networkErr}`
    );
  }

  if (!mediaRes.ok) {
    const errJson = await mediaRes.json().catch(() => ({}));
    throw formatDriveHttpError({
      status: mediaRes.status,
      apiMessage: errJson?.error?.message,
      folderRoleLabel: 'تنزيل ملف Excel الأصلي',
      folderName: fallbackName,
      operation: 'get',
      folderId: fileId,
      parentId: archiveRecord.driveMonthFolderId,
      orgId: org.id,
    });
  }

  const downloadedBuffer = await mediaRes.arrayBuffer();
  const downloadedBytes = new Uint8Array(downloadedBuffer);

  if (meta.size !== undefined && Number(meta.size) > 0 && downloadedBytes.byteLength !== Number(meta.size)) {
    throw new Error(
      `حجم الملف المنزل من Drive (${downloadedBytes.byteLength}) لا يطابق الحجم المسجل (${meta.size}).`
    );
  }

  const verifiedContent = await verifyOriginalArchivedExcelFromDrive({
    fileBytes: downloadedBytes,
    archiveRecord,
  });

  return {
    bytes: downloadedBytes,
    fileName: meta.name || fallbackName,
    fileId,
    revision: verifiedContent.revision,
    verified: true,
  };
}
