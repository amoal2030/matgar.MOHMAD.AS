/**
 * Historical Archive Report Export (Excel + Safe Hidden-Iframe Print/PDF)
 * -------------------------------------------------------------------
 * - ExcelJS multi-sheet workbook with RTL support for `ar`/`ur`.
 * - Print/PDF rendered into a hidden iframe using strict `escapeHtml` (NO `window.open` / `window.alert`).
 */

import ExcelJS from 'exceljs';
import {
  ArchiveAggregatedReport,
  ArchiveLanguage,
  ArchiveReportBucketRow,
} from '../types/archive';
import { escapeHtml, formatAmount, formatBytes } from '../utils/archiveIntegrity';

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF0B1B32' },
};

const HEADER_FONT: Partial<ExcelJS.Font> = {
  bold: true,
  color: { argb: 'FFFFFFFF' },
  size: 11,
};

const BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFDCE6FA' } },
  bottom: { style: 'thin', color: { argb: 'FFDCE6FA' } },
  left: { style: 'thin', color: { argb: 'FFDCE6FA' } },
  right: { style: 'thin', color: { argb: 'FFDCE6FA' } },
};

function label(lang: ArchiveLanguage, ar: string, en: string, ur: string): string {
  return lang === 'ar' ? ar : lang === 'ur' ? ur : en;
}

function addBucketSheet(
  wb: ExcelJS.Workbook,
  title: string,
  rows: ArchiveReportBucketRow[],
  lang: ArchiveLanguage
): void {
  const isRtl = lang === 'ar' || lang === 'ur';
  const ws = wb.addWorksheet(title, { views: [{ rightToLeft: isRtl }] });
  const headers = [
    label(lang, 'البيان', 'Name', 'نام'),
    label(lang, 'عدد الأرشيفات', 'Archives', 'آرکائیوز'),
    label(lang, 'عدد السجلات', 'Records', 'ریکارڈز'),
    label(lang, 'الحجم', 'Size', 'سائز'),
    label(lang, 'الإقفالات', 'Closings', 'کلوزنگز'),
    label(lang, 'مبيعات نقد', 'Cash Sales', 'نقد سیلز'),
    label(lang, 'مبيعات شبكة', 'Card Sales', 'کارڈ سیلز'),
    label(lang, 'إجمالي المبيعات', 'Total Sales', 'کل سیلز'),
    label(lang, 'المصروفات', 'Expenses', 'اخراجات'),
    label(lang, 'صافي الفترة', 'Net Period', 'خالص'),
    label(lang, 'عدد المشتريات', 'Purchases #', 'خریداری #'),
    label(lang, 'إجمالي المشتريات', 'Purchases Total', 'کل خریداری'),
    label(lang, 'ضريبة المشتريات', 'Purchases VAT', 'ویٹ'),
    label(lang, 'مسيرات الرواتب', 'Payroll Runs', 'پے رول رنز'),
    label(lang, 'صافي الرواتب', 'Payroll Net', 'خالص تنخواہیں'),
    label(lang, 'المدفوع من الرواتب', 'Payroll Paid', 'ادا شدہ'),
  ];
  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.border = BORDER;
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  headerRow.height = 24;

  for (const r of rows) {
    const row = ws.addRow([
      r.subLabel ? `${r.label} — ${r.subLabel}` : r.label,
      r.archivesCount,
      r.recordsCount,
      formatBytes(r.totalBytes, lang),
      r.closingsCount,
      r.cashSales,
      r.cardSales,
      r.totalSales,
      r.expenses,
      r.netPeriod,
      r.purchasesCount,
      r.purchasesTotal,
      r.purchasesVat,
      r.payrollRunsCount,
      r.payrollNet,
      r.payrollPaid,
    ]);
    row.eachCell((cell, col) => {
      cell.border = BORDER;
      if (col >= 6 && col !== 11 && col !== 14) {
        cell.numFmt = '#,##0.00';
      }
    });
  }

  ws.columns.forEach((col, i) => {
    col.width = i === 0 ? 30 : 16;
  });
}

