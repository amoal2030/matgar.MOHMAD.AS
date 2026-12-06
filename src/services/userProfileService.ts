import type { User } from 'firebase/auth';
import { doc, getDocFromServer, serverTimestamp, setDoc } from 'firebase/firestore';
import { isValidUserRole, normalizePermissions } from '../security/permissions';
import type {
  AccountStatus,
  BackendManageUserAccessRequest,
  BackendManageUserAccessResult,
  ProfileFetchResult,
  StaffPermission,
  UserProfile,
} from '../types/auth';
import { parseFirebaseAuthError } from '../utils/authErrors';
import { resolveApiUrl } from '../utils/apiConfig';
import { OperationType, attachFirestoreDiagnostic } from '../utils/firestoreErrors';
import { FIRESTORE_DATABASE_ID, db } from './firebase';

export const USER_ACCESS_BACKEND_CONTRACT = {
  endpoint: '/api/admin/users/access',
  method: 'POST',
  authHeader: 'Authorization: Bearer <Platform_Admin_Firebase_ID_Token>',
  requiredServerChecks: [
    'Verify Firebase ID Token via Admin Auth (email_verified === true && email.toLowerCase() === amoal2030@gmail.com)',
    'Verify caller document users/{callerUid} has active role === platform_admin',
    'Reject any mutation targeting a platform_admin user or setting role === platform_admin',
    'Execute atomic Admin SDK transaction updating users/{targetUid} and syncing organizations/{orgId}.managerUid when assigning/revoking org_manager',
  ],
} as const;

function parseAccountStatus(raw: unknown): AccountStatus {
  if (raw === 'active' || raw === 'suspended' || raw === 'pending') {
    return raw;
  }
  // Fail-closed for any unknown or missing status value
  return 'suspended';
}

/**
 * Fetches the authoritative user profile & role directly from Firestore server.
 * Rejects unknown or missing roles instead of silently defaulting to customer.
 * Distinguishes 'profile-read-denied' from 'network-error' and never creates fallback profiles.
 */
export async function fetchUserProfileFromFirestore(
  uid: string,
  authEmailVerified: boolean
): Promise<ProfileFetchResult> {
  const path = `users/${uid}`;
  try {
    const snap = await getDocFromServer(doc(db, 'users', uid));
    if (!snap.exists()) {
      return {
        profile: null,
        source: 'none',
      };
    }

    const data = snap.data() as Record<string, unknown>;
    if (!isValidUserRole(data.role)) {
      return {
        profile: null,
        source: 'none',
        errorCode: 'invalid-role',
        errorMessage:
          'قيمة الدور المسجلة في ملف المستخدم غير صالحة أو مفقودة. تم إيقاف الدخول احترازياً.',
      };
    }

    const profile: UserProfile = {
      uid,
      email: typeof data.email === 'string' ? data.email : '',
      displayName: typeof data.displayName === 'string' ? data.displayName : '',
      role: data.role,
      organizationId:
        typeof data.organizationId === 'string' && data.organizationId.trim().length > 0
          ? data.organizationId.trim()
          : null,
      branchId:
        typeof data.branchId === 'string' && data.branchId.trim().length > 0
          ? data.branchId.trim()
          : null,
      permissions: normalizePermissions(data.permissions),
      status: parseAccountStatus(data.status),
      emailVerified: authEmailVerified,
      createdAt: data.createdAt as UserProfile['createdAt'],
      updatedAt: data.updatedAt as UserProfile['updatedAt'],
      lastLoginAt: data.lastLoginAt as UserProfile['lastLoginAt'],
    };

    return {
      profile,
      source: 'firestore',
    };
  } catch (error: unknown) {
    attachFirestoreDiagnostic(error, {
      operation: OperationType.GET,
      path: 'users/{uid}',
      source: 'userProfileService.fetchUserProfileFromFirestore',
    });
    const parsed = parseFirebaseAuthError(error);

    if (parsed.isPermissionDenied || parsed.code === 'permission-denied') {
      return {
        profile: null,
        source: 'none',
        errorCode: 'profile-read-denied',
        errorMessage:
          `رفضت قواعد الأمان في Firestore قراءة ملف المستخدم (profile-read-denied) — العملية: GET — الوثيقة: users/{uid} — القاعدة: ${FIRESTORE_DATABASE_ID}. لم يتم إنشاء أي ملف بديل.`,
      };
    }

    if (parsed.code === 'network-error') {
      return {
        profile: null,
        source: 'none',
        errorCode: 'network-error',
        errorMessage: parsed.messageAr,
      };
    }

    return {
      profile: null,
      source: 'none',
      errorCode: parsed.code,
      errorMessage: parsed.messageAr,
    };
  }
}

