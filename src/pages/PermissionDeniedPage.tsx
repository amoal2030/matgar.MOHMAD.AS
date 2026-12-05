import { Ban, FileWarning, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import { TopHeader } from '../components/layout/TopHeader';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../services/firebase';
import type { ProfileErrorCode } from '../types/auth';

function resolveErrorPresentation(code: ProfileErrorCode | null, lang: 'ar' | 'en') {
  switch (code) {
    case 'profile-read-denied':
      return {
        tone: 'red' as const,
        Icon: ShieldAlert,
        title:
          lang === 'ar'
            ? 'تم رفض قراءة ملف الحساب من Firestore'
            : 'Firestore Denied Reading User Profile',
        description:
          lang === 'ar'
            ? 'نجح تسجيل الدخول عبر Google، لكن قواعد الأمان الحالية في Firestore رفضت قراءة المستند users/{uid}. لم يتم إنشاء أي ملف بديل أو افتراضي.'
            : 'Google authentication succeeded, but current Firestore Security Rules denied reading users/{uid}. No fallback profile was created.',
      };
    case 'profile-create-denied':
      return {
        tone: 'red' as const,
        Icon: FileWarning,
        title:
          lang === 'ar'
            ? 'تم رفض إنشاء ملف العميل في Firestore'
            : 'Firestore Denied Creating Customer Profile',
        description:
          lang === 'ar'
            ? 'لم يُعثر على سجل مسبق للمستخدم، ولكن قواعد الأمان في Firestore رفضت إنشاء ملف العميل الجديد في users/{uid}. لم يتم استخدام أي ملف بديل.'
            : 'No existing user record was found, and Firestore Security Rules denied creating the new customer profile in users/{uid}. No fallback was applied.',
      };
    case 'account-suspended':
      return {
        tone: 'amber' as const,
        Icon: Ban,
        title:
          lang === 'ar'
            ? 'الحساب موقوف أو غير نشط حالياً'
            : 'Account Suspended or Inactive',
        description:
          lang === 'ar'
            ? 'تمت قراءة ملف حسابك بنجاح، لكن حالة الحساب المسجلة في قاعدة البيانات موقوفة أو بانتظار التفعيل. يرجى التواصل مع مدير المؤسسة أو إدارة المنصة.'
            : 'Your user profile was read successfully, but the account status is suspended or pending activation. Please contact your administrator.',
      };
    case 'network-error':
      return {
        tone: 'amber' as const,
        Icon: WifiOff,
        title:
          lang === 'ar'
            ? 'تعذر الاتصال بالشبكة أو بخادم Firestore'
            : 'Network or Firestore Connection Error',
        description:
          lang === 'ar'
            ? 'حدث انقطاع في الشبكة أو تعذر الوصول إلى خوادم Firebase أثناء التحقق من الحساب. تأكد من اتصالك بالإنترنت ثم أعد المحاولة.'
            : 'A network interruption prevented reaching Firebase Auth or Firestore. Check your internet connection and retry.',
      };
    case 'invalid-role':
      return {
        tone: 'red' as const,
        Icon: ShieldAlert,
        title:
          lang === 'ar'
            ? 'بيانات الدور غير صالحة في قاعدة البيانات'
            : 'Invalid Role Configuration',
        description:
          lang === 'ar'
            ? 'تم إيقاف الدخول لأن سجل الحساب في Firestore يحتوي على دور غير معروف أو غير صالح، ولم يتم تحويله تلقائياً إلى عميل.'
            : 'Sign-in halted because your Firestore user record contains an unknown or invalid role.',
      };
    default:
      return {
        tone: 'red' as const,
        Icon: ShieldAlert,
        title:
          lang === 'ar'
            ? 'تعذر إتمام التحقق من ملف الحساب'
            : 'Unable to Verify Account Profile',
        description:
          lang === 'ar'
            ? 'حدث خطأ أثناء التحقق من ملف الحساب في قاعدة البيانات. لم يتم تطبيق أي صلاحيات افتراضية.'
            : 'An error occurred while verifying your account profile in Firestore. No default permissions were applied.',
      };
  }
}

export function PermissionDeniedPage() {
  const {
    firebaseUser,
    profileErrorCode,
    profileErrorMessage,
    profileLoading,
    refreshProfile,
    signOut,
  } = useAuth();
  const { lang, t } = useLanguage();

  const { tone, Icon, title, description } = resolveErrorPresentation(profileErrorCode, lang);
  const iconStyle =
    tone === 'amber'
      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
      : 'bg-red-500/10 text-red-600 dark:text-red-400';
  const codeTextStyle =
    tone === 'amber'
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-red-600 dark:text-red-400';

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F7FC] dark:bg-[#0B1623]">
      <TopHeader />
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-xl w-full bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-8 space-y-6">
          <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${iconStyle}`}>
            <Icon className="w-6 h-6" />
          </div>

          <div className="space-y-2">
            <h1 className="text-xl font-bold text-[#10243A] dark:text-white">{title}</h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {description}
            </p>
          </div>

          <div className="p-4 rounded-xl bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">
                {lang === 'ar' ? 'رمز الحالة' : 'Status Code'}
              </span>
              <span className={`font-mono-tabular font-semibold ${codeTextStyle}`}>
                {profileErrorCode || 'unknown'}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Project ID</span>
              <span className="font-mono-tabular text-[#10243A] dark:text-slate-200">
                {FIREBASE_PROJECT_ID}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Database ID</span>
              <span className="font-mono-tabular text-[#10243A] dark:text-slate-200 truncate">
                {FIRESTORE_DATABASE_ID}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">UID</span>
              <span className="font-mono-tabular text-[#10243A] dark:text-slate-200 truncate">
                {firebaseUser?.uid}
              </span>
            </div>
            {profileErrorMessage && (
              <p className="pt-2 border-t border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 leading-relaxed">
                {profileErrorMessage}
              </p>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={refreshProfile}
              disabled={profileLoading}
              className="flex-1 py-2.5 px-4 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${profileLoading ? 'animate-spin' : ''}`} />
              <span>{t.retryBtn}</span>
            </button>
            <button
              type="button"
              onClick={signOut}
              className="py-2.5 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium transition-colors cursor-pointer"
            >
              {t.signOutBtn}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