export async function buildArchiveReportWorkbook(
  report: ArchiveAggregatedReport,
  lang: ArchiveLanguage = 'ar'
): Promise<ExcelJS.Workbook> {
  const isRtl = lang === 'ar' || lang === 'ur';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AL EQFAL | الإقفال';
  wb.created = new Date(report.generatedAt);

  const summary = wb.addWorksheet(label(lang, 'الملخص', 'Summary', 'خلاصہ'), {
    views: [{ rightToLeft: isRtl }],
  });
  const titleRow = summary.addRow([
    label(lang, 'تقرير الأرشيف التاريخي الشامل — الإقفال', 'Historical Archive Report — AL EQFAL', 'تاریخی آرکائیو رپورٹ — الإقفال'),
    report.generatedAt.slice(0, 19).replace('T', ' '),
  ]);
  titleRow.font = { bold: true, size: 13 };

  summary.addRow([]);
  const kvHeaders = summary.addRow([
    label(lang, 'المؤشر', 'Metric', 'پیمانہ'),
    label(lang, 'القيمة', 'Value', 'قدر'),
  ]);
  kvHeaders.eachCell((c) => {
    c.fill = HEADER_FILL;
    c.font = HEADER_FONT;
    c.border = BORDER;
  });

  const pairs: Array<[string, string | number]> = [
    [label(lang, 'عدد ملفات الأرشيف المطابقة', 'Matched Archive Indexes', 'آرکائیو فائلیں'), report.matchedIndexesCount],
    [label(lang, 'إجمالي السجلات المؤرشفة', 'Total Archived Records', 'کل ریکارڈز'), report.totalRecords],
    [label(lang, 'إجمالي حجم الأرشيف', 'Total Archived Size', 'کل سائز'), formatBytes(report.totalBytes, lang)],
    [label(lang, 'عدد الإقفالات المعتمدة', 'Approved Closings', 'منظور شدہ کلوزنگز'), report.salesAndExpenses.closingsCount],
    [label(lang, 'إجمالي المبيعات (من الإقفالات)', 'Total Sales (from Closings)', 'کل سیلز'), report.salesAndExpenses.totalSales],
    [label(lang, 'مبيعات النقد', 'Cash Sales', 'نقد سیلز'), report.salesAndExpenses.cashSales],
    [label(lang, 'مبيعات الشبكة', 'Card Sales', 'کارڈ سیلز'), report.salesAndExpenses.cardSales],
    [label(lang, 'إجمالي المصروفات', 'Total Expenses', 'کل اخراجات'), report.salesAndExpenses.expenses],
    [label(lang, 'صافي الفترات', 'Net Period', 'خالص'), report.salesAndExpenses.netPeriod],
    [label(lang, 'عدد فواتير المشتريات', 'Purchase Invoices', 'خریداری کی رسیدیں'), report.purchases.count],
    [label(lang, 'إجمالي المشتريات شامل الضريبة', 'Purchases Total (incl. VAT)', 'کل خریداری'), report.purchases.total],
    [label(lang, 'ضريبة المشتريات', 'Purchases VAT', 'ویٹ'), report.purchases.vat],
    [label(lang, 'مسيرات الرواتب المؤرشفة', 'Payroll Runs', 'پے رول رنز'), report.payroll.runsCount],
    [label(lang, 'صافي الرواتب', 'Payroll Net', 'خالص تنخواہیں'), report.payroll.totalNet],
    [label(lang, 'المدفوع من الرواتب', 'Payroll Paid', 'ادا شدہ'), report.payroll.totalPaid],
    [label(lang, 'المتبقي من الرواتب', 'Payroll Remaining', 'باقی'), report.payroll.totalRemaining],
  ];
  for (const [k, v] of pairs) {
    const r = summary.addRow([k, v]);
    r.eachCell((c, idx) => {
      c.border = BORDER;
      if (idx === 2 && typeof v === 'number' && !Number.isInteger(v)) {
        c.numFmt = '#,##0.00';
      }
    });
  }
  summary.getColumn(1).width = 38;
  summary.getColumn(2).width = 24;

  if (report.byOrganization.length > 0) {
    addBucketSheet(wb, label(lang, 'المؤسسات', 'Organizations', 'ادارے'), report.byOrganization, lang);
  }
  if (report.byBranch.length > 0) {
    addBucketSheet(wb, label(lang, 'الفروع', 'Branches', 'برانچز'), report.byBranch, lang);
  }
  if (report.byMonth.length > 0) {
    addBucketSheet(wb, label(lang, 'شهري', 'Monthly', 'ماہانہ'), report.byMonth, lang);
  }
  if (report.byYear.length > 0) {
    addBucketSheet(wb, label(lang, 'سنوي', 'Yearly', 'سالانہ'), report.byYear, lang);
  }

  return wb;
}

