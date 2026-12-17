import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FolderArchive,
  Info,
  KeyRound,
  Lock,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import type { Branch, Organization } from '../../types';
import {
  ArchiveActorContext,
  ArchiveBundleV1,
  ArchiveIndexRecord,
  ArchiveLanguage,
  ArchivePreRunSummary,
  ArchiveProgressSnapshot,
  ArchiveReportBucketRow,
  ArchiveReportMode,
  ArchiveRetrievedBundle,
  ArchiveRunRecord,
  ArchiveSchedulePolicy,
  ArchiveSectionId,
} from '../../types/archive';
import {
  createDefaultArchivePolicy,
  getCentralArchiveEngine,
} from '../../services/archiveEngine';
import { UNAVAILABLE_ARCHIVE_SECTIONS_NOTICE } from '../../services/archiveRegistry';
import {
  exportArchiveReportToExcel,
  printArchiveReport,
} from '../../services/archiveReportExport';
import {
  canonicalJsonStringify,
  formatAmount,
  formatBytes,
  isSafeDriveWebViewLink,
  pickLocalized,
} from '../../utils/archiveIntegrity';

export interface ArchiveCenterViewProps {
  mode: 'platform' | 'organization';
  actor: ArchiveActorContext;
  organizations: Organization[];
  branches: Branch[];
  currentOrg?: Organization | null;
  onRequestDriveAuth?: (org: Organization) => Promise<boolean>;
  canExecuteOrgArchive?: boolean;
}

type ArchiveSubTab = 'monitor' | 'reports' | 'settings';

function formatShortIso(iso?: string | null): string {
  if (!iso) return '—';
  return String(iso).replace('T', ' ').slice(0, 19);
}

