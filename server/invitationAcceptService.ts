export interface DecodedAuthToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

export interface AuthTokenVerifier {
  verifyIdToken: (idToken: string, checkRevoked?: boolean) => Promise<DecodedAuthToken>;
}

export interface DocSnapshotLike {
  exists: boolean;
  data: () => Record<string, unknown> | undefined;
}

export interface DocRefLike {
  id: string;
  path: string;
}

export interface TransactionLike {
  get: (ref: DocRefLike) => Promise<DocSnapshotLike>;
  update: (ref: DocRefLike, data: Record<string, unknown>) => unknown;
}

export interface FirestoreAdapter {
  doc: (path: string) => DocRefLike;
  getDoc: (ref: DocRefLike) => Promise<DocSnapshotLike>;
  runTransaction: <T>(fn: (tx: TransactionLike) => Promise<T>) => Promise<T>;
  serverTimestamp: () => unknown;
}

export interface ServiceDeps {
  authVerifier: AuthTokenVerifier;
  db: FirestoreAdapter;
  now?: () => number;
}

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

export interface InspectInvitationResponse {
  success: boolean;
  httpStatus: number;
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

export interface AcceptInvitationResponse {
  success: boolean;
  httpStatus: number;
  invitation?: {
    id: string;
    code: string;
    email: string;
    role: 'org_manager';
    organizationId: string;
    organizationName: string | null;
    status: 'accepted';
  };
  errorCode?: string;
  errorMessage?: string;
}

const INVITE_CODE_REGEX = /^[a-zA-Z0-9_-]{6,64}$/;
const DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

const FORBIDDEN_CLIENT_KEYS = new Set([
  'uid',
  'email',
  'role',
  'organizationId',
  'branchId',
  'permissions',
  'status',
  'managerUid',
]);

class DomainHttpError extends Error {
  readonly httpStatus: number;
  readonly errorCode: string;

  constructor(httpStatus: number, errorCode: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.errorCode = errorCode;
  }
}

export function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== 'string') return null;
  const trimmed = authorizationHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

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
    const obj = val as {
      toMillis?: () => number;
      toDate?: () => Date;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof obj.toMillis === 'function') return obj.toMillis();
    if (typeof obj.toDate === 'function') return obj.toDate().getTime();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
    if (typeof obj._seconds === 'number') return obj._seconds * 1000;
  }
  return 0;
}

export function validateAcceptRequestBody(
  body: unknown
): { ok: true; code: string } | { ok: false; httpStatus: number; errorCode: string; errorMessage: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'invalid-request-payload',
      errorMessage: 'تنسيق الطلب غير صالح.',
    };
  }

  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_CLIENT_KEYS.has(key)) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'forbidden-client-fields',
        errorMessage: 'لا يُقبل تمرير الدور أو بيانات المستخدم أو المؤسسة من المتصفح.',
      };
    }
  }

  const rawCode = record.code;
  if (typeof rawCode !== 'string' || !INVITE_CODE_REGEX.test(rawCode.trim())) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'invalid-invite-code',
      errorMessage: 'تنسيق رمز الدعوة غير صالح.',
    };
  }

  return { ok: true, code: rawCode.trim() };
}

function isIamOrPermissionInfraError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = String(e.code ?? '').toLowerCase();
  const msg = String(e.message ?? '').toLowerCase();
  return (
    code === '7' ||
    code === 'permission-denied' ||
    code === 'auth/insufficient-permission' ||
    code === 'app/invalid-credential' ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('could not load the default credentials') ||
    msg.includes('permission_denied')
  );
}