export async function exportArchiveReportToExcel(
  report: ArchiveAggregatedReport,
  lang: ArchiveLanguage = 'ar'
): Promise<void> {
  const wb = await buildArchiveReportWorkbook(report, lang);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aleqfal-archive-report-${report.generatedAt.slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Builds a strictly HTML-escaped printable report document (used for hidden-iframe print/PDF). */
export function buildPrintableArchiveReportHtml(
  report: ArchiveAggregatedReport,
  lang: ArchiveLanguage = 'ar',
  activeTitle?: string
): string {
  const dir = lang === 'ar' || lang === 'ur' ? 'rtl' : 'ltr';
  const heading =
    activeTitle ||
    label(
      lang,
      'تقرير الأرشيف التاريخي الشامل — الإقفال | AL EQFAL',
      'Historical Archive Report — AL EQFAL',
      'تاریخی آرکائیو رپورٹ — الإقفال | AL EQFAL'
    );

  const renderRows = (rows: ArchiveReportBucketRow[]) =>
    rows
      .map(
        (r) => `<tr>
          <td>${escapeHtml(r.label)}${r.subLabel ? `<br/><small>${escapeHtml(r.subLabel)}</small>` : ''}</td>
          <td>${escapeHtml(r.archivesCount)}</td>
          <td>${escapeHtml(r.recordsCount)}</td>
          <td>${escapeHtml(formatAmount(r.totalSales, lang))}</td>
          <td>${escapeHtml(formatAmount(r.expenses, lang))}</td>
          <td>${escapeHtml(formatAmount(r.purchasesTotal, lang))}</td>
          <td>${escapeHtml(formatAmount(r.payrollNet, lang))}</td>
        </tr>`
      )
      .join('');

  const periodRange =
    report.filter.fromPeriod || report.filter.toPeriod
      ? `${report.filter.fromPeriod || '…'} → ${report.filter.toPeriod || '…'}`
      : label(lang, 'جميع الفترات', 'All Periods', 'تمام ادوار');

  return `<!doctype html>
<html lang="${escapeHtml(lang)}" dir="${dir}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(heading)}</title>
<style>
  body { font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif; color: #0B1B32; padding: 24px; font-size: 12px; }
  h1 { font-size: 18px; margin: 0 0 6px; }
  .meta { color: #475569; margin-bottom: 16px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 18px; }
  .kpi { border: 1px solid #DCE6FA; border-radius: 8px; padding: 10px; background: #F5F8FF; }
  .kpi-label { font-size: 10px; color: #475569; }
  .kpi-val { font-size: 15px; font-weight: 700; margin-top: 4px; }
  h2 { font-size: 14px; margin: 18px 0 8px; border-bottom: 1px solid #DCE6FA; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  th, td { border: 1px solid #DCE6FA; padding: 6px 8px; text-align: ${dir === 'rtl' ? 'right' : 'left'}; }
  th { background: #0B1B32; color: #fff; font-size: 11px; }
  small { color: #64748b; }
  @media print { body { padding: 8px; } }
</style>
</head>
<body>
  <h1>${escapeHtml(heading)}</h1>
  <div class="meta">${escapeHtml(label(lang, 'الفترة:', 'Period:', 'مدت:'))} ${escapeHtml(periodRange)} · ${escapeHtml(label(lang, 'تاريخ التوليد:', 'Generated:', 'تاریخ:'))} ${escapeHtml(report.generatedAt.slice(0, 19).replace('T', ' '))}</div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">${escapeHtml(label(lang, 'ملفات الأرشيف', 'Archive Files', 'فائلیں'))}</div><div class="kpi-val">${escapeHtml(report.matchedIndexesCount)}</div></div>
    <div class="kpi"><div class="kpi-label">${escapeHtml(label(lang, 'إجمالي السجلات', 'Total Records', 'کل ریکارڈز'))}</div><div class="kpi-val">${escapeHtml(report.totalRecords)}</div></div>
    <div class="kpi"><div class="kpi-label">${escapeHtml(label(lang, 'إجمالي المبيعات', 'Total Sales', 'کل سیلز'))}</div><div class="kpi-val">${escapeHtml(formatAmount(report.salesAndExpenses.totalSales, lang))}</div></div>
    <div class="kpi"><div class="kpi-label">${escapeHtml(label(lang, 'إجمالي المشتريات', 'Purchases Total', 'کل خریداری'))}</div><div class="kpi-val">${escapeHtml(formatAmount(report.purchases.total, lang))}</div></div>
  </div>
  ${
    report.byMonth.length > 0
      ? `<h2>${escapeHtml(label(lang, 'التفصيل الشهري', 'Monthly Breakdown', 'ماہانہ تفصیل'))}</h2>
         <table><thead><tr>
           <th>${escapeHtml(label(lang, 'الشهر', 'Month', 'مہینہ'))}</th>
           <th>${escapeHtml(label(lang, 'الأرشيفات', 'Files', 'فائلیں'))}</th>
           <th>${escapeHtml(label(lang, 'السجلات', 'Records', 'ریکارڈز'))}</th>
           <th>${escapeHtml(label(lang, 'المبيعات', 'Sales', 'سیلز'))}</th>
           <th>${escapeHtml(label(lang, 'المصروفات', 'Expenses', 'اخراجات'))}</th>
           <th>${escapeHtml(label(lang, 'المشتريات', 'Purchases', 'خریداری'))}</th>
           <th>${escapeHtml(label(lang, 'الرواتب', 'Payroll', 'تنخواہیں'))}</th>
         </tr></thead><tbody>${renderRows(report.byMonth)}</tbody></table>`
      : ''
  }
  ${
    report.byOrganization.length > 0
      ? `<h2>${escapeHtml(label(lang, 'حسب المؤسسة', 'By Organization', 'ادارے کے مطابق'))}</h2>
         <table><thead><tr>
           <th>${escapeHtml(label(lang, 'المؤسسة', 'Organization', 'ادارہ'))}</th>
           <th>${escapeHtml(label(lang, 'الأرشيفات', 'Files', 'فائلیں'))}</th>
           <th>${escapeHtml(label(lang, 'السجلات', 'Records', 'ریکارڈز'))}</th>
           <th>${escapeHtml(label(lang, 'المبيعات', 'Sales', 'سیلز'))}</th>
           <th>${escapeHtml(label(lang, 'المصروفات', 'Expenses', 'اخراجات'))}</th>
           <th>${escapeHtml(label(lang, 'المشتريات', 'Purchases', 'خریداری'))}</th>
           <th>${escapeHtml(label(lang, 'الرواتب', 'Payroll', 'تنخواہیں'))}</th>
         </tr></thead><tbody>${renderRows(report.byOrganization)}</tbody></table>`
      : ''
  }
</body>
</html>`;
}

/** Prints the report via a sandboxed hidden iframe (`srcdoc`, no scripts, NO `window.open` / `document.write`). */
export function printArchiveReport(
  report: ArchiveAggregatedReport,
  lang: ArchiveLanguage = 'ar',
  activeTitle?: string
): void {
  const html = buildPrintableArchiveReportHtml(report, lang, activeTitle);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';

  let printed = false;
  const triggerPrint = () => {
    if (printed) return;
    printed = true;
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 1500);
    }
  };

  iframe.onload = triggerPrint;
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  // Fallback if onload already fired synchronously or is skipped by the browser
  setTimeout(triggerPrint, 600);
}
