export interface ParsedFirebaseError {
  code: string;
  messageAr: string;
  messageEn: string;
  isPermissionDenied: boolean;
}

export function parseFirebaseAuthError(error: unknown): ParsedFirebaseError {
  const err = error as { code?: string; message?: string };
  const code = err?.code || 'unknown';

  const messageLower = (err?.message || '').toLowerCase();

  if (
    code === 'auth/network-request-failed' ||
    code === 'unavailable' ||
    code === 'network-error' ||
    messageLower.includes('client is offline') ||
    messageLower.includes('network-request-failed') ||
    messageLower.includes('failed to fetch')
  ) {
    return {
      code: 'network-error',
      isPermissionDenied: false,
      messageAr:
        'تعذر الاتصال بالشبكة أو بخدمات Firebase (network-error). يرجى التحقق من اتصال الإنترنت ثم المحاولة مجدداً.',
      messageEn:
        'Unable to reach the network or Firebase services (network-error). Please check your internet connection and try again.',
    };
  }

  switch (code) {
    case 'auth/invalid-email':
      return {
        code,
        isPermissionDenied: false,
        messageAr: 'البريد الإلكتروني غير صالح.',
        messageEn: 'The email address is not valid.',
      };
    case 'auth/user-disabled':
      return {
        code: 'account-suspended',
        isPermissionDenied: false,
        messageAr: 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة المنصة.',
        messageEn: 'This account has been disabled.',
      };
    case 'auth/too-many-requests':
      return {
        code,
        isPermissionDenied: false,
        messageAr: 'تم تجاوز عدد المحاولات المسموح به مؤقتاً. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.',
        messageEn: 'Too many attempts. Please wait a moment and try again.',
      };
    case 'auth/popup-closed-by-user':
      return {
        code,
        isPermissionDenied: false,
        messageAr: 'تم إغلاق نافذة تسجيل الدخول عبر Google قبل إكمال العملية.',
        messageEn: 'Google sign-in popup was closed before completing.',
      };
    case 'auth/cancelled-popup-request':
      return {
        code,
        isPermissionDenied: false,
        messageAr: 'تم إلغاء طلب نافذة تسجيل الدخول السابقة. يرجى المحاولة مرة أخرى.',
        messageEn: 'Previous sign-in popup request was cancelled. Please try again.',
      };
    case 'auth/popup-blocked':
      return {
        code,
        isPermissionDenied: false,
        messageAr: 'تم حظر النافذة المنبثقة من المتصفح. يرجى السماح بالنوافذ المنبثقة لهذا الموقع.',
        messageEn: 'Popup was blocked by the browser. Please allow popups for this site.',
      };
    case 'auth/unauthorized-domain':
      return {
        code,
        isPermissionDenied: false,
        messageAr:
          'نطاق المعاينة الحالي غير مضاف في Authorized domains داخل إعدادات Firebase Authentication.',
        messageEn:
          'This domain is not authorized in Firebase Authentication settings (Authorized domains).',
      };
    case 'auth/operation-not-allowed':
      return {
        code,
        isPermissionDenied: false,
        messageAr:
          'تسجيل الدخول عبر Google غير مفعّل في إعدادات Firebase Authentication.',
        messageEn: 'Google sign-in provider is not enabled in Firebase Authentication.',
      };
    case 'auth/requires-recent-login':
      return {
        code,
        isPermissionDenied: false,
        messageAr: 'انتهت صلاحية الجلسة الحساسة. يرجى تسجيل الخروج وإعادة تسجيل الدخول عبر Google.',
        messageEn: 'Please sign out and sign in with Google again to continue.',
      };
    case 'permission-denied':
      return {
        code,
        isPermissionDenied: true,
        messageAr:
          'تم رفض الوصول من قواعد الأمان في Firestore (permission-denied).',
        messageEn:
          'Firestore denied access (permission-denied). Please review Firestore Security Rules.',
      };
    default:
      return {
        code,
        isPermissionDenied: code.includes('permission-denied'),
        messageAr: err?.message
          ? `حدث خطأ غير متوقع (${code}): ${err.message}`
          : 'حدث خطأ أثناء تنفيذ العملية. يرجى المحاولة لاحقاً.',
        messageEn: err?.message ? `Unexpected error (${code}): ${err.message}` : 'An error occurred.',
      };
  }
}
