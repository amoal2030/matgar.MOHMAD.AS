import { Loader2, MailCheck, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { TopHeader } from '../components/layout/TopHeader';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import { parseFirebaseAuthError } from '../utils/authErrors';

export function EmailVerificationPage() {
  const { firebaseUser, profileErrorMessage, refreshVerificationState, signOut } = useAuth();
  const { lang, t } = useLanguage();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRefresh = async () => {
    setError(null);
    setChecking(true);
    try {
      const verified = await refreshVerificationState();
      if (!verified) {
        setError(
          lang === 'ar'
            ? 'لا يزال البريد غير مؤكد في رمز المصادقة (email-not-verified). يرجى استخدام حساب Google ببريد موثق.'
            : 'Email is still not verified in the Auth token (email-not-verified). Please sign in with a verified Google account.'
        );
      }
    } catch (err: unknown) {
      const parsed = parseFirebaseAuthError(err);
      setError(lang === 'ar' ? parsed.messageAr : parsed.messageEn);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F7FC] dark:bg-[#0B1623]">
      <TopHeader />
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-lg w-full bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-8 space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="w-12 h-12 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <MailCheck className="w-6 h-6" />
            </div>
            <span className="font-mono-tabular text-xs font-semibold text-amber-700 dark:text-amber-300">
              email-not-verified
            </span>
          </div>

          <div className="space-y-2">
            <h1 className="text-xl font-bold text-[#10243A] dark:text-white">
              {t.verifyEmailTitle}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {profileErrorMessage || t.verifyEmailDesc}
            </p>
            {firebaseUser?.email && (
              <p className="text-xs font-mono-tabular text-[#1764FF] pt-1" dir="ltr">
                {firebaseUser.email}
              </p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 leading-relaxed"
            >
              {error}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={checking}
              className="flex-1 py-2.5 px-4 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {checking ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              <span>{t.refreshStatusBtn}</span>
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
