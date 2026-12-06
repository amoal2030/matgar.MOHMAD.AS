import type { User } from 'firebase/auth';
import {
  Timestamp,
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { normalizePermissions } from '../security/permissions';
import type {
  InvitationRecord,
  InvitationStatus,
  StaffPermission,
  UserProfile,
  UserRole,
} from '../types/auth';
import type {
  BackendAcceptInvitationRequest,
  CreateOrgManagerInviteInput,
} from '../types/organization';
import { parseFirebaseAuthError } from '../utils/authErrors';
import { resolveApiUrl } from '../utils/apiConfig';
import { OperationType, attachFirestoreDiagnostic } from '../utils/firestoreErrors';
import { validateEmail, validateInviteCode } from '../utils/validators';
import { db } from './firebase';

export type InvitationInspectState =
  | 'valid'
  | 'not_found'
  | 'email_mismatch'
  | 'expired'
  | 'revoked'
  | 'accepted'
  | 'org_not_found'
  | 'org_inactive'
  | 'org_manager_already_assigned'
  | 'account_ineligible'
  | 'unsupported_role';

export interface InvitationInspectResult {
  success: boolean;
  state?: InvitationInspectState;
  invitedEmail?: string;
  signedInEmail?: string;
  role?: 'org_manager';
  organizationId?: string;
  organizationName?: string | null;
  organizationStatus?: string;
  expiresAtMs?: number | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface InviteAcceptResult {
  success: boolean;
  invitation?: InvitationRecord;
  updatedProfile?: UserProfile;
  errorCode?: string;
  errorMessage?: string;
}

export const INVITATION_BACKEND_CONTRACT = {
  inspectEndpoint: '/api/invitations/inspect',
  acceptEndpoint: '/api/invitations/accept',
  method: 'POST',
  authHeader: 'Authorization: Bearer <Firebase_ID_Token>',
  requestBodyExample: { code: 'METJAR_ORG_XXXXXXXX' } satisfies BackendAcceptInvitationRequest,
  requiredServerChecks: [
    'Verify Firebase ID Token via Firebase Admin Auth (verifyIdToken with checkRevoked=true and email_verified === true)',
    'Run a single atomic db.runTransaction on database ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463 covering invitation, user, and organization/branch',
    'Validate invitation document exists (status === pending, expiresAt > now, email === token.email.toLowerCase())',
    'Verify caller users/{uid} exists, is active, has role === customer, organizationId === null, and branchId === null',
    'Mandatorily verify organizations/{invite.organizationId} exists and is active (reject with 404 org-not-found or 409 org-inactive)',
    'If role === org_manager, strictly reject with 409 org-manager-already-assigned if organizations/{organizationId}.managerUid is already bound to another manager (managerUid !== null)',
    'If role is branch_manager or staff, mandatorily verify branches/{invite.branchId} exists, belongs to invite.organizationId, and has managerUid === null for branch_manager',
    'Atomically mark invitations/{code} accepted (usedByUid, usedAt), upgrade users/{uid}, and bind organizations/{organizationId}.managerUid = uid in the same transaction',
  ],
} as const;

export function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof val === 'object' && val !== null) {
    const ts = val as { toMillis?: () => number; toDate?: () => Date; seconds?: number };
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  }
  return 0;
}