function mapTokenVerificationError(err: unknown): {
  httpStatus: number;
  errorCode: string;
  errorMessage: string;
} {
  if (isIamOrPermissionInfraError(err)) {
    return {
      httpStatus: 503,
      errorCode: 'backend-iam-permission-denied',
      errorMessage:
        'لا يملك خادم Backend صلاحيات IAM الكافية للتحقق من الجلسة أو قراءة قاعدة البيانات في المشروع المعتمد.',
    };
  }

  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';

  if (code === 'auth/id-token-revoked') {
    return {
      httpStatus: 401,
      errorCode: 'token-revoked',
      errorMessage: 'تم إبطال جلسة الدخول الحالية. يرجى تسجيل الدخول مجدداً باستخدام Google.',
    };
  }

  if (code === 'auth/id-token-expired') {
    return {
      httpStatus: 401,
      errorCode: 'token-expired',
      errorMessage: 'انتهت صلاحية جلسة المصادقة. يرجى إعادة التحقق والمحاولة مجدداً.',
    };
  }

  return {
    httpStatus: 401,
    errorCode: 'unauthenticated',
    errorMessage: 'تعذر التحقق من رمز المصادقة. يرجى تسجيل الدخول عبر Google ثم المحاولة مجدداً.',
  };
}

async function verifyCaller(
  authVerifier: AuthTokenVerifier,
  idToken: string | null
): Promise<{ uid: string; email: string }> {
  if (!idToken) {
    throw new DomainHttpError(
      401,
      'unauthenticated',
      'يجب تسجيل الدخول عبر Google وإرفاق رمز المصادقة الموثّق.'
    );
  }

  let decoded: DecodedAuthToken;
  try {
    decoded = await authVerifier.verifyIdToken(idToken, true);
  } catch (err) {
    const mapped = mapTokenVerificationError(err);
    throw new DomainHttpError(mapped.httpStatus, mapped.errorCode, mapped.errorMessage);
  }

  if (decoded.email_verified !== true) {
    throw new DomainHttpError(
      403,
      'email-not-verified',
      'يجب تأكيد البريد الإلكتروني في حساب Google قبل التحقق من الدعوة أو قبولها.'
    );
  }

  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (!email) {
    throw new DomainHttpError(
      403,
      'missing-email',
      'الحساب الحالي لا يحتوي على بريد إلكتروني صالح في رمز المصادقة.'
    );
  }

  if (!decoded.uid || !DOC_ID_REGEX.test(decoded.uid)) {
    throw new DomainHttpError(401, 'unauthenticated', 'معرّف المستخدم غير صالح.');
  }

  return { uid: decoded.uid, email };
}

/**
 * Safely inspects an invitation ONLY for an authenticated, email-verified user.
 * Never leaks invitation email or organization metadata if the invite does not exist
 * or belongs to a different email address.
 */