export const ArchiveCenterView: React.FC<ArchiveCenterViewProps> = ({
  mode,
  actor,
  organizations,
  branches,
  currentOrg,
  onRequestDriveAuth,
  canExecuteOrgArchive = true,
}) => {
  const { language, tr } = useLanguage();
  const lang = (language === 'en' || language === 'ur' ? language : 'ar') as ArchiveLanguage;
  const engine = useMemo(() => getCentralArchiveEngine(), []);
  const sections = useMemo(() => engine.registry.list(), [engine]);
  const sectionMap = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections]);
  const capability = useMemo(() => engine.getBackgroundCapability(), [engine]);

  const scopedOrgs = useMemo(() => {
    if (mode === 'organization' && currentOrg) return [currentOrg];
    return organizations;
  }, [mode, currentOrg, organizations]);

  const orgMap = useMemo(() => new Map(scopedOrgs.map((o) => [o.id, o])), [scopedOrgs]);

  const [subTab, setSubTab] = useState<ArchiveSubTab>('monitor');
  const [loading, setLoading] = useState(false);
  const [rulesNotDeployed, setRulesNotDeployed] = useState(false);
  const [runs, setRuns] = useState<ArchiveRunRecord[]>([]);
  const [indexes, setIndexes] = useState<ArchiveIndexRecord[]>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Pre-run modal & execution state
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [scanningPlan, setScanningPlan] = useState(false);
  const [scanMessage, setScanMessage] = useState('');
  const [plan, setPlan] = useState<ArchivePreRunSummary | null>(null);
  const [includeCurrentPeriod, setIncludeCurrentPeriod] = useState(false);
  const [purgeVerifiedDetails, setPurgeVerifiedDetails] = useState(false);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ArchiveProgressSnapshot | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [authorizingDrive, setAuthorizingDrive] = useState(false);
  const [driveAuthTick, setDriveAuthTick] = useState(0);

  // Reports & retrieval state
  const [reportMode, setReportMode] = useState<ArchiveReportMode>('overview');
  const [filterOrgId, setFilterOrgId] = useState<string>(mode === 'organization' && currentOrg ? currentOrg.id : '');
  const [filterBranchId, setFilterBranchId] = useState<string>('');
  const [filterSectionId, setFilterSectionId] = useState<string>('');
  const [filterFromPeriod, setFilterFromPeriod] = useState<string>('');
  const [filterToPeriod, setFilterToPeriod] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loadedBundles, setLoadedBundles] = useState<Map<string, ArchiveBundleV1>>(() => new Map());
  const [retrievingIndexId, setRetrievingIndexId] = useState<string | null>(null);
  const [viewedBundle, setViewedBundle] = useState<ArchiveRetrievedBundle | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Auto-archive policy state
  const [policyOrgId, setPolicyOrgId] = useState<string>(
    mode === 'organization' && currentOrg ? currentOrg.id : scopedOrgs[0]?.id || ''
  );
  const [policy, setPolicy] = useState<ArchiveSchedulePolicy | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);
  const [runningAutoCheck, setRunningAutoCheck] = useState(false);

  useEffect(() => {
    if (mode === 'organization' && currentOrg) {
      setFilterOrgId(currentOrg.id);
      setPolicyOrgId(currentOrg.id);
    } else if (!policyOrgId && scopedOrgs[0]?.id) {
      setPolicyOrgId(scopedOrgs[0].id);
    }
  }, [mode, currentOrg, scopedOrgs, policyOrgId]);

  const lastLoadedKeyRef = useRef<string | null>(null);
  const lastPolicyKeyRef = useRef<string | null>(null);

  const loadOverview = useCallback(
    async (force = false) => {
      const targetOrgId = mode === 'organization' ? currentOrg?.id : undefined;
      if (mode === 'organization' && !targetOrgId) {
        lastLoadedKeyRef.current = null;
        setRuns([]);
        setIndexes([]);
        return;
      }
      const loadKey = `${mode}:${actor.uid}:${targetOrgId ?? 'all'}`;
      if (!force && lastLoadedKeyRef.current === loadKey) {
        return;
      }
      lastLoadedKeyRef.current = loadKey;
      setLoading(true);
      setBannerError(null);
      try {
        const [runsRes, idxRes] = await Promise.all([
          engine.listRuns(actor, targetOrgId),
          engine.listIndexes(actor, targetOrgId),
        ]);
        setRuns(runsRes.runs);
        setIndexes(idxRes.indexes);
        setRulesNotDeployed(runsRes.rulesNotDeployed || idxRes.rulesNotDeployed);
      } catch (err) {
        lastLoadedKeyRef.current = null;
        setBannerError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [engine, actor, mode, currentOrg?.id]
  );

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  const loadPolicyForOrg = useCallback(
    async (orgId: string, force = false) => {
      if (!orgId) {
        lastPolicyKeyRef.current = null;
        setPolicy(null);
        return;
      }
      const policyKey = `${actor.uid}:${orgId}`;
      if (!force && lastPolicyKeyRef.current === policyKey) {
        return;
      }
      lastPolicyKeyRef.current = policyKey;
      setPolicyLoading(true);
      try {
        const res = await engine.getPolicy(actor, orgId);
        setPolicy(res.policy);
        if (res.rulesNotDeployed) setRulesNotDeployed(true);
      } catch (err) {
        lastPolicyKeyRef.current = null;
        setPolicy(createDefaultArchivePolicy(orgId, actor.uid));
        setBannerError(err instanceof Error ? err.message : String(err));
      } finally {
        setPolicyLoading(false);
      }
    },
    [engine, actor]
  );

  useEffect(() => {
    if (subTab === 'settings' && policyOrgId) {
      void loadPolicyForOrg(policyOrgId, false);
    }
  }, [subTab, policyOrgId, loadPolicyForOrg]);

  const lastRun = runs[0] ?? null;

  const isCurrentOrgOwner = Boolean(
    mode === 'organization' &&
      currentOrg &&
      actor.role === 'manager' &&
      actor.isActive &&
      actor.uid === currentOrg.ownerId
  );

  const selectedPolicyOrg = useMemo(
    () => orgMap.get(policyOrgId) ?? currentOrg ?? null,
    [orgMap, policyOrgId, currentOrg]
  );

  const canEditPolicy = mode === 'platform' || isCurrentOrgOwner;

  const orgReadinessList = useMemo(
    () =>
      scopedOrgs.map((org) => ({
        org,
        ...engine.getOrgDriveReadiness(actor, org),
      })),
    [scopedOrgs, engine, actor, driveAuthTick]
  );

  const readinessCounts = useMemo(
    () => ({
      ready: orgReadinessList.filter((r) => r.readiness === 'ready').length,
      awaiting: orgReadinessList.filter((r) => r.readiness === 'awaiting_owner_drive_auth').length,
      notConnected: orgReadinessList.filter((r) => r.readiness === 'drive_not_connected').length,
    }),
    [orgReadinessList]
  );

  const sectionLabel = useCallback(
    (id: ArchiveSectionId) => {
      const def = sectionMap.get(id);
      return def ? pickLocalized(def.labels, lang) : String(id);
    },
    [sectionMap, lang]
  );

  const runScan = useCallback(
    async (opts?: { includeCurrent?: boolean }) => {
      setScanningPlan(true);
      setPlan(null);
      setBannerError(null);
      setScanMessage(tr('جاري فحص المؤسسات والأقسام...', 'Scanning organizations & sections...', 'اداروں اور سیکشنز کا جائزہ...'));
      try {
        const summary = await engine.scanAndBuildPlan({
          actor,
          scope: mode,
          orgId: mode === 'organization' ? currentOrg?.id : undefined,
          trigger: mode === 'platform' ? 'manual_platform' : 'manual_org',
          includeCurrentPeriod: opts?.includeCurrent ?? includeCurrentPeriod,
          preloadedOrganizations: scopedOrgs,
          preloadedBranches: branches,
          onProgress: (msg) => setScanMessage(msg),
        });
        setPlan(summary);
        if (summary.rulesNotDeployedForIndexRead) setRulesNotDeployed(true);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
        setShowPlanModal(false);
      } finally {
        setScanningPlan(false);
      }
    },
    [engine, actor, mode, currentOrg, includeCurrentPeriod, scopedOrgs, branches, tr]
  );

  const handleOpenCentralArchive = () => {
    if (running) return;
    setPurgeVerifiedDetails(false);
    setShowPlanModal(true);
    void runScan({ includeCurrent: includeCurrentPeriod });
  };

  const handleToggleIncludeCurrent = (checked: boolean) => {
    setIncludeCurrentPeriod(checked);
    void runScan({ includeCurrent: checked });
  };

  const handleConfirmExecute = async () => {
    if (!plan || running) return;
    setShowPlanModal(false);
    setRunning(true);
    setBannerError(null);
    setBannerSuccess(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      const result = await engine.executeArchiveRun({
        actor,
        scope: mode,
        orgId: mode === 'organization' ? currentOrg?.id : undefined,
        trigger: mode === 'platform' ? 'manual_platform' : 'manual_org',
        plan,
        includeCurrentPeriod,
        purgeVerifiedDetails,
        abortSignal: controller.signal,
        onRunProgress: (snap) => setProgress(snap),
      });
      if (result.indexPersistenceUnavailable) setRulesNotDeployed(true);
      setBannerSuccess(
        tr(
          `اكتمل التشغيل (${result.id}): تم أرشفة ${result.recordsArchived} سجل (${formatBytes(result.bytesArchived, lang)})، رفع ${result.filesUploaded} ملف، تحديث ${result.filesUpdated}، إعادة استخدام ${result.filesReused}.`,
          `Run ${result.id} finished: ${result.recordsArchived} records (${formatBytes(result.bytesArchived, lang)}), ${result.filesUploaded} uploaded, ${result.filesUpdated} updated, ${result.filesReused} reused.`,
          `رن ${result.id} مکمل: ${result.recordsArchived} ریکارڈز آرکائیو ہوئے۔`
        )
      );
      await loadOverview(true);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      abortControllerRef.current = null;
      setRunning(false);
    }
  };

  const handleRetryFailed = async (failedRun: ArchiveRunRecord) => {
    if (running) return;
    setRunning(true);
    setBannerError(null);
    setBannerSuccess(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      const result = await engine.executeArchiveRun({
        actor,
        scope: failedRun.scope,
        orgId: failedRun.scope === 'organization' ? failedRun.orgId : undefined,
        trigger: failedRun.scope === 'platform' ? 'manual_platform' : 'manual_org',
        includeCurrentPeriod: failedRun.includeCurrentPeriod,
        purgeVerifiedDetails: false,
        onlyFailedFromRun: failedRun,
        preloadedOrganizations: scopedOrgs,
        preloadedBranches: branches,
        abortSignal: controller.signal,
        onRunProgress: (snap) => setProgress(snap),
      });
      if (result.indexPersistenceUnavailable) setRulesNotDeployed(true);
      setBannerSuccess(
        tr(
          `تمت إعادة محاولة الأجزاء الفاشلة (${result.id}): مكتمل ${result.chunksCompleted}، فاشل ${result.chunksFailed}.`,
          `Retry ${result.id} finished: ${result.chunksCompleted} completed, ${result.chunksFailed} failed.`,
          `دوبارہ کوشش ${result.id} مکمل۔`
        )
      );
      await loadOverview(true);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      abortControllerRef.current = null;
      setRunning(false);
    }
  };

  const handleAuthorizeDrive = async (org: Organization) => {
    if (!onRequestDriveAuth || authorizingDrive) return;
    setAuthorizingDrive(true);
    setBannerError(null);
    try {
      const ok = await onRequestDriveAuth(org);
      if (ok) {
        setDriveAuthTick((v) => v + 1);
        setBannerSuccess(
          tr(
            'تم تفويض جلسة Google Drive المؤقتة بنجاح لمالك المؤسسة.',
            'Google Drive RAM session authorized successfully for the organization owner.',
            'Google Drive سیشن کامیابی سے مجاز ہو گیا۔'
          )
        );
        if (showPlanModal) {
          void runScan({ includeCurrent: includeCurrentPeriod });
        }
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthorizingDrive(false);
    }
  };

  const handleRetrieveIndex = async (idx: ArchiveIndexRecord) => {
    const org = orgMap.get(idx.orgId);
    if (!org) {
      setBannerError(tr('تعذر العثور على بيانات المؤسسة المرتبطة بهذا الفهرس.', 'Organization not found for this archive index.', 'ادارہ نہیں ملا۔'));
      return;
    }
    setRetrievingIndexId(idx.id);
    setBannerError(null);
    try {
      const retrieved = await engine.retrieveArchivedBundle({ actor, org, index: idx });
      setLoadedBundles((prev) => {
        const next = new Map(prev);
        next.set(idx.id, retrieved.bundle);
        return next;
      });
      setViewedBundle(retrieved);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetrievingIndexId(null);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setPolicySaving(true);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await engine.savePolicy(actor, policy, selectedPolicyOrg?.ownerId);
      setBannerSuccess(
        tr('تم حفظ سياسة الأرشفة التلقائية بنجاح.', 'Auto-archive policy saved.', 'خودکار آرکائیو پالیسی محفوظ ہو گئی۔')
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setPolicySaving(false);
    }
  };

  const handleRunAutoCheckNow = async () => {
    const org = orgMap.get(policyOrgId);
    if (!org || runningAutoCheck) return;
    setRunningAutoCheck(true);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const orgBranches = branches.filter((b) => b.orgId === org.id);
      const res = await engine.runAutoArchiveCheck({
        actor,
        org,
        branches: orgBranches,
        trigger: 'auto_periodic',
        policy: policy ? { ...policy, autoPeriodicEnabled: true, lastAutoRunAt: null } : undefined,
      });
      if (res.executed && res.run) {
        setBannerSuccess(
          tr(
            `نفّذ المحرك التلقائي الأرشفة بنجاح (${res.run.id}): ${res.run.recordsArchived} سجل.`,
            `Auto-archive completed (${res.run.id}): ${res.run.recordsArchived} records.`,
            `خودکار آرکائیو مکمل (${res.run.id})۔`
          )
        );
        await loadOverview(true);
        await loadPolicyForOrg(org.id, true);
      } else {
        setBannerSuccess(
          tr(
            `تم الفحص التلقائي دون تشغيل رفع جديد (السبب: ${res.skippedReason || 'لا توجد تغييرات'}).`,
            `Auto-archive check skipped (reason: ${res.skippedReason || 'no_changes'}).`,
            `خودکار جانچ مکمل (وجہ: ${res.skippedReason || 'no_changes'})۔`
          )
        );
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningAutoCheck(false);
    }
  };

  // Branches matching selected report org filter
  const filterBranches = useMemo(() => {
    if (!filterOrgId) return branches;
    return branches.filter((b) => b.orgId === filterOrgId);
  }, [branches, filterOrgId]);

  const report = useMemo(
    () =>
      engine.buildHistoricalArchiveReport({
        indexes,
        filter: {
          orgId: filterOrgId || undefined,
          branchId: filterBranchId || undefined,
          sectionIds: filterSectionId ? [filterSectionId] : undefined,
          fromPeriod: filterFromPeriod || undefined,
          toPeriod: filterToPeriod || undefined,
          searchQuery: searchQuery || undefined,
        },
        loadedBundles,
      }),
    [
      engine,
      indexes,
      filterOrgId,
      filterBranchId,
      filterSectionId,
      filterFromPeriod,
      filterToPeriod,
      searchQuery,
      loadedBundles,
    ]
  );

  const filteredIndexes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return indexes.filter((idx) => {
      if (filterOrgId && idx.orgId !== filterOrgId) return false;
      if (filterBranchId) {
        if (filterBranchId === '__org__' && idx.branchId !== null) return false;
        if (filterBranchId !== '__org__' && idx.branchId !== filterBranchId) return false;
      }
      if (filterSectionId && idx.sectionId !== filterSectionId) return false;
      if (filterFromPeriod && idx.period < filterFromPeriod) return false;
      if (filterToPeriod && idx.period > filterToPeriod) return false;
      if (q) {
        const hay = `${idx.orgName} ${idx.branchName || ''} ${idx.sectionId} ${idx.period} ${idx.driveFileName}`.toLowerCase();
        const loaded = loadedBundles.get(idx.id);
        const hasLoadedMatch =
          loaded?.records.some((r) => canonicalJsonStringify(r).toLowerCase().includes(q)) ?? false;
        if (!hay.includes(q) && !hasLoadedMatch) return false;
      }
      return true;
    });
  }, [indexes, filterOrgId, filterBranchId, filterSectionId, filterFromPeriod, filterToPeriod, searchQuery, loadedBundles]);

  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      await exportArchiveReportToExcel(report, lang);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingExcel(false);
    }
  };

  const renderStatusBadge = (status: string) => {
    const map: Record<string, { cls: string; text: string }> = {
      completed: { cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300', text: tr('مكتمل', 'Completed', 'مکمل') },
      archived: { cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300', text: tr('مؤرشف', 'Archived', 'آرکائیو شدہ') },
      up_to_date: { cls: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300', text: tr('محدّث مسبقاً', 'Up to date', 'تازہ ترین') },
      ready: { cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300', text: tr('جاهز', 'Ready', 'تیار') },
      completed_with_pending_auth: { cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300', text: tr('مكتمل (بانتظار تفويض ملاك)', 'Completed (Pending Auth)', 'مکمل (اجازت باقی)') },
      awaiting_owner_drive_auth: { cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300', text: tr('بانتظار تفويض المالك', 'Awaiting Owner Auth', 'مالک کی اجازت درکار') },
      drive_not_connected: { cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300', text: tr('Drive غير مرتبط', 'Drive Not Connected', 'Drive منسلک نہیں') },
      partial: { cls: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300', text: tr('جزئي (يوجد أخطاء)', 'Partial', 'جزوی') },
      failed: { cls: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300', text: tr('فشل', 'Failed', 'ناکام') },
      cancelled: { cls: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200', text: tr('ملغى', 'Cancelled', 'منسوخ') },
      running: { cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300', text: tr('قيد التشغيل', 'Running', 'جاری') },
    };
    const item = map[status] || { cls: 'bg-slate-100 text-slate-700', text: status };
    return (
      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${item.cls}`}>
        {item.text}
      </span>
    );
  };

  const renderBucketTable = (rows: ArchiveReportBucketRow[], firstColLabel: string) => {
    if (rows.length === 0) {
      return (
        <div className="text-center py-8 text-xs text-slate-500 dark:text-slate-400">
          {tr('لا توجد بيانات أرشيف مطابقة لمعايير التصفية الحالية.', 'No archived records match the current filters.', 'موجودہ فلٹرز کے مطابق کوئی ریکارڈ نہیں ملا۔')}
        </div>
      );
    }
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
              <th className="text-start py-2.5 px-3 font-bold">{firstColLabel}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('الأرشيفات', 'Files', 'فائلیں')}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('السجلات', 'Records', 'ریکارڈز')}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('الحجم', 'Size', 'سائز')}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('المبيعات', 'Sales', 'سیلز')}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('المصروفات', 'Expenses', 'اخراجات')}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('المشتريات', 'Purchases', 'خریداری')}</th>
              <th className="text-start py-2.5 px-3 font-bold">{tr('صافي الرواتب', 'Payroll Net', 'تنخواہیں')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
            {rows.map((r) => (
              <tr key={r.key} className="hover:bg-[#F5F8FF]/60 dark:hover:bg-[#173056]/40">
                <td className="py-2.5 px-3 font-semibold text-[#0B1B32] dark:text-white">
                  {r.label}
                  {r.subLabel && <div className="text-[10px] text-slate-500">{r.subLabel}</div>}
                </td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{r.archivesCount}</td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{r.recordsCount}</td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{formatBytes(r.totalBytes, lang)}</td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{formatAmount(r.totalSales, lang)}</td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{formatAmount(r.expenses, lang)}</td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{formatAmount(r.purchasesTotal, lang)}</td>
                <td className="py-2.5 px-3 font-mono tabular-nums">{formatAmount(r.payrollNet, lang)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const completionPct = lastRun
    ? lastRun.chunksTotal > 0
      ? Math.round((lastRun.chunksCompleted / lastRun.chunksTotal) * 100)
      : lastRun.status === 'completed' || lastRun.status === 'completed_with_pending_auth'
        ? 100
        : 0
    : 0;

  // Trigger label for run history
  const triggerLabel = (t: string) => {
    switch (t) {
      case 'manual_platform':
        return tr('يدوي (المنصة)', 'Manual (Platform)', 'دستی (پلیٹ فارم)');
      case 'manual_org':
        return tr('يدوي (المؤسسة)', 'Manual (Org)', 'دستی (ادارہ)');
      case 'auto_period_close':
        return tr('تلقائي (اعتماد فترة)', 'Auto (Period Close)', 'خودکار (مدت بند)');
      case 'auto_periodic':
        return tr('تلقائي (دوري بالجلسة)', 'Auto (In-Session)', 'خودکار (دوری)');
      default:
        return t;
    }
  };

  return (
    <div className="space-y-4" data-drive-auth-tick={driveAuthTick}>
      {/* Header & THE Single Central Archive Button */}
      <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-[#1764FF]/10 dark:bg-[#1764FF]/20 flex items-center justify-center text-[#1764FF] dark:text-[#6CA2FF]">
              <FolderArchive className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-[#0B1B32] dark:text-white">
                {tr('نظام الأرشفة الشاملة المركزي', 'Central Archive Engine', 'مرکزی جامع آرکائیو نظام')}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {mode === 'platform'
                  ? tr(
                      'محرك واحد يخدم جميع أقسام المنصة الـ 13 ويؤرشف إلى Google Drive الخاص بكل مالك مؤسسة مع التحقق الإلزامي عبر SHA-256.',
                      'Single engine covering all 13 platform sections, archiving to each organization owner’s own Google Drive with mandatory SHA-256 verification.',
                      'تمام 13 سیکشنز کے لیے ایک مرکزی انجن، ہر ادارے کے مالک کے Google Drive میں SHA-256 تصدیق کے ساتھ محفوظ آرکائیونگ۔'
                    )
                  : tr(
                      'أرشفة موحّدة لجميع أقسام المؤسسة إلى حساب Google Drive الخاص بمالك المؤسسة مع فهارس مضغوطة في Firestore.',
                      'Unified archiving of all organization sections into the owner’s Google Drive with compact Firestore indexes.',
                      'ادارے کے تمام سیکشنز کی مالک کے Google Drive میں متحدہ آرکائیونگ۔'
                    )}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'organization' && currentOrg && currentOrg.driveConnected && isCurrentOrgOwner && onRequestDriveAuth && (
            <button
              type="button"
              disabled={authorizingDrive || running}
              onClick={() => void handleAuthorizeDrive(currentOrg)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-[#0B1B32] dark:text-slate-100 hover:border-[#1764FF] disabled:opacity-50 transition-colors"
            >
              <KeyRound className={`w-3.5 h-3.5 text-[#1764FF] ${authorizingDrive ? 'animate-spin' : ''}`} />
              <span>{tr('تفويض Google Drive', 'Authorize Google Drive', 'Google Drive اجازت')}</span>
            </button>
          )}

          <button
            type="button"
            disabled={loading || running}
            onClick={() => void loadOverview(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-700 dark:text-slate-200 hover:border-[#1764FF] disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{tr('تحديث', 'Refresh', 'تازہ کریں')}</span>
          </button>

          {(mode === 'platform' || canExecuteOrgArchive) && (
            <button
              type="button"
              disabled={running || scanningPlan}
              onClick={handleOpenCentralArchive}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-extrabold bg-[#1764FF] hover:bg-[#1251D1] text-white shadow-md shadow-[#1764FF]/20 disabled:opacity-50 transition-colors"
            >
              <Archive className="w-4 h-4" />
              <span>
                {mode === 'platform'
                  ? tr('أرشفة المنصة بالكامل', 'Archive Entire Platform', 'پورا پلیٹ فارم آرکائیو کریں')
                  : tr('أرشفة المؤسسة بالكامل', 'Archive Entire Organization', 'پورا ادارہ آرکائیو کریں')}
              </span>
            </button>
          )}
        </div>
      </section>

      {/* Banners */}
      {rulesNotDeployed && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-3">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1 leading-relaxed">
            <p className="font-bold">
              {tr(
                'قواعد Firestore لمجموعات الأرشيف غير منشورة بعد',
                'Archive Firestore rules are not deployed yet',
                'آرکائیو Firestore رولز ابھی تعینات نہیں ہوئے'
              )}
            </p>
            <p>
              {tr(
                'لم يتم تعديل ملف firestore.rules الإنتاجي تلقائياً حفاظاً على البصمات المعتمدة. راجع وانشر الملف المرشح firestore.archive-engine.candidate.rules لتفعيل الحفظ الدائم لمجموعات archiveIndexes و archiveRuns و archiveConfigs. حتى ذلك الحين تُحفظ نتائج هذه الجلسة في الذاكرة فقط ولا يُسمح بحذف أي سجل من Firestore.',
                'Production firestore.rules was left untouched. Review and deploy firestore.archive-engine.candidate.rules to enable cross-session persistence for archiveIndexes, archiveRuns, and archiveConfigs. Until deployed, run results stay in RAM for this session and Firestore purging is strictly blocked.',
                'پروڈکشن firestore.rules میں تبدیلی نہیں کی گئی۔ archiveIndexes، archiveRuns اور archiveConfigs کو مستقل محفوظ کرنے کے لیے firestore.archive-engine.candidate.rules کا جائزہ لے کر تعینات کریں۔'
              )}
            </p>
          </div>
        </div>
      )}

      {bannerError && (
        <div className="rounded-xl border border-rose-300 dark:border-rose-700/60 bg-rose-50 dark:bg-rose-950/30 p-3.5 text-xs text-rose-800 dark:text-rose-200 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{bannerError}</span>
          </div>
          <button type="button" onClick={() => setBannerError(null)} className="text-rose-600 hover:opacity-75">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {bannerSuccess && (
        <div className="rounded-xl border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            <span>{bannerSuccess}</span>
          </div>
          <button type="button" onClick={() => setBannerSuccess(null)} className="text-emerald-600 hover:opacity-75">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'monitor', label: tr('لوحة المتابعة', 'Monitoring', 'نگرانی'), icon: ShieldCheck },
            { id: 'reports', label: tr('الاسترجاع والتقارير التاريخية', 'Retrieval & Reports', 'بازیافتی اور رپورٹس'), icon: BarChart3 },
            { id: 'settings', label: tr('الأرشفة التلقائية والسياسات', 'Auto-Archive & Policies', 'خودکار آرکائیو پالیسی'), icon: Settings },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
                active
                  ? 'bg-[#0B1B32] dark:bg-[#1764FF] text-white'
                  : 'bg-white dark:bg-[#122543] text-slate-700 dark:text-slate-200 border border-[#DCE6FA] dark:border-[#1F3B66] hover:border-[#1764FF]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Live Progress Card */}
      {running && progress && (
        <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#1764FF]/40 p-5 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-[#1764FF] animate-spin" />
              <span className="text-xs font-extrabold text-[#0B1B32] dark:text-white">{progress.message}</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono font-bold text-[#1764FF]">{progress.percent}%</span>
              <button
                type="button"
                onClick={() => abortControllerRef.current?.abort()}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-rose-300 text-rose-700 hover:bg-rose-50"
              >
                {tr('إيقاف آمن', 'Stop Safely', 'محفوظ طریقے سے روکیں')}
              </button>
            </div>
          </div>
          <progress
            value={Math.max(4, progress.percent)}
            max={100}
            className="w-full h-2.5 rounded-full overflow-hidden [&::-webkit-progress-bar]:bg-[#E6EEFC] dark:[&::-webkit-progress-bar]:bg-[#0E203A] [&::-webkit-progress-value]:bg-[#1764FF] [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:bg-[#1764FF]"
          />
          <div className="flex flex-wrap gap-4 text-[11px] text-slate-600 dark:text-slate-300">
            <span>{tr('المكتمل:', 'Completed:', 'مکمل:')} <strong className="font-mono">{progress.completedChunks}/{progress.totalChunks}</strong></span>
            <span>{tr('الفاشل:', 'Failed:', 'ناکام:')} <strong className="font-mono">{progress.failedChunks}</strong></span>
            <span>{tr('السجلات:', 'Records:', 'ریکارڈز:')} <strong className="font-mono">{progress.recordsArchived}</strong></span>
            <span>{tr('الحجم:', 'Size:', 'سائز:')} <strong className="font-mono">{formatBytes(progress.bytesArchived, lang)}</strong></span>
          </div>
        </section>
      )}

      {/* TAB 1: MONITORING */}
      {subTab === 'monitor' && (
        <div className="space-y-4">
          {/* KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('آخر تشغيل', 'Last Run', 'آخری رن')}</div>
              <div className="mt-1.5">{lastRun ? renderStatusBadge(lastRun.status) : <span className="text-xs text-slate-400">—</span>}</div>
              <div className="text-[10px] text-slate-400 font-mono mt-1">{lastRun ? formatShortIso(lastRun.startedAt) : tr('لا يوجد بعد', 'None yet', 'کوئی نہیں')}</div>
            </div>
            <div className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('نسبة الإنجاز', 'Completion', 'تکمیل')}</div>
              <div className="text-xl font-extrabold font-mono text-[#0B1B32] dark:text-white mt-1">{completionPct}%</div>
              <div className="text-[10px] text-slate-400">{lastRun ? `${lastRun.chunksCompleted}/${lastRun.chunksTotal}` : '0/0'}</div>
            </div>
            <div className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('المؤسسات / الفروع', 'Orgs / Branches', 'ادارے / برانچز')}</div>
              <div className="text-xl font-extrabold font-mono text-[#0B1B32] dark:text-white mt-1">
                {lastRun ? lastRun.orgsTotal : scopedOrgs.length} / {lastRun ? lastRun.branchesScanned : branches.length}
              </div>
            </div>
            <div className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('السجلات المؤرشفة', 'Archived Records', 'آرکائیو ریکارڈز')}</div>
              <div className="text-xl font-extrabold font-mono text-[#1764FF] dark:text-[#6CA2FF] mt-1">
                {indexes.reduce((s, i) => s + i.recordCount, 0).toLocaleString('en-US')}
              </div>
              <div className="text-[10px] text-slate-400">{tr('ملفات:', 'Files:', 'فائلیں:')} {indexes.length}</div>
            </div>
            <div className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('إجمالي الحجم', 'Total Size', 'کل سائز')}</div>
              <div className="text-lg font-extrabold font-mono text-[#0B1B32] dark:text-white mt-1">
                {formatBytes(indexes.reduce((s, i) => s + i.fileSizeBytes, 0), lang)}
              </div>
            </div>
            <div className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {tr('أخطاء / بانتظار تفويض / غير مرتبط', 'Errors / Pending / Unlinked', 'غلطیاں / باقی / غیر منسلک')}
              </div>
              <div className="text-lg font-extrabold font-mono text-[#0B1B32] dark:text-white mt-1">
                <span className={lastRun && lastRun.chunksFailed > 0 ? 'text-rose-600' : ''}>
                  {lastRun?.chunksFailed ?? 0}
                </span>
                {' / '}
                <span className={(lastRun?.orgsAwaitingOwnerAuth ?? readinessCounts.awaiting) > 0 ? 'text-amber-600' : ''}>
                  {lastRun?.orgsAwaitingOwnerAuth ?? readinessCounts.awaiting}
                </span>
                {' / '}
                <span className={(lastRun?.orgsDriveNotConnected ?? readinessCounts.notConnected) > 0 ? 'text-slate-500 dark:text-slate-300' : ''}>
                  {lastRun?.orgsDriveNotConnected ?? readinessCounts.notConnected}
                </span>
              </div>
            </div>
          </div>

          {/* Live Google Drive Readiness Card (RAM-only, ZERO Firestore reads) */}
          {orgReadinessList.length > 0 && (
            <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-hidden shadow-sm">
              <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#1764FF]" />
                    <span>{tr('جاهزية Google Drive لكل مؤسسة', 'Google Drive Readiness per Organization', 'ہر ادارے کے Google Drive کی حالت')}</span>
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      'تُرفع أرشيفات كل مؤسسة حصرياً إلى حساب Google Drive الخاص بمالكها. لا يملك أي حساب صلاحية الوصول إلى أرشيف مؤسسة أخرى.',
                      'Each organization’s archives upload strictly to its own owner’s Google Drive. No account can access another organization’s archive.',
                      'ہر ادارے کا آرکائیو صرف اس کے مالک کے Google Drive میں محفوظ ہوتا ہے۔'
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-mono">
                    {tr('جاهز:', 'Ready:', 'تیار:')} {readinessCounts.ready}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 font-mono">
                    {tr('بانتظار تفويض المالك:', 'Awaiting Owner Auth:', 'اجازت باقی:')} {readinessCounts.awaiting}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 font-mono">
                    {tr('غير مرتبط:', 'Not Connected:', 'غیر منسلک:')} {readinessCounts.notConnected}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x rtl:md:divide-x-reverse divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60 bg-[#F5F8FF]/60 dark:bg-[#0E203A]/60 text-[11px]">
                <div className="p-3 flex items-start gap-2">
                  <span className="shrink-0 mt-0.5">{renderStatusBadge('awaiting_owner_drive_auth')}</span>
                  <span className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {tr(
                      'المؤسسة مرتبطة بـ Google Drive، لكن تفويض الجلسة مؤقت في الذاكرة (RAM) فقط ولم يفوّضه مالك هذه المؤسسة في الجلسة الحالية. لن تُحذف أي بيانات حتى يفتح المالك التطبيق ويفوّض Drive.',
                      'Drive is linked, but the OAuth token lives strictly in RAM and is not authorized by this organization’s owner in the current session. No data is deleted until the owner authorizes Drive.',
                      'Drive منسلک ہے لیکن مالک کا عارضی سیشن مجاز نہیں۔ مالک کی اجازت تک کوئی ڈیٹا حذف نہیں ہوگا۔'
                    )}
                  </span>
                </div>
                <div className="p-3 flex items-start gap-2">
                  <span className="shrink-0 mt-0.5">{renderStatusBadge('drive_not_connected')}</span>
                  <span className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {tr(
                      'لم يربط مالك المؤسسة حساب Google Drive بعد من إعدادات المؤسسة. يجب ربطه أولاً قبل بدء أي أرشفة لهذه المؤسسة.',
                      'The organization owner has not linked Google Drive in organization settings yet. It must be linked before archiving this organization.',
                      'مالک نے ابھی سیٹنگز میں Google Drive منسلک نہیں کیا۔'
                    )}
                  </span>
                </div>
              </div>
              <div className="overflow-x-auto border-t border-[#DCE6FA]/60 dark:border-[#1F3B66]/60">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                      <th className="text-start py-2 px-3 font-bold">{tr('المؤسسة', 'Organization', 'ادارہ')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('الحالة', 'State', 'حالت')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('الإجراء المطلوب', 'Required Action', 'مطلوبہ عمل')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                    {orgReadinessList.slice(0, 25).map((item) => (
                      <tr key={item.org.id}>
                        <td className="py-2 px-3 font-bold text-[#0B1B32] dark:text-white">{item.org.name}</td>
                        <td className="py-2 px-3">{renderStatusBadge(item.readiness)}</td>
                        <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300">
                          {item.readiness === 'ready' ? (
                            <span className="text-emerald-700 dark:text-emerald-300 font-semibold">
                              {tr('جاهز للأرشفة الفورية.', 'Ready to archive now.', 'آرکائیو کے لیے تیار ہے۔')}
                            </span>
                          ) : item.readiness === 'awaiting_owner_drive_auth' && item.org.ownerId === actor.uid ? (
                            onRequestDriveAuth ? (
                              <button
                                type="button"
                                disabled={authorizingDrive || running}
                                onClick={() => void handleAuthorizeDrive(item.org)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1764FF] text-white hover:bg-[#1251D1] disabled:opacity-50"
                              >
                                <KeyRound className="w-3 h-3" />
                                <span>{tr('تفويض Google Drive الآن', 'Authorize Drive Now', 'ابھی اجازت دیں')}</span>
                              </button>
                            ) : (
                              <span className="text-amber-700 dark:text-amber-300 font-semibold">
                                {tr(
                                  'أنت مالك هذه المؤسسة — انتقل إلى «لوحة المؤسسة» لتفويض Google Drive ثم أعد التشغيل.',
                                  'You own this organization — switch to the Organization Dashboard to authorize Google Drive, then re-run.',
                                  'آپ اس ادارے کے مالک ہیں — Google Drive کی اجازت کے لیے ادارے کے ڈیش بورڈ پر جائیں۔'
                                )}
                              </span>
                            )
                          ) : (
                            item.reason
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Last Run Details */}
          {lastRun && (
            <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-hidden shadow-sm">
              <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white">
                    {tr('تفاصيل آخر عملية أرشفة', 'Latest Archive Run Details', 'آخری آرکائیو رن کی تفصیلات')} ({lastRun.id})
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {triggerLabel(lastRun.trigger)} · {formatShortIso(lastRun.startedAt)} → {formatShortIso(lastRun.finishedAt)} · {tr('السجلات المحذوفة بعد التحقق:', 'Purged after verification:', 'تصدیق کے بعد حذف:')} {lastRun.recordsPurged}
                  </p>
                </div>
                {lastRun.chunksFailed > 0 && (
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => void handleRetryFailed(lastRun)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{tr('إعادة محاولة الأجزاء الفاشلة', 'Retry Failed Chunks', 'ناکام حصے دوبارہ چلائیں')}</span>
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                      <th className="text-start py-2.5 px-3 font-bold">{tr('المؤسسة', 'Organization', 'ادارہ')}</th>
                      <th className="text-start py-2.5 px-3 font-bold">{tr('الحالة', 'Status', 'حالت')}</th>
                      <th className="text-start py-2.5 px-3 font-bold">{tr('الفروع', 'Branches', 'برانچز')}</th>
                      <th className="text-start py-2.5 px-3 font-bold">{tr('المكتمل / الفاشل', 'Done / Failed', 'مکمل / ناکام')}</th>
                      <th className="text-start py-2.5 px-3 font-bold">{tr('السجلات', 'Records', 'ریکارڈز')}</th>
                      <th className="text-start py-2.5 px-3 font-bold">{tr('رفع / تحديث / إعادة', 'New / Patch / Reuse', 'نیا / اپ ڈیٹ')}</th>
                      <th className="text-start py-2.5 px-3 font-bold">{tr('ملاحظة', 'Note', 'نوٹ')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                    {lastRun.orgResults.map((o) => (
                      <tr key={o.orgId}>
                        <td className="py-2.5 px-3 font-bold text-[#0B1B32] dark:text-white">{o.orgName}</td>
                        <td className="py-2.5 px-3">{renderStatusBadge(o.status)}</td>
                        <td className="py-2.5 px-3 font-mono">{o.branchesCount}</td>
                        <td className="py-2.5 px-3 font-mono">
                          {o.chunksCompleted} / <span className={o.chunksFailed > 0 ? 'text-rose-600 font-bold' : ''}>{o.chunksFailed}</span>
                        </td>
                        <td className="py-2.5 px-3 font-mono">{o.recordsArchived}</td>
                        <td className="py-2.5 px-3 font-mono">{o.filesUploaded} / {o.filesUpdated} / {o.filesReused}</td>
                        <td className="py-2.5 px-3 text-[11px] text-slate-500 max-w-xs">{o.pendingNote || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {lastRun.errors.length > 0 && (
                <div className="p-4 bg-rose-50/70 dark:bg-rose-950/20 border-t border-rose-200 dark:border-rose-900/40 space-y-2">
                  <div className="text-xs font-bold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    <span>{tr('الأخطاء المسجلة (لم يُحذف أي سجل متأثر)', 'Recorded Errors (zero affected data deleted)', 'ریکارڈ شدہ غلطیاں')}</span>
                  </div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {lastRun.errors.map((e, i) => (
                      <div key={`${e.chunkKey || e.orgId}-${i}`} className="text-[11px] bg-white dark:bg-[#0E203A] rounded-lg p-2 border border-rose-200/70 dark:border-rose-900/40">
                        <span className="font-bold text-rose-700 dark:text-rose-300">[{e.phase} · {e.code}]</span>{' '}
                        <span className="font-semibold">{e.orgName}</span>
                        {e.sectionId ? ` / ${sectionLabel(e.sectionId)}` : ''}
                        {e.period ? ` (${e.period})` : ''}: {e.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Read-only Registered Sections Coverage (NO per-section archive buttons!) */}
          <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-hidden shadow-sm">
            <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
              <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white">
                {tr('نطاق الأقسام المسجلة في المحرك المركزي', 'Registered Sections in Central Engine', 'مرکزی انجن میں رجسٹرڈ سیکشنز')} ({sections.length})
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {tr(
                  'تُؤرشف جميع الأقسام دفعة واحدة عبر الزر المركزي أعلاه أو عبر الأرشفة التلقائية دون أزرار منفصلة لكل قسم.',
                  'All sections are archived together via the single central button above or via auto-archive — no separate per-section archive buttons.',
                  'تمام سیکشنز اوپر موجود ایک مرکزی بٹن یا خودکار آرکائیو سے اکٹھے آرکائیو ہوتے ہیں۔'
                )}
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                    <th className="text-start py-2 px-3 font-bold">{tr('القسم', 'Section', 'سیکشن')}</th>
                    <th className="text-start py-2 px-3 font-bold">{tr('مجموعات Firestore الفعلية', 'Actual Firestore Collections', 'Firestore کلیکشنز')}</th>
                    <th className="text-start py-2 px-3 font-bold">{tr('النطاق', 'Scope', 'دائرہ کار')}</th>
                    <th className="text-start py-2 px-3 font-bold">{tr('النوع', 'Kind', 'قسم')}</th>
                    <th className="text-start py-2 px-3 font-bold">{tr('الحذف بعد التحقق', 'Purge Policy', 'حذف پالیسی')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                  {sections.map((s) => (
                    <tr key={s.id}>
                      <td className="py-2 px-3 font-bold text-[#0B1B32] dark:text-white">{pickLocalized(s.labels, lang)}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">{s.collections.join(', ')}</td>
                      <td className="py-2 px-3">{s.scope === 'branch' ? tr('فرع', 'Branch', 'برانچ') : tr('مؤسسة', 'Org', 'ادارہ')}</td>
                      <td className="py-2 px-3">
                        {s.isMasterSnapshot
                          ? tr('نسخة مرجعية', 'Master Snapshot', 'اسنیپ شاٹ')
                          : tr('سجلات تاريخية', 'Historical', 'تاریخی')}
                      </td>
                      <td className="py-2 px-3 text-[11px]">
                        {s.purgeEligible
                          ? tr('اختياري بعد التحقق + القواعد', 'Opt-in (after verify + rules)', 'اختیاری')
                          : tr('لا يُحذف أبداً', 'Never purged', 'کبھی حذف نہیں')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="p-3.5 bg-[#F5F8FF] dark:bg-[#0E203A] border-t border-[#DCE6FA] dark:border-[#1F3B66] space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
              {UNAVAILABLE_ARCHIVE_SECTIONS_NOTICE.map((n) => (
                <div key={n.key} className="flex items-start gap-1.5">
                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#1764FF]" />
                  <span>
                    <strong className="text-[#0B1B32] dark:text-white">{pickLocalized(n.labels, lang)}:</strong>{' '}
                    {pickLocalized(n.reason, lang)}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Run History */}
          {runs.length > 0 && (
            <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-hidden shadow-sm">
              <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#1764FF]" />
                  <span>{tr('سجل عمليات الأرشفة السابقة', 'Archive Run History', 'آرکائیو رنز کی تاریخ')}</span>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                      <th className="text-start py-2 px-3 font-bold">{tr('المعرف', 'Run ID', 'آئی ڈی')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('النوع', 'Trigger', 'قسم')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('التاريخ', 'Started', 'تاریخ')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('الحالة', 'Status', 'حالت')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('السجلات', 'Records', 'ریکارڈز')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('الحجم', 'Size', 'سائز')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('إجراء', 'Action', 'عمل')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                    {runs.slice(0, 20).map((r) => (
                      <tr key={r.id}>
                        <td className="py-2 px-3 font-mono text-[11px]">{r.id}</td>
                        <td className="py-2 px-3">{triggerLabel(r.trigger)}</td>
                        <td className="py-2 px-3 font-mono text-[11px]">{formatShortIso(r.startedAt)}</td>
                        <td className="py-2 px-3">{renderStatusBadge(r.status)}</td>
                        <td className="py-2 px-3 font-mono">{r.recordsArchived}</td>
                        <td className="py-2 px-3 font-mono">{formatBytes(r.bytesArchived, lang)}</td>
                        <td className="py-2 px-3">
                          {r.chunksFailed > 0 ? (
                            <button
                              type="button"
                              disabled={running}
                              onClick={() => void handleRetryFailed(r)}
                              className="text-[11px] font-bold text-[#1764FF] hover:underline disabled:opacity-50"
                            >
                              {tr('إعادة المحاولة', 'Retry', 'دوبارہ چلائیں')}
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: RETRIEVAL & HISTORICAL REPORTS */}
      {subTab === 'reports' && (
        <div className="space-y-4">
          {/* Filters */}
          <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-4 shadow-sm space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              {mode === 'platform' && (
                <select
                  value={filterOrgId}
                  onChange={(e) => {
                    setFilterOrgId(e.target.value);
                    setFilterBranchId('');
                  }}
                  className="px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
                >
                  <option value="">{tr('جميع المؤسسات', 'All Organizations', 'تمام ادارے')}</option>
                  {scopedOrgs.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>
              )}

              <select
                value={filterBranchId}
                onChange={(e) => setFilterBranchId(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
              >
                <option value="">{tr('جميع الفروع', 'All Branches', 'تمام برانچز')}</option>
                <option value="__org__">{tr('على مستوى المؤسسة فقط', 'Org-level only', 'صرف ادارے کی سطح')}</option>
                {filterBranches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>

              <select
                value={filterSectionId}
                onChange={(e) => setFilterSectionId(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
              >
                <option value="">{tr('جميع الأقسام', 'All Sections', 'تمام سیکشنز')}</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{pickLocalized(s.labels, lang)}</option>
                ))}
              </select>

              <input
                type="month"
                value={filterFromPeriod}
                onChange={(e) => setFilterFromPeriod(e.target.value)}
                aria-label={tr('من شهر', 'From month', 'مہینے سے')}
                className="px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
              />

              <input
                type="month"
                value={filterToPeriod}
                onChange={(e) => setFilterToPeriod(e.target.value)}
                aria-label={tr('إلى شهر', 'To month', 'مہینے تک')}
                className="px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
              />

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('بحث في الأرشيف...', 'Search archive...', 'تلاش کریں...')}
                  className="w-full ps-8 pe-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#DCE6FA]/60 dark:border-[#1F3B66]/60">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['overview', tr('ملخص', 'Overview', 'خلاصہ')],
                    ['organizations', tr('المؤسسات', 'Orgs', 'ادارے')],
                    ['branches', tr('الفروع', 'Branches', 'برانچز')],
                    ['monthly', tr('شهري', 'Monthly', 'ماہانہ')],
                    ['yearly', tr('سنوي', 'Yearly', 'سالانہ')],
                    ['sales_expenses', tr('المبيعات والمصروفات', 'Sales & Expenses', 'سیلز')],
                    ['purchases', tr('المشتريات', 'Purchases', 'خریداری')],
                    ['payroll', tr('الرواتب', 'Payroll', 'تنخواہیں')],
                    ['closings', tr('الإقفالات', 'Closings', 'کلوزنگز')],
                    ['workers_employees', tr('العمال والموظفون', 'Workers & Staff', 'ملازمین')],
                  ] as const
                ).map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setReportMode(id)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${
                      reportMode === id
                        ? 'bg-[#1764FF] text-white'
                        : 'bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-700 dark:text-slate-300 border border-[#DCE6FA] dark:border-[#1F3B66]'
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const modeTitles: Record<ArchiveReportMode, string> = {
                      overview: tr('تقرير الأرشيف التاريخي — الملخص الشامل', 'Historical Archive — Overview', 'تاریخی آرکائیو — خلاصہ'),
                      organizations: tr('تقرير الأرشيف التاريخي — حسب المؤسسة', 'Historical Archive — By Organization', 'ادارے کے مطابق'),
                      branches: tr('تقرير الأرشيف التاريخي — حسب الفرع', 'Historical Archive — By Branch', 'برانچ کے مطابق'),
                      monthly: tr('تقرير الأرشيف التاريخي — التقرير الشهري', 'Historical Archive — Monthly', 'ماہانہ رپورٹ'),
                      yearly: tr('تقرير الأرشيف التاريخي — التقرير السنوي', 'Historical Archive — Yearly', 'سالانہ رپورٹ'),
                      sales_expenses: tr('تقرير الأرشيف التاريخي — المبيعات والمصروفات', 'Historical Archive — Sales & Expenses', 'سیلز اور اخراجات'),
                      purchases: tr('تقرير الأرشيف التاريخي — المشتريات', 'Historical Archive — Purchases', 'خریداری'),
                      payroll: tr('تقرير الأرشيف التاريخي — الرواتب', 'Historical Archive — Payroll', 'تنخواہیں'),
                      closings: tr('تقرير الأرشيف التاريخي — الإقفالات', 'Historical Archive — Closings', 'کلوزنگز'),
                      workers_employees: tr('تقرير الأرشيف التاريخي — العمال والموظفون', 'Historical Archive — Workers & Staff', 'ملازمین'),
                    };
                    printArchiveReport(report, lang, modeTitles[reportMode]);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] hover:border-[#1764FF]"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{tr('طباعة / PDF', 'Print / PDF', 'پرنٹ / PDF')}</span>
                </button>
                <button
                  type="button"
                  disabled={exportingExcel}
                  onClick={() => void handleExportExcel()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>{tr('تصدير Excel', 'Export Excel', 'ایکسل ایکسپورٹ')}</span>
                </button>
              </div>
            </div>
          </section>

          {/* Report Content */}
          <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-4 shadow-sm space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] p-3 border border-[#DCE6FA] dark:border-[#1F3B66]">
                <div className="text-[11px] text-slate-500">{tr('إجمالي المبيعات (من الإقفالات)', 'Total Sales', 'کل سیلز')}</div>
                <div className="text-base font-extrabold font-mono mt-1">{formatAmount(report.salesAndExpenses.totalSales, lang)}</div>
              </div>
              <div className="rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] p-3 border border-[#DCE6FA] dark:border-[#1F3B66]">
                <div className="text-[11px] text-slate-500">{tr('إجمالي المصروفات', 'Expenses', 'اخراجات')}</div>
                <div className="text-base font-extrabold font-mono mt-1">{formatAmount(report.salesAndExpenses.expenses, lang)}</div>
              </div>
              <div className="rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] p-3 border border-[#DCE6FA] dark:border-[#1F3B66]">
                <div className="text-[11px] text-slate-500">{tr('إجمالي المشتريات', 'Purchases Total', 'کل خریداری')}</div>
                <div className="text-base font-extrabold font-mono mt-1">{formatAmount(report.purchases.total, lang)}</div>
              </div>
              <div className="rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] p-3 border border-[#DCE6FA] dark:border-[#1F3B66]">
                <div className="text-[11px] text-slate-500">{tr('صافي الرواتب / المدفوع', 'Payroll Net / Paid', 'تنخواہیں')}</div>
                <div className="text-base font-extrabold font-mono mt-1">
                  {formatAmount(report.payroll.totalNet, lang)} / {formatAmount(report.payroll.totalPaid, lang)}
                </div>
              </div>
            </div>

            {reportMode === 'overview' && renderBucketTable(report.byMonth, tr('الشهر', 'Month', 'مہینہ'))}
            {reportMode === 'organizations' && renderBucketTable(report.byOrganization, tr('المؤسسة', 'Organization', 'ادارہ'))}
            {reportMode === 'branches' && renderBucketTable(report.byBranch, tr('الفرع', 'Branch', 'برانچ'))}
            {reportMode === 'monthly' && renderBucketTable(report.byMonth, tr('الشهر', 'Month', 'مہینہ'))}
            {reportMode === 'yearly' && renderBucketTable(report.byYear, tr('السنة', 'Year', 'سال'))}

            {(reportMode === 'sales_expenses' || reportMode === 'closings') && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('عدد الإقفالات', 'Closings', 'کلوزنگز')}</span><strong className="font-mono text-sm">{report.salesAndExpenses.closingsCount}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('صباحي / مسائي', 'Morning / Evening', 'صبح / شام')}</span><strong className="font-mono text-sm">{report.salesAndExpenses.morningCount} / {report.salesAndExpenses.eveningCount}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('مبيعات النقد', 'Cash Sales', 'نقد')}</span><strong className="font-mono text-sm">{formatAmount(report.salesAndExpenses.cashSales, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('مبيعات الشبكة', 'Card Sales', 'کارڈ')}</span><strong className="font-mono text-sm">{formatAmount(report.salesAndExpenses.cardSales, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('المتبقي بالصندوق', 'Remaining in Box', 'باقی نقد')}</span><strong className="font-mono text-sm">{formatAmount(report.salesAndExpenses.remainingInBox, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('صافي الفترة', 'Net Period', 'خالص')}</span><strong className="font-mono text-sm">{formatAmount(report.salesAndExpenses.netPeriod, lang)}</strong></div>
              </div>
            )}

            {reportMode === 'purchases' && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('عدد الفواتير', 'Invoices', 'رسیدیں')}</span><strong className="font-mono text-sm">{report.purchases.count}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('عدد البنود الفرعية', 'Line Items', 'آئٹمز')}</span><strong className="font-mono text-sm">{report.purchases.itemsCount}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('قبل الضريبة', 'Subtotal', 'ذیلی کل')}</span><strong className="font-mono text-sm">{formatAmount(report.purchases.subtotal, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('الضريبة', 'VAT', 'ویٹ')}</span><strong className="font-mono text-sm">{formatAmount(report.purchases.vat, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('نقداً', 'Cash', 'نقد')}</span><strong className="font-mono text-sm">{formatAmount(report.purchases.cashTotal, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('شبكة / مدى', 'Card', 'کارڈ')}</span><strong className="font-mono text-sm">{formatAmount(report.purchases.cardTotal, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('تحويل بنكي', 'Bank Transfer', 'بینک ٹرانسفر')}</span><strong className="font-mono text-sm">{formatAmount(report.purchases.bankTransferTotal, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('آجل', 'Credit', 'ادھار')}</span><strong className="font-mono text-sm">{formatAmount(report.purchases.creditTotal, lang)}</strong></div>
              </div>
            )}

            {reportMode === 'payroll' && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('مسيرات الرواتب', 'Payroll Runs', 'رنز')}</span><strong className="font-mono text-sm">{report.payroll.runsCount}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('بنود / دفعات', 'Items / Payments', 'آئٹمز')}</span><strong className="font-mono text-sm">{report.payroll.itemsCount} / {report.payroll.paymentsCount}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('الرواتب الأساسية', 'Base Salaries', 'بنیادی')}</span><strong className="font-mono text-sm">{formatAmount(report.payroll.totalBaseSalary, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('الإضافات', 'Additions', 'اضافے')}</span><strong className="font-mono text-sm">{formatAmount(report.payroll.totalAdditions, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('السلف المستقطعة', 'Advances', 'پیشگی')}</span><strong className="font-mono text-sm">{formatAmount(report.payroll.totalAdvances, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('الصافي', 'Net', 'خالص')}</span><strong className="font-mono text-sm">{formatAmount(report.payroll.totalNet, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('المدفوع', 'Paid', 'ادا شدہ')}</span><strong className="font-mono text-sm">{formatAmount(report.payroll.totalPaid, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('المتبقي', 'Remaining', 'باقی')}</span><strong className="font-mono text-sm">{formatAmount(report.payroll.totalRemaining, lang)}</strong></div>
              </div>
            )}

            {reportMode === 'workers_employees' && (
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('سجلات العمال (نسخ)', 'Workers Snapshots', 'مزدور')}</span><strong className="font-mono text-sm">{report.workersAndEmployees.workersSnapshotsRecords}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('سجلات الموظفين (نسخ)', 'Employees Snapshots', 'ملازمین')}</span><strong className="font-mono text-sm">{report.workersAndEmployees.employeesSnapshotsRecords}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('سجلات الموردين (نسخ)', 'Suppliers Snapshots', 'سپلائرز')}</span><strong className="font-mono text-sm">{report.workersAndEmployees.suppliersSnapshotsRecords}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('عدد السلف المؤرشفة', 'Archived Advances', 'پیشگیاں')}</span><strong className="font-mono text-sm">{report.workersAndEmployees.advancesCount}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('إجمالي السلف', 'Advances Total', 'کل پیشگی')}</span><strong className="font-mono text-sm">{formatAmount(report.workersAndEmployees.advancesAmount, lang)}</strong></div>
                <div className="p-3 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66]"><span className="text-slate-500 block">{tr('الإضافات المؤرشفة', 'Archived Additions', 'اضافے')}</span><strong className="font-mono text-sm">{report.workersAndEmployees.additionsCount}</strong></div>
              </div>
            )}
            {(reportMode === 'sales_expenses' ||
              reportMode === 'closings' ||
              reportMode === 'purchases' ||
              reportMode === 'payroll') &&
              report.byMonth.length > 0 && (
                <div className="pt-2 border-t border-[#DCE6FA]/60 dark:border-[#1F3B66]/60">
                  {renderBucketTable(report.byMonth, tr('التفصيل الشهري', 'Monthly Breakdown', 'ماہانہ تفصیل'))}
                </div>
              )}
          </section>

          {/* Deep Search Results Inside Retrieved Drive Bundles */}
          {searchQuery.trim() && (
            <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-hidden shadow-sm">
              <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66] flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-[#1764FF]" />
                  <span>
                    {tr('نتائج البحث داخل السجلات المسترجعة من Drive', 'Matches Inside Retrieved Drive Records', 'Drive ریکارڈز میں تلاش کے نتائج')} ({report.matchedRecords.length})
                  </span>
                </h3>
                <span className="text-[11px] text-slate-500">
                  {tr(`ملفات محمّلة في الذاكرة: ${loadedBundles.size}`, `Bundles loaded in RAM: ${loadedBundles.size}`, `لوڈ شدہ فائلیں: ${loadedBundles.size}`)}
                </span>
              </div>
              {report.matchedRecords.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
                  {loadedBundles.size === 0
                    ? tr(
                        'البحث يشمل حالياً بيانات الفهارس (المؤسسة، الفرع، القسم، الفترة، اسم الملف). للبحث داخل تفاصيل السجلات الفردية اضغط «عرض من Drive» على أي ملف أرشيف أدناه أولاً.',
                        'Search currently covers index metadata (org, branch, section, period, filename). To search inside individual record details, click “View” on an archive file below first.',
                        'انفرادی ریکارڈز کے اندر تلاش کرنے کے لیے پہلے نیچے کسی فائل پر «دیکھیں» کلک کریں۔'
                      )
                    : tr(
                        'لا توجد سجلات مطابقة داخل الملفات المسترجعة حالياً.',
                        'No matching records inside the currently loaded bundles.',
                        'موجودہ لوڈ شدہ فائلوں میں کوئی مماثل ریکارڈ نہیں ملا۔'
                      )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                        <th className="text-start py-2 px-3 font-bold">{tr('المؤسسة / الفرع', 'Org / Branch', 'ادارہ')}</th>
                        <th className="text-start py-2 px-3 font-bold">{tr('القسم / الفترة', 'Section / Period', 'سیکشن')}</th>
                        <th className="text-start py-2 px-3 font-bold">{tr('معرّف السجل', 'Record ID', 'آئی ڈی')}</th>
                        <th className="text-start py-2 px-3 font-bold">{tr('معاينة', 'Preview', 'جھلک')}</th>
                        <th className="text-start py-2 px-3 font-bold">{tr('فتح', 'Open', 'کھولیں')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                      {report.matchedRecords.slice(0, 100).map((m, i) => {
                        const r = m.record;
                        const summaryBits = [
                          r.date,
                          r.name || r.displayName || r.supplierName || r.workerName || r.employeeName || r.title,
                          r.invoiceNumber,
                          r.status,
                          r.totalSales ?? r.total ?? r.totalNet ?? r.amount,
                        ]
                          .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
                          .slice(0, 4)
                          .map((v) => String(v))
                          .join(' · ');
                        const parentIdx = indexes.find((x) => x.id === m.indexId);
                        const parentBundle = loadedBundles.get(m.indexId);
                        return (
                          <tr key={`${m.indexId}-${m.recordId}-${i}`}>
                            <td className="py-2 px-3">
                              <div className="font-bold text-[#0B1B32] dark:text-white">{m.orgName}</div>
                              <div className="text-[10px] text-slate-500">{m.branchName || tr('على مستوى المؤسسة', 'Org-level', 'ادارے کی سطح')}</div>
                            </td>
                            <td className="py-2 px-3">
                              <div>{sectionLabel(m.sectionId)}</div>
                              <div className="text-[10px] font-mono text-slate-500">{m.period}</div>
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px]">{m.recordId || '—'}</td>
                            <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300 max-w-md truncate">
                              {summaryBits || JSON.stringify(r).slice(0, 100)}
                            </td>
                            <td className="py-2 px-3">
                              {parentIdx && parentBundle && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setViewedBundle({
                                      index: parentIdx,
                                      bundle: parentBundle,
                                      verifiedAt: parentIdx.verifiedAt,
                                      fromRamCache: true,
                                    })
                                  }
                                  className="text-[11px] font-bold text-[#1764FF] hover:underline"
                                >
                                  {tr('عرض الحزمة', 'Inspect', 'دیکھیں')}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* Archive Indexes Table (Retrieve from Drive) */}
          <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-hidden shadow-sm">
            <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
              <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white">
                {tr('فهارس ملفات الأرشيف الموثقة', 'Verified Archive Index Files', 'تصدیق شدہ آرکائیو فائلیں')} ({filteredIndexes.length})
              </h3>
            </div>
            {filteredIndexes.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                {tr('لا توجد ملفات أرشيف مطابقة حالياً.', 'No matching archive files yet.', 'کوئی آرکائیو فائل نہیں ملی۔')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                      <th className="text-start py-2 px-3 font-bold">{tr('المؤسسة / الفرع', 'Org / Branch', 'ادارہ / برانچ')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('القسم', 'Section', 'سیکشن')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('الفترة', 'Period', 'مدت')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('السجلات', 'Records', 'ریکارڈز')}</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('الحجم', 'Size', 'سائز')}</th>
                      <th className="text-start py-2 px-3 font-bold">SHA-256</th>
                      <th className="text-start py-2 px-3 font-bold">{tr('استرجاع', 'Retrieve', 'بازیافت')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                    {filteredIndexes.slice(0, 100).map((idx) => (
                      <tr key={idx.id}>
                        <td className="py-2 px-3">
                          <div className="font-bold text-[#0B1B32] dark:text-white">{idx.orgName}</div>
                          <div className="text-[10px] text-slate-500">{idx.branchName || tr('على مستوى المؤسسة', 'Org-level', 'ادارے کی سطح')}</div>
                        </td>
                        <td className="py-2 px-3">{sectionLabel(idx.sectionId)}</td>
                        <td className="py-2 px-3 font-mono">{idx.period}</td>
                        <td className="py-2 px-3 font-mono">{idx.recordCount}</td>
                        <td className="py-2 px-3 font-mono">{formatBytes(idx.fileSizeBytes, lang)}</td>
                        <td className="py-2 px-3 font-mono text-[10px] text-slate-500" title={idx.checksumSha256}>
                          {idx.checksumSha256.slice(0, 12)}…
                        </td>
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={retrievingIndexId === idx.id}
                              onClick={() => void handleRetrieveIndex(idx)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1764FF]/10 text-[#1764FF] dark:text-[#6CA2FF] hover:bg-[#1764FF]/20 disabled:opacity-50"
                            >
                              {retrievingIndexId === idx.id ? (
                                <RefreshCw className="w-3 h-3 animate-spin" />
                              ) : (
                                <Eye className="w-3 h-3" />
                              )}
                              <span>{tr('عرض من Drive', 'View', 'دیکھیں')}</span>
                            </button>
                            {isSafeDriveWebViewLink(idx.driveWebViewLink) && (
                              <a
                                href={idx.driveWebViewLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-slate-500 hover:text-[#1764FF]"
                                title={tr('فتح في Google Drive', 'Open in Google Drive', 'Google Drive میں کھولیں')}
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: AUTO-ARCHIVE & SPARK TRANSPARENCY */}
      {subTab === 'settings' && (
        <div className="space-y-4">
          {/* Honest Spark Capability Card */}
          <section className="bg-white dark:bg-[#122543] rounded-2xl border border-amber-300/80 dark:border-amber-700/50 p-5 shadow-sm space-y-3">
            <div className="flex items-start gap-2.5">
              <Lock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-2 text-xs leading-relaxed">
                <h3 className="font-extrabold text-[#0B1B32] dark:text-white text-sm">
                  {tr(
                    'شفافية التشغيل التلقائي وحدود باقة Firebase Spark المجانية',
                    'Auto-Archive Transparency & Firebase Spark Limitations',
                    'خودکار آرکائیو کی شفافیت اور Firebase Spark کی حدود'
                  )}
                </h3>
                <p className="text-slate-700 dark:text-slate-200">{pickLocalized(capability.summary, lang)}</p>
                <ul className="list-disc ps-5 space-y-1 text-slate-600 dark:text-slate-300">
                  {capability.limitations.map((lim, i) => (
                    <li key={i}>{pickLocalized(lim, lang)}</li>
                  ))}
                </ul>
                <div className="rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] border border-[#DCE6FA] dark:border-[#1F3B66] p-3 text-slate-700 dark:text-slate-200">
                  <strong className="text-[#1764FF] dark:text-[#6CA2FF]">
                    {tr('الحل الآمن الأقل تكلفة مستقبلاً:', 'Recommended lowest-cost future option:', 'کم خرچ محفوظ مستقبل حل:')}
                  </strong>{' '}
                  {pickLocalized(capability.recommendedLowCostSolution, lang)}
                </div>
              </div>
            </div>
          </section>

          {/* Policy Form */}
          <section className="bg-white dark:bg-[#122543] rounded-2xl border border-[#DCE6FA] dark:border-[#1F3B66] p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-xs font-extrabold text-[#0B1B32] dark:text-white">
                {tr('سياسة الأرشفة التلقائية للمؤسسة', 'Organization Auto-Archive Policy', 'ادارے کی خودکار آرکائیو پالیسی')}
              </h3>
              {mode === 'platform' && scopedOrgs.length > 0 && (
                <select
                  value={policyOrgId}
                  onChange={(e) => setPolicyOrgId(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] text-xs"
                >
                  {scopedOrgs.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>
              )}
            </div>

            {policyLoading || !policy ? (
              <div className="py-6 text-xs text-slate-500">{tr('جاري تحميل السياسة...', 'Loading policy...', 'پالیسی لوڈ ہو رہی ہے...')}</div>
            ) : (
              <form onSubmit={(e) => void handleSavePolicy(e)} className="space-y-4 text-xs">
                {!canEditPolicy && (
                  <div className="rounded-xl border border-slate-200 dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] p-3 text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>
                      {tr(
                        'وضع القراءة فقط — تعديل سياسة الأرشفة التلقائية وحفظها محصور بمالك المؤسسة المعتمد.',
                        'Read-only mode — editing and saving the auto-archive policy is restricted to the organization owner.',
                        'صرف پڑھنے کے لیے — پالیسی میں تبدیلی صرف ادارے کے مالک کے لیے محدود ہے۔'
                      )}
                    </span>
                  </div>
                )}

                <label className={`flex items-start gap-2.5 ${canEditPolicy ? 'cursor-pointer' : 'opacity-70 cursor-not-allowed'}`}>
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy}
                    checked={policy.autoArchiveOnPeriodClose}
                    onChange={(e) => setPolicy({ ...policy, autoArchiveOnPeriodClose: e.target.checked })}
                    className="mt-0.5 accent-[#1764FF]"
                  />
                  <span>
                    <strong className="block text-[#0B1B32] dark:text-white">
                      {tr('أرشفة تلقائية بعد اعتماد الإقفالات/الفترات', 'Auto-archive on period/closing approval', 'منظوری پر خودکار آرکائیو')}
                    </strong>
                    <span className="text-slate-500">
                      {tr(
                        'يعمل باستخدام نفس المحرك المركزي فور اعتماد مالك المؤسسة لإقفال وردية مع وجود تفويض Google Drive نشط (لا يحذف أي سجل للشهر الحالي).',
                        'Runs through the exact same Central Archive Engine when the owner approves a closing with an active Drive session (never deletes current-month records).',
                        'اسی مرکزی انجن سے چلتا ہے جب مالک فعال Drive سیشن کے ساتھ کلوزنگ منظور کرے۔'
                      )}
                    </span>
                  </span>
                </label>

                <label className={`flex items-start gap-2.5 ${canEditPolicy ? 'cursor-pointer' : 'opacity-70 cursor-not-allowed'}`}>
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy}
                    checked={policy.autoPeriodicEnabled}
                    onChange={(e) => setPolicy({ ...policy, autoPeriodicEnabled: e.target.checked })}
                    className="mt-0.5 accent-[#1764FF]"
                  />
                  <span>
                    <strong className="block text-[#0B1B32] dark:text-white">
                      {tr('فحص دوري تلقائي أثناء جلسة المالك', 'In-session periodic auto-archive check', 'سیشن کے دوران دوری جانچ')}
                    </strong>
                    <span className="text-slate-500">
                      {tr(
                        'يتحقق من البيانات المستحقة عند فتح التطبيق من قِبل مالك المؤسسة بعد مضي الفاصل الزمني المحدد (لا يعمل والتطبيق مغلق على Spark).',
                        'Checks for due data when the owner opens the app after the configured interval (does not run while closed on Spark).',
                        'مقررہ وقفے کے بعد مالک کے ایپ کھولنے پر واجب الادا ڈیٹا چیک کرتا ہے۔'
                      )}
                    </span>
                  </span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-bold text-[#0B1B32] dark:text-white mb-1">
                      {tr('فترة الاحتفاظ قبل السماح بالتنظيف (أيام)', 'Retention before eligible purge (days)', 'محفوظ رکھنے کے دن')}
                    </label>
                    <input
                      type="number"
                      disabled={!canEditPolicy}
                      min={0}
                      max={3650}
                      value={policy.retentionDays}
                      onChange={(e) => setPolicy({ ...policy, retentionDays: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] font-mono disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-[#0B1B32] dark:text-white mb-1">
                      {tr('الفاصل الزمني للفحص الدوري (ساعات)', 'Periodic check interval (hours)', 'دوری وقفہ (گھنٹے)')}
                    </label>
                    <input
                      type="number"
                      disabled={!canEditPolicy}
                      min={1}
                      max={720}
                      value={policy.periodicIntervalHours}
                      onChange={(e) => setPolicy({ ...policy, periodicIntervalHours: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] font-mono disabled:opacity-60"
                    />
                  </div>
                </div>

                <label className={`flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/50 dark:bg-amber-950/20 ${canEditPolicy ? 'cursor-pointer' : 'opacity-70 cursor-not-allowed'}`}>
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy}
                    checked={policy.purgeVerifiedDetails}
                    onChange={(e) => setPolicy({ ...policy, purgeVerifiedDetails: e.target.checked })}
                    className="mt-0.5 accent-amber-600"
                  />
                  <span>
                    <strong className="block text-amber-900 dark:text-amber-200">
                      {tr('السماح بحذف التفاصيل التاريخية من Firestore بعد التحقق الكامل (اختياري)', 'Allow purging verified historical details from Firestore (opt-in)', 'تصدیق کے بعد پرانی تفصیلات حذف کرنے کی اجازت')}
                    </strong>
                    <span className="text-amber-800/80 dark:text-amber-300/80">
                      {tr(
                        'لا يُحذف أي سجل إلا بعد الرفع + إعادة القراءة + مطابقة SHA-256 + حفظ الفهرس الدائم + سماح قواعد Firestore. البيانات الأساسية والفترات النشطة لا تُحذف أبداً.',
                        'Records are deleted ONLY after upload + re-read + SHA-256 match + persisted index + Firestore rules approval. Master data and active periods are never deleted.',
                        'ریکارڈز صرف مکمل تصدیق اور Firestore رولز کی اجازت کے بعد ہی حذف ہوں گے۔'
                      )}
                    </span>
                  </span>
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div className="text-[11px] text-slate-500">
                    {tr('آخر تشغيل دوري:', 'Last periodic auto run:', 'آخری خودکار رن:')}{' '}
                    <span className="font-mono">{formatShortIso(policy.lastAutoRunAt)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!canEditPolicy || runningAutoCheck || running}
                      onClick={() => void handleRunAutoCheckNow()}
                      className="px-3.5 py-2 rounded-xl font-bold border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A] hover:border-[#1764FF] disabled:opacity-50"
                    >
                      {runningAutoCheck
                        ? tr('جاري الفحص...', 'Checking...', 'جانچ جاری...')
                        : tr('تشغيل الفحص التلقائي الآن', 'Run Auto-Check Now', 'ابھی جانچیں')}
                    </button>
                    <button
                      type="submit"
                      disabled={!canEditPolicy || policySaving}
                      className="px-4 py-2 rounded-xl font-bold bg-[#1764FF] hover:bg-[#1251D1] text-white disabled:opacity-50"
                    >
                      {policySaving
                        ? tr('جاري الحفظ...', 'Saving...', 'محفوظ ہو رہا ہے...')
                        : tr('حفظ السياسة', 'Save Policy', 'پالیسی محفوظ کریں')}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </section>
        </div>
      )}

      {/* PRE-RUN SUMMARY MODAL */}
      {showPlanModal && (
        <div className="fixed inset-0 z-50 bg-[#0B1B32]/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#122543] border border-[#DCE6FA] dark:border-[#1F3B66] rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden my-8">
            <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Archive className="w-5 h-5 text-[#1764FF]" />
                <h3 className="text-sm font-extrabold text-[#0B1B32] dark:text-white">
                  {tr('ملخص ما قبل تشغيل الأرشفة', 'Pre-Run Archive Summary', 'آرکائیو سے پہلے کا خلاصہ')}
                </h3>
              </div>
              <button type="button" onClick={() => setShowPlanModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
              {scanningPlan ? (
                <div className="py-12 flex flex-col items-center gap-3 text-slate-600 dark:text-slate-300">
                  <RefreshCw className="w-6 h-6 text-[#1764FF] animate-spin" />
                  <p className="font-semibold">{scanMessage}</p>
                </div>
              ) : plan ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-3 rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] border border-[#DCE6FA] dark:border-[#1F3B66]">
                      <span className="text-slate-500 block">{tr('المؤسسات الجاهزة', 'Ready Orgs', 'تیار ادارے')}</span>
                      <strong className="font-mono text-base text-emerald-600">{plan.orgsReady} / {plan.orgsTotal}</strong>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] border border-[#DCE6FA] dark:border-[#1F3B66]">
                      <span className="text-slate-500 block">{tr('بانتظار تفويض / غير مرتبط', 'Pending / Unlinked', 'باقی / غیر منسلک')}</span>
                      <strong className="font-mono text-base">
                        <span className="text-amber-600">{plan.orgsAwaitingOwnerAuth}</span>
                        {' / '}
                        <span className="text-slate-500">{plan.orgsDriveNotConnected}</span>
                      </strong>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] border border-[#DCE6FA] dark:border-[#1F3B66]">
                      <span className="text-slate-500 block">{tr('حزم جديدة / محدّثة', 'New / Changed', 'نئے پیکجز')}</span>
                      <strong className="font-mono text-base text-[#1764FF]">{plan.newOrChangedChunks} / {plan.totalChunks}</strong>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F5F8FF] dark:bg-[#0E203A] border border-[#DCE6FA] dark:border-[#1F3B66]">
                      <span className="text-slate-500 block">{tr('السجلات / الحجم التقديري', 'Records / Est. Size', 'ریکارڈز')}</span>
                      <strong className="font-mono text-sm">{plan.totalRecords} · {formatBytes(plan.estimatedBytes, lang)}</strong>
                    </div>
                  </div>

                  {/* Per-org table */}
                  <div className="overflow-x-auto border border-[#DCE6FA] dark:border-[#1F3B66] rounded-xl">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="bg-[#F5F8FF] dark:bg-[#0E203A] text-slate-600 dark:text-slate-300 border-b border-[#DCE6FA] dark:border-[#1F3B66]">
                          <th className="text-start py-2 px-3 font-bold">{tr('المؤسسة', 'Org', 'ادارہ')}</th>
                          <th className="text-start py-2 px-3 font-bold">{tr('جاهزية Drive', 'Drive Readiness', 'حالت')}</th>
                          <th className="text-start py-2 px-3 font-bold">{tr('الحزم الجديدة', 'New Chunks', 'نئے')}</th>
                          <th className="text-start py-2 px-3 font-bold">{tr('السجلات', 'Records', 'ریکارڈز')}</th>
                          <th className="text-start py-2 px-3 font-bold">{tr('ملاحظة', 'Note', 'نوٹ')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#DCE6FA]/60 dark:divide-[#1F3B66]/60">
                        {plan.orgPlans.map((op) => {
                          const deferredForeign =
                            mode === 'platform' &&
                            op.driveReadiness !== 'ready' &&
                            op.org.ownerId !== actor.uid;
                          return (
                            <tr key={op.org.id}>
                              <td className="py-2 px-3 font-bold">{op.org.name}</td>
                              <td className="py-2 px-3">{renderStatusBadge(op.driveReadiness)}</td>
                              <td className="py-2 px-3 font-mono">
                                {deferredForeign ? '—' : `${op.newOrChangedChunks} / ${op.totalChunks}`}
                              </td>
                              <td className="py-2 px-3 font-mono">
                                {deferredForeign ? '—' : op.totalRecords}
                              </td>
                              <td className="py-2 px-3 text-[11px] text-slate-500">
                                {op.driveReason}
                                {op.driveReadiness === 'awaiting_owner_drive_auth' &&
                                  op.org.ownerId === actor.uid &&
                                  (onRequestDriveAuth ? (
                                    <button
                                      type="button"
                                      disabled={authorizingDrive}
                                      onClick={() => void handleAuthorizeDrive(op.org)}
                                      className="ms-2 text-[#1764FF] font-bold hover:underline"
                                    >
                                      {tr('تفويض الآن', 'Authorize now', 'ابھی اجازت دیں')}
                                    </button>
                                  ) : (
                                    <span className="block text-amber-700 dark:text-amber-300 font-semibold mt-0.5">
                                      {tr(
                                        'لتفويض Drive لمؤسستك، افتح «لوحة المؤسسة» ثم أعد التشغيل.',
                                        'Open the Organization Dashboard to authorize Drive for your org, then re-run.',
                                        'اپنے ادارے کے لیے Drive مجاز کرنے کے لیے ادارے کا ڈیش بورڈ کھولیں۔'
                                      )}
                                    </span>
                                  ))}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Run options */}
                  <div className="space-y-2.5 pt-2 border-t border-[#DCE6FA] dark:border-[#1F3B66]">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeCurrentPeriod}
                        onChange={(e) => handleToggleIncludeCurrent(e.target.checked)}
                        className="mt-0.5 accent-[#1764FF]"
                      />
                      <span>
                        <strong className="text-[#0B1B32] dark:text-white">
                          {tr('تضمين الشهر الحالي (نسخ احتياطي فقط — بدون حذف)', 'Include current month (backup only — never deleted)', 'موجودہ مہینہ شامل کریں')}
                        </strong>
                      </span>
                    </label>

                    <label className="flex items-start gap-2 cursor-pointer p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50">
                      <input
                        type="checkbox"
                        checked={purgeVerifiedDetails}
                        onChange={(e) => setPurgeVerifiedDetails(e.target.checked)}
                        className="mt-0.5 accent-amber-600"
                      />
                      <span className="text-amber-900 dark:text-amber-200">
                        <strong>
                          {tr('حذف التفاصيل التاريخية المنتهية من Firestore بعد التحقق الكامل (اختياري)', 'Delete verified closed historical details from Firestore after verification (opt-in)', 'تصدیق کے بعد پرانی تفصیلات حذف کریں')}
                        </strong>{' '}
                        — {tr('لا تُمس البيانات الأساسية أو الشهر الحالي أو أي سجل لم يتحقق SHA-256 له.', 'Master data, current month, and unverified records are never deleted.', 'بنیادی ڈیٹا کبھی حذف نہیں ہوتا۔')}
                      </span>
                    </label>
                  </div>
                </>
              ) : null}
            </div>

            <div className="p-4 border-t border-[#DCE6FA] dark:border-[#1F3B66] flex items-center justify-end gap-2 bg-[#F5F8FF]/60 dark:bg-[#0E203A]">
              <button
                type="button"
                onClick={() => setShowPlanModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold border border-[#DCE6FA] dark:border-[#1F3B66] bg-white dark:bg-[#122543]"
              >
                {tr('إلغاء', 'Cancel', 'منسوخ')}
              </button>
              <button
                type="button"
                disabled={scanningPlan || !plan}
                onClick={() => void handleConfirmExecute()}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-extrabold bg-[#1764FF] hover:bg-[#1251D1] text-white disabled:opacity-50"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>{tr('تأكيد وبدء الأرشفة', 'Confirm & Start Archiving', 'تصدیق کریں اور شروع کریں')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RETRIEVED BUNDLE VIEWER MODAL */}
      {viewedBundle && (
        <div className="fixed inset-0 z-50 bg-[#0B1B32]/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#122543] border border-[#DCE6FA] dark:border-[#1F3B66] rounded-2xl w-full max-w-4xl shadow-2xl overflow-hidden my-8">
            <div className="p-4 border-b border-[#DCE6FA] dark:border-[#1F3B66] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-[#0B1B32] dark:text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>
                    {viewedBundle.index.orgName} — {sectionLabel(viewedBundle.index.sectionId)} ({viewedBundle.index.period})
                  </span>
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">
                  SHA-256: {viewedBundle.index.checksumSha256} · {viewedBundle.bundle.recordCount} {tr('سجل', 'records', 'ریکارڈز')}
                  {viewedBundle.fromRamCache ? ` · ${tr('من الذاكرة', 'RAM cache', 'کیش')}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([JSON.stringify(viewedBundle.bundle, null, 2)], {
                      type: 'application/json',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = viewedBundle.index.driveFileName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold border border-[#DCE6FA] dark:border-[#1F3B66] bg-[#F5F8FF] dark:bg-[#0E203A]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>JSON</span>
                </button>
                <button type="button" onClick={() => setViewedBundle(null)} className="text-slate-400 hover:text-slate-700">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-4 max-h-[70vh] overflow-auto">
              <pre className="text-[11px] font-mono bg-[#F5F8FF] dark:bg-[#0E203A] p-4 rounded-xl border border-[#DCE6FA] dark:border-[#1F3B66] overflow-x-auto whitespace-pre-wrap break-all" dir="ltr">
                {JSON.stringify(viewedBundle.bundle.records, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
