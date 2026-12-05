import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock3,
  KeyRound,
  Loader2,
  LogOut,
  MailCheck,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import { canAcceptInvitation, ROLE_LABELS } from '../security/permissions';
import {
  formatInvitationExpiry,
  inspectInvitationByCode,
  type InvitationInspectResult,
} from '../services/invitationService';
import { validateInviteCode } from '../utils/validators';

interface InviteAcceptPageProps {
  initialCode?: string | null;
  onSuccessRedirect: () => void;
}

export function InviteAcceptPage({ initialCode, onSuccessRedirect }: InviteAcceptPageProps) {
  const { firebaseUser, profile, acceptInvitation, signOut } = useAuth();
  const { lang, t } = useLanguage();
  const isRtl = lang === 'ar';
  const ArrowIcon = isRtl ? ArrowLeft : ArrowRight;

  const [code, setCode] = useState((initialCode || '').trim());
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<InvitationInspectResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acceptedOrgName, setAcceptedOrgName] = useState<string | null>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const autoCheckedCodeRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = null;
      }
    };
  }, []);

  const isEligible = canAcceptInvitation(profile);

  const runInspection = useCallback(
    async (targetCode: string) => {
      if (!firebaseUser) return;
      const clean = targetCode.trim();
      const check = validateInviteCode(clean, lang);
      if (!check.valid) {
        setInspection(null);
        setError(check.error || null);
        return;
      }

      setError(null);
      setInspecting(true);
      try {
        const res = await inspectInvitationByCode(clean, firebaseUser);
        setInspection(res);
        if (!res.success && res.errorMessage) {
          setError(res.errorMessage);
        }
      } finally {
        setInspecting(false);
      }
    },
    [firebaseUser, lang]
  );

  useEffect(() => {
    const cleanInitial = (initialCode || '').trim();
    if (
      cleanInitial &&
      firebaseUser &&
      isEligible &&
      autoCheckedCodeRef.current !== cleanInitial
    ) {
      autoCheckedCodeRef.current = cleanInitial;
      void runInspection(cleanInitial);
    }
  }, [initialCode, firebaseUser, isEligible, runInspection]);

  const handleInspectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAcceptedOrgName(null);
    await runInspection(code);
  };

  const handleAcceptConfirmed = async () => {
    setError(null);
    setAcceptedOrgName(null);

    if (!isEligible) {
      setError(
        isRtl
          ? 'لا يمكن تفعيل الدعوة إلا من حساب عميل غير مرتبط بمؤسسة أو فرع.'
          : 'Only unlinked customer accounts can accept an invitation.'
      );
      return;
    }

    const codeCheck = validateInviteCode(code, lang);
    if (!codeCheck.valid) {
      setError(codeCheck.error || null);
      return;
    }

    setSubmitting(true);
    try {
      const res = await acceptInvitation(code);
      if (!res.success) {
        setError(
          res.errorMessage ||
            (isRtl ? 'تعذر تفعيل الدعوة.' : 'Failed to activate the invitation.')
        );
        if (firebaseUser) {
          void runInspection(code);
        }
        return;
      }

      // Remove invite query param cleanly once redeemed
      try {
        const nextUrl = new URL(window.location.href);
        if (nextUrl.searchParams.has('invite')) {
          nextUrl.searchParams.delete('invite');
          window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}`);
        }
      } catch {
        // Ignore history state errors
      }

      setAcceptedOrgName(
        res.invitation?.organizationName || res.invitation?.organizationId || ''
      );

      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
      }
      redirectTimerRef.current = window.setTimeout(() => {
        onSuccessRedirect();
      }, 900);
    } finally {
      setSubmitting(false);
    }
  };

  if (!isEligible) {
    return (
      <div className="max-w-2xl mx-auto bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-bold text-[#10243A] dark:text-white">
              {isRtl ? 'هذا الحساب مرتبط بصلاحيات قائمة' : 'Account Already Has Workspace Access'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {isRtl
                ? 'قبول دعوات مديري المؤسسات متاح حصراً لحسابات العملاء غير المرتبطة بمؤسسة أو فرع. حسابك الحالي يمتلك دوراً مفعّلاً بالفعل.'
                : 'Accepting an Organization Manager invitation is restricted to unlinked customer accounts. Your current account already has an active role.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onSuccessRedirect}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10243A] hover:bg-[#1A3554] text-white text-xs font-semibold transition-colors cursor-pointer"
        >
          <span>{isRtl ? 'الانتقال إلى مساحتي' : 'Go to My Workspace'}</span>
          <ArrowIcon className="w-4 h-4" />
        </button>
      </div>
    );
  }

  const renderStatePanel = () => {
    if (inspecting) {
      return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F4F7FC] dark:bg-[#0B1623] p-6 flex items-center gap-3.5">
          <Loader2 className="w-5 h-5 animate-spin text-[#1764FF] shrink-0" />
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-[#10243A] dark:text-white">
              {isRtl ? 'جاري التحقق الآمن من تفاصيل الدعوة...' : 'Verifying invitation details securely...'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isRtl
                ? 'مطابقة البريد الموثّق والتحقق من حالة المؤسسة عبر الخادم.'
                : 'Matching verified email and checking organization status via server.'}
            </p>
          </div>
        </div>
      );
    }

    if (!inspection || !inspection.success || !inspection.state) {
      return null;
    }

    const state = inspection.state;

    if (state === 'valid') {
      return (
        <div className="rounded-2xl border border-[#08C99B]/40 bg-[#F4F7FC] dark:bg-[#0B1623] p-5 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#08C99B]/15 text-[#08C99B] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#10243A] dark:text-white">
                  {isRtl ? 'دعوة صالحة وجاهزة للتفعيل' : 'Verified & Ready to Activate'}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                  {isRtl
                    ? 'تطابق بريدك المؤكد مع الدعوة، والمؤسسة نشطة ولا ترتبط بمدير آخر.'
                    : 'Your verified email matches the invitation, and the organization is active without an existing manager.'}
                </p>
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="p-3.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-[#1764FF]" />
                <span>{isRtl ? 'المؤسسة' : 'Organization'}</span>
              </dt>
              <dd className="text-sm font-bold text-[#10243A] dark:text-white mt-1.5">
                {inspection.organizationName || inspection.organizationId || '—'}
              </dd>
            </div>

            <div className="p-3.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-[#08C99B]" />
                <span>{isRtl ? 'الدور الممنوح' : 'Assigned Role'}</span>
              </dt>
              <dd className="text-sm font-bold text-[#10243A] dark:text-white mt-1.5">
                {ROLE_LABELS.org_manager[lang]}
              </dd>
            </div>

            <div className="p-3.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <MailCheck className="w-3.5 h-3.5 text-[#1764FF]" />
                <span>{isRtl ? 'البريد المدعو إليه' : 'Invited Email'}</span>
              </dt>
              <dd
                className="text-xs sm:text-sm font-mono-tabular font-semibold text-[#10243A] dark:text-slate-100 mt-1.5 truncate"
                dir="ltr"
              >
                {inspection.invitedEmail}
              </dd>
            </div>

            <div className="p-3.5 rounded-xl bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5 text-slate-500" />
                <span>{isRtl ? 'صلاحية الدعوة حتى' : 'Valid Until'}</span>
              </dt>
              <dd className="text-xs sm:text-sm font-mono-tabular font-semibold text-[#10243A] dark:text-slate-100 mt-1.5">
                {formatInvitationExpiry(inspection.expiresAtMs, lang)}
              </dd>
            </div>
          </dl>

          <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <button
              type="button"
              onClick={handleAcceptConfirmed}
              disabled={submitting}
              className="flex-1 py-3 px-6 rounded-xl bg-[#1764FF] hover:bg-[#1354DB] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>
                {isRtl
                  ? 'قبول الدعوة والانضمام كمدير مؤسسة'
                  : 'Accept Invitation & Join as Organization Manager'}
              </span>
            </button>
          </div>
        </div>
      );
    }

    if (state === 'email_mismatch') {
      return (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-5 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <h2 className="text-sm sm:text-base font-bold text-[#10243A] dark:text-white">
                {isRtl ? 'البريد الحالي لا يطابق الدعوة' : 'Signed-In Email Does Not Match Invitation'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                {isRtl
                  ? `أنت مسجل الدخول حالياً بالبريد (${inspection.signedInEmail || firebaseUser?.email})، وهو لا يطابق البريد المرتبط بهذه الدعوة. لحماية خصوصية المؤسسة، لا يتم عرض تفاصيل الدعوة إلا عند تسجيل الدخول بالبريد المدعو.`
                  : `You are signed in as ${inspection.signedInEmail || firebaseUser?.email}, which does not match this invitation. Switch to the invited Google account to view and accept it.`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={signOut}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#10243A] hover:bg-[#1A3554] text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{isRtl ? 'تسجيل الخروج والدخول بحساب آخر' : 'Sign Out & Switch Account'}</span>
          </button>
        </div>
      );
    }

    const statusCopyMap: Record<
      Exclude<InvitationInspectResult['state'], undefined | 'valid' | 'email_mismatch'>,
      { titleAr: string; titleEn: string; descAr: string; descEn: string; icon: typeof Clock3 }
    > = {
      expired: {
        titleAr: 'انتهت صلاحية هذه الدعوة',
        titleEn: 'Invitation Has Expired',
        descAr:
          'تجاوز رمز الدعوة تاريخ انتهاء الصلاحية المحدد له. اطلب من مدير المنصة إصدار دعوة جديدة.',
        descEn:
          'This invitation code has passed its expiration date. Request a new invitation from the Platform Admin.',
        icon: Clock3,
      },
      revoked: {
        titleAr: 'تم إلغاء هذه الدعوة',
        titleEn: 'Invitation Was Revoked',
        descAr:
          'قام مدير المنصة بإلغاء هذه الدعوة مسبقاً، ولم تعد صالحة لترقية الحساب.',
        descEn:
          'This invitation was revoked by the Platform Admin and can no longer be redeemed.',
        icon: Ban,
      },
      accepted: {
        titleAr: 'دعوة مستخدمة مسبقاً',
        titleEn: 'Invitation Already Used',
        descAr:
          'تم استهلاك هذه الدعوة لمرة واحدة مسبقاً، ولا يمكن إعادة استخدامها أو ربطها بحساب آخر.',
        descEn:
          'This single-use invitation has already been redeemed and cannot be reused.',
        icon: CheckCircle2,
      },
      org_not_found: {
        titleAr: 'المؤسسة غير موجودة',
        titleEn: 'Organization Not Found',
        descAr:
          'تعذر العثور على المؤسسة المرتبطة بهذه الدعوة في قاعدة البيانات.',
        descEn:
          'The organization linked to this invitation could not be found in Firestore.',
        icon: Building2,
      },
      org_inactive: {
        titleAr: 'المؤسسة معطّلة حالياً',
        titleEn: 'Organization Is Inactive',
        descAr:
          'المؤسسة المرتبطة بهذه الدعوة موقوفة أو معطّلة حالياً، ولا يمكن قبول الدعوة قبل تفعيلها.',
        descEn:
          'The target organization is currently inactive. Invitations cannot be accepted until it is reactivated.',
        icon: ShieldAlert,
      },
      org_manager_already_assigned: {
        titleAr: 'المؤسسة مرتبطة بمدير آخر بالفعل',
        titleEn: 'Organization Already Has a Manager',
        descAr:
          'تم تعيين مدير مؤسسة آخر لهذه المؤسسة بالفعل، لذا يرفض النظام استبدال المدير عبر هذه الدعوة.',
        descEn:
          'This organization already has an assigned Organization Manager and cannot bind another manager via invitation.',
        icon: ShieldAlert,
      },
      not_found: {
        titleAr: 'رمز الدعوة غير موجود',
        titleEn: 'Invitation Not Found',
        descAr:
          'تأكد من نسخ الرابط أو الرمز بشكل صحيح من الرسالة المرسلة لك.',
        descEn:
          'Please verify that the invitation code was entered accurately.',
        icon: KeyRound,
      },
      account_ineligible: {
        titleAr: 'الحساب غير مؤهل لقبول الدعوة',
        titleEn: 'Account Not Eligible',
        descAr:
          'حسابك يملك دوراً أو حالة لا تسمح بقبول هذه الدعوة.',
        descEn:
          'Your account state or role does not permit redeeming this invitation.',
        icon: ShieldAlert,
      },
      unsupported_role: {
        titleAr: 'نوع الدعوة غير مدعوم هنا',
        titleEn: 'Unsupported Invitation Role',
        descAr:
          'تدعم هذه البوابة حالياً قبول دعوات مديري المؤسسات فقط.',
        descEn:
          'This portal currently supports Organization Manager invitations only.',
        icon: ShieldAlert,
      },
    };

    const meta = statusCopyMap[state];
    const StatusIcon = meta.icon;

    return (
      <div className="rounded-2xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 p-5 space-y-2.5">
        <div className="flex items-start gap-3">
          <StatusIcon className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h2 className="text-sm sm:text-base font-bold text-[#10243A] dark:text-white">
              {isRtl ? meta.titleAr : meta.titleEn}
            </h2>
            <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              {isRtl ? meta.descAr : meta.descEn}
            </p>
            {inspection.organizationName && (
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300 pt-1">
                {isRtl ? 'المؤسسة: ' : 'Organization: '}
                <span className="font-semibold text-[#10243A] dark:text-white">
                  {inspection.organizationName}
                </span>
              </p>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Executive Header Card */}
      <section className="rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111E2E]">
        <div className="bg-[#10243A] text-white px-6 py-6 sm:px-8 sm:py-7 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-white/10 text-[#08C99B] flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-semibold text-[#08C99B]">
                {isRtl ? 'بوابة اعتماد مديري المؤسسات' : 'Organization Manager Onboarding'}
              </span>
              <h1 className="text-lg sm:text-xl font-bold text-white mt-0.5">
                {t.tabInvite}
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 mt-1 leading-relaxed">
                {isRtl
                  ? 'افحص رمز الدعوة المرتبط ببريدك الموثّق، وتحقق من بيانات المؤسسة قبل تأكيد الانضمام.'
                  : 'Inspect your email-bound invitation and confirm the target organization before activating access.'}
              </p>
            </div>
          </div>
        </div>

        <div className="p-6 sm:p-8 space-y-6">
          {/* Verified Account Bar */}
          <div className="p-4 rounded-xl bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs">
              <MailCheck className="w-4 h-4 text-[#08C99B]" />
              <span className="text-slate-500 dark:text-slate-400">
                {isRtl ? 'الحساب الموثّق الحالي' : 'Verified Google Account'}
              </span>
            </div>
            <span
              className="text-xs sm:text-sm font-mono-tabular font-semibold text-[#10243A] dark:text-slate-100"
              dir="ltr"
            >
              {firebaseUser?.email}
            </span>
          </div>

          {/* Lookup Bar */}
          <form onSubmit={handleInspectSubmit} className="space-y-2.5" noValidate>
            <label
              htmlFor="invite-code-input"
              className="block text-xs font-semibold text-[#10243A] dark:text-slate-200"
            >
              {t.inviteCodeLabel}
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="invite-code-input"
                type="text"
                dir="ltr"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t.inviteCodePlaceholder}
                className="flex-1 px-4 py-2.5 text-sm font-mono-tabular rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF] transition-colors"
              />
              <button
                type="submit"
                disabled={inspecting || submitting}
                className="px-5 py-2.5 rounded-xl bg-[#10243A] hover:bg-[#1A3554] dark:bg-[#1764FF] dark:hover:bg-[#1354DB] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
              >
                {inspecting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Search className="w-4 h-4" />
                )}
                <span>{isRtl ? 'فحص الدعوة' : 'Verify Code'}</span>
              </button>
            </div>
          </form>

          {error && (
            <div
              role="alert"
              className="p-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs sm:text-sm text-red-700 dark:text-red-300 leading-relaxed"
            >
              {error}
            </div>
          )}

          {acceptedOrgName !== null && (
            <div className="p-4 rounded-xl border border-[#08C99B]/40 bg-[#08C99B]/10 text-xs sm:text-sm text-[#10243A] dark:text-emerald-200 flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-[#08C99B] shrink-0" />
              <span>
                {isRtl
                  ? `تم قبول الدعوة بنجاح لمؤسسة (${acceptedOrgName})! جاري نقلك إلى مساحة مدير المؤسسة...`
                  : `Invitation accepted for ${acceptedOrgName}. Redirecting to your Organization Manager workspace...`}
              </span>
            </div>
          )}

          {renderStatePanel()}
        </div>
      </section>
    </div>
  );
}