/**
 * Creates a strictly restricted 'customer' profile when a verified Google user signs in
 * for the first time and has no existing users/{uid} document.
 * Does NOT perform a redundant pre-read; caller must only invoke after confirming profile is missing.
 */
export async function createCustomerProfileIfMissing(
  user: User,
  overrideDisplayName?: string
): Promise<ProfileFetchResult> {
  if (!user.emailVerified || !user.email) {
    return {
      profile: null,
      source: 'none',
      errorCode: 'email-not-verified',
      errorMessage: 'يجب أن يكون البريد الإلكتروني لحساب Google مؤكداً قبل إنشاء ملف العميل.',
    };
  }

  const trimmedOverride = (overrideDisplayName || '').trim();
  const trimmedAuthName = (user.displayName || '').trim();
  const emailPrefix = (user.email.split('@')[0] || '').trim();
  const cleanName = trimmedOverride || trimmedAuthName || emailPrefix || 'عميل مِتجار';

  const payload = {
    uid: user.uid,
    email: user.email.trim().toLowerCase(),
    displayName: cleanName.slice(0, 80),
    role: 'customer' as const,
    organizationId: null,
    branchId: null,
    permissions: [] as StaffPermission[],
    status: 'active' as const,
    emailVerified: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastLoginAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', user.uid), payload);
    return await fetchUserProfileFromFirestore(user.uid, true);
  } catch (error: unknown) {
    attachFirestoreDiagnostic(error, {
      operation: OperationType.CREATE,
      path: 'users/{uid}',
      source: 'userProfileService.createCustomerProfileIfMissing',
    });
    const parsed = parseFirebaseAuthError(error);

    if (parsed.isPermissionDenied || parsed.code === 'permission-denied') {
      return {
        profile: null,
        source: 'none',
        errorCode: 'profile-create-denied',
        errorMessage:
          `رفضت قواعد الأمان في Firestore إنشاء ملف العميل الجديد (profile-create-denied) — العملية: CREATE — الوثيقة: users/{uid} — القاعدة: ${FIRESTORE_DATABASE_ID}. لم يتم استخدام ملف بديل.`,
      };
    }

    if (parsed.code === 'network-error') {
      return {
        profile: null,
        source: 'none',
        errorCode: 'network-error',
        errorMessage: parsed.messageAr,
      };
    }

    return {
      profile: null,
      source: 'none',
      errorCode: parsed.code,
      errorMessage: parsed.messageAr,
    };
  }
}

/**
 * Trusted Backend Client Contract for Platform Admin user management.
 * Client SDK updates to role/organizationId/branchId/permissions/status are blocked by firestore.rules;
 * administrative user updates execute exclusively through POST /api/admin/users/access (Admin SDK).
 */
export async function updateUserAccessViaBackend(
  request: BackendManageUserAccessRequest,
  adminUser: User
): Promise<BackendManageUserAccessResult> {
  if (!adminUser.emailVerified || (adminUser.email || '').trim().toLowerCase() !== 'amoal2030@gmail.com') {
    return {
      success: false,
      errorCode: 'forbidden',
      errorMessage: 'هذه العملية مقصورة على مدير المنصة الموثق فقط.',
    };
  }

  try {
    const idToken = await adminUser.getIdToken(true);
    const response = await fetch(resolveApiUrl(USER_ACCESS_BACKEND_CONTRACT.endpoint), {
      method: USER_ACCESS_BACKEND_CONTRACT.method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(request),
    });

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        success: false,
        errorCode: 'backend-not-configured',
        errorMessage:
          'تعديل أدوار المستخدمين أو نطاقهم أو حالتهم يتطلب تفعيل نقطة Backend الموثوقة (POST /api/admin/users/access) عبر Firebase Admin SDK، ولا يُسمح به من المتصفح.',
      };
    }

    const payload = (await response.json()) as BackendManageUserAccessResult;
    if (!response.ok || !payload.success) {
      return {
        success: false,
        errorCode: payload.errorCode || `http-${response.status}`,
        errorMessage:
          payload.errorMessage || 'تعذر تنفيذ تحديث صلاحيات المستخدم من الخادم الموثوق.',
      };
    }

    return payload;
  } catch (error: unknown) {
    const parsed = parseFirebaseAuthError(error);
    return {
      success: false,
      errorCode: parsed.code === 'network-error' ? 'backend-not-configured' : parsed.code,
      errorMessage:
        'تعذر الوصول إلى نقطة Backend الموثوقة لإدارة صلاحيات المستخدمين (POST /api/admin/users/access).',
    };
  }
}
