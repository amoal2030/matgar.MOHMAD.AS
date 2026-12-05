import {
  Building2,
  CheckCircle2,
  MailCheck,
  Plus,
  RefreshCw,
  ShieldCheck,
  Store,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useLanguage } from '../../hooks/useLanguage';
import { ROLE_LABELS } from '../../security/permissions';
import { FIRESTORE_DATABASE_ID } from '../../services/firebase';
import { listOrgInvitations } from '../../services/invitationService';
import {
  formatFirestoreErrorMessage,
  listAllStores,
  listOrganizations,
  toggleOrganizationStatus,
} from '../../services/organizationService';
import type { InvitationRecord, UserProfile } from '../../types/auth';
import type { OrganizationRecord, StoreRecord } from '../../types/organization';
import { OperationType } from '../../utils/firestoreErrors';
import { CreateEnterpriseWizard } from './CreateEnterpriseWizard';
import { OrganizationDetailsView } from './OrganizationDetailsView';
import { OrganizationsDirectory } from './OrganizationsDirectory';
import { OrgInvitationsPanel } from './OrgInvitationsPanel';

type AdminTab = 'organizations' | 'create' | 'invitations' | 'session';

interface PlatformAdminDashboardProps {
  profile: UserProfile;
}

export function PlatformAdminDashboard({ profile }: PlatformAdminDashboardProps) {
  const { firebaseUser, sessionInfo, connectionStatus, refreshProfile, profileLoading } =
    useAuth();
  const { lang, t } = useLanguage();

  const [activeTab, setActiveTab] = useState<AdminTab>('organizations');
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);

  const [organizations, setOrganizations] = useState<OrganizationRecord[]>([]);
  const [stores, setStores] = useState<StoreRecord[]>([]);
  const [invitations, setInvitations] = useState<InvitationRecord[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [togglingOrgId, setTogglingOrgId] = useState<string | null>(null);

  const loadConsoleData = useCallback(async () => {
    setLoadingData(true);
    setLoadError(null);
    const [orgsRes, storesRes, invitesRes] = await Promise.allSettled([
      listOrganizations(),
      listAllStores(),
      listOrgInvitations(),
    ]);

    const errors: string[] = [];

    if (orgsRes.status === 'fulfilled') {
      setOrganizations(orgsRes.value);
    } else {
      setOrganizations([]);
      errors.push(
        formatFirestoreErrorMessage(orgsRes.reason, lang, {
          operation: OperationType.LIST,
          path: 'organizations',
          source: 'PlatformAdminDashboard.loadConsoleData',
        }).message
      );
    }

    if (storesRes.status === 'fulfilled') {
      setStores(storesRes.value);
    } else {
      setStores([]);
      errors.push(
        formatFirestoreErrorMessage(storesRes.reason, lang, {
          operation: OperationType.LIST,
          path: 'stores',
          source: 'PlatformAdminDashboard.loadConsoleData',
        }).message
      );
    }

    if (invitesRes.status === 'fulfilled') {
      setInvitations(invitesRes.value);
    } else {
      setInvitations([]);
      errors.push(
        formatFirestoreErrorMessage(invitesRes.reason, lang, {
          operation: OperationType.LIST,
          path: 'invitations',
          source: 'PlatformAdminDashboard.loadConsoleData',
        }).message
      );
    }

    if (errors.length > 0) {
      setLoadError(errors.join('\n'));
    }
    setLoadingData(false);
  }, [lang]);

  useEffect(() => {
    loadConsoleData();
  }, [loadConsoleData]);

  const selectedOrganization = useMemo(
    () => organizations.find((o) => o.id === selectedOrgId) ?? null,
    [organizations, selectedOrgId]
  );

  const selectedOrgStores = useMemo(
    () => stores.filter((s) => s.organizationId === selectedOrgId),
    [stores, selectedOrgId]
  );

  const metrics = useMemo(() => {
    const totalOrgs = organizations.length;
    const activeOrgs = organizations.filter((o) => o.status === 'active').length;
    const totalStores = stores.length;
    const pendingInvites = invitations.filter((i) => i.status === 'pending').length;
    return { totalOrgs, activeOrgs, totalStores, pendingInvites };
  }, [organizations, stores, invitations]);

  const handleQuickToggleStatus = async (org: OrganizationRecord) => {
    setLoadError(null);
    setTogglingOrgId(org.id);
    const nextStatus = org.status === 'active' ? 'inactive' : 'active';
    try {
      await toggleOrganizationStatus(org.id, nextStatus);
      setOrganizations((prev) =>
        prev.map((item) => (item.id === org.id ? { ...item, status: nextStatus } : item))
      );
    } catch (err: unknown) {
      setLoadError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setTogglingOrgId(null);
    }
  };

  const handleOpenOrganization = (orgId: string) => {
    setSelectedOrgId(orgId);
    setActiveTab('organizations');
  };

  const handleCreatedEnterprise = async (orgId: string) => {
    await loadConsoleData();
    setSelectedOrgId(orgId);
    setActiveTab('organizations');
  };

  return (
    <div className="space-y-6">
      {/* Authoritative Platform Admin Header */}
      <section className="bg-[#10243A] text-white rounded-2xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <span className="font-semibold text-[#08C99B]">
              {ROLE_LABELS[profile.role][lang]}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular" dir="ltr">
              {profile.email}
            </span>
            <span aria-hidden="true">·</span>
            <span>{profile.emailVerified ? t.verified : t.unverified}</span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold text-white">
            {lang === 'ar'
              ? 'إدارة المنصة والمؤسسات والمتاجر'
              : 'Platform, Enterprise & Store Console'}
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
            {lang === 'ar'
              ? 'لوحة تحكم مركزية لإنشاء المؤسسات، ربط المتاجر المستقلة، إدارة حالة التفعيل، وإصدار دعوات مديري المؤسسات من قاعدة البيانات الحقيقية.'
              : 'Centralized console for provisioning merchant organizations, independent storefronts, activation states, and email-bound manager invitations.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              refreshProfile();
              loadConsoleData();
            }}
            disabled={loadingData || profileLoading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/20 text-xs font-semibold text-white hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingData || profileLoading ? 'animate-spin' : ''}`}
            />
            <span>{lang === 'ar' ? 'تحديث البيانات' : 'Refresh Data'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedOrgId(null);
              setActiveTab('create');
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'ar' ? 'إنشاء مؤسسة ومتجر' : 'New Organization'}</span>
          </button>
        </div>
      </section>

      {/* Real Firestore KPI Strip (No mock or estimated figures) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{lang === 'ar' ? 'إجمالي المؤسسات' : 'Total Organizations'}</span>
            <Building2 className="w-4 h-4 text-[#1764FF]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#10243A] dark:text-white">
            {loadingData ? '—' : metrics.totalOrgs}
          </div>
        </div>

        <div className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{lang === 'ar' ? 'المؤسسات النشطة' : 'Active Organizations'}</span>
            <CheckCircle2 className="w-4 h-4 text-[#08C99B]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#10243A] dark:text-white">
            {loadingData ? '—' : metrics.activeOrgs}
          </div>
        </div>

        <div className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{lang === 'ar' ? 'المتاجر المستقلة' : 'Independent Stores'}</span>
            <Store className="w-4 h-4 text-[#08C99B]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#10243A] dark:text-white">
            {loadingData ? '—' : metrics.totalStores}
          </div>
        </div>

        <div className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{lang === 'ar' ? 'دعوات مديرين معلّقة' : 'Pending Manager Invites'}</span>
            <MailCheck className="w-4 h-4 text-[#1764FF]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#10243A] dark:text-white">
            {loadingData ? '—' : metrics.pendingInvites}
          </div>
        </div>
      </section>

      {/* Workspace Navigation Strip */}
      <nav
        aria-label={lang === 'ar' ? 'أقسام إدارة المنصة' : 'Platform Admin Sections'}
        className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3"
      >
        {(
          [
            {
              key: 'organizations',
              label: lang === 'ar' ? 'المؤسسات المسجلة' : 'Organizations',
            },
            {
              key: 'create',
              label: lang === 'ar' ? 'إنشاء مؤسسة ومتجر' : 'Create Enterprise',
            },
            {
              key: 'invitations',
              label: lang === 'ar' ? 'دعوات مديري المؤسسات' : 'Manager Invitations',
            },
            {
              key: 'session',
              label: lang === 'ar' ? 'الجلسة والقاعدة' : 'Session & Database',
            },
          ] as const
        ).map((tab) => {
          const isCurrent =
            activeTab === tab.key && !(tab.key === 'organizations' && selectedOrganization);
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setSelectedOrgId(null);
                setActiveTab(tab.key);
              }}
              className={`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isCurrent
                  ? 'bg-[#10243A] dark:bg-[#1764FF] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#111E2E]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Global Firestore Load Error Banner (e.g., if Phase 2 rules aren't published yet) */}
      {loadError && (
        <div
          role="alert"
          className="p-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs sm:text-sm text-red-700 dark:text-red-300 leading-relaxed whitespace-pre-line"
        >
          {loadError}
        </div>
      )}

      {/* Active View Content */}
      {activeTab === 'organizations' && selectedOrganization && firebaseUser ? (
        <OrganizationDetailsView
          organization={selectedOrganization}
          stores={selectedOrgStores}
          currentUser={firebaseUser}
          onBack={() => setSelectedOrgId(null)}
          onOrganizationUpdated={(updated) =>
            setOrganizations((prev) =>
              prev.map((item) => (item.id === updated.id ? updated : item))
            )
          }
          onStoreCreated={(created) => setStores((prev) => [created, ...prev])}
          onStoreUpdated={(updated) =>
            setStores((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
          }
          onInvitationsChanged={() => {
            loadConsoleData();
          }}
        />
      ) : activeTab === 'organizations' ? (
        <OrganizationsDirectory
          organizations={organizations}
          stores={stores}
          loading={loadingData}
          togglingOrgId={togglingOrgId}
          onSelectOrganization={(orgId) => setSelectedOrgId(orgId)}
          onToggleStatus={handleQuickToggleStatus}
          onStartCreate={() => setActiveTab('create')}
        />
      ) : activeTab === 'create' && firebaseUser ? (
        <CreateEnterpriseWizard
          currentUid={firebaseUser.uid}
          onCancel={() => setActiveTab('organizations')}
          onCreated={handleCreatedEnterprise}
        />
      ) : activeTab === 'invitations' ? (
        <OrgInvitationsPanel
          invitations={invitations}
          loading={loadingData}
          onRefresh={loadConsoleData}
          onSelectOrganization={handleOpenOrganization}
        />
      ) : (
        <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-4 max-w-2xl">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#1764FF]" />
            <h2 className="text-base font-bold text-[#10243A] dark:text-white">
              {t.sessionInfoTitle}
            </h2>
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-xs sm:text-sm">
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">{t.roleLabel}</dt>
              <dd className="font-semibold text-[#10243A] dark:text-white">
                {ROLE_LABELS[profile.role][lang]}
              </dd>
            </div>
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">UID</dt>
              <dd className="font-mono-tabular text-[#10243A] dark:text-slate-200" dir="ltr">
                {profile.uid}
              </dd>
            </div>
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">
                {lang === 'ar' ? 'مزوّد الدخول' : 'Provider'}
              </dt>
              <dd className="font-mono-tabular text-[#10243A] dark:text-slate-200" dir="ltr">
                {sessionInfo?.signInProvider || 'google.com'}
              </dd>
            </div>
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Database ID</dt>
              <dd className="font-mono-tabular text-[#10243A] dark:text-slate-200 break-all" dir="ltr">
                {FIRESTORE_DATABASE_ID}
              </dd>
            </div>
            {connectionStatus && (
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">{t.firestoreStatusTitle}</dt>
                <dd
                  className={
                    connectionStatus.reachable
                      ? 'text-[#08C99B] font-medium'
                      : 'text-red-600 dark:text-red-400'
                  }
                >
                  {connectionStatus.reachable
                    ? lang === 'ar'
                      ? 'متصل بالقاعدة المحددة'
                      : 'Connected to designated DB'
                    : connectionStatus.message}
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}
    </div>
  );
}
