import {
  Building2,
  CheckCircle2,
  GitBranch,
  KeyRound,
  RefreshCw,
  ShoppingBag,
  UserCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { PlatformAdminDashboard } from '../components/admin/PlatformAdminDashboard';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import {
  canAcceptInvitation,
  PERMISSION_LABELS,
  ROLE_LABELS,
} from '../security/permissions';
import { FIRESTORE_DATABASE_ID } from '../services/firebase';
import type { UserProfile } from '../types/auth';

interface RoleViewProps {
  profile: UserProfile;
  onOpenInvite: () => void;
}

function SessionDiagnosticsCard({ profile }: { profile: UserProfile }) {
  const { sessionInfo, connectionStatus } = useAuth();
  const { lang, t } = useLanguage();

  const formatSessionExpiry = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(lang === 'ar' ? 'ar-SA' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      day: 'numeric',
      month: 'short',
    });
  };

  return (
    <div className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
      <h2 className="text-base font-bold text-[#10243A] dark:text-white">
        {t.sessionInfoTitle}
      </h2>

      <dl className="space-y-3 text-xs border-t border-slate-100 dark:border-slate-800 pt-4">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500 dark:text-slate-400">
            {lang === 'ar' ? 'مزوّد الدخول' : 'Provider'}
          </dt>
          <dd className="font-mono-tabular text-[#10243A] dark:text-slate-200">
            {sessionInfo?.signInProvider || '—'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500 dark:text-slate-400">{t.emailStatusLabel}</dt>
          <dd className="font-medium text-[#08C99B]">
            {profile.emailVerified ? t.verified : t.unverified}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500 dark:text-slate-400">{t.sessionExpiresLabel}</dt>
          <dd className="font-mono-tabular text-[#10243A] dark:text-slate-200">
            {formatSessionExpiry(sessionInfo?.expiresAt)}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500 dark:text-slate-400">UID</dt>
          <dd className="font-mono-tabular text-[#10243A] dark:text-slate-200 truncate max-w-[160px]">
            {profile.uid}
          </dd>
        </div>
      </dl>

      <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-1.5 text-xs">
        <div className="font-semibold text-[#10243A] dark:text-white">
          {t.firestoreStatusTitle}
        </div>
        <div className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400 break-all">
          {FIRESTORE_DATABASE_ID}
        </div>
        {connectionStatus && (
          <div
            className={
              connectionStatus.reachable ? 'text-[#08C99B]' : 'text-red-600 dark:text-red-400'
            }
          >
            {connectionStatus.reachable
              ? lang === 'ar'
                ? 'متصل بالقاعدة المحددة'
                : 'Connected to designated DB'
              : connectionStatus.message}
          </div>
        )}
      </div>
    </div>
  );
}

