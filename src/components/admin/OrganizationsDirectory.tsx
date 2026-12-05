import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  PauseCircle,
  Plus,
  Search,
  Store,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import {
  BUSINESS_TYPE_LABELS,
  ORG_STATUS_LABELS,
  type OrganizationRecord,
  type OrganizationStatus,
  type StoreRecord,
} from '../../types/organization';

interface OrganizationsDirectoryProps {
  organizations: OrganizationRecord[];
  stores: StoreRecord[];
  loading: boolean;
  togglingOrgId: string | null;
  onSelectOrganization: (orgId: string) => void;
  onToggleStatus: (org: OrganizationRecord) => void;
  onStartCreate: () => void;
}

export function OrganizationsDirectory({
  organizations,
  stores,
  loading,
  togglingOrgId,
  onSelectOrganization,
  onToggleStatus,
  onStartCreate,
}: OrganizationsDirectoryProps) {
  const { lang } = useLanguage();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OrganizationStatus>('all');

  const storesByOrg = useMemo(() => {
    const map = new Map<string, StoreRecord[]>();
    for (const store of stores) {
      const list = map.get(store.organizationId) ?? [];
      list.push(store);
      map.set(store.organizationId, list);
    }
    return map;
  }, [stores]);

  const filteredOrgs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return organizations.filter((org) => {
      if (statusFilter !== 'all' && org.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        org.name.toLowerCase().includes(q) ||
        (org.nameEn && org.nameEn.toLowerCase().includes(q)) ||
        org.slug.toLowerCase().includes(q) ||
        org.city.toLowerCase().includes(q) ||
        org.contactEmail.toLowerCase().includes(q)
      );
    });
  }, [organizations, searchQuery, statusFilter]);

  const formatDate = (val: unknown) => {
    if (!val) return '—';
    let date: Date | null = null;
    if (typeof val === 'object' && val !== null) {
      const ts = val as { toDate?: () => Date; seconds?: number };
      if (typeof ts.toDate === 'function') date = ts.toDate();
      else if (typeof ts.seconds === 'number') date = new Date(ts.seconds * 1000);
    }
    if (!date || Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString(lang === 'ar' ? 'ar-SA' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  const DirArrow = lang === 'ar' ? ArrowLeft : ArrowRight;

  if (loading) {
    return (
      <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="h-9 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
        <div className="space-y-2.5">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="h-14 bg-slate-100 dark:bg-slate-800/70 rounded-xl animate-pulse"
            />
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
      {/* Toolbar: Search + Status Segmented Filter */}
      <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              lang === 'ar'
                ? 'ابحث باسم المؤسسة أو المعرّف أو المدينة أو البريد...'
                : 'Search by organization, slug, city, or email...'
            }
            className="w-full ps-10 pe-3.5 py-2.5 text-xs sm:text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F4F7FC] dark:bg-[#0B1623] text-[#10243A] dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1764FF]/25 focus:border-[#1764FF]"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800 self-start lg:self-auto">
          {(['all', 'active', 'inactive'] as const).map((statusKey) => {
            const label =
              statusKey === 'all'
                ? lang === 'ar'
                  ? 'الكل'
                  : 'All'
                : ORG_STATUS_LABELS[statusKey][lang];
            const isActive = statusFilter === statusKey;
            return (
              <button
                key={statusKey}
                type="button"
                onClick={() => setStatusFilter(statusKey)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-white dark:bg-[#1764FF] text-[#10243A] dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#10243A] dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty state */}
      {organizations.length === 0 ? (
        <div className="p-10 sm:p-14 text-center max-w-lg mx-auto space-y-4">
          <div className="w-12 h-12 rounded-xl bg-[#1764FF]/10 text-[#1764FF] flex items-center justify-center mx-auto">
            <Building2 className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-[#10243A] dark:text-white">
              {lang === 'ar'
                ? 'لا توجد مؤسسات مسجلة في Firestore حتى الآن'
                : 'No Organizations Registered Yet'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              {lang === 'ar'
                ? 'ابدأ بإنشاء أول مؤسسة وتجهيز متجرها المستقل عبر خطوتين واضحتين، ثم ادعُ مدير المؤسسة عند الجاهزية.'
                : 'Start by creating your first merchant organization and its independent storefront in two clear steps.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onStartCreate}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#1764FF] hover:bg-[#1354DB] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'ar' ? 'إنشاء أول مؤسسة ومتجر' : 'Create First Organization'}</span>
          </button>
        </div>
      ) : filteredOrgs.length === 0 ? (
        <div className="p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-[#10243A] dark:text-white">
            {lang === 'ar' ? 'لا توجد نتائج مطابقة للبحث' : 'No Matching Organizations'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {lang === 'ar'
              ? 'جرّب تعديل كلمات البحث أو تغيير عامل التصفية.'
              : 'Try adjusting your search keywords or status filter.'}
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Data Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-start border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-[#F4F7FC]/70 dark:bg-[#0B1623]/70 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 text-start">
                    {lang === 'ar' ? 'المؤسسة' : 'Organization'}
                  </th>
                  <th className="py-3 px-4 text-start">
                    {lang === 'ar' ? 'النشاط والموقع' : 'Sector & Location'}
                  </th>
                  <th className="py-3 px-4 text-start">
                    {lang === 'ar' ? 'المتاجر المستقلة' : 'Independent Stores'}
                  </th>
                  <th className="py-3 px-4 text-start">
                    {lang === 'ar' ? 'الحالة' : 'Status'}
                  </th>
                  <th className="py-3 px-4 text-start">
                    {lang === 'ar' ? 'تاريخ الإنشاء' : 'Created'}
                  </th>
                  <th className="py-3 px-5 text-end">
                    {lang === 'ar' ? 'إجراءات' : 'Actions'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs sm:text-sm">
                {filteredOrgs.map((org) => {
                  const orgStores = storesByOrg.get(org.id) ?? [];
                  const isToggling = togglingOrgId === org.id;
                  return (
                    <tr
                      key={org.id}
                      className="hover:bg-[#F4F7FC]/60 dark:hover:bg-[#0B1623]/50 transition-colors"
                    >
                      <td className="py-4 px-5">
                        <button
                          type="button"
                          onClick={() => onSelectOrganization(org.id)}
                          className="text-start group cursor-pointer"
                        >
                          <div className="font-semibold text-[#10243A] dark:text-white group-hover:text-[#1764FF] transition-colors">
                            {org.name}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2 mt-0.5">
                            <span className="font-mono-tabular" dir="ltr">
                              /{org.slug}
                            </span>
                            {org.nameEn && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{org.nameEn}</span>
                              </>
                            )}
                          </div>
                        </button>
                      </td>

                      <td className="py-4 px-4 text-xs text-slate-600 dark:text-slate-300">
                        <div>{BUSINESS_TYPE_LABELS[org.businessType]?.[lang] ?? org.businessType}</div>
                        <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                          {org.city} · {org.country}
                        </div>
                      </td>

                      <td className="py-4 px-4 text-xs">
                        {orgStores.length > 0 ? (
                          <div className="space-y-0.5">
                            <div className="font-semibold text-[#10243A] dark:text-slate-200 tabular-nums">
                              {orgStores[0].name}
                              {orgStores.length > 1
                                ? lang === 'ar'
                                  ? ` (+${orgStores.length - 1})`
                                  : ` (+${orgStores.length - 1})`
                                : ''}
                            </div>
                            <div className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400" dir="ltr">
                              /{orgStores[0].slug}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">
                            {lang === 'ar' ? 'لم يُضف متجر بعد' : 'No store yet'}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4 text-xs">
                        {org.status === 'active' ? (
                          <span className="inline-flex items-center gap-1.5 font-semibold text-[#08C99B]">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{ORG_STATUS_LABELS.active[lang]}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-600 dark:text-amber-400">
                            <PauseCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{ORG_STATUS_LABELS.inactive[lang]}</span>
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4 text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                        {formatDate(org.createdAt)}
                      </td>

                      <td className="py-4 px-5 text-end">
                        <div className="inline-flex items-center gap-2 justify-end">
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => onToggleStatus(org)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {org.status === 'active'
                              ? lang === 'ar'
                                ? 'تعطيل'
                                : 'Disable'
                              : lang === 'ar'
                                ? 'تفعيل'
                                : 'Activate'}
                          </button>

                          <button
                            type="button"
                            onClick={() => onSelectOrganization(org.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#10243A] dark:bg-[#1764FF] hover:bg-[#1A3554] dark:hover:bg-[#1354DB] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <span>{lang === 'ar' ? 'التفاصيل' : 'Details'}</span>
                            <DirArrow className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Structured List */}
          <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
            {filteredOrgs.map((org) => {
              const orgStores = storesByOrg.get(org.id) ?? [];
              const isToggling = togglingOrgId === org.id;
              return (
                <div key={org.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-[#10243A] dark:text-white">
                        {org.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        <span className="font-mono-tabular" dir="ltr">
                          /{org.slug}
                        </span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span>{org.city}</span>
                      </div>
                    </div>

                    {org.status === 'active' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#08C99B] shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{ORG_STATUS_LABELS.active[lang]}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                        <PauseCircle className="w-3.5 h-3.5" />
                        <span>{ORG_STATUS_LABELS.inactive[lang]}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <Store className="w-3.5 h-3.5 text-[#1764FF] shrink-0" />
                    <span>
                      {orgStores.length > 0
                        ? `${orgStores[0].name} (/${orgStores[0].slug})`
                        : lang === 'ar'
                          ? 'بدون متجر مستقل بعد'
                          : 'No independent store yet'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onSelectOrganization(org.id)}
                      className="flex-1 py-2 px-3 rounded-lg bg-[#10243A] dark:bg-[#1764FF] text-white text-xs font-semibold text-center cursor-pointer"
                    >
                      {lang === 'ar' ? 'فتح التفاصيل' : 'Open Details'}
                    </button>
                    <button
                      type="button"
                      disabled={isToggling}
                      onClick={() => onToggleStatus(org)}
                      className="py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-[#10243A] dark:text-slate-200 cursor-pointer"
                    >
                      {org.status === 'active'
                        ? lang === 'ar'
                          ? 'تعطيل'
                          : 'Disable'
                        : lang === 'ar'
                          ? 'تفعيل'
                          : 'Activate'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
