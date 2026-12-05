import { KeyRound, ShieldCheck, Store, Users } from 'lucide-react';
import { useState } from 'react';
import { SignInForm } from '../components/auth/SignInForm';
import { TopHeader } from '../components/layout/TopHeader';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';

type PortalTab = 'signin' | 'invite';

interface AuthPortalPageProps {
  initialInviteCode?: string | null;
}

export function AuthPortalPage({ initialInviteCode }: AuthPortalPageProps) {
  const { lang, t } = useLanguage();
  const { sessionNotice, clearSessionNotice, connectionStatus } = useAuth();
  const [activeTab, setActiveTab] = useState<PortalTab>(initialInviteCode ? 'invite' : 'signin');

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F7FC] dark:bg-[#0B1623]">
      <TopHeader />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-8 py-8 lg:py-12 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111E2E] items-stretch">
          {/* Brand Architectural Panel (Navy #10243A) */}
          <section className="lg:col-span-5 bg-[#10243A] text-white p-8 sm:p-10 lg:p-12 flex flex-col justify-between gap-10">
            <div className="space-y-6">
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold text-[#08C99B]">
                  {lang === 'ar' ? 'مِتجار · METJAR' : 'METJAR · مِتجار'}
                </span>
                <span className="text-slate-400" aria-hidden="true">
                  /
                </span>
                <span className="text-xs text-slate-300">
                  {lang === 'ar' ? 'بنية متعددة المؤسسات' : 'Multi-Tenant Commerce'}
                </span>
              </div>

              <h1 className="text-2xl sm:text-3xl font-bold leading-snug text-white">
                {lang === 'ar'
                  ? 'إدارة موحّدة للمؤسسات والمتاجر والفروع بصلاحيات معزولة'
                  : 'Unified Multi-Enterprise & Branch Commerce with Strict Role Isolation'}
              </h1>

              <p className="text-sm text-slate-300 leading-relaxed">
                {t.portalSubtitle}
              </p>
            </div>

            <div className="space-y-4 border-t border-white/10 pt-6">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-[#08C99B] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {lang === 'ar' ? 'دخول حصري وموحّد عبر Google' : 'Google-Only Verified Authentication'}
                  </h2>
                  <p className="text-xs text-slate-300 leading-relaxed mt-0.5">
                    {lang === 'ar'
                      ? 'لا يتم منح أي صلاحيات إدارية عند التسجيل العام؛ تُقرأ الأدوار حصراً من سجل المستخدم الموثق في Firestore.'
                      : 'Public sign-in never grants administrative access; roles are strictly resolved from verified Firestore records.'}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Users className="w-5 h-5 text-[#1764FF] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {lang === 'ar' ? 'انضمام بالدعوات المرتبطة بالبريد' : 'Email-Bound Single-Use Invitations'}
                  </h2>
                  <p className="text-xs text-slate-300 leading-relaxed mt-0.5">
                    {lang === 'ar'
                      ? 'ينضم مديرو المؤسسات والفروع والموظفون بدعوات تُستهلك مرة واحدة وتُطابق البريد المؤكد.'
                      : 'Enterprise, branch, and staff onboarding uses single-use invitations matched to verified email.'}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Store className="w-5 h-5 text-[#08C99B] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {lang === 'ar' ? 'توجيه تلقائي حسب الدور' : 'Automatic Role-Based Routing'}
                  </h2>
                  <p className="text-xs text-slate-300 leading-relaxed mt-0.5">
                    {lang === 'ar'
                      ? 'بعد التحقق من الجلسة، يُوجّه كل مستخدم تلقائياً إلى مساحته المخصصة فقط.'
                      : 'Upon session verification, each user is routed strictly to their authorized workspace.'}
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Auth Form Panel */}
          <section className="lg:col-span-7 p-6 sm:p-10 lg:p-12 flex flex-col justify-center">
            <div className="max-w-md w-full mx-auto space-y-6">
              <div>
                <h2 className="text-xl sm:text-2xl font-bold text-[#10243A] dark:text-white">
                  {t.portalTitle}
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
                  {lang === 'ar'
                    ? 'سجّل الدخول أو أنشئ حساب عميلك تلقائياً باستخدام حساب Google'
                    : 'Sign in or initialize your customer account automatically with Google'}
                </p>
              </div>

              {sessionNotice && (
                <div
                  role="alert"
                  className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200 flex items-start justify-between gap-3"
                >
                  <span>{sessionNotice}</span>
                  <button
                    type="button"
                    onClick={clearSessionNotice}
                    className="text-xs font-semibold underline shrink-0 cursor-pointer"
                  >
                    {lang === 'ar' ? 'إغلاق' : 'Dismiss'}
                  </button>
                </div>
              )}

              {/* Mode Switcher Tabs (Google Sign-In & Invitation Flow only) */}
              <div
                role="tablist"
                aria-label={t.portalTitle}
                className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'signin'}
                  onClick={() => setActiveTab('signin')}
                  className={`py-2 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'signin'
                      ? 'bg-white dark:bg-[#1764FF] text-[#10243A] dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-[#10243A] dark:hover:text-white'
                  }`}
                >
                  {t.tabSignIn}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'invite'}
                  onClick={() => setActiveTab('invite')}
                  className={`py-2 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'invite'
                      ? 'bg-white dark:bg-[#1764FF] text-[#10243A] dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-[#10243A] dark:hover:text-white'
                  }`}
                >
                  {t.tabInvite}
                </button>
              </div>

              {activeTab === 'signin' && <SignInForm />}

              {activeTab === 'invite' && (
                <div className="space-y-5">
                  <div className="p-5 rounded-2xl border border-[#1764FF]/25 bg-[#F4F7FC] dark:bg-[#0E1926] space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl bg-[#1764FF]/10 text-[#1764FF] flex items-center justify-center shrink-0">
                        <KeyRound className="w-4 h-4" />
                      </div>
                      <div className="space-y-1">
                        <h3 className="text-sm font-bold text-[#10243A] dark:text-white">
                          {lang === 'ar'
                            ? 'بوابة قبول دعوة إدارة المؤسسة'
                            : 'Organization Manager Invitation Gateway'}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {t.inviteAuthNotice}
                        </p>
                      </div>
                    </div>

                    {initialInviteCode && (
                      <div className="p-3 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          {lang === 'ar' ? 'الرمز المرفق بالرابط' : 'Attached Code'}
                        </span>
                        <span
                          className="font-mono-tabular font-bold text-[#1764FF] truncate"
                          dir="ltr"
                        >
                          {initialInviteCode}
                        </span>
                      </div>
                    )}

                    <ol className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 text-[11px]">
                      <li className="p-2.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
                        <span className="font-bold text-[#1764FF] block">
                          {lang === 'ar' ? '١. مصادقة Google' : '1. Google Sign-In'}
                        </span>
                        <span className="text-slate-600 dark:text-slate-300 mt-0.5 block">
                          {lang === 'ar' ? 'بالبريد المدعو نفسه' : 'Use the invited email'}
                        </span>
                      </li>
                      <li className="p-2.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
                        <span className="font-bold text-[#10243A] dark:text-white block">
                          {lang === 'ar' ? '٢. فحص المؤسسة' : '2. Verify Org'}
                        </span>
                        <span className="text-slate-600 dark:text-slate-300 mt-0.5 block">
                          {lang === 'ar' ? 'مراجعة الاسم والصلاحية' : 'Inspect org & status'}
                        </span>
                      </li>
                      <li className="p-2.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
                        <span className="font-bold text-[#08C99B] block">
                          {lang === 'ar' ? '٣. تأكيد القبول' : '3. Confirm Role'}
                        </span>
                        <span className="text-slate-600 dark:text-slate-300 mt-0.5 block">
                          {lang === 'ar' ? 'ترقية ذرية في الخادم' : 'Atomic server activation'}
                        </span>
                      </li>
                    </ol>
                  </div>

                  <SignInForm />
                </div>
              )}

              {connectionStatus && !connectionStatus.reachable && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-red-600 dark:text-red-400 leading-relaxed">
                  {connectionStatus.message}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