function RoleHeader({
  profile,
  subtitle,
  onOpenInvite,
}: {
  profile: UserProfile;
  subtitle: string;
  onOpenInvite: () => void;
}) {
  const { refreshProfile, profileLoading } = useAuth();
  const { lang, t } = useLanguage();
  const roleTitle = ROLE_LABELS[profile.role][lang];

  return (
    <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-semibold text-[#1764FF]">{roleTitle}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono-tabular" dir="ltr">
            {profile.email}
          </span>
          <span aria-hidden="true">·</span>
          <span className="text-[#08C99B] font-medium">
            {profile.emailVerified ? t.verified : t.unverified}
          </span>
        </div>

        <h1 className="text-2xl font-bold text-[#10243A] dark:text-white">
          {lang === 'ar' ? `مرحباً، ${profile.displayName}` : `Welcome, ${profile.displayName}`}
        </h1>

        <p className="text-sm text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
          {subtitle}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={refreshProfile}
          disabled={profileLoading}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${profileLoading ? 'animate-spin' : ''}`} />
          <span>{lang === 'ar' ? 'تحديث الصلاحيات' : 'Refresh Role'}</span>
        </button>

        {canAcceptInvitation(profile) && (
          <button
            type="button"
            onClick={onOpenInvite}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{t.tabInvite}</span>
          </button>
        )}
      </div>
    </section>
  );
}

export function PlatformAdminHomeView({ profile }: RoleViewProps) {
  return <PlatformAdminDashboard profile={profile} />;
}

export function OrgManagerHomeView({ profile, onOpenInvite }: RoleViewProps) {
  const { lang, t } = useLanguage();
  const [orgName, setOrgName] = useState<string | null>(null);
  const [orgSlug, setOrgSlug] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const orgId = profile.organizationId;
    if (!orgId) return;

    import('../services/organizationService')
      .then(({ getOrganizationById }) => getOrganizationById(orgId))
      .then((org) => {
        if (active && org) {
          setOrgName(org.name);
          setOrgSlug(org.slug);
        }
      })
      .catch(() => {
        // Fallback gracefully to organizationId if read rules are not yet published
      });

    return () => {
      active = false;
    };
  }, [profile.organizationId]);

  return (
    <div className="space-y-6">
      <RoleHeader
        profile={profile}
        onOpenInvite={onOpenInvite}
        subtitle={
          lang === 'ar'
            ? 'مساحة مدير المؤسسة المعزولة. هذه الجلسة مقيدة بمؤسستك المحددة فقط وموثّقة من الخادم.'
            : 'Isolated Organization Manager workspace scoped strictly to your verified organization.'
        }
      />
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-5 h-5 text-[#1764FF]" />
              <h2 className="text-base font-bold text-[#10243A] dark:text-white">
                {lang === 'ar' ? 'نطاق المؤسسة المعتمد' : 'Verified Enterprise Scope'}
              </h2>
            </div>
            <span className="text-xs font-semibold text-[#08C99B]">
              {lang === 'ar' ? 'عزل نشط' : 'Isolated Scope'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{t.orgLabel}</div>
              <div className="text-sm font-bold text-[#10243A] dark:text-white mt-1">
                {orgName || profile.organizationId || (lang === 'ar' ? 'غير محدد' : 'Unassigned')}
              </div>
              {orgSlug && (
                <div className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400 mt-0.5" dir="ltr">
                  /{orgSlug}
                </div>
              )}
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{t.roleLabel}</div>
              <div className="text-sm font-semibold text-[#10243A] dark:text-white mt-1">
                {ROLE_LABELS[profile.role][lang]}
              </div>
              {profile.organizationId && (
                <div className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400 mt-0.5" dir="ltr">
                  {profile.organizationId}
                </div>
              )}
            </div>
          </div>
        </div>
        <SessionDiagnosticsCard profile={profile} />
      </section>
    </div>
  );
}

export function BranchManagerHomeView({ profile, onOpenInvite }: RoleViewProps) {
  const { lang, t } = useLanguage();
  return (
    <div className="space-y-6">
      <RoleHeader
        profile={profile}
        onOpenInvite={onOpenInvite}
        subtitle={
          lang === 'ar'
            ? 'مساحة مدير الفرع المعزولة. مقيدة بالمؤسسة والفرع المحددين في دعوتك.'
            : 'Isolated Branch Manager workspace scoped to your assigned organization and branch.'
        }
      />
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <GitBranch className="w-5 h-5 text-[#1764FF]" />
            <h2 className="text-base font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'نطاق الفرع المعتمد' : 'Assigned Branch Scope'}
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{t.orgLabel}</div>
              <div className="text-sm font-mono-tabular font-semibold text-[#10243A] dark:text-white mt-1">
                {profile.organizationId || '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{t.branchLabel}</div>
              <div className="text-sm font-mono-tabular font-semibold text-[#10243A] dark:text-white mt-1">
                {profile.branchId || '—'}
              </div>
            </div>
          </div>
        </div>
        <SessionDiagnosticsCard profile={profile} />
      </section>
    </div>
  );
}

export function StaffHomeView({ profile, onOpenInvite }: RoleViewProps) {
  const { lang, t } = useLanguage();
  return (
    <div className="space-y-6">
      <RoleHeader
        profile={profile}
        onOpenInvite={onOpenInvite}
        subtitle={
          lang === 'ar'
            ? 'واجهة الموظف المبسطة. تُعرض الصلاحيات الممنوحة لك فعلياً فقط دون أي أقسام إدارية غير مصرح بها.'
            : 'Simplified Staff workspace displaying only your explicitly granted permissions.'
        }
      />
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <UserCheck className="w-5 h-5 text-[#1764FF]" />
            <h2 className="text-base font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'الصلاحيات المعتمدة لحسابك' : 'Your Active Permissions'}
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4 text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400">{t.orgLabel}: </span>
              <span className="font-mono-tabular font-semibold text-[#10243A] dark:text-white">
                {profile.organizationId || '—'}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400">{t.branchLabel}: </span>
              <span className="font-mono-tabular font-semibold text-[#10243A] dark:text-white">
                {profile.branchId || '—'}
              </span>
            </div>
          </div>
          {profile.permissions.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 pt-2">
              {lang === 'ar'
                ? 'لا توجد صلاحيات تشغيلية مضافة لهذا الحساب حتى الآن.'
                : 'No operational permissions assigned yet.'}
            </p>
          ) : (
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
              {profile.permissions.map((perm) => (
                <li
                  key={perm}
                  className="flex items-center gap-2 text-xs font-medium text-[#10243A] dark:text-slate-200 p-2.5 rounded-lg bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#08C99B] shrink-0" />
                  <span>{PERMISSION_LABELS[perm]?.[lang] ?? perm}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <SessionDiagnosticsCard profile={profile} />
      </section>
    </div>
  );
}

export function CustomerHomeView({ profile, onOpenInvite }: RoleViewProps) {
  const { lang } = useLanguage();
  return (
    <div className="space-y-6">
      <RoleHeader
        profile={profile}
        onOpenInvite={onOpenInvite}
        subtitle={
          lang === 'ar'
            ? 'حساب العميل في منصة مِتجار. تم توثيق دخولك بنجاح، وإذا كان لديك رمز دعوة انضمام لمؤسسة يمكنك تفعيله من الزر المجاور.'
            : 'METJAR Customer account. Your session is verified; if you received an enterprise invitation code, you can redeem it above.'
        }
      />
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="w-5 h-5 text-[#08C99B]" />
            <h2 className="text-base font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'حالة حساب العميل' : 'Customer Account Status'}
            </h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            {lang === 'ar'
              ? 'هذا الحساب مخصص للتسوق ومتابعة الطلبات عند إطلاق واجهة المتاجر في المراحل القادمة. لا يملك هذا الحساب أي صلاحيات إدارية.'
              : 'This account is scoped for customer shopping and order tracking in upcoming storefront phases, with zero administrative privileges.'}
          </p>
        </div>
        <SessionDiagnosticsCard profile={profile} />
      </section>
    </div>
  );
}
