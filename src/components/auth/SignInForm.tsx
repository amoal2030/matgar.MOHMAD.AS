import { Info, Loader2, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import { loginWithGooglePopup } from '../../services/authService';
import { parseFirebaseAuthError } from '../../utils/authErrors';

export function SignInForm() {
  const { lang, t } = useLanguage();
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleLogin = async () => {
    setError(null);
    setGoogleSubmitting(true);
    try {
      await loginWithGooglePopup();
    } catch (err: unknown) {
      const parsed = parseFirebaseAuthError(err);
      setError(lang === 'ar' ? parsed.messageAr : parsed.messageEn);
    } finally {
      setGoogleSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F4F7FC] dark:bg-[#0E1926] flex items-start gap-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
        <Info className="w-4 h-4 text-[#1764FF] shrink-0 mt-0.5" />
        <span>{t.googleCustomerNotice}</span>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs sm:text-sm text-red-700 dark:text-red-300 leading-relaxed"
        >
          {error}
        </div>
      )}

      <button
        type="button"
        onClick={handleGoogleLogin}
        disabled={googleSubmitting}
        className="w-full py-3 px-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] hover:bg-slate-50 dark:hover:bg-slate-800/80 disabled:opacity-60 text-[#10243A] dark:text-slate-100 text-sm font-semibold inline-flex items-center justify-center gap-3 shadow-xs transition-colors cursor-pointer"
      >
        {googleSubmitting ? (
          <Loader2 className="w-4 h-4 animate-spin text-[#1764FF]" />
        ) : (
          <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            />
            <path
              fill="#34A853"
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
              fill="#FBBC05"
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
            />
            <path
              fill="#EA4335"
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
            />
          </svg>
        )}
        <span>{t.googleSignInBtn}</span>
      </button>

      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
        <ShieldCheck className="w-4 h-4 text-[#08C99B] shrink-0" />
        <span>
          {lang === 'ar'
            ? 'المصادقة محصورة بحسابات Google الموثّقة دون كلمات مرور محلية.'
            : 'Authentication is restricted to verified Google accounts with no local passwords.'}
        </span>
      </div>
    </div>
  );
}