export async function inspectInvitationForUser(
  deps: ServiceDeps,
  params: { idToken: string | null; code: string }
): Promise<InspectInvitationResponse> {
  try {
    const cleanCode = params.code.trim();
    if (!INVITE_CODE_REGEX.test(cleanCode)) {
      return {
        success: false,
        httpStatus: 400,
        errorCode: 'invalid-invite-code',
        errorMessage: 'تنسيق رمز الدعوة غير صالح.',
      };
    }

    const caller = await verifyCaller(deps.authVerifier, params.idToken);
    const nowMs = (deps.now ?? Date.now)();

    const inviteSnap = await deps.db.getDoc(deps.db.doc(`invitations/${cleanCode}`));
    if (!inviteSnap.exists) {
      return {
        success: true,
        httpStatus: 200,
        state: 'not_found',
      };
    }

    const inviteData = inviteSnap.data() ?? {};
    const inviteEmail =
      typeof inviteData.email === 'string' ? inviteData.email.trim().toLowerCase() : '';

    // Strict anti-leak guard: do NOT expose invite email or org info to another account
    if (!inviteEmail || inviteEmail !== caller.email) {
      return {
        success: true,
        httpStatus: 200,
        state: 'email_mismatch',
        signedInEmail: caller.email,
      };
    }

    const inviteRole = inviteData.role;
    const orgId =
      typeof inviteData.organizationId === 'string' ? inviteData.organizationId.trim() : '';
    const expiresAtMs = timestampToMs(inviteData.expiresAt);
    const inviteStatus = String(inviteData.status ?? 'pending');
    const orgNameFromInvite =
      typeof inviteData.organizationName === 'string' ? inviteData.organizationName : null;

    if (inviteRole !== 'org_manager') {
      return {
        success: true,
        httpStatus: 200,
        state: 'unsupported_role',
        invitedEmail: inviteEmail,
        organizationName: orgNameFromInvite,
        expiresAtMs: expiresAtMs || null,
      };
    }

    if (inviteStatus === 'accepted') {
      return {
        success: true,
        httpStatus: 200,
        state: 'accepted',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId || undefined,
        organizationName: orgNameFromInvite,
        expiresAtMs: expiresAtMs || null,
      };
    }

    if (inviteStatus === 'revoked') {
      return {
        success: true,
        httpStatus: 200,
        state: 'revoked',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId || undefined,
        organizationName: orgNameFromInvite,
        expiresAtMs: expiresAtMs || null,
      };
    }

    if (inviteStatus === 'expired' || !expiresAtMs || expiresAtMs <= nowMs) {
      return {
        success: true,
        httpStatus: 200,
        state: 'expired',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId || undefined,
        organizationName: orgNameFromInvite,
        expiresAtMs: expiresAtMs || null,
      };
    }

    if (inviteStatus !== 'pending' || !DOC_ID_REGEX.test(orgId)) {
      return {
        success: true,
        httpStatus: 200,
        state: 'org_not_found',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        expiresAtMs: expiresAtMs || null,
      };
    }

    const [orgSnap, userSnap] = await Promise.all([
      deps.db.getDoc(deps.db.doc(`organizations/${orgId}`)),
      deps.db.getDoc(deps.db.doc(`users/${caller.uid}`)),
    ]);

    if (!orgSnap.exists) {
      return {
        success: true,
        httpStatus: 200,
        state: 'org_not_found',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId,
        organizationName: orgNameFromInvite,
        expiresAtMs,
      };
    }

    const orgData = orgSnap.data() ?? {};
    const resolvedOrgName =
      typeof orgData.name === 'string' && orgData.name.trim()
        ? orgData.name.trim()
        : orgNameFromInvite;
    const orgStatus = typeof orgData.status === 'string' ? orgData.status : 'inactive';
    const existingManagerUid =
      typeof orgData.managerUid === 'string' && orgData.managerUid.trim()
        ? orgData.managerUid.trim()
        : null;

    if (orgStatus !== 'active') {
      return {
        success: true,
        httpStatus: 200,
        state: 'org_inactive',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId,
        organizationName: resolvedOrgName,
        organizationStatus: orgStatus,
        expiresAtMs,
      };
    }

    if (existingManagerUid !== null) {
      return {
        success: true,
        httpStatus: 200,
        state: 'org_manager_already_assigned',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId,
        organizationName: resolvedOrgName,
        organizationStatus: orgStatus,
        expiresAtMs,
      };
    }

    const userData = userSnap.exists ? (userSnap.data() ?? {}) : null;
    const userEligible =
      Boolean(userData) &&
      userData?.status === 'active' &&
      userData?.role === 'customer' &&
      (userData?.organizationId ?? null) === null &&
      (userData?.branchId ?? null) === null;

    if (!userEligible) {
      return {
        success: true,
        httpStatus: 200,
        state: 'account_ineligible',
        invitedEmail: inviteEmail,
        role: 'org_manager',
        organizationId: orgId,
        organizationName: resolvedOrgName,
        organizationStatus: orgStatus,
        expiresAtMs,
      };
    }

    return {
      success: true,
      httpStatus: 200,
      state: 'valid',
      invitedEmail: inviteEmail,
      role: 'org_manager',
      organizationId: orgId,
      organizationName: resolvedOrgName,
      organizationStatus: orgStatus,
      expiresAtMs,
    };
  } catch (err) {
    if (err instanceof DomainHttpError) {
      return {
        success: false,
        httpStatus: err.httpStatus,
        errorCode: err.errorCode,
        errorMessage: err.message,
      };
    }
    if (isIamOrPermissionInfraError(err)) {
      return {
        success: false,
        httpStatus: 503,
        errorCode: 'backend-iam-permission-denied',
        errorMessage:
          'لا يملك خادم Backend صلاحيات IAM الكافية لقراءة الدعوة من قاعدة البيانات.',
      };
    }
    return {
      success: false,
      httpStatus: 500,
      errorCode: 'internal-server-error',
      errorMessage: 'حدث خطأ غير متوقع أثناء فحص الدعوة.',
    };
  }
}

