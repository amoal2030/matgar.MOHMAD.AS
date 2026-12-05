import { ArrowLeft, ArrowRight, Building2, Check, Loader2, Store } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import {
  createOrganizationOnly,
  createOrganizationWithStore,
  formatFirestoreErrorMessage,
} from '../../services/organizationService';
import {
  BUSINESS_TYPE_LABELS,
  STORE_CURRENCY_LABELS,
  type BusinessType,
  type OrganizationStatus,
  type StoreCurrency,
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

interface CreateEnterpriseWizardProps {
  currentUid: string;
  onCancel: () => void;
  onCreated: (orgId: string) => void;
}

export function CreateEnterpriseWizard({
  currentUid,
  onCancel,
  onCreated,
}: CreateEnterpriseWizardProps) {
  const { lang } = useLanguage();
  const [step, setStep] = useState<1 | 2>(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Organization fields
  const [orgName, setOrgName] = useState('');
  const [orgNameEn, setOrgNameEn] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [orgSlugEdited, setOrgSlugEdited] = useState(false);
  const [businessType, setBusinessType] = useState<BusinessType>('retail');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('SA');
  const [orgStatus, setOrgStatus] = useState<OrganizationStatus>('active');

  // Step 2: Independent Store fields
  const [includeStore, setIncludeStore] = useState(true);
  const [storeName, setStoreName] = useState('');
  const [storeNameEn, setStoreNameEn] = useState('');
  const [storeSlug, setStoreSlug] = useState('');
  const [storeSlugEdited, setStoreSlugEdited] = useState(false);
  const [currency, setCurrency] = useState<StoreCurrency>('SAR');
  const [defaultLanguage, setDefaultLanguage] = useState<'ar' | 'en'>('ar');
  const [storeStatus, setStoreStatus] = useState<StoreStatus>('active');
  const [storeDescription, setStoreDescription] = useState('');

  const handleOrgNameEnChange = (val: string) => {
    setOrgNameEn(val);
    if (!orgSlugEdited) {
      setOrgSlug(normalizeSlug(val));
    }
  };

  const handleStoreNameEnChange = (val: string) => {
    setStoreNameEn(val);
    if (!storeSlugEdited) {
      setStoreSlug(normalizeSlug(val));
    }
  };

  const validateStep1 = (): boolean => {
    const cleanCountry = country.trim();
    if (cleanCountry.length < 2 || cleanCountry.length > 80) {
      setError(
        lang === 'ar'
          ? 'يرجى إدخال اسم أو رمز الدولة (حرفين على الأقل).'
          : 'Please enter a valid country name or code (2–80 characters).'
      );
      return false;
    }
    const checks = [
      validateOrganizationName(orgName, lang),
      validateSlug(orgSlug, lang),
      validateEmail(contactEmail, lang),
      validatePhoneOptional(contactPhone, lang),
      validateCity(city, lang),
    ];
    const failed = checks.find((c) => !c.valid);
    if (failed) {
      setError(failed.error || null);
      return false;
    }
    return true;
  };

  const handleNextStep = () => {
    setError(null);
    if (!validateStep1()) return;

    if (!storeName.trim()) {
      setStoreName(
        lang === 'ar' ? `متجر ${orgName.trim()}` : `${orgName.trim()} Store`
      );
    }
    if (!storeNameEn.trim() && orgNameEn.trim()) {
      setStoreNameEn(`${orgNameEn.trim()} Store`);
    }
    if (!storeSlug && orgSlug) {
      setStoreSlug(`${orgSlug}-store`.slice(0, 64));
    }
    setStep(2);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!validateStep1()) {
      setStep(1);
      return;
    }

    if (includeStore) {
      const storeChecks = [
        validateStoreName(storeName, lang),
        validateSlug(storeSlug, lang),
        validateStoreDescription(storeDescription, lang),
      ];
      const failed = storeChecks.find((c) => !c.valid);
      if (failed) {
        setError(failed.error || null);
        return;
      }
    }

    setSubmitting(true);
    try {
      const orgPayload = {
        name: orgName,
        nameEn: orgNameEn || null,
        slug: orgSlug,
        businessType,
        contactEmail,
        contactPhone,
        city,
        country: country.trim() || 'SA',
        status: orgStatus,
      };

      if (includeStore) {
        const result = await createOrganizationWithStore(
          orgPayload,
          {
            name: storeName,
            nameEn: storeNameEn || null,
            slug: storeSlug,
            currency,
            defaultLanguage,
            description: storeDescription,
            status: storeStatus,
          },
          currentUid
        );
        onCreated(result.organization.id);
      } else {
        const createdOrg = await createOrganizationOnly(orgPayload, currentUid);
        onCreated(createdOrg.id);
      }
    } catch (err: unknown) {
      setError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setSubmitting(false);
    }
  };

  const NextArrow = lang === 'ar' ? ArrowLeft : ArrowRight;
  const BackArrow = lang === 'ar' ? ArrowRight : ArrowLeft;

  return (
    <section className="max-w-3xl mx-auto bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
      {/* Header & Clean 2-Step Progress */}
      <div className="p-6 sm:p-8 border-b border-slate-200 dark:border-slate-800 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-[#10243A] dark:text-white">
              {lang === 'ar'
                ? 'إنشاء مؤسسة ومتجر مستقل'
                : 'Provision Organization & Independent Store'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
              {lang === 'ar'
                ? 'خطوتان مبسطتان لتسجيل المؤسسة وتهيئة متجرها المستقل في قاعدة البيانات.'
                : 'Two focused steps to register the merchant organization and its independent storefront.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#10243A] dark:hover:text-white cursor-pointer"
          >
            {lang === 'ar' ? 'إلغاء والعودة' : 'Cancel'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setStep(1)}
            className={`p-3.5 rounded-xl border text-start transition-colors cursor-pointer flex items-center gap-3 ${
              step === 1
                ? 'border-[#1764FF] bg-[#1764FF]/5 dark:bg-[#1764FF]/15'
                : 'border-slate-200 dark:border-slate-800 bg-[#F4F7FC]/60 dark:bg-[#0B1623]/60'
            }`}
          >
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                step === 1
                  ? 'bg-[#1764FF] text-white'
                  : 'bg-[#08C99B]/15 text-[#08C99B]'
              }`}
            >
              {step > 1 ? <Check className="w-4 h-4" /> : '01'}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-[#10243A] dark:text-white truncate">
                {lang === 'ar' ? 'بيانات المؤسسة' : 'Organization Details'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {lang === 'ar' ? 'الاسم والمعرّف والحالة' : 'Identity, slug & status'}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              if (step === 2 || validateStep1()) setStep(2);
            }}
            className={`p-3.5 rounded-xl border text-start transition-colors cursor-pointer flex items-center gap-3 ${
              step === 2
                ? 'border-[#1764FF] bg-[#1764FF]/5 dark:bg-[#1764FF]/15'
                : 'border-slate-200 dark:border-slate-800 bg-[#F4F7FC]/60 dark:bg-[#0B1623]/60'
            }`}
          >
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                step === 2
                  ? 'bg-[#1764FF] text-white'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              02
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-[#10243A] dark:text-white truncate">
                {lang === 'ar' ? 'المتجر المستقل' : 'Independent Store'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {lang === 'ar' ? 'إعداد المتجر المرتبط' : 'Linked storefront setup'}
              </div>
            </div>
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="p-6 sm:p-8 space-y-6" noValidate>
        {error && (
          <div
            role="alert"
            className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs sm:text-sm text-red-700 dark:text-red-300 leading-relaxed"
          >
            {error}
          </div>
        )}

        {step === 1 ? (
          <div className="space-y-5">
            <div className="flex items-center gap-2 text-sm font-bold text-[#10243A] dark:text-white">
              <Building2 className="w-4 h-4 text-[#1764FF]" />
              <span>{lang === 'ar' ? '01. البيانات الأساسية للمؤسسة' : '01. Core Organization Information'}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'اسم المؤسسة *' : 'Organization Name *'}
                </label>
                <input
                  type="text"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder={lang === 'ar' ? 'مثال: شركة الرواد للتجارة' : 'e.g. Al-Ruwad Trading Co.'}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'الاسم بالإنجليزية (اختياري)' : 'English Name (Optional)'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={orgNameEn}
                  onChange={(e) => handleOrgNameEnChange(e.target.value)}
                  placeholder="Al-Ruwad Commerce"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'المعرّف المختصر للمؤسسة (Slug) *' : 'Organization Slug *'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={orgSlug}
                  onChange={(e) => {
                    setOrgSlugEdited(true);
                    setOrgSlug(e.target.value.toLowerCase());
                  }}
                  placeholder="al-ruwad"
                  className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'القطاع التجاري *' : 'Business Sector *'}
                </label>
                <select
                  value={businessType}
                  onChange={(e) => setBusinessType(e.target.value as BusinessType)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                >
                  {(Object.keys(BUSINESS_TYPE_LABELS) as BusinessType[]).map((key) => (
                    <option key={key} value={key}>
                      {BUSINESS_TYPE_LABELS[key][lang]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'بريد التواصل الرسمي *' : 'Contact Email *'}
                </label>
                <input
                  type="email"
                  dir="ltr"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="contact@enterprise.com"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'رقم التواصل (اختياري)' : 'Contact Phone (Optional)'}
                </label>
                <input
                  type="tel"
                  dir="ltr"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="+966 5X XXX XXXX"
                  className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'المدينة *' : 'City *'}
                </label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder={lang === 'ar' ? 'الرياض' : 'Riyadh'}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'الدولة *' : 'Country *'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  placeholder="SA"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                  {lang === 'ar' ? 'حالة المؤسسة' : 'Initial Status'}
                </label>
                <select
                  value={orgStatus}
                  onChange={(e) => setOrgStatus(e.target.value as OrganizationStatus)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                >
                  <option value="active">{lang === 'ar' ? 'نشطة' : 'Active'}</option>
                  <option value="inactive">{lang === 'ar' ? 'معطلة' : 'Inactive'}</option>
                </select>
              </div>
            </div>

            <div className="pt-2 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={handleNextStep}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <span>{lang === 'ar' ? 'المتابعة لإعداد المتجر' : 'Continue to Store Setup'}</span>
                <NextArrow className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-bold text-[#10243A] dark:text-white">
                <Store className="w-4 h-4 text-[#08C99B]" />
                <span>
                  {lang === 'ar'
                    ? '02. تهيئة المتجر المستقل المرتبط بالمؤسسة'
                    : '02. Linked Independent Storefront'}
                </span>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#10243A] dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeStore}
                  onChange={(e) => setIncludeStore(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-[#1764FF] focus:ring-[#1764FF]"
                />
                <span>
                  {lang === 'ar'
                    ? 'إنشاء المتجر المستقل مع المؤسسة الآن'
                    : 'Create independent store alongside organization'}
                </span>
              </label>
            </div>

            {includeStore ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'اسم المتجر المستقل *' : 'Store Name *'}
                    </label>
                    <input
                      type="text"
                      value={storeName}
                      onChange={(e) => setStoreName(e.target.value)}
                      placeholder={lang === 'ar' ? 'مثال: متجر الرواد الرسمي' : 'Al-Ruwad Official Store'}
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'اسم المتجر بالإنجليزية (اختياري)' : 'English Store Name (Optional)'}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={storeNameEn}
                      onChange={(e) => handleStoreNameEnChange(e.target.value)}
                      placeholder="Al-Ruwad Store"
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'رابط المتجر المختصر (Slug) *' : 'Store Slug *'}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={storeSlug}
                      onChange={(e) => {
                        setStoreSlugEdited(true);
                        setStoreSlug(e.target.value.toLowerCase());
                      }}
                      placeholder="al-ruwad-store"
                      className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'العملة الأساسية' : 'Currency'}
                    </label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as StoreCurrency)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    >
                      {(Object.keys(STORE_CURRENCY_LABELS) as StoreCurrency[]).map((c) => (
                        <option key={c} value={c}>
                          {STORE_CURRENCY_LABELS[c][lang]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'لغة المتجر الافتراضية' : 'Default Language'}
                    </label>
                    <select
                      value={defaultLanguage}
                      onChange={(e) => setDefaultLanguage(e.target.value as 'ar' | 'en')}
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    >
                      <option value="ar">{lang === 'ar' ? 'العربية (RTL)' : 'Arabic (RTL)'}</option>
                      <option value="en">{lang === 'ar' ? 'الإنجليزية (LTR)' : 'English (LTR)'}</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'وصف مختصر للمتجر (اختياري)' : 'Short Store Description (Optional)'}
                    </label>
                    <input
                      type="text"
                      value={storeDescription}
                      onChange={(e) => setStoreDescription(e.target.value)}
                      placeholder={
                        lang === 'ar'
                          ? 'نبذة تعريفية تظهر في بطاقة المتجر المستقل'
                          : 'Concise storefront overview'
                      }
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#10243A] dark:text-slate-200 mb-1.5">
                      {lang === 'ar' ? 'حالة المتجر' : 'Store Status'}
                    </label>
                    <select
                      value={storeStatus}
                      onChange={(e) => setStoreStatus(e.target.value as StoreStatus)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1926] text-[#10243A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
                    >
                      <option value="active">{lang === 'ar' ? 'مفعّل' : 'Active'}</option>
                      <option value="draft">{lang === 'ar' ? 'مسودة' : 'Draft'}</option>
                      <option value="suspended">{lang === 'ar' ? 'موقوف' : 'Suspended'}</option>
                    </select>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {lang === 'ar'
                  ? 'سيتم إنشاء المؤسسة أولاً، ويمكنك إنشاء وربط متجرها المستقل لاحقاً من صفحة تفاصيل المؤسسة.'
                  : 'The organization will be created first; you can provision its independent store later from Organization Details.'}
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <BackArrow className="w-4 h-4" />
                <span>{lang === 'ar' ? 'العودة لبيانات المؤسسة' : 'Back to Organization'}</span>
              </button>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {includeStore
                    ? lang === 'ar'
                      ? 'اعتماد وإنشاء المؤسسة والمتجر'
                      : 'Create Organization & Store'
                    : lang === 'ar'
                      ? 'اعتماد وإنشاء المؤسسة'
                      : 'Create Organization'}
                </span>
              </button>
            </div>
          </div>
        )}
      </form>
    </section>
  );
}
