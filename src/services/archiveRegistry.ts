/**
 * Extensible Central Archive Section Registry — الإقفال | AL EQFAL
 * -------------------------------------------------------------------
 * Maps ALL 20 real Firestore top-level collections + 1 subcollection (`purchases/{id}/items`)
 * into 13 clearly defined archive sections.
 *
 * Future sections can be registered at runtime via `registry.register(def)`
 * without modifying or rebuilding the Central Archive Engine.
 *
 * Honest schema notes:
 *   - There is NO separate `inventory` / `stock` collection in AL EQFAL yet.
 *   - There are NO separate `sales` or `expenses` collections; both live inside `closings`.
 */

import type { Branch } from '../types';
import {
  ArchiveCollectedChunk,
  ArchiveNumericTotals,
  ArchiveRecordRef,
  ArchiveSectionCollectContext,
  ArchiveSectionDefinition,
  ArchiveSectionId,
  ArchiveUnavailableSectionNotice,
} from '../types/archive';
import {
  extractYearMonthFromValue,
  isPeriodEligibleForArchive,
  isRecordPastPurgeCutoff,
  normalizeTimestampToIso,
  round2,
  safeNum,
  toYearMonth,
} from '../utils/archiveIntegrity';

export const UNAVAILABLE_ARCHIVE_SECTIONS_NOTICE: readonly ArchiveUnavailableSectionNotice[] = [
  {
    key: 'sales_and_expenses',
    labels: {
      ar: 'المبيعات والمصروفات',
      en: 'Sales & Expenses',
      ur: 'سیلز اور اخراجات',
    },
    reason: {
      ar: 'لا توجد مجموعتان منفصلتان باسم sales أو expenses؛ كلاهما محفوظ فعلياً داخل مجموعة الإقفالات (closings) ويُؤرشف ويُستخرج في التقارير ضمن قسم «الإقفالات والمبيعات والمصروفات».',
      en: 'There are no separate `sales` or `expenses` collections; both live directly inside `closings` and are fully archived and reported under the Closings section.',
      ur: 'الگ `sales` یا `expenses` کلیکشنز موجود نہیں ہیں؛ دونوں `closings` کے اندر محفوظ ہیں اور کلوزنگ سیکشن کے تحت مکمل آرکائیو اور رپورٹ کیے جاتے ہیں۔',
    },
  },
  {
    key: 'inventory',
    labels: {
      ar: 'المخزون (Inventory)',
      en: 'Inventory / Stock',
      ur: 'انوینٹری / اسٹاک',
    },
    reason: {
      ar: 'لا يوجد قسم أو مجموعة مخزون في بنية AL EQFAL الحالية؛ يمكن تسجيله مستقبلاً في السجل المركزي (ArchiveSectionRegistry) دون إعادة بناء المحرك.',
      en: 'No inventory/stock module or Firestore collection currently exists in AL EQFAL. It can be registered later in ArchiveSectionRegistry without rebuilding the engine.',
      ur: 'موجودہ AL EQFAL ڈھانچے میں انوینٹری کلیکشن موجود نہیں ہے۔ مستقبل میں انجن کو دوبارہ بنائے بغیر اسے ArchiveSectionRegistry میں شامل کیا جا سکتا ہے۔',
    },
  },
];