/**
 * Atomically accepts an org_manager invitation in a single Firestore transaction.
 * Rejects unverified tokens, email mismatches, expired/revoked/used invites,
 * missing/inactive organizations, and organizations that already have a manager.
 */
export async function acceptInvitationForUser(
  deps: ServiceDeps,
  params: { idToken: string | null; body: unknown }
): Promise<AcceptInvitationResponse> {
  try {
    const bodyCheck = validateAcceptRequestBody(params.body);
    if (!bodyCheck.ok) {
      return {
        success: false,
        httpStatus: bodyCheck.httpStatus,
        errorCode: bodyCheck.errorCode,
        errorMessage: bodyCheck.errorMessage,
      };
    }

    const code = bodyCheck.code;
    const caller = await verifyCaller(deps.authVerifier, params.idToken);
    const nowMs = (deps.now ?? Date.now)();

    const result = await deps.db.runTransaction(async (tx) => {
      const inviteRef = deps.db.doc(`invitations/${code}`);
      const userRef = deps.db.doc(`users/${caller.uid}`);

      const inviteSnap = await tx.get(inviteRef);
      if (!inviteSnap.exists) {
        throw new DomainHttpError(
          404,
          'invite-not-found',
          'رمز الدعوة غير موجود أو تم حذفه.'
        );
      }

      const inviteData = inviteSnap.data() ?? {};
      const inviteStatus = String(inviteData.status ?? '');
      const inviteEmail =
        typeof inviteData.email === 'string' ? inviteData.email.trim().toLowerCase() : '';
      const inviteRole = inviteData.role;
      const orgId =
        typeof inviteData.organizationId === 'string' ? inviteData.organizationId.trim() : '';
      const expiresAtMs = timestampToMs(inviteData.expiresAt);

      if (inviteStatus === 'accepted') {
        throw new DomainHttpError(
          409,
          'invite-already-used',
          'تم استخدام هذه الدعوة مسبقاً ولا يمكن إعادة تفعيلها.'
        );
      }

      if (inviteStatus === 'revoked') {
        throw new DomainHttpError(
          410,
          'invite-revoked',
          'تم إلغاء هذه الدعوة من قبل إدارة المنصة.'
        );
      }

      if (inviteStatus === 'expired' || !expiresAtMs || expiresAtMs <= nowMs) {
        throw new DomainHttpError(
          410,
          'invite-expired',
          'انتهت صلاحية هذه الدعوة ولم تعد قابلة للتفعيل.'
        );
      }

      if (inviteStatus !== 'pending') {
        throw new DomainHttpError(
          409,
          'invite-invalid-state',
          'حالة الدعوة الحالية لا تسمح بتفعيلها.'
        );
      }

      if (!inviteEmail || inviteEmail !== caller.email) {
        throw new DomainHttpError(
          403,
          'invite-email-mismatch',
          'البريد الإلكتروني المسجّل به حالياً لا يطابق البريد المدعو إليه.'
        );
      }

      if (inviteRole !== 'org_manager') {
        throw new DomainHttpError(
          403,
          'unsupported-invite-role',
          'تقبل نقطة التفعيل هذه دعوات مديري المؤسسات فقط.'
        );
      }

      if (!DOC_ID_REGEX.test(orgId)) {
        throw new DomainHttpError(
          409,
          'invalid-invite-organization',
          'معرّف المؤسسة المرتبط بالدعوة غير صالح.'
        );
      }

      const orgRef = deps.db.doc(`organizations/${orgId}`);
      const [userSnap, orgSnap] = await Promise.all([tx.get(userRef), tx.get(orgRef)]);

      if (!userSnap.exists) {
        throw new DomainHttpError(
          404,
          'user-profile-missing',
          'لم يتم العثور على ملف حسابك في قاعدة البيانات. يرجى تحديث الصفحة ثم المحاولة مجدداً.'
        );
      }

      const userData = userSnap.data() ?? {};
      if (userData.status !== 'active') {
        throw new DomainHttpError(
          403,
          'account-suspended',
          'حسابك موقوف أو غير نشط حالياً ولا يمكن ترقيته.'
        );
      }

      if (
        userData.role !== 'customer' ||
        (userData.organizationId ?? null) !== null ||
        (userData.branchId ?? null) !== null
      ) {
        throw new DomainHttpError(
          409,
          'invite-role-conflict',
          'حسابك يملك دوراً إدارياً أو يرتبط بمؤسسة بالفعل، ولا يمكن استخدام الدعوة له.'
        );
      }

      if (!orgSnap.exists) {
        throw new DomainHttpError(
          404,
          'org-not-found',
          'المؤسسة المرتبطة بهذه الدعوة غير موجودة في قاعدة البيانات.'
        );
      }

      const orgData = orgSnap.data() ?? {};
      if (orgData.status !== 'active') {
        throw new DomainHttpError(
          409,
          'org-inactive',
          'المؤسسة المرتبطة بهذه الدعوة معطّلة حالياً ولا يمكن قبول الدعوة لها.'
        );
      }

      if (orgData.managerUid !== null && orgData.managerUid !== undefined) {
        throw new DomainHttpError(
          409,
          'org-manager-already-assigned',
          'هذه المؤسسة مرتبطة بمدير مؤسسة آخر بالفعل.'
        );
      }

      const serverTs = deps.db.serverTimestamp();
      const resolvedOrgName =
        typeof orgData.name === 'string' && orgData.name.trim()
          ? orgData.name.trim()
          : typeof inviteData.organizationName === 'string'
            ? inviteData.organizationName
            : null;

      tx.update(inviteRef, {
        status: 'accepted',
        usedByUid: caller.uid,
        usedAt: serverTs,
      });

      tx.update(userRef, {
        role: 'org_manager',
        organizationId: orgId,
        branchId: null,
        permissions: [],
        updatedAt: serverTs,
      });

      tx.update(orgRef, {
        managerUid: caller.uid,
        updatedAt: serverTs,
      });

      return {
        id: code,
        code,
        email: inviteEmail,
        role: 'org_manager' as const,
        organizationId: orgId,
        organizationName: resolvedOrgName,
        status: 'accepted' as const,
      };
    });

    return {
      success: true,
      httpStatus: 200,
      invitation: result,
    };
  } catch (err) {
    if (err instanceof DomainHttpError) {
      return {
        success: false,
        httpStatus: err.httpStatus,
        errorCode: err.errorCode,
        errorMessage: err.message,
      };
    }

    if (isIamOrPermissionInfraError(err)) {
      return {
        success: false,
        httpStatus: 503,
        errorCode: 'backend-iam-permission-denied',
        errorMessage:
          'لا يملك خادم Backend صلاحيات IAM الكافية لتنفيذ المعاملة في Firestore.',
      };
    }

    return {
      success: false,
      httpStatus: 500,
      errorCode: 'internal-server-error',
      errorMessage: 'حدث خطأ غير متوقع في الخادم أثناء تفعيل الدعوة.',
    };
  }
}
