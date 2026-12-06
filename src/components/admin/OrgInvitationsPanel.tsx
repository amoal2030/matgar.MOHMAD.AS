import { Ban, Check, Copy, MailCheck, ServerCog } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import {
  formatInvitationExpiry,
  INVITATION_BACKEND_CONTRACT,
  revokeOrgInvitation,
} from '../../services/invitationService';
import { formatFirestoreErrorMessage } from '../../services/organizationService';
import type { InvitationRecord, InvitationStatus } from '../../types/auth';
import { buildInviteUrl } from '../../utils/apiConfig';

interface OrgInvitationsPanelProps {
  invitations: InvitationRecord[];
  loading: boolean;
  onRefresh: () => void;
  onSelectOrganization: (orgId: string) => void;
}

export function OrgInvitationsPanel({
  invitations,
  loading,
  onRefresh,
  onSelectOrganization,
}: OrgInvitationsPanelProps) {
  const { lang } = useLanguage();
  const [statusFilter, setStatusFilter] = useState<'all' | InvitationStatus>('all');
  const [revokingCode, setRevokingCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return invitations;
    return invitations.filter((inv) => inv.status === statusFilter);
  }, [invitations, statusFilter]);

  const handleRevoke = async (code: string) => {
    setError(null);
    setRevokingCode(code);
    try {
      await revokeOrgInvitation(code);
      onRefresh();
    } catch (err: unknown) {
      setError(formatFirestoreErrorMessage(err, lang).message);
    } finally {
      setRevokingCode(null);
    }
  };

  const handleCopy = async (code: string) => {
    const url = buildInviteUrl(code);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const formatExpiry = (val: InvitationRecord['expiresAt']) => formatInvitationExpiry(val, lang);

  return (
    <div className="space-y-6">
      {/* Backend Contract Transparency Card */}
      <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#1764FF]/10 text-[#1764FF] flex items-center justify-center shrink-0">
            <ServerCog className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm sm:text-base font-bold text-[#10243A] dark:text-white">
              {lang === 'ar'
                ? 'آلية قبول الدعوات عبر Backend الموثوق'
                : 'Trusted Backend Invitation Acceptance'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {lang === 'ar'
                ? 'يُنشئ مدير المنصة الدعوات ويلغي المعلّق منها هنا في Firestore. عند فتح رابط الدعوة من المستخدم المدعو، يتم فحص الدعوة وتفعيل دور org_manager ذرياً عبر خادم Express وFirebase Admin SDK في نقطة النهاية:'
                : 'Platform Admin issues and revokes invitations directly in Firestore. Invited users verify and activate their org_manager role atomically via the Express & Firebase Admin SDK server endpoint:'}
            </p>
            <div className="pt-1 font-mono-tabular text-xs text-[#1764FF]" dir="ltr">
              {INVITATION_BACKEND_CONTRACT.method} {INVITATION_BACKEND_CONTRACT.acceptEndpoint} ·{' '}
              {INVITATION_BACKEND_CONTRACT.authHeader}
            </div>
          </div>
        </div>
      </section>

      {/* Invitations Table */}
      <section className="bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <MailCheck className="w-5 h-5 text-[#1764FF]" />
            <h3 className="text-base font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'سجل دعوات مديري المؤسسات' : 'Organization Manager Invitations'}
            </h3>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F4F7FC] dark:bg-[#0B1623] border border-slate-200 dark:border-slate-800">
            {(['all', 'pending', 'accepted', 'revoked'] as const).map((statusKey) => (
              <button
                key={statusKey}
                type="button"
                onClick={() => setStatusFilter(statusKey)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === statusKey
                    ? 'bg-white dark:bg-[#1764FF] text-[#10243A] dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#10243A] dark:hover:text-white'
                }`}
              >
                {statusKey === 'all'
                  ? lang === 'ar'
                    ? 'الكل'
                    : 'All'
                  : statusKey}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="m-5 p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {loading ? (
          <div className="p-6 space-y-2.5">
            <div className="h-12 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
            <div className="h-12 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            {lang === 'ar'
              ? 'لا توجد دعوات مطابقة في Firestore حالياً. يمكنك إصدار دعوة من صفحة تفاصيل أي مؤسسة.'
              : 'No matching invitations found in Firestore. You can issue invitations from any organization details page.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-[#F4F7FC]/70 dark:bg-[#0B1623]/70 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 text-start">
                    {lang === 'ar' ? 'البريد المدعو' : 'Invited Email'}
                  </th>
                  <th className="py-3 px-4 text-start">
                    {lang === 'ar' ? 'المؤسسة' : 'Organization'}
                  </th>
                  <th className="py-3 px-4 text-start">{lang === 'ar' ? 'الرمز' : 'Code'}</th>
                  <th className="py-3 px-4 text-start">{lang === 'ar' ? 'الحالة' : 'Status'}</th>
                  <th className="py-3 px-4 text-start">
                    {lang === 'ar' ? 'انتهاء الصلاحية' : 'Expires'}
                  </th>
                  <th className="py-3 px-5 text-end">{lang === 'ar' ? 'إجراء' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {filtered.map((inv) => (
                  <tr key={inv.code} className="hover:bg-[#F4F7FC]/60 dark:hover:bg-[#0B1623]/50">
                    <td className="py-3.5 px-5 font-mono-tabular font-semibold text-[#10243A] dark:text-white" dir="ltr">
                      {inv.email}
                    </td>
                    <td className="py-3.5 px-4">
                      <button
                        type="button"
                        onClick={() => onSelectOrganization(inv.organizationId)}
                        className="font-semibold text-[#1764FF] hover:underline cursor-pointer"
                      >
                        {inv.organizationName || inv.organizationId}
                      </button>
                    </td>
                    <td className="py-3.5 px-4 font-mono-tabular text-slate-600 dark:text-slate-300" dir="ltr">
                      {inv.code}
                    </td>
                    <td className="py-3.5 px-4 font-semibold">
                      <span
                        className={
                          inv.status === 'accepted'
                            ? 'text-[#08C99B]'
                            : inv.status === 'pending'
                              ? 'text-[#1764FF]'
                              : 'text-slate-500'
                        }
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-mono-tabular text-slate-500 dark:text-slate-400">
                      {formatExpiry(inv.expiresAt)}
                    </td>
                    <td className="py-3.5 px-5 text-end">
                      {inv.status === 'pending' ? (
                        <div className="inline-flex items-center gap-2 justify-end">
                          <button
                            type="button"
                            onClick={() => handleCopy(inv.code)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {copiedCode === inv.code ? (
                              <Check className="w-3 h-3 text-[#08C99B]" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedCode === inv.code ? '✓' : lang === 'ar' ? 'نسخ' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={revokingCode === inv.code}
                            onClick={() => handleRevoke(inv.code)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 cursor-pointer"
                          >
                            <Ban className="w-3 h-3" />
                            <span>{lang === 'ar' ? 'إلغاء' : 'Revoke'}</span>
                          </button>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