export function formatInvitationExpiry(
  val: InvitationRecord['expiresAt'] | unknown,
  lang: 'ar' | 'en' = 'ar'
): string {
  const ms = timestampToMs(val);
  if (!ms || Number.isNaN(ms)) return '—';
  return new Date(ms).toLocaleDateString(lang === 'ar' ? 'ar-SA' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function normalizeExpiresAt(raw: unknown): InvitationRecord['expiresAt'] {
  if (raw instanceof Timestamp || raw instanceof Date) return raw;
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { seconds?: unknown; nanoseconds?: unknown; toMillis?: unknown };
    if (typeof obj.toMillis === 'function' || typeof obj.seconds === 'number') {
      return raw as InvitationRecord['expiresAt'];
    }
  }
  return '';
}

function generateInviteCode(): string {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(12);
  window.crypto.getRandomValues(bytes);
  let code = 'MJ_ORG_';
  for (let i = 0; i < bytes.length; i += 1) {
    code += charset[bytes[i] % charset.length];
  }
  return code;
}

function mapInvitationDoc(id: string, data: Record<string, unknown>): InvitationRecord {
  const role = (
    data.role === 'org_manager' || data.role === 'branch_manager' || data.role === 'staff'
      ? data.role
      : 'org_manager'
  ) as Exclude<UserRole, 'platform_admin' | 'customer'>;

  const status: InvitationStatus =
    data.status === 'accepted' || data.status === 'revoked' || data.status === 'expired'
      ? data.status
      : 'pending';

  return {
    id,
    code: typeof data.code === 'string' ? data.code : id,
    email: typeof data.email === 'string' ? data.email : '',
    role,
    organizationId: typeof data.organizationId === 'string' ? data.organizationId : '',
    organizationName:
      typeof data.organizationName === 'string' ? data.organizationName : undefined,
    branchId: typeof data.branchId === 'string' ? data.branchId : null,
    branchName: typeof data.branchName === 'string' ? data.branchName : null,
    permissions: normalizePermissions(data.permissions),
    status,
    expiresAt: normalizeExpiresAt(data.expiresAt),
    createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : '',
    createdAt: data.createdAt as InvitationRecord['createdAt'],
    usedByUid: typeof data.usedByUid === 'string' ? data.usedByUid : null,
    usedAt: data.usedAt as InvitationRecord['usedAt'],
  };
}

/**
 * Safely inspects an invitation via the trusted Backend (POST /api/invitations/inspect)
 * using the signed-in user's verified Firebase ID Token.
 */
export async function inspectInvitationByCode(
  inviteCode: string,
  currentUser: User
): Promise<InvitationInspectResult> {
  const cleanCode = inviteCode.trim();
  const codeCheck = validateInviteCode(cleanCode, 'ar');
  if (!codeCheck.valid) {
    return {
      success: false,
      errorCode: 'invalid-invite-code',
      errorMessage: codeCheck.error || 'تنسيق رمز الدعوة غير صالح.',
    };
  }

  if (!currentUser.emailVerified) {
    return {
      success: false,
      errorCode: 'email-not-verified',
      errorMessage: 'يجب تأكيد بريدك الإلكتروني أولاً قبل فحص الدعوة.',
    };
  }

  try {
    const idToken = await currentUser.getIdToken(true);
    const response = await fetch(resolveApiUrl(INVITATION_BACKEND_CONTRACT.inspectEndpoint), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ code: cleanCode } satisfies BackendAcceptInvitationRequest),
    });

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        success: false,
        errorCode: 'backend-not-configured',
        errorMessage:
          'خدمة التحقق من الدعوات عبر Backend الموثوق غير متاحة في هذه البيئة الثابتة حالياً، ولا يمكن فحص الدعوة أو تفعيلها من المتصفح.',
      };
    }

    const payload = (await response.json()) as InvitationInspectResult;
    if (!response.ok || !payload.success) {
      return {
        success: false,
        errorCode: payload.errorCode || `http-${response.status}`,
        errorMessage: payload.errorMessage || 'تعذر التحقق من حالة الدعوة.',
      };
    }

    return payload;
  } catch (error: unknown) {
    const parsed = parseFirebaseAuthError(error);
    return {
      success: false,
      errorCode: parsed.code === 'network-error' ? 'backend-not-configured' : parsed.code,
      errorMessage:
        'تعذر الاتصال بخادم التحقق من الدعوات (Backend غير متوفر أو غير مضبوط حالياً). لن يتم تعديل أي صلاحيات من المتصفح.',
    };
  }
}

/**
 * Trusted Backend Invitation Acceptance Client Contract.
 * Role promotion NEVER runs directly in the browser via Firestore client writes;
 * it calls the trusted Backend endpoint (POST /api/invitations/accept) with the
 * verified Firebase ID Token.
 */