/** Runs async tasks with bounded concurrency to avoid spiking Firestore / browser limits. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

function buildBranchLookup(branches: Branch[]): Map<string, Branch> {
  const map = new Map<string, Branch>();
  for (const b of branches) {
    if (b?.id) map.set(b.id, b);
  }
  return map;
}

function groupIntoChunks(params: {
  sectionId: ArchiveSectionId;
  scope: 'branch' | 'org';
  branches: Branch[];
  items: Array<{
    record: Record<string, unknown>;
    branchId?: string | null;
    period: string;
    deletableRefs: ArchiveRecordRef[];
  }>;
}): ArchiveCollectedChunk[] {
  const branchMap = buildBranchLookup(params.branches);
  const buckets = new Map<string, ArchiveCollectedChunk>();

  for (const item of params.items) {
    const resolvedBranchId =
      params.scope === 'branch' && item.branchId && item.branchId.trim()
        ? item.branchId.trim()
        : null;
    const key = `${resolvedBranchId || 'org'}::${item.period}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      const branch = resolvedBranchId ? branchMap.get(resolvedBranchId) : undefined;
      bucket = {
        sectionId: params.sectionId,
        branchId: resolvedBranchId,
        branchName: branch?.name || (resolvedBranchId ? resolvedBranchId : null),
        branchCode: branch?.code || null,
        period: item.period,
        records: [],
        deletableRefs: [],
      };
      buckets.set(key, bucket);
    }
    bucket.records.push(item.record);
    if (item.deletableRefs.length > 0) {
      bucket.deletableRefs.push(...item.deletableRefs);
    }
  }

  return Array.from(buckets.values()).sort((a, b) => {
    if (a.period !== b.period) return a.period < b.period ? -1 : 1;
    const ba = a.branchId || '';
    const bb = b.branchId || '';
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  });
}

function isMasterSnapshotInScope(ctx: ArchiveSectionCollectContext): boolean {
  const currentYm = toYearMonth(ctx.now);
  if (ctx.targetPeriods && ctx.targetPeriods.length > 0) {
    return ctx.targetPeriods.includes(currentYm);
  }
  return true;
}

// ---------------------------------------------------------------------------
// 13 Built-in Sections (covering all 20 collections + 1 subcollection)
// ---------------------------------------------------------------------------

const closingsSection: ArchiveSectionDefinition = {
  id: 'closings',
  labels: {
    ar: 'الإقفالات (والمبيعات والمصروفات)',
    en: 'Shift Closings (Sales & Expenses)',
    ur: 'شفٹ کلوزنگ (سیلز اور اخراجات)',
  },
  description: {
    ar: 'الإقفالات المعتمدة للورديات الصباحية والمسائية شاملة النقد والشبكة والمصروفات والصافي.',
    en: 'Approved morning & evening shift closings including cash, card, total sales, expenses, and net.',
    ur: 'منظور شدہ صبح و شام کی شفٹ کلوزنگ بشمول نقد، کارڈ، کل سیلز اور اخراجات۔',
  },
  collections: ['closings'],
  folderName: 'الإقفالات',
  scope: 'branch',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('closings', ctx.org.id);
    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const d of docs) {
      // Only archive finalized/approved closings; never draft/pending/rejected!
      if (d.status !== 'approved') continue;
      const period = extractYearMonthFromValue(d.date);
      if (!period) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      const id = String(d.id || '');
      const dateIso = normalizeTimestampToIso(d.date);
      const canPurge =
        Boolean(id) &&
        isRecordPastPurgeCutoff({
          period,
          recordDateIso: dateIso,
          retentionDays: ctx.retentionDays,
          now: ctx.now,
        });
      items.push({
        record: d,
        branchId: typeof d.branchId === 'string' ? d.branchId : null,
        period,
        deletableRefs: canPurge ? [{ collectionPath: 'closings', id }] : [],
      });
    }
    return groupIntoChunks({ sectionId: 'closings', scope: 'branch', branches: ctx.branches, items });
  },
  computeTotals(records): ArchiveNumericTotals {
    let cashSales = 0;
    let cardSales = 0;
    let totalSales = 0;
    let expenses = 0;
    let remainingInBox = 0;
    let netPeriod = 0;
    let morningCount = 0;
    let eveningCount = 0;
    for (const r of records) {
      cashSales += safeNum(r.cashSales);
      cardSales += safeNum(r.cardSales);
      totalSales += safeNum(r.totalSales);
      expenses += safeNum(r.expenses);
      remainingInBox += safeNum(r.remainingInBox);
      netPeriod += safeNum(r.netPeriod);
      if (r.period === 'morning') morningCount += 1;
      if (r.period === 'evening') eveningCount += 1;
    }
    return {
      count: records.length,
      morningCount,
      eveningCount,
      cashSales: round2(cashSales),
      cardSales: round2(cardSales),
      totalSales: round2(totalSales),
      expenses: round2(expenses),
      remainingInBox: round2(remainingInBox),
      netPeriod: round2(netPeriod),
    };
  },
};

const closingArchivesSection: ArchiveSectionDefinition = {
  id: 'closing_archives',
  labels: {
    ar: 'فهارس أرشيف الإقفالات',
    en: 'Closing Archive Records',
    ur: 'کلوزنگ آرکائیو ریکارڈز',
  },
  description: {
    ar: 'سجلات ربط ملفات Excel المؤرشفة للإقفالات في Google Drive.',
    en: 'Metadata linking archived shift-closing Excel files in Google Drive.',
    ur: 'Google Drive میں محفوظ کلوزنگ ایکسل فائلوں کا میٹا ڈیٹا۔',
  },
  collections: ['closingArchives'],
  folderName: 'فهارس_أرشيف_الإقفالات',
  scope: 'branch',
  isMasterSnapshot: false,
  purgeEligible: false,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('closingArchives', ctx.org.id);
    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const d of docs) {
      if (d.archiveStatus !== 'archived') continue;
      const period =
        extractYearMonthFromValue(d.yearMonth) ||
        extractYearMonthFromValue(d.closingDate) ||
        extractYearMonthFromValue(d.archivedAt);
      if (!period) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      items.push({
        record: d,
        branchId: typeof d.branchId === 'string' ? d.branchId : null,
        period,
        deletableRefs: [],
      });
    }
    return groupIntoChunks({
      sectionId: 'closing_archives',
      scope: 'branch',
      branches: ctx.branches,
      items,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    return { count: records.length };
  },
};

const purchasesSection: ArchiveSectionDefinition = {
  id: 'purchases',
  labels: {
    ar: 'المشتريات وبنود الفواتير',
    en: 'Purchases & Line Items',
    ur: 'خریداری اور آئٹمز',
  },
  description: {
    ar: 'فواتير المشتريات مع تضمين بنود الفاتورة الفرعية (purchases/{id}/items) داخل كل ملف أرشيف.',
    en: 'Purchase invoices with their nested line-item subcollections embedded inside each archive bundle.',
    ur: 'خریداری کی رسیدیں اور ان کے ذیلی آئٹمز ہر آرکائیو فائل میں شامل۔',
  },
  collections: ['purchases', 'purchases/{purchaseId}/items'],
  folderName: 'المشتريات',
  scope: 'branch',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('purchases', ctx.org.id);
    const eligible: Array<{ doc: Record<string, unknown>; period: string }> = [];
    for (const d of docs) {
      const period = extractYearMonthFromValue(d.date) || extractYearMonthFromValue(d.createdAt);
      if (!period) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      eligible.push({ doc: d, period });
    }

    const enriched = await mapWithConcurrency(eligible, 6, async ({ doc, period }) => {
      const id = String(doc.id || '');
      const subItems = id
        ? await ctx.dataPort.listSubcollectionDocs(`purchases/${id}/items`)
        : [];
      const dateIso = normalizeTimestampToIso(doc.date || doc.createdAt);
      const canPurge =
        Boolean(id) &&
        isRecordPastPurgeCutoff({
          period,
          recordDateIso: dateIso,
          retentionDays: ctx.retentionDays,
          now: ctx.now,
        });
      const deletableRefs: ArchiveRecordRef[] = [];
      if (canPurge) {
        // Delete child subcollection items BEFORE parent purchase document
        for (const sub of subItems) {
          const subId = String(sub.id || '');
          if (subId) {
            deletableRefs.push({ collectionPath: `purchases/${id}/items`, id: subId });
          }
        }
        deletableRefs.push({ collectionPath: 'purchases', id });
      }
      return {
        record: { ...doc, _items: subItems },
        branchId: typeof doc.branchId === 'string' ? doc.branchId : null,
        period,
        deletableRefs,
      };
    });

    return groupIntoChunks({
      sectionId: 'purchases',
      scope: 'branch',
      branches: ctx.branches,
      items: enriched,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    let subtotal = 0;
    let vat = 0;
    let total = 0;
    let itemsCount = 0;
    let cashTotal = 0;
    let cardTotal = 0;
    let bankTransferTotal = 0;
    let creditTotal = 0;
    for (const r of records) {
      subtotal += safeNum(r.amount);
      vat += safeNum(r.vatAmount);
      const t = safeNum(r.totalAmount ?? safeNum(r.amount) + safeNum(r.vatAmount));
      total += t;
      if (Array.isArray(r._items)) itemsCount += r._items.length;
      const pm = String(r.paymentMethod || '').toLowerCase();
      if (pm === 'cash') cashTotal += t;
      else if (pm === 'card' || pm === 'mada') cardTotal += t;
      else if (pm === 'bank_transfer' || pm === 'transfer') bankTransferTotal += t;
      else if (pm === 'credit') creditTotal += t;
    }
    return {
      count: records.length,
      subtotal: round2(subtotal),
      vat: round2(vat),
      total: round2(total),
      itemsCount,
      cashTotal: round2(cashTotal),
      cardTotal: round2(cardTotal),
      bankTransferTotal: round2(bankTransferTotal),
      creditTotal: round2(creditTotal),
    };
  },
};

const suppliersSection: ArchiveSectionDefinition = {
  id: 'suppliers',
  labels: {
    ar: 'الموردون (نسخة احتياطية)',
    en: 'Suppliers (Snapshot)',
    ur: 'سپلائرز (اسنیپ شاٹ)',
  },
  description: {
    ar: 'نسخة مرجعية شهرية لدليل الموردين (بيانات أساسية لا تُحذف من قاعدة البيانات).',
    en: 'Monthly master-data snapshot of organization suppliers (never purged from Firestore).',
    ur: 'ادارے کے سپلائرز کا ماہانہ اسنیپ شاٹ (کبھی حذف نہیں کیا جاتا)۔',
  },
  collections: ['suppliers'],
  folderName: 'الموردون',
  scope: 'org',
  isMasterSnapshot: true,
  purgeEligible: false,
  async collectEligibleChunks(ctx) {
    if (!isMasterSnapshotInScope(ctx)) return [];
    const docs = await ctx.dataPort.queryCollectionByOrg('suppliers', ctx.org.id);
    if (docs.length === 0) return [];
    const period = toYearMonth(ctx.now);
    return [
      {
        sectionId: 'suppliers',
        branchId: null,
        branchName: null,
        branchCode: null,
        period,
        records: docs,
        deletableRefs: [],
      },
    ];
  },
  computeTotals(records): ArchiveNumericTotals {
    const activeCount = records.filter((r) => r.isActive !== false).length;
    return { count: records.length, activeCount };
  },
};

const workersSection: ArchiveSectionDefinition = {
  id: 'workers',
  labels: {
    ar: 'العمال (نسخة احتياطية)',
    en: 'Workers (Snapshot)',
    ur: 'مزدور (اسنیپ شاٹ)',
  },
  description: {
    ar: 'نسخة مرجعية شهرية لملفات العمال والرواتب الأساسية (لا تُحذف من قاعدة البيانات).',
    en: 'Monthly master-data snapshot of workers and base salaries (never purged from Firestore).',
    ur: 'مزدوروں کی فائلوں اور بنیادی تنخواہوں کا ماہانہ اسنیپ شاٹ (کبھی حذف نہیں کیا جاتا)۔',
  },
  collections: ['workers'],
  folderName: 'العمال',
  scope: 'org',
  isMasterSnapshot: true,
  purgeEligible: false,
  async collectEligibleChunks(ctx) {
    if (!isMasterSnapshotInScope(ctx)) return [];
    const docs = await ctx.dataPort.queryCollectionByOrg('workers', ctx.org.id);
    if (docs.length === 0) return [];
    return [
      {
        sectionId: 'workers',
        branchId: null,
        branchName: null,
        branchCode: null,
        period: toYearMonth(ctx.now),
        records: docs,
        deletableRefs: [],
      },
    ];
  },
  computeTotals(records): ArchiveNumericTotals {
    const activeCount = records.filter((r) => r.status === 'active').length;
    const totalBaseSalary = records.reduce(
      (sum, r) => sum + safeNum(r.baseSalary ?? r.monthlySalary),
      0
    );
    return { count: records.length, activeCount, totalBaseSalary: round2(totalBaseSalary) };
  },
};

const employeesSection: ArchiveSectionDefinition = {
  id: 'employees',
  labels: {
    ar: 'الموظفون وسجل العضوية (نسخة احتياطية)',
    en: 'Employees & Membership History',
    ur: 'ملازمین اور رکنیت کی تاریخ',
  },
  description: {
    ar: 'نسخة مرجعية لحسابات المستخدمين المرتبطين بالمؤسسة وسجل تنقلهم (لا تُحذف من قاعدة البيانات).',
    en: 'Master snapshot of organization users and membership history (never purged).',
    ur: 'ادارے کے صارفین اور رکنیت کی تاریخ کا اسنیپ شاٹ (کبھی حذف نہیں کیا جاتا)۔',
  },
  collections: ['users', 'memberOrgHistory'],
  folderName: 'الموظفون',
  scope: 'org',
  isMasterSnapshot: true,
  purgeEligible: false,
  async collectEligibleChunks(ctx) {
    if (!isMasterSnapshotInScope(ctx)) return [];
    const [users, history] = await Promise.all([
      ctx.dataPort.queryCollectionByOrg('users', ctx.org.id),
      ctx.dataPort.queryCollectionByOrg('memberOrgHistory', ctx.org.id),
    ]);
    const records: Record<string, unknown>[] = [
      ...users.map((u) => ({ ...u, _sourceCollection: 'users', id: `user:${String(u.id || u.uid || '')}` })),
      ...history.map((h) => ({ ...h, _sourceCollection: 'memberOrgHistory', id: `hist:${String(h.id || '')}` })),
    ];
    if (records.length === 0) return [];
    return [
      {
        sectionId: 'employees',
        branchId: null,
        branchName: null,
        branchCode: null,
        period: toYearMonth(ctx.now),
        records,
        deletableRefs: [],
      },
    ];
  },
  computeTotals(records): ArchiveNumericTotals {
    const usersCount = records.filter((r) => r._sourceCollection === 'users').length;
    const historyCount = records.filter((r) => r._sourceCollection === 'memberOrgHistory').length;
    return { count: records.length, usersCount, historyCount };
  },
};

const workerAdvancesSection: ArchiveSectionDefinition = {
  id: 'worker_advances',
  labels: {
    ar: 'سلف وسحبيات العمال',
    en: 'Worker Advances',
    ur: 'مزدوروں کی پیشگی رقوم',
  },
  description: {
    ar: 'السلف المسوّاة ضمن مسيرات رواتب أو الملغاة فقط (السلف المفتوحة لا تُحذف ولا تُغلق).',
    en: 'Settled or cancelled worker advances only (open advances remain untouched).',
    ur: 'صرف طے شدہ یا منسوخ شدہ پیشگی رقوم (کھلی پیشگیاں محفوظ رہتی ہیں)۔',
  },
  collections: ['workerAdvances'],
  folderName: 'سلف_العمال',
  scope: 'branch',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('workerAdvances', ctx.org.id);
    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const d of docs) {
      const isSettled = Boolean(d.payrollSettledRunId) || d.status === 'settled' || d.status === 'deducted';
      const isCancelled = d.status === 'cancelled';
      if (!isSettled && !isCancelled) continue;
      const period = extractYearMonthFromValue(d.yearMonth) || extractYearMonthFromValue(d.date);
      if (!period) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      const id = String(d.id || '');
      const dateIso = normalizeTimestampToIso(d.date);
      const canPurge =
        Boolean(id) &&
        isRecordPastPurgeCutoff({
          period,
          recordDateIso: dateIso,
          retentionDays: ctx.retentionDays,
          now: ctx.now,
        });
      items.push({
        record: d,
        branchId: typeof d.branchId === 'string' ? d.branchId : null,
        period,
        deletableRefs: canPurge ? [{ collectionPath: 'workerAdvances', id }] : [],
      });
    }
    return groupIntoChunks({
      sectionId: 'worker_advances',
      scope: 'branch',
      branches: ctx.branches,
      items,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    const activeSettled = records.filter((r) => r.status !== 'cancelled');
    const amount = activeSettled.reduce((sum, r) => sum + safeNum(r.amount), 0);
    return { count: records.length, settledCount: activeSettled.length, amount: round2(amount) };
  },
};

const workerAdditionsSection: ArchiveSectionDefinition = {
  id: 'worker_additions',
  labels: {
    ar: 'بدلات وإضافات العمال',
    en: 'Worker Additions & Allowances',
    ur: 'مزدوروں کے الاؤنسز',
  },
  description: {
    ar: 'البدلات المتوقفة أو الملغاة أو الإضافات لمرة واحدة في الأشهر المنتهية.',
    en: 'Stopped/cancelled allowances or one-time additions from closed periods.',
    ur: 'بند/منسوخ شدہ الاؤنسز یا گزشتہ مہینوں کے یک وقتی اضافے۔',
  },
  collections: ['workerAdditions'],
  folderName: 'إضافات_العمال',
  scope: 'org',
  isMasterSnapshot: false,
  purgeEligible: false,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('workerAdditions', ctx.org.id);
    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const d of docs) {
      const period =
        extractYearMonthFromValue(d.targetYearMonth) ||
        extractYearMonthFromValue(d.endYearMonth) ||
        extractYearMonthFromValue(d.startYearMonth) ||
        extractYearMonthFromValue(d.createdAt);
      if (!period) continue;
      const isClosedOneTime = d.recurrence === 'one_time' && isPeriodEligibleForArchive({
        period,
        now: ctx.now,
        includeCurrentPeriod: ctx.includeCurrentPeriod,
        targetPeriods: ctx.targetPeriods,
      });
      const isInactive = d.status === 'stopped' || d.status === 'cancelled';
      if (!isClosedOneTime && !isInactive) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      items.push({ record: d, branchId: null, period, deletableRefs: [] });
    }
    return groupIntoChunks({
      sectionId: 'worker_additions',
      scope: 'org',
      branches: ctx.branches,
      items,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    const amount = records
      .filter((r) => r.status !== 'cancelled')
      .reduce((sum, r) => sum + safeNum(r.amount), 0);
    return { count: records.length, amount: round2(amount) };
  },
};

const payrollSection: ArchiveSectionDefinition = {
  id: 'payroll',
  labels: {
    ar: 'مسيرات الرواتب والدفعات',
    en: 'Payroll Runs, Items & Payments',
    ur: 'تنخواہوں کے رنز اور ادائیگیاں',
  },
  description: {
    ar: 'مسيرات الرواتب المعتمدة/المدفوعة شاملة بنود العمال ودفعات الصرف (لا تُمس المسودات المفتوحة).',
    en: 'Approved/paid payroll runs together with payroll items and payments (draft runs remain untouched).',
    ur: 'منظور شدہ/ادا شدہ تنخواہوں کے رنز بمعہ آئٹمز اور ادائیگیاں (مسودے محفوظ رہتے ہیں)۔',
  },
  collections: ['payrollRuns', 'payrollItems', 'payrollPayments'],
  folderName: 'الرواتب',
  scope: 'org',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const runs = await ctx.dataPort.queryCollectionByOrg('payrollRuns', ctx.org.id);
    const eligibleRuns = runs.filter((r) => {
      const status = String(r.status || '');
      if (status !== 'approved' && status !== 'paid' && status !== 'partially_paid' && status !== 'closed') {
        return false;
      }
      const period = extractYearMonthFromValue(r.yearMonth);
      if (!period) return false;
      return isPeriodEligibleForArchive({
        period,
        now: ctx.now,
        includeCurrentPeriod: ctx.includeCurrentPeriod,
        targetPeriods: ctx.targetPeriods,
      });
    });

    if (eligibleRuns.length === 0) return [];

    const eligibleRunIds = new Set(eligibleRuns.map((r) => String(r.id || '')));
    const [allItems, allPayments] = await Promise.all([
      ctx.dataPort.queryCollectionByOrg('payrollItems', ctx.org.id),
      ctx.dataPort.queryCollectionByOrg('payrollPayments', ctx.org.id),
    ]);

    const itemsByRun = new Map<string, Record<string, unknown>[]>();
    for (const it of allItems) {
      const rid = String(it.runId || '');
      if (!eligibleRunIds.has(rid)) continue;
      const list = itemsByRun.get(rid) || [];
      list.push(it);
      itemsByRun.set(rid, list);
    }

    const paymentsByRun = new Map<string, Record<string, unknown>[]>();
    for (const pay of allPayments) {
      const rid = String(pay.runId || '');
      if (!eligibleRunIds.has(rid)) continue;
      const list = paymentsByRun.get(rid) || [];
      list.push(pay);
      paymentsByRun.set(rid, list);
    }

    const chunkItems: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const run of eligibleRuns) {
      const rid = String(run.id || '');
      const period = extractYearMonthFromValue(run.yearMonth)!;
      const runItems = itemsByRun.get(rid) || [];
      const runPayments = paymentsByRun.get(rid) || [];
      const isFullyPaid =
        run.status === 'paid' ||
        run.status === 'closed' ||
        (run.status === 'approved' && safeNum(run.totalRemaining ?? run.remainingTotal) <= 0);
      const canPurgeDetails =
        isFullyPaid &&
        isRecordPastPurgeCutoff({
          period,
          recordDateIso: normalizeTimestampToIso(run.approvedAt || run.updatedAt),
          retentionDays: ctx.retentionDays,
          now: ctx.now,
        });

      const deletableRefs: ArchiveRecordRef[] = [];
      if (canPurgeDetails) {
        // Keep the compact `payrollRuns` header document; only detail lines/payments are purge-eligible
        for (const p of runPayments) {
          if (typeof p.id === 'string' && p.id) {
            deletableRefs.push({ collectionPath: 'payrollPayments', id: p.id });
          }
        }
        for (const it of runItems) {
          if (typeof it.id === 'string' && it.id) {
            deletableRefs.push({ collectionPath: 'payrollItems', id: it.id });
          }
        }
      }

      chunkItems.push({
        record: {
          ...run,
          id: rid,
          _items: runItems,
          _payments: runPayments,
        },
        branchId: null,
        period,
        deletableRefs,
      });
    }

    return groupIntoChunks({
      sectionId: 'payroll',
      scope: 'org',
      branches: ctx.branches,
      items: chunkItems,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    let itemsCount = 0;
    let paymentsCount = 0;
    let totalBaseSalary = 0;
    let totalAdditions = 0;
    let totalAdvances = 0;
    let totalNet = 0;
    let totalPaid = 0;
    let totalRemaining = 0;

    for (const r of records) {
      const items = Array.isArray(r._items) ? (r._items as Record<string, unknown>[]) : [];
      const payments = Array.isArray(r._payments) ? (r._payments as Record<string, unknown>[]) : [];
      itemsCount += items.length;
      paymentsCount += payments.length;

      const base =
        r.totalBaseSalary !== undefined
          ? safeNum(r.totalBaseSalary)
          : items.reduce((s, it) => s + safeNum(it.baseSalary ?? it.baseSalarySnapshot), 0);
      const add =
        r.totalAdditions !== undefined
          ? safeNum(r.totalAdditions)
          : items.reduce((s, it) => s + safeNum(it.totalAdditions ?? it.additionsTotal), 0);
      const adv =
        r.totalAdvances !== undefined
          ? safeNum(r.totalAdvances)
          : items.reduce((s, it) => s + safeNum(it.totalAdvances ?? it.advancesDeducted), 0);
      const net =
        r.totalNet !== undefined || r.totalNetPayable !== undefined
          ? safeNum(r.totalNet ?? r.totalNetPayable)
          : items.reduce((s, it) => s + safeNum(it.netSalary ?? it.netPayable), 0);
      const paid =
        r.totalPaid !== undefined
          ? safeNum(r.totalPaid)
          : payments
              .filter((p) => p.status !== 'voided' && p.status !== 'cancelled')
              .reduce((s, p) => s + safeNum(p.amount), 0);
      const rem =
        r.totalRemaining !== undefined || r.remainingTotal !== undefined
          ? safeNum(r.totalRemaining ?? r.remainingTotal)
          : Math.max(0, net - paid);

      totalBaseSalary += base;
      totalAdditions += add;
      totalAdvances += adv;
      totalNet += net;
      totalPaid += paid;
      totalRemaining += rem;
    }

    return {
      runsCount: records.length,
      itemsCount,
      paymentsCount,
      totalBaseSalary: round2(totalBaseSalary),
      totalAdditions: round2(totalAdditions),
      totalAdvances: round2(totalAdvances),
      totalNet: round2(totalNet),
      totalPaid: round2(totalPaid),
      totalRemaining: round2(totalRemaining),
    };
  },
};

const branchesOrgSection: ArchiveSectionDefinition = {
  id: 'branches_org',
  labels: {
    ar: 'المؤسسة والفروع والدعوات (نسخة احتياطية)',
    en: 'Organization, Branches & Invites',
    ur: 'ادارہ، برانچز اور دعوتیں',
  },
  description: {
    ar: 'نسخة مرجعية شهرية لملف المؤسسة وفروعها ودعوات المدراء (دون أي رموز OAuth؛ لا تُحذف أبداً).',
    en: 'Monthly snapshot of organization profile, branches, and manager invites (zero OAuth tokens; never purged).',
    ur: 'ادارے، برانچز اور دعوتوں کا ماہانہ اسنیپ شاٹ (بغیر کسی OAuth ٹوکن کے؛ کبھی حذف نہیں ہوتا)۔',
  },
  collections: ['organizations', 'branches', 'managerInvites'],
  folderName: 'المؤسسة_والفروع',
  scope: 'org',
  isMasterSnapshot: true,
  purgeEligible: false,
  async collectEligibleChunks(ctx) {
    if (!isMasterSnapshotInScope(ctx)) return [];
    const invites = await ctx.dataPort.queryCollectionByOrg('managerInvites', ctx.org.id);
    const records: Record<string, unknown>[] = [
      { ...(ctx.org as unknown as Record<string, unknown>), _sourceCollection: 'organizations', id: `org:${ctx.org.id}` },
      ...ctx.branches.map((b) => ({
        ...(b as unknown as Record<string, unknown>),
        _sourceCollection: 'branches',
        id: `branch:${b.id}`,
      })),
      ...invites.map((inv) => ({
        ...inv,
        _sourceCollection: 'managerInvites',
        id: `invite:${String(inv.id || inv.email || '')}`,
      })),
    ];
    return [
      {
        sectionId: 'branches_org',
        branchId: null,
        branchName: null,
        branchCode: null,
        period: toYearMonth(ctx.now),
        records,
        deletableRefs: [],
      },
    ];
  },
  computeTotals(records): ArchiveNumericTotals {
    return {
      count: records.length,
      branchesCount: records.filter((r) => r._sourceCollection === 'branches').length,
      invitesCount: records.filter((r) => r._sourceCollection === 'managerInvites').length,
    };
  },
};

const auditLogsSection: ArchiveSectionDefinition = {
  id: 'audit_logs',
  labels: {
    ar: 'سجلات التدقيق',
    en: 'Audit Logs',
    ur: 'آڈٹ لاگز',
  },
  description: {
    ar: 'سجلات التدقيق العامة وتدقيق الرواتب وسجل المنصة المرتبط بالمؤسسة (محمية من الحذف بقواعد Firestore الحالية).',
    en: 'Organization audit logs, payroll audit logs, and org-scoped platform audit logs (delete-protected by current rules).',
    ur: 'ادارے کے آڈٹ لاگز، پے رول آڈٹ لاگز، اور پلیٹ فارم آڈٹ لاگز (موجودہ قواعد سے محفوظ)۔',
  },
  collections: ['auditLogs', 'payrollAuditLogs', 'platformAuditLogs'],
  folderName: 'سجلات_التدقيق',
  scope: 'org',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const [auditLogs, payrollLogs, platformLogs] = await Promise.all([
      ctx.dataPort.queryCollectionByOrg('auditLogs', ctx.org.id),
      ctx.dataPort.queryCollectionByOrg('payrollAuditLogs', ctx.org.id),
      ctx.dataPort.queryCollectionByOrg('platformAuditLogs', ctx.org.id).catch(() => []),
    ]);

    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    const append = (list: Record<string, unknown>[], col: string) => {
      for (const d of list) {
        const period =
          extractYearMonthFromValue(d.timestamp) ||
          extractYearMonthFromValue(d.yearMonth) ||
          extractYearMonthFromValue(d.createdAt);
        if (!period) continue;
        if (
          !isPeriodEligibleForArchive({
            period,
            now: ctx.now,
            includeCurrentPeriod: ctx.includeCurrentPeriod,
            targetPeriods: ctx.targetPeriods,
          })
        ) {
          continue;
        }
        const rawId = String(d.id || '');
        const canPurge =
          Boolean(rawId) &&
          col !== 'platformAuditLogs' &&
          isRecordPastPurgeCutoff({
            period,
            recordDateIso: normalizeTimestampToIso(d.timestamp || d.createdAt),
            retentionDays: ctx.retentionDays,
            now: ctx.now,
          });
        items.push({
          record: { ...d, _sourceCollection: col, id: `${col}:${rawId}` },
          branchId: null,
          period,
          deletableRefs: canPurge ? [{ collectionPath: col, id: rawId }] : [],
        });
      }
    };

    append(auditLogs, 'auditLogs');
    append(payrollLogs, 'payrollAuditLogs');
    append(platformLogs, 'platformAuditLogs');

    return groupIntoChunks({
      sectionId: 'audit_logs',
      scope: 'org',
      branches: ctx.branches,
      items,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    return {
      count: records.length,
      auditLogsCount: records.filter((r) => r._sourceCollection === 'auditLogs').length,
      payrollAuditLogsCount: records.filter((r) => r._sourceCollection === 'payrollAuditLogs').length,
      platformAuditLogsCount: records.filter((r) => r._sourceCollection === 'platformAuditLogs').length,
    };
  },
};

const attachmentsSection: ArchiveSectionDefinition = {
  id: 'attachments',
  labels: {
    ar: 'المرفقات والمستندات (الفهرس)',
    en: 'Attachments & Documents Index',
    ur: 'منسلکات اور دستاویزات',
  },
  description: {
    ar: 'بيانات المرفقات والروابط المحفوظة في Google Drive دون نسخ أو حذف ملفاتها الأصلية.',
    en: 'Attachment metadata and Google Drive references without copying or deleting original Drive files.',
    ur: 'منسلکات کا میٹا ڈیٹا اور Google Drive حوالہ جات (اصل فائلیں محفوظ رہتی ہیں)۔',
  },
  collections: ['attachments'],
  folderName: 'المرفقات',
  scope: 'branch',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('attachments', ctx.org.id);
    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const d of docs) {
      const period =
        extractYearMonthFromValue(d.uploadedAt) ||
        extractYearMonthFromValue(d.createdAt) ||
        extractYearMonthFromValue(d.documentDate);
      if (!period) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      const id = String(d.id || '');
      const hasDriveRef = typeof d.driveFileId === 'string' && d.driveFileId.trim().length > 0;
      const canPurge =
        Boolean(id) &&
        hasDriveRef &&
        isRecordPastPurgeCutoff({
          period,
          recordDateIso: normalizeTimestampToIso(d.uploadedAt || d.createdAt),
          retentionDays: ctx.retentionDays,
          now: ctx.now,
        });
      items.push({
        record: d,
        branchId: typeof d.branchId === 'string' ? d.branchId : null,
        period,
        deletableRefs: canPurge ? [{ collectionPath: 'attachments', id }] : [],
      });
    }
    return groupIntoChunks({
      sectionId: 'attachments',
      scope: 'branch',
      branches: ctx.branches,
      items,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    const linkedToDrive = records.filter(
      (r) => typeof r.driveFileId === 'string' && r.driveFileId.trim().length > 0
    ).length;
    const totalSizeBytes = records.reduce((s, r) => s + safeNum(r.fileSize ?? r.size), 0);
    return { count: records.length, linkedToDrive, totalSizeBytes: Math.round(totalSizeBytes) };
  },
};

const notificationsSection: ArchiveSectionDefinition = {
  id: 'notifications',
  labels: {
    ar: 'الإشعارات والتنبيهات',
    en: 'Notifications',
    ur: 'اطلاعات',
  },
  description: {
    ar: 'إشعارات المؤسسة للفترات المنتهية.',
    en: 'Organization notifications from closed periods.',
    ur: 'بند ادوار کی تنظیمی اطلاعات۔',
  },
  collections: ['notifications'],
  folderName: 'الإشعارات',
  scope: 'org',
  isMasterSnapshot: false,
  purgeEligible: true,
  async collectEligibleChunks(ctx) {
    const docs = await ctx.dataPort.queryCollectionByOrg('notifications', ctx.org.id);
    const items: Parameters<typeof groupIntoChunks>[0]['items'] = [];
    for (const d of docs) {
      const period = extractYearMonthFromValue(d.createdAt);
      if (!period) continue;
      if (
        !isPeriodEligibleForArchive({
          period,
          now: ctx.now,
          includeCurrentPeriod: ctx.includeCurrentPeriod,
          targetPeriods: ctx.targetPeriods,
        })
      ) {
        continue;
      }
      const id = String(d.id || '');
      const canPurge =
        Boolean(id) &&
        isRecordPastPurgeCutoff({
          period,
          recordDateIso: normalizeTimestampToIso(d.createdAt),
          retentionDays: ctx.retentionDays,
          now: ctx.now,
        });
      items.push({
        record: d,
        branchId: null,
        period,
        deletableRefs: canPurge ? [{ collectionPath: 'notifications', id }] : [],
      });
    }
    return groupIntoChunks({
      sectionId: 'notifications',
      scope: 'org',
      branches: ctx.branches,
      items,
    });
  },
  computeTotals(records): ArchiveNumericTotals {
    return { count: records.length };
  },
};

export const BUILTIN_ARCHIVE_SECTIONS: readonly ArchiveSectionDefinition[] = [
  closingsSection,
  closingArchivesSection,
  purchasesSection,
  suppliersSection,
  workersSection,
  employeesSection,
  workerAdvancesSection,
  workerAdditionsSection,
  payrollSection,
  branchesOrgSection,
  auditLogsSection,
  attachmentsSection,
  notificationsSection,
];

/**
 * Extensible registry of archive sections.
 * Add new platform modules with `register(definition)` without changing the engine.
 */
