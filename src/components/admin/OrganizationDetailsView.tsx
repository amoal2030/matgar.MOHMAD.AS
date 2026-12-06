import {
  ArrowLeft,
  ArrowRight,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  GitBranch,
  Loader2,
  MailPlus,
  PauseCircle,
  Plus,
  ShieldAlert,
  Store,
  UserCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import { buildInviteUrl } from '../../utils/apiConfig';
import {
  createOrgManagerInvitation,
  formatInvitationExpiry,
  listOrgInvitations,
  revokeOrgInvitation,
} from '../../services/invitationService';
import {
  createIndependentStore,
  fetchOrganizationManager,
  formatFirestoreErrorMessage,
  listBranchesByOrganization,
  toggleOrganizationStatus,
  updateOrganization,
  updateStore,
} from '../../services/organizationService';
import type { InvitationRecord, UserProfile } from '../../types/auth';
import {
  BUSINESS_TYPE_LABELS,
  ORG_STATUS_LABELS,
  STORE_CURRENCY_LABELS,
  STORE_STATUS_LABELS,
  type BranchRecord,
  type BusinessType,
  type OrganizationRecord,
  type StoreCurrency,
  type StoreRecord,
  type StoreStatus,
} from '../../types/organization';
import {
  normalizeSlug,
  validateCity,
  validateEmail,
  validateOrganizationName,
  validatePhoneOptional,
  validateSlug,
  validateStoreDescription,
  validateStoreName,
} from '../../utils/validators';
import type { User } from 'firebase/auth';

interface OrganizationDetailsViewProps {
  organization: OrganizationRecord;
  stores: StoreRecord[];
  currentUser: User;
  onBack: () => void;
  onOrganizationUpdated: (org: OrganizationRecord) => void;
  onStoreCreated: (store: StoreRecord) => void;
  onStoreUpdated: (store: StoreRecord) => void;
  onInvitationsChanged: () => void;
}

export function OrganizationDetailsView({
  organization,
  stores,
  currentUser,
  onBack,
  onOrganizationUpdated,
  onStoreCreated,
  onStoreUpdated,
  onInvitationsChanged,
}: OrganizationDetailsViewProps) {
  const { lang } = useLanguage();
  const BackArrow = lang === 'ar' ? ArrowRight : ArrowLeft;

  // Organization edit state
  const [editingOrg, setEditingOrg] = useState(false);
  const [savingOrg, setSavingOrg] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [orgActionError, setOrgActionError] = useState<string | null>(null);

  const [editName, setEditName] = useState(organization.name);
  const [editNameEn, setEditNameEn] = useState(organization.nameEn || '');
  const [editSlug, setEditSlug] = useState(organization.slug);
  const [editBusinessType, setEditBusinessType] = useState<BusinessType>(organization.businessType);
  const [editEmail, setEditEmail] = useState(organization.contactEmail);
  const [editPhone, setEditPhone] = useState(organization.contactPhone);
  const [editCity, setEditCity] = useState(organization.city);
  const [editCountry, setEditCountry] = useState(organization.country);

  // Store creation / edit state
  const [showNewStoreForm, setShowNewStoreForm] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreNameEn, setNewStoreNameEn] = useState('');
  const [newStoreSlug, setNewStoreSlug] = useState('');
  const [newStoreSlugEdited, setNewStoreSlugEdited] = useState(false);
  const [newStoreCurrency, setNewStoreCurrency] = useState<StoreCurrency>('SAR');
  const [newStoreLang, setNewStoreLang] = useState<'ar' | 'en'>('ar');
  const [newStoreStatus, setNewStoreStatus] = useState<StoreStatus>('active');
  const [newStoreDesc, setNewStoreDesc] = useState('');
  const [savingStore, setSavingStore] = useState(false);
  const [storeError, setStoreError] = useState<string | null>(null);

  const [editingStoreId, setEditingStoreId] = useState<string | null>(null);
  const [editStoreName, setEditStoreName] = useState('');
  const [editStoreSlug, setEditStoreSlug] = useState('');
  const [editStoreCurrency, setEditStoreCurrency] = useState<StoreCurrency>('SAR');
  const [editStoreLang, setEditStoreLang] = useState<'ar' | 'en'>('ar');
  const [editStoreStatus, setEditStoreStatus] = useState<StoreStatus>('active');
  const [editStoreDesc, setEditStoreDesc] = useState('');

  // Manager, invitations, and branches real state
  const [managerProfile, setManagerProfile] = useState<UserProfile | null>(null);
  const [managerError, setManagerError] = useState<string | null>(null);
  const [invitations, setInvitations] = useState<InvitationRecord[]>([]);
  const [invitationsLoadError, setInvitationsLoadError] = useState<string | null>(null);
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [branchesError, setBranchesError] = useState<string | null>(null);
  const [loadingRelations, setLoadingRelations] = useState(true);

  // Org Manager invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteDays, setInviteDays] = useState(7);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccessCode, setInviteSuccessCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);

  useEffect(() => {
    setEditName(organization.name);
    setEditNameEn(organization.nameEn || '');
    setEditSlug(organization.slug);
    setEditBusinessType(organization.businessType);
    setEditEmail(organization.contactEmail);
    setEditPhone(organization.contactPhone);
    setEditCity(organization.city);
    setEditCountry(organization.country);
  }, [organization]);

  const loadRelations = useCallback(async () => {
    setLoadingRelations(true);
    setManagerError(null);
    setInvitationsLoadError(null);
    setBranchesError(null);

    const [managerResult, invitesResult, branchesResult] = await Promise.allSettled([
      fetchOrganizationManager(organization),
      listOrgInvitations(organization.id),
      listBranchesByOrganization(organization.id),
    ]);

    if (managerResult.status === 'fulfilled') {
      setManagerProfile(managerResult.value);
    } else {
      console.error('[METJAR] Failed to read organization manager:', managerResult.reason);
      setManagerProfile(null);
      const formatted = formatFirestoreErrorMessage(managerResult.reason, lang);
      setManagerError(
        lang === 'ar'
          ? `تعذر قراءة بيانات مدير المؤسسة (${formatted.code}): ${formatted.message}`
          : `Unable to load organization manager (${formatted.code}): ${formatted.message}`
      );
    }

    if (invitesResult.status === 'fulfilled') {
      setInvitations(invitesResult.value);
    } else {
      console.error('[METJAR] Failed to read organization invitations:', invitesResult.reason);
      setInvitations([]);
      const formatted = formatFirestoreErrorMessage(invitesResult.reason, lang);
      setInvitationsLoadError(
        lang === 'ar'
          ? `تعذر قراءة سجل دعوات المؤسسة (${formatted.code}): ${formatted.message}`
          : `Unable to load organization invitations (${formatted.code}): ${formatted.message}`
      );
    }

    if (branchesResult.status === 'fulfilled') {
      setBranches(branchesResult.value);
    } else {
      console.error('[METJAR] Failed to read organization branches:', branchesResult.reason);
      setBranches([]);
      const formatted = formatFirestoreErrorMessage(branchesResult.reason, lang);
      setBranchesError(
        lang === 'ar'
          ? `تعذر قراءة الفروع المرتبطة بالمؤسسة (${formatted.code}): ${formatted.message}`
          : `Unable to load linked branches (${formatted.code}): ${formatted.message}`
      );
    }

    setLoadingRelations(false);
  }, [organization, lang]);

  useEffect(() => {
    loadRelations();
  }, [loadRelations]);

  const handleSaveOrgEdit = async (e: FormEvent) => {
    e.preventDefault();
    setOrgActionError(null);

    const cleanCountry = editCountry.trim();
    if (cleanCountry.length < 2 || cleanCountry.length > 80) {
      setOrgActionError(
        lang === 'ar'
          ? 'يرجى إدخال اسم أو رمز الدولة (حرفين على الأقل).'
          : 'Please enter a valid country name or code (2–80 characters).'
      );
      return;
    }

    const checks = [
      validateOrganizationName(editName, lang),
      validateSlug(editSlug, lang),
      validateEmail(editEmail, lang),
      validatePhoneOptional(editPhone, lang),
      validateCity(editCity, lang),
    ];
    const failed = checks.find((c) => !c.valid);
    if (failed) {
      setOrgActionError(failed.error || null);
      return;
    }

    setSavingOrg(true);
    try {
      const updated = await updateOrganization(
        organization.id,
        {
          name: editName,
          nameEn: editNameEn || null,
          slug: editSlug,
          businessType: editBusinessType,
          contactEmail: editEmail,
          contactPhone: editPhone,
          city: editCity,
          country: cleanCountry,
          status: organization.status,
        },
        currentUser.uid
      );
      onOrganizationUpdated(updated);
      setEditingOrg(false);
    } catch (err: unknown) {
      setOrgActionError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setSavingOrg(false);
    }
  };

  const handleToggleOrgStatus = async () => {
    setOrgActionError(null);
    setTogglingStatus(true);
    const nextStatus = organization.status === 'active' ? 'inactive' : 'active';
    try {
      await toggleOrganizationStatus(organization.id, nextStatus);
      onOrganizationUpdated({ ...organization, status: nextStatus });
    } catch (err: unknown) {
      setOrgActionError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleCreateStore = async (e: FormEvent) => {
    e.preventDefault();
    setStoreError(null);
    const checks = [
      validateStoreName(newStoreName, lang),
      validateSlug(newStoreSlug, lang),
      validateStoreDescription(newStoreDesc, lang),
    ];
    const failed = checks.find((c) => !c.valid);
    if (failed) {
      setStoreError(failed.error || null);
      return;
    }

    setSavingStore(true);
    try {
      const created = await createIndependentStore(
        {
          organizationId: organization.id,
          name: newStoreName,
          nameEn: newStoreNameEn || null,
          slug: newStoreSlug,
          currency: newStoreCurrency,
          defaultLanguage: newStoreLang,
          description: newStoreDesc,
          status: newStoreStatus,
        },
        currentUser.uid
      );
      onStoreCreated(created);
      setShowNewStoreForm(false);
      setNewStoreName('');
      setNewStoreNameEn('');
      setNewStoreSlug('');
      setNewStoreSlugEdited(false);
      setNewStoreDesc('');
    } catch (err: unknown) {
      setStoreError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setSavingStore(false);
    }
  };

  const startEditStore = (store: StoreRecord) => {
    setStoreError(null);
    setEditingStoreId(store.id);
    setEditStoreName(store.name);
    setEditStoreSlug(store.slug);
    setEditStoreCurrency(store.currency);
    setEditStoreLang(store.defaultLanguage);
    setEditStoreStatus(store.status);
    setEditStoreDesc(store.description);
  };

  const handleSaveStoreEdit = async (store: StoreRecord) => {
    setStoreError(null);
    const checks = [
      validateStoreName(editStoreName, lang),
      validateSlug(editStoreSlug, lang),
      validateStoreDescription(editStoreDesc, lang),
    ];
    const failed = checks.find((c) => !c.valid);
    if (failed) {
      setStoreError(failed.error || null);
      return;
    }

    setSavingStore(true);
    try {
      const updated = await updateStore(
        store.id,
        {
          name: editStoreName,
          nameEn: store.nameEn,
          slug: editStoreSlug,
          currency: editStoreCurrency,
          defaultLanguage: editStoreLang,
          description: editStoreDesc,
          status: editStoreStatus,
        },
        currentUser.uid
      );
      onStoreUpdated(updated);
      setEditingStoreId(null);
    } catch (err: unknown) {
      setStoreError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setSavingStore(false);
    }
  };

  const handleCreateInvite = async (e: FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    setInviteSuccessCode(null);

    const emailCheck = validateEmail(inviteEmail, lang);
    if (!emailCheck.valid) {
      setInviteError(emailCheck.error || null);
      return;
    }

    setCreatingInvite(true);
    try {
      const created = await createOrgManagerInvitation(
        {
          email: inviteEmail,
          organizationId: organization.id,
          organizationName: organization.name,
          expiresInDays: inviteDays,
        },
        currentUser
      );
      setInviteSuccessCode(created.code);
      setInviteEmail('');
      await loadRelations();
      onInvitationsChanged();
    } catch (err: unknown) {
      setInviteError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (code: string) => {
    setRevokingCode(code);
    setInviteError(null);
    try {
      await revokeOrgInvitation(code);
      await loadRelations();
      onInvitationsChanged();
    } catch (err: unknown) {
      setInviteError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setRevokingCode(null);
    }
  };

  const handleCopyInviteLink = async (code: string) => {
    const url = buildInviteUrl(code);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 2000);
    } catch {
      // Fallback ignored if clipboard unavailable
    }
  };

  const formatExpiry = (val: InvitationRecord['expiresAt']) => formatInvitationExpiry(val, lang);

  return (
    <div className="space-y-6">
      {/* Breadcrumb + Organization Overview Card */}
      <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#1764FF] transition-colors cursor-pointer"
          >
            <BackArrow className="w-4 h-4" />
            <span>{lang === 'ar' ? 'العودة إلى قائمة المؤسسات' : 'Back to Organizations'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setOrgActionError(null);
                setEditingOrg((prev) => !prev);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>
                {editingOrg
                  ? lang === 'ar'
                    ? 'إغلاق التعديل'
                    : 'Close Edit'
                  : lang === 'ar'
                    ? 'تعديل البيانات'
                    : 'Edit Details'}
              </span>
            </button>

            <button
              type="button"
              disabled={togglingStatus}
              onClick={handleToggleOrgStatus}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white transition-colors disabled:opacity-60 cursor-pointer ${
                organization.status === 'active'
                  ? 'bg-[#10243A] hover:bg-[#1A3554] dark:bg-slate-700 dark:hover:bg-slate-600'
                  : 'bg-[#08C99B] hover:bg-[#07B289] text-[#10243A]'
              }`}
            >
              {togglingStatus ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : organization.status === 'active' ? (
                <PauseCircle className="w-3.5 h-3.5" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {organization.status === 'active'
                  ? lang === 'ar'
                    ? 'تعطيل المؤسسة'
                    : 'Deactivate Org'
                  : lang === 'ar'
                    ? 'تفعيل المؤسسة'
                    : 'Activate Org'}
              </span>
            </button>
          </div>
        </div>

        {orgActionError && (
          <div
            role="alert"
            className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs sm:text-sm text-red-700 dark:text-red-300"
          >
            {orgActionError}
          </div>
        )}

        {editingOrg ? (
          <form onSubmit={handleSaveOrgEdit} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'اسم المؤسسة *' : 'Organization Name *'}
                </label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'الاسم بالإنجليزية' : 'English Name'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={editNameEn}
                  onChange={(e) => setEditNameEn(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'المعرّف المختصر (Slug) *' : 'Slug *'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={editSlug}
                  onChange={(e) => setEditSlug(e.target.value.toLowerCase())}
                  className="w-full px-3.5 py-2 text-sm font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'القطاع التجاري' : 'Business Sector'}
                </label>
                <select
                  value={editBusinessType}
                  onChange={(e) => setEditBusinessType(e.target.value as BusinessType)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                >
                  {(Object.keys(BUSINESS_TYPE_LABELS) as BusinessType[]).map((key) => (
                    <option key={key} value={key}>
                      {BUSINESS_TYPE_LABELS[key][lang]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'بريد التواصل *' : 'Contact Email *'}
                </label>
                <input
                  type="email"
                  dir="ltr"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'رقم التواصل' : 'Contact Phone'}
                </label>
                <input
                  type="tel"
                  dir="ltr"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'المدينة *' : 'City *'}
                </label>
                <input
                  type="text"
                  value={editCity}
                  onChange={(e) => setEditCity(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'الدولة *' : 'Country *'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={editCountry}
                  onChange={(e) => setEditCountry(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setEditingOrg(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                {lang === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={savingOrg}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] text-white text-xs font-semibold cursor-pointer"
              >
                {savingOrg && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'ar' ? 'حفظ التعديلات' : 'Save Changes'}</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono-tabular text-[#1764FF] font-semibold" dir="ltr">
                  /{organization.slug}
                </span>
                <span aria-hidden="true">·</span>
                <span>{BUSINESS_TYPE_LABELS[organization.businessType]?.[lang]}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {organization.city}, {organization.country}
                </span>
                <span aria-hidden="true">·</span>
                {organization.status === 'active' ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-[#08C99B]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{ORG_STATUS_LABELS.active[lang]}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400">
                    <PauseCircle className="w-3.5 h-3.5" />
                    <span>{ORG_STATUS_LABELS.inactive[lang]}</span>
                  </span>
                )}
              </div>

              <h2 className="text-2xl font-bold text-[#10243A] dark:text-white">
                {organization.name}
              </h2>
              {organization.nameEn && (
                <p className="text-sm text-slate-500 dark:text-slate-400">{organization.nameEn}</p>
              )}
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3 text-xs shrink-0">
              <div>
                <dt className="text-slate-500 dark:text-slate-400">
                  {lang === 'ar' ? 'بريد التواصل' : 'Contact Email'}
                </dt>
                <dd className="font-mono-tabular font-semibold text-[#10243A] dark:text-slate-200 mt-0.5" dir="ltr">
                  {organization.contactEmail}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">
                  {lang === 'ar' ? 'رقم التواصل' : 'Contact Phone'}
                </dt>
                <dd className="font-mono-tabular font-semibold text-[#10243A] dark:text-slate-200 mt-0.5" dir="ltr">
                  {organization.contactPhone || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">
                  {lang === 'ar' ? 'معرّف المؤسسة' : 'Organization ID'}
                </dt>
                <dd className="font-mono-tabular text-slate-600 dark:text-slate-300 mt-0.5" dir="ltr">
                  {organization.id}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </section>

      {/* Section 1: Linked Independent Stores */}
      <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Store className="w-5 h-5 text-[#08C99B]" />
            <div>
              <h3 className="text-base font-bold text-[#10243A] dark:text-white">
                {lang === 'ar' ? 'المتاجر المستقلة المرتبطة' : 'Linked Independent Stores'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ar'
                  ? 'كل متجر مستقل مرتبط حصرياً بهذه المؤسسة ومعزول عن بقية المؤسسات.'
                  : 'Each independent storefront is strictly bound and isolated to this organization.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setStoreError(null);
              setShowNewStoreForm((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{lang === 'ar' ? 'إنشاء متجر مستقل' : 'Create Independent Store'}</span>
          </button>
        </div>

        {storeError && (
          <div
            role="alert"
            className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
          >
            {storeError}
          </div>
        )}

        {showNewStoreForm && (
          <form
            onSubmit={handleCreateStore}
            className="p-5 rounded-xl bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800 space-y-4"
            noValidate
          >
            <div className="text-xs font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'إضافة متجر مستقل جديد للمؤسسة' : 'New Independent Store'}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                  {lang === 'ar' ? 'اسم المتجر *' : 'Store Name *'}
                </label>
                <input
                  type="text"
                  value={newStoreName}
                  onChange={(e) => setNewStoreName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                  {lang === 'ar' ? 'الاسم بالإنجليزية (اختياري)' : 'English Name'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={newStoreNameEn}
                  onChange={(e) => {
                    setNewStoreNameEn(e.target.value);
                    if (!newStoreSlugEdited) setNewStoreSlug(normalizeSlug(e.target.value));
                  }}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                  {lang === 'ar' ? 'معرّف المتجر (Slug) *' : 'Store Slug *'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={newStoreSlug}
                  onChange={(e) => {
                    setNewStoreSlugEdited(true);
                    setNewStoreSlug(e.target.value.toLowerCase());
                  }}
                  placeholder="my-store"
                  className="w-full px-3 py-2 text-sm font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                    {lang === 'ar' ? 'العملة' : 'Currency'}
                  </label>
                  <select
                    value={newStoreCurrency}
                    onChange={(e) => setNewStoreCurrency(e.target.value as StoreCurrency)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
                  >
                    {(Object.keys(STORE_CURRENCY_LABELS) as StoreCurrency[]).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                    {lang === 'ar' ? 'اللغة' : 'Lang'}
                  </label>
                  <select
                    value={newStoreLang}
                    onChange={(e) => setNewStoreLang(e.target.value as 'ar' | 'en')}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
                  >
                    <option value="ar">AR</option>
                    <option value="en">EN</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                    {lang === 'ar' ? 'الحالة' : 'Status'}
                  </label>
                  <select
                    value={newStoreStatus}
                    onChange={(e) => setNewStoreStatus(e.target.value as StoreStatus)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
                  >
                    <option value="active">{STORE_STATUS_LABELS.active[lang]}</option>
                    <option value="draft">{STORE_STATUS_LABELS.draft[lang]}</option>
                    <option value="suspended">{STORE_STATUS_LABELS.suspended[lang]}</option>
                  </select>
                </div>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1">
                {lang === 'ar' ? 'وصف مختصر (اختياري)' : 'Description (Optional)'}
              </label>
              <input
                type="text"
                value={newStoreDesc}
                onChange={(e) => setNewStoreDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111E2E] text-[#10243A] dark:text-white"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewStoreForm(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                {lang === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={savingStore}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1764FF] text-white text-xs font-semibold cursor-pointer"
              >
                {savingStore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'ar' ? 'حفظ المتجر' : 'Save Store'}</span>
              </button>
            </div>
          </form>
        )}

        {stores.length === 0 ? (
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-4">
            {lang === 'ar'
              ? 'لا يوجد متجر مستقل مرتبط بهذه المؤسسة حتى الآن.'
              : 'No independent stores linked to this organization yet.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
            {stores.map((store) => (
              <div key={store.id} className="py-4 space-y-3">
                {editingStoreId === store.id ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <input
                        type="text"
                        value={editStoreName}
                        onChange={(e) => setEditStoreName(e.target.value)}
                        className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={editStoreSlug}
                        onChange={(e) => setEditStoreSlug(e.target.value.toLowerCase())}
                        className="px-3 py-2 text-xs font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                      />
                      <select
                        value={editStoreCurrency}
                        onChange={(e) => setEditStoreCurrency(e.target.value as StoreCurrency)}
                        className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                      >
                        {(Object.keys(STORE_CURRENCY_LABELS) as StoreCurrency[]).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <select
                        value={editStoreStatus}
                        onChange={(e) => setEditStoreStatus(e.target.value as StoreStatus)}
                        className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                      >
                        <option value="active">{STORE_STATUS_LABELS.active[lang]}</option>
                        <option value="draft">{STORE_STATUS_LABELS.draft[lang]}</option>
                        <option value="suspended">{STORE_STATUS_LABELS.suspended[lang]}</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={editStoreDesc}
                        onChange={(e) => setEditStoreDesc(e.target.value)}
                        placeholder={lang === 'ar' ? 'وصف المتجر' : 'Store description'}
                        className="sm:col-span-2 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                      />
                      <select
                        value={editStoreLang}
                        onChange={(e) => setEditStoreLang(e.target.value as 'ar' | 'en')}
                        className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
                      >
                        <option value="ar">{lang === 'ar' ? 'العربية' : 'Arabic'}</option>
                        <option value="en">{lang === 'ar' ? 'الإنجليزية' : 'English'}</option>
                      </select>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingStoreId(null)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                      >
                        {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                      </button>
                      <button
                        type="button"
                        disabled={savingStore}
                        onClick={() => handleSaveStoreEdit(store)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#1764FF] text-white text-xs font-semibold cursor-pointer"
                      >
                        {lang === 'ar' ? 'حفظ' : 'Save'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[#10243A] dark:text-white">
                          {store.name}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs font-mono-tabular text-[#1764FF]" dir="ltr">
                          /{store.slug}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs font-mono-tabular text-slate-600 dark:text-slate-300">
                          {store.currency} / {store.defaultLanguage.toUpperCase()}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            store.status === 'active'
                              ? 'text-[#08C99B]'
                              : store.status === 'suspended'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {STORE_STATUS_LABELS[store.status][lang]}
                        </span>
                      </div>
                      {store.description && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {store.description}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => startEditStore(store)}
                      className="self-start sm:self-auto px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {lang === 'ar' ? 'تعديل المتجر' : 'Edit Store'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 2 & 3 Grid: Organization Manager & Invitations + Linked Branches */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Organization Manager & Email-Bound Invitation */}
        <section className="lg:col-span-7 bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-2.5">
            <UserCheck className="w-5 h-5 text-[#1764FF]" />
            <div>
              <h3 className="text-base font-bold text-[#10243A] dark:text-white">
                {lang === 'ar' ? 'مدير المؤسسة والدعوات' : 'Organization Manager & Invitations'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ar'
                  ? 'يُفعّل دور مدير المؤسسة حصراً بعد قبول دعوة صالحة عبر Backend موثوق.'
                  : 'Organization manager privileges activate only after valid invitation acceptance via trusted Backend.'}
              </p>
            </div>
          </div>

          {/* Real Manager Profile */}
          <div className="p-4 rounded-xl bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800">
            <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
              {lang === 'ar' ? 'مدير المؤسسة المعتمد حالياً' : 'Assigned Organization Manager'}
            </div>
            {loadingRelations ? (
              <div className="h-5 w-48 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
            ) : managerError ? (
              <div
                role="alert"
                className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 leading-relaxed"
              >
                {managerError}
              </div>
            ) : managerProfile ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-[#10243A] dark:text-white">
                    {managerProfile.displayName}
                  </div>
                  <div className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400" dir="ltr">
                    {managerProfile.email} · {managerProfile.uid}
                  </div>
                </div>
                <span className="text-xs font-semibold text-[#08C99B]">
                  {lang === 'ar' ? 'مفعل وموثق' : 'Active & Verified'}
                </span>
              </div>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {lang === 'ar'
                  ? 'لم يتم ربط مدير مؤسسة مفعّل بعد. أرسل دعوة أدناه لربط مدير عند تفعيل نقطة Backend.'
                  : 'No active organization manager assigned yet.'}
              </p>
            )}
          </div>

          {/* Invite Form */}
          <form onSubmit={handleCreateInvite} className="space-y-3 border-t border-slate-100 dark:border-slate-800 pt-4" noValidate>
            <div className="flex items-center gap-2 text-xs font-bold text-[#10243A] dark:text-white">
              <MailPlus className="w-4 h-4 text-[#1764FF]" />
              <span>
                {lang === 'ar'
                  ? 'إنشاء دعوة مدير مؤسسة مرتبطة بهذه المؤسسة'
                  : 'Invite Organization Manager by Email'}
              </span>
            </div>

            {inviteError && (
              <div
                role="alert"
                className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
              >
                {inviteError}
              </div>
            )}

            {inviteSuccessCode && (
              <div className="p-3.5 rounded-lg border border-[#08C99B]/40 bg-[#08C99B]/10 text-xs text-[#10243A] dark:text-emerald-100 space-y-1.5">
                <div className="font-semibold">
                  {lang === 'ar'
                    ? 'تم حفظ سجل الدعوة المعلقة في Firestore بنجاح.'
                    : 'Pending invitation record saved to Firestore.'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span>{lang === 'ar' ? 'الرمز:' : 'Code:'}</span>
                  <span className="font-mono-tabular font-bold" dir="ltr">
                    {inviteSuccessCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyInviteLink(inviteSuccessCode)}
                    className="inline-flex items-center gap-1 underline font-semibold text-[#1764FF] cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{lang === 'ar' ? 'نسخ رابط الدعوة' : 'Copy Link'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="email"
                dir="ltr"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="manager@enterprise.com"
                className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
              />
              <select
                value={inviteDays}
                onChange={(e) => setInviteDays(Number(e.target.value))}
                className="px-3 py-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white"
              >
                <option value={7}>{lang === 'ar' ? 'صلاحية 7 أيام' : '7 days'}</option>
                <option value={14}>{lang === 'ar' ? 'صلاحية 14 يوماً' : '14 days'}</option>
                <option value={30}>{lang === 'ar' ? 'صلاحية 30 يوماً' : '30 days'}</option>
              </select>
              <button
                type="submit"
                disabled={creatingInvite}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                {creatingInvite && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'ar' ? 'إصدار دعوة' : 'Create Invite'}</span>
              </button>
            </div>

            <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              <ShieldAlert className="w-3.5 h-3.5 text-[#1764FF] shrink-0 mt-0.5" />
              <span>
                {lang === 'ar'
                  ? 'أمنياً: إصدار الدعوة لا يمنح البريد المدعو دور org_manager تلقائياً. التفعيل الفعلي يتطلب نقطة Backend موثوقة (POST /api/invitations/accept).'
                  : 'Security: issuing an invitation never auto-promotes the email. Role elevation requires the trusted Backend endpoint (POST /api/invitations/accept).'}
              </span>
            </div>
          </form>

          {/* Existing Invitations for this Organization */}
          <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-2.5">
            <div className="text-xs font-semibold text-[#10243A] dark:text-slate-200">
              {lang === 'ar' ? 'سجل دعوات هذه المؤسسة' : 'Organization Invitations'}
            </div>
            {invitationsLoadError ? (
              <div
                role="alert"
                className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 leading-relaxed"
              >
                {invitationsLoadError}
              </div>
            ) : invitations.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ar'
                  ? 'لا توجد دعوات صادرة لهذه المؤسسة حتى الآن.'
                  : 'No invitations issued for this organization yet.'}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {invitations.map((inv) => (
                  <div
                    key={inv.code}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono-tabular font-semibold text-[#10243A] dark:text-white truncate" dir="ltr">
                        {inv.email}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="font-mono-tabular" dir="ltr">
                          {inv.code}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatExpiry(inv.expiresAt)}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`font-semibold ${
                            inv.status === 'accepted'
                              ? 'text-[#08C99B]'
                              : inv.status === 'pending'
                                ? 'text-[#1764FF]'
                                : 'text-slate-500'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </div>
                    </div>

                    {inv.status === 'pending' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyInviteLink(inv.code)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {copiedCode === inv.code ? (
                            <Check className="w-3 h-3 text-[#08C99B]" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>
                            {copiedCode === inv.code
                              ? lang === 'ar'
                                ? 'نُسخ'
                                : 'Copied'
                              : lang === 'ar'
                                ? 'نسخ الرابط'
                                : 'Copy'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={revokingCode === inv.code}
                          onClick={() => handleRevokeInvite(inv.code)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 text-[11px] font-medium hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <Ban className="w-3 h-3" />
                          <span>{lang === 'ar' ? 'إلغاء' : 'Revoke'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Linked Branches Read-Only Section */}
        <section className="lg:col-span-5 bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-4 self-start">
          <div className="flex items-center gap-2.5">
            <GitBranch className="w-5 h-5 text-[#1764FF]" />
            <div>
              <h3 className="text-base font-bold text-[#10243A] dark:text-white">
                {lang === 'ar' ? 'الفروع المرتبطة' : 'Linked Branches'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ar'
                  ? 'تعرض الفروع المسجلة فعلياً لهذه المؤسسة عند توفرها.'
                  : 'Displays real Firestore branch records belonging to this organization.'}
              </p>
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
            {loadingRelations ? (
              <div className="space-y-2">
                <div className="h-10 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
                <div className="h-10 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
              </div>
            ) : branchesError ? (
              <div
                role="alert"
                className="p-3.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 leading-relaxed"
              >
                {branchesError}
              </div>
            ) : branches.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="text-xs font-semibold text-[#10243A] dark:text-white flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  <span>
                    {lang === 'ar'
                      ? 'لا توجد فروع مسجلة لهذه المؤسسة حتى الآن'
                      : 'No branches registered for this organization yet'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {lang === 'ar'
                    ? 'إدارة وإنشاء الفروع التشغيلية تتفعل في المرحلة الثالثة مع لوحة مدير المؤسسة.'
                    : 'Operational branch creation activates in Phase 3 within the Organization Manager workspace.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {branches.map((branch) => (
                  <div key={branch.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-[#10243A] dark:text-white">
                        {branch.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {branch.city}
                        {branch.address ? ` · ${branch.address}` : ''}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        branch.status === 'active'
                          ? 'text-[#08C99B]'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {branch.status === 'active'
                        ? lang === 'ar'
                          ? 'نشط'
                          : 'Active'
                        : lang === 'ar'
                          ? 'معطل'
                          : 'Inactive'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