export async function acceptInvitationByCode(
  inviteCode: string,
  currentUser: User
): Promise<InviteAcceptResult> {
  const cleanCode = inviteCode.trim();
  const codeCheck = validateInviteCode(cleanCode, 'ar');
  if (!codeCheck.valid) {
    return {
      success: false,
      errorCode: 'invalid-invite-code',
      errorMessage: codeCheck.error || 'تنسيق رمز الدعوة غير صالح.',
    };
  }

  if (!currentUser.emailVerified) {
    return {
      success: false,
      errorCode: 'email-not-verified',
      errorMessage: 'يجب تأكيد بريدك الإلكتروني أولاً قبل قبول أي دعوة.',
    };
  }

  const userEmail = (currentUser.email || '').trim().toLowerCase();
  if (!userEmail) {
    return {
      success: false,
      errorCode: 'missing-email',
      errorMessage: 'لا يحتوي حسابك الحالي على بريد إلكتروني صالح.',
    };
  }

  try {
    const idToken = await currentUser.getIdToken(true);
    const response = await fetch(resolveApiUrl(INVITATION_BACKEND_CONTRACT.acceptEndpoint), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ code: cleanCode } satisfies BackendAcceptInvitationRequest),
    });

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        success: false,
        errorCode: 'backend-not-configured',
        errorMessage:
          'خدمة قبول الدعوات عبر Backend الموثوق (POST /api/invitations/accept) غير متاحة في هذه البيئة الثابتة حالياً، ولا يتم تعديل الدور من المتصفح.',
      };
    }

    const payload = (await response.json()) as InviteAcceptResult;
    if (!response.ok || !payload.success) {
      return {
        success: false,
        errorCode: payload.errorCode || `http-${response.status}`,
        errorMessage:
          payload.errorMessage || 'رفض الخادم الموثوق تفعيل الدعوة. تحقق من صحة الرمز والبريد.',
      };
    }

    return payload;
  } catch (error: unknown) {
    const parsed = parseFirebaseAuthError(error);
    return {
      success: false,
      errorCode: parsed.code === 'network-error' ? 'backend-not-configured' : parsed.code,
      errorMessage:
        'تعذر الوصول إلى نقطة Backend الموثوقة لقبول الدعوات (POST /api/invitations/accept). لن يتم ترقية الصلاحيات من المتصفح.',
    };
  }
}

/**
 * Platform Admin creates an email-bound org_manager invitation in Firestore.
 * Creating this invitation does NOT promote any user account; promotion happens
 * exclusively when the invited user redeems the invitation via trusted Backend.
 */
export async function createOrgManagerInvitation(
  input: CreateOrgManagerInviteInput,
  currentUser: User
): Promise<InvitationRecord> {
  const emailCheck = validateEmail(input.email, 'ar');
  if (!emailCheck.valid) {
    throw { code: 'invalid-email', message: emailCheck.error || 'البريد الإلكتروني غير صالح.' };
  }

  const cleanOrgId = input.organizationId.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanOrgId)) {
    throw { code: 'invalid-organization-id', message: 'معرّف المؤسسة غير صالح.' };
  }

  const orgPath = `organizations/${cleanOrgId}`;
  const orgSnap = await getDocFromServer(doc(db, 'organizations', cleanOrgId)).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.GET,
      path: orgPath,
      source: 'invitationService.createOrgManagerInvitation',
    });
  });

  if (!orgSnap.exists()) {
    throw attachFirestoreDiagnostic(
      {
        code: 'org-not-found',
        message: 'المؤسسة المحددة غير موجودة في قاعدة البيانات ولا يمكن إصدار دعوة لها.',
      },
      {
        operation: OperationType.GET,
        path: orgPath,
        source: 'invitationService.createOrgManagerInvitation',
      }
    );
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  const orgName = input.organizationName.trim().slice(0, 120);
  const ttlDays = Math.min(Math.max(Math.round(input.expiresInDays || 7), 1), 30);
  const expiresAt = Timestamp.fromMillis(Date.now() + ttlDays * 86_400_000);
  const code = generateInviteCode();

  const payload = {
    code,
    email: normalizedEmail,
    role: 'org_manager' as const,
    organizationId: cleanOrgId,
    organizationName: orgName,
    branchId: null,
    branchName: null,
    permissions: [] as StaffPermission[],
    status: 'pending' as const,
    expiresAt,
    createdByUid: currentUser.uid,
    createdAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'invitations', code), payload).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.CREATE,
      path: `invitations/{code} (organizationId=${cleanOrgId})`,
      source: 'invitationService.createOrgManagerInvitation',
    });
  });

  return {
    id: code,
    code,
    email: normalizedEmail,
    role: 'org_manager',
    organizationId: cleanOrgId,
    organizationName: orgName,
    branchId: null,
    branchName: null,
    permissions: [],
    status: 'pending',
    expiresAt,
    createdByUid: currentUser.uid,
  };
}

export async function listOrgInvitations(
  organizationId?: string
): Promise<InvitationRecord[]> {
  const baseRef = collection(db, 'invitations');
  const q = organizationId
    ? query(baseRef, where('organizationId', '==', organizationId))
    : baseRef;
  const path = organizationId
    ? `invitations (organizationId=${organizationId})`
    : 'invitations';

  const snap = await getDocsFromServer(q).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path,
      source: 'invitationService.listOrgInvitations',
    });
  });

  return snap.docs
    .map((d) => mapInvitationDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
}

export async function revokeOrgInvitation(code: string): Promise<void> {
  await updateDoc(doc(db, 'invitations', code), {
    status: 'revoked',
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.UPDATE,
      path: 'invitations/{code}',
      source: 'invitationService.revokeOrgInvitation',
    });
  });
}