export class ArchiveSectionRegistry {
  private readonly sections = new Map<ArchiveSectionId, ArchiveSectionDefinition>();

  constructor(initialSections: readonly ArchiveSectionDefinition[] = []) {
    for (const def of initialSections) {
      this.register(def);
    }
  }

  register(definition: ArchiveSectionDefinition): void {
    const id = String(definition.id || '').trim();
    if (!id) {
      throw new Error('معرّف قسم الأرشفة (section.id) مطلوب عند التسجيل.');
    }
    if (!Array.isArray(definition.collections) || definition.collections.length === 0) {
      throw new Error(`يجب تحديد مجموعة Firestore واحدة على الأقل لقسم الأرشفة (${id}).`);
    }
    this.sections.set(id, definition);
  }

  unregister(sectionId: ArchiveSectionId): boolean {
    return this.sections.delete(sectionId);
  }

  get(sectionId: ArchiveSectionId): ArchiveSectionDefinition | undefined {
    return this.sections.get(sectionId);
  }

  has(sectionId: ArchiveSectionId): boolean {
    return this.sections.has(sectionId);
  }

  list(): ArchiveSectionDefinition[] {
    return Array.from(this.sections.values());
  }

  /** Returns the deduplicated sorted list of all Firestore collection/subcollection paths covered. */
  getCoveredCollections(): string[] {
    const set = new Set<string>();
    for (const def of this.sections.values()) {
      for (const c of def.collections) set.add(c);
    }
    return Array.from(set).sort();
  }
}

export function createDefaultArchiveSectionRegistry(): ArchiveSectionRegistry {
  return new ArchiveSectionRegistry(BUILTIN_ARCHIVE_SECTIONS);
}

export const defaultArchiveSectionRegistry = createDefaultArchiveSectionRegistry();
