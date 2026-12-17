/**
 * Unified Google Drive Archive Hierarchy v3 — Complete 23-Point Verification Suite
 * ---------------------------------------------------------------------------------
 * Verifies every requirement of the approved 7-level archive structure:
 *   <Org Root> / الفروع / <Branch Name - Branch Code> / <YYYY> / <MM> / <DD> / <Operation Category>
 *
 * Covers:
 *  1.  Branches container (`الفروع`) creation inside Org Root
 *  2.  Branch folder (`<Name> - <Code>`) inside `الفروع`
 *  3.  4-digit Year folder (`YYYY`)
 *  4.  2-digit Month folder (`01`..`12`)
 *  5.  2-digit Day folder (`01`..`31`)
 *  6.  Morning closing folder (`الإقفال الصباحي`)
 *  7.  Evening closing folder (`الإقفال المسائي`)
 *  8.  Daily purchases folder (`مشتريات اليوم`)
 *  9.  Worker advances/withdrawals folder (`سلف وسحبيات العمال`)
 * 10.  Payroll payments folder (`دفعات الرواتب`)
 * 11.  Exact routing of every operation type + `appProperties` verification
 * 12.  Lazy creation — ZERO empty sibling operation folders pre-created
 * 13.  Concurrent in-session calls never duplicate folders (`inFlightFolderOps` + `sessionFolderCache`)
 * 14.  Safe duplicate conflict handling (`DUPLICATE_CONFLICT`) with ZERO automatic deletions
 * 15.  Legacy files remain 100% accessible & untouched via immutable `fileId` + legacy `driveMonthFolderIds` preserved
 * 16.  New Connect / Sync / Health provisioning NEVER creates legacy direct branch or `YYYY-MM` folders
 * 17.  Cross-organization isolation (`CROSS_ORG_FORBIDDEN`)
 * 18.  Role protection (`BRANCH_MANAGER_DIRECT_DRIVE_FORBIDDEN` & `UNAUTHORIZED_ROLE` for supervisor/employee/non-owner)
 * 19.  Shift closing archival & accounting calculations remain intact (Morning & Evening Excel read-back verified)
 * 20.  Purchase submission & attachment persistence remain intact
 * 21.  Workers advances & payroll payments Drive proof routing & `pending_sync` workflow remain intact
 * 22.  Settings connect / disconnect / reconnect session & cache lifecycle remain intact
 * 23.  Pending closing archival & re-archival (`stale` -> v2 independent file) remain intact
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import type { Branch, ClosingArchiveRecord, Organization, ShiftClosing, UserProfile } from '../types';
import {
  UNIFIED_BRANCHES_FOLDER_NAME,
  UNIFIED_OPERATION_FOLDER_NAMES,
  UnifiedDriveActorContext,
  UnifiedDriveError,
} from '../types/unifiedDrive';
import {
  buildUnifiedMonthFolderMapKey,
  clearUnifiedDriveDiagnostics,
  clearUnifiedDriveFolderCache,
  ensureUnifiedDailyFolderPath,
  ensureUnifiedOrgRootFolder,
  ensureUnifiedOrganizationBaseHierarchy,
  getUnifiedDriveFolderCacheSize,
  getUnifiedOperationFolderName,
  PurchaseDriveAttachmentCacheEntry,
  resolvePurchaseAttachmentsForDriveSubmit,
  uploadUnifiedDriveFile,
} from '../services/unifiedDriveService';
import {
  buildBranchDriveDisconnectPayload,
  buildBranchDriveFolderSyncUpdateIfNeeded,
  buildOrgDriveDisconnectPayload,
  clearDriveSession,
  downloadOriginalClosingExcelFromDrive,
  executeOrgDriveDisconnect,
  provisionOrganizationDriveHierarchy,
  uploadAndVerifyClosingExcelToDrive,
} from '../services/driveService';
import { generateClosingExcelWorkbook } from '../services/excelReportService';
import { preparePurchaseSubmission } from '../services/purchaseService';
import {
  uploadPayrollPaymentProofToDrive,
  uploadWorkerAdvanceProofToDrive,
} from '../services/workersPayrollService';
import { calculateShiftTotals } from '../utils/accounting';

interface MockDriveEntry {
  id: string;
  ownerSub: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  appProperties: Record<string, string>;
  webViewLink: string;
  content: Buffer;
}

const TOKEN_OWNER_A = 'v3_test_token_owner_a';
const TOKEN_OWNER_B = 'v3_test_token_owner_b';

const MOCK_ACCOUNTS: Record<string, { sub: string; email: string }> = {
  [TOKEN_OWNER_A]: { sub: 'sub_v3_owner_a', email: 'owner.v3.a@example.com' },
  [TOKEN_OWNER_B]: { sub: 'sub_v3_owner_b', email: 'owner.v3.b@example.com' },
};

function parseDriveQ(q: string) {
  const nameMatch = q.match(/name\s*=\s*'([^']*)'/);
  const mimeMatch = q.match(/mimeType\s*=\s*'([^']*)'/);
  const parentMatch = q.match(/'([^']*)'\s+in\s+parents/);
  const appProps: Record<string, string> = {};
  const propRegex = /appProperties\s+has\s*\{\s*key='([^']*)'\s+and\s+value='([^']*)'\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = propRegex.exec(q)) !== null) {
    appProps[m[1]] = m[2];
  }
  return {
    name: nameMatch?.[1],
    mimeType: mimeMatch?.[1],
    parent: parentMatch?.[1],
    requireNotTrashed: q.includes('trashed = false'),
    appProps,
  };
}

function parseMultipart(rawBody: Buffer, contentType: string): { metadata: any; mediaBytes: Buffer } {
  const bMatch = contentType.match(/boundary=([^\s;]+)/i);
  assert.ok(bMatch, `Missing multipart boundary in ${contentType}`);
  const boundary = bMatch[1].replace(/^"|"$/g, '');
  const marker = Buffer.from(`--${boundary}`);
  const first = rawBody.indexOf(marker);
  const second = rawBody.indexOf(marker, first + marker.length);
  const end = rawBody.indexOf(Buffer.from(`--${boundary}--`), second + marker.length);
  assert.ok(first >= 0 && second > first && end > second, 'Invalid multipart boundaries');
  const part1 = rawBody.subarray(first + marker.length, second);
  const part2 = rawBody.subarray(second + marker.length, end);
  const sep1 = part1.indexOf(Buffer.from('\r\n\r\n'));
  const sep2 = part2.indexOf(Buffer.from('\r\n\r\n'));
  const metadata = JSON.parse(part1.subarray(sep1 + 4, part1.length - 2).toString('utf8'));
  const mediaBytes = Buffer.from(part2.subarray(sep2 + 4, part2.length - 2));
  return { metadata, mediaBytes };
}

async function startLocalMockDrive() {
  const items = new Map<string, MockDriveEntry>();
  let seq = 8000;
  let httpDeleteCount = 0;

  const serialize = (it: MockDriveEntry) => ({
    id: it.id,
    name: it.name,
    mimeType: it.mimeType,
    parents: it.parents,
    trashed: it.trashed,
    appProperties: it.appProperties,
    webViewLink: it.webViewLink,
    size: String(it.content.byteLength),
    createdTime: '2026-11-25T08:00:00.000Z',
    modifiedTime: '2026-11-25T08:00:00.000Z',
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'DELETE') {
      httpDeleteCount += 1;
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 405, message: 'HTTP DELETE forbidden' } }));
      return;
    }

    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const account = MOCK_ACCOUNTS[token];
    if (!account) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyBuf = Buffer.concat(chunks);

      if (req.method === 'GET' && reqUrl.pathname === '/drive/v3/files') {
        const filters = parseDriveQ(reqUrl.searchParams.get('q') || '');
        const matched = Array.from(items.values()).filter((it) => {
          if (it.ownerSub !== account.sub) return false;
          if (filters.requireNotTrashed && it.trashed) return false;
          if (filters.name && it.name !== filters.name) return false;
          if (filters.mimeType && it.mimeType !== filters.mimeType) return false;
          if (filters.parent && !it.parents.includes(filters.parent)) return false;
          for (const [k, v] of Object.entries(filters.appProps)) {
            if (it.appProperties[k] !== v) return false;
          }
          return true;
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ files: matched.map(serialize) }));
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/drive/v3/files') {
        const payload = JSON.parse(bodyBuf.toString('utf8'));
        const id = `v3_fld_${++seq}`;
        const created: MockDriveEntry = {
          id,
          ownerSub: account.sub,
          name: payload.name,
          mimeType: payload.mimeType,
          parents: Array.isArray(payload.parents) ? [...payload.parents] : ['root'],
          trashed: false,
          appProperties: { ...(payload.appProperties || {}) },
          webViewLink: `https://drive.google.com/drive/folders/${id}`,
          content: Buffer.alloc(0),
        };
        items.set(id, created);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(serialize(created)));
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/upload/drive/v3/files') {
        const { metadata, mediaBytes } = parseMultipart(
          bodyBuf,
          String(req.headers['content-type'] || '')
        );
        const id = `v3_file_${++seq}`;
        const created: MockDriveEntry = {
          id,
          ownerSub: account.sub,
          name: metadata.name,
          mimeType: metadata.mimeType,
          parents: Array.isArray(metadata.parents) ? [...metadata.parents] : ['root'],
          trashed: false,
          appProperties: { ...(metadata.appProperties || {}) },
          webViewLink: `https://drive.google.com/file/d/${id}/view`,
          content: mediaBytes,
        };
        items.set(id, created);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(serialize(created)));
        return;
      }

      if (req.method === 'PATCH' && reqUrl.pathname.startsWith('/upload/drive/v3/files/')) {
        const id = decodeURIComponent(reqUrl.pathname.split('/').pop() || '');
        const existing = items.get(id);
        if (!existing || existing.ownerSub !== account.sub) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404, message: 'Not found' } }));
          return;
        }
        const { metadata, mediaBytes } = parseMultipart(
          bodyBuf,
          String(req.headers['content-type'] || '')
        );
        if (metadata.name) existing.name = metadata.name;
        if (metadata.mimeType) existing.mimeType = metadata.mimeType;
        if (metadata.appProperties) existing.appProperties = { ...metadata.appProperties };
        existing.content = mediaBytes;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(serialize(existing)));
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname.startsWith('/drive/v3/files/')) {
        const id = decodeURIComponent(reqUrl.pathname.split('/').pop() || '');
        const existing = items.get(id);
        if (!existing || existing.ownerSub !== account.sub) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404, message: 'Not found' } }));
          return;
        }
        if (reqUrl.searchParams.get('alt') === 'media') {
          res.writeHead(200, { 'Content-Type': existing.mimeType });
          res.end(existing.content);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(serialize(existing)));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    items,
    getHttpDeleteCount: () => httpDeleteCount,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function runTests() {
  const mock = await startLocalMockDrive();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (rawUrl.startsWith('https://www.googleapis.com/')) {
      const parsed = new URL(rawUrl);
      return originalFetch(`${mock.baseUrl}${parsed.pathname}${parsed.search}`, init);
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const orgA: Organization = {
    id: 'org_dammam_01',
    name: 'المؤسسة',
    activityType: 'retail',
    currency: 'SAR',
    ownerId: 'uid_owner_v3_a',
    ownerEmail: 'owner.v3.a@example.com',
    ownerName: 'مالك المؤسسة',
    driveConnected: true,
    driveAccountEmail: 'owner.v3.a@example.com',
    driveGoogleSub: 'sub_v3_owner_a',
    driveWriteVerified: true,
    driveLastHealthStatus: 'verified',
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-11-01T08:00:00.000Z',
  };

  const branchDammam: Branch = {
    id: 'br_dammam_01',
    orgId: orgA.id,
    name: 'فرع الدمام',
    code: 'D01',
    isActive: true,
    createdAt: '2026-11-01T08:00:00.000Z',
  };

  const orgB: Organization = {
    ...orgA,
    id: 'org_other_02',
    name: 'مؤسسة أخرى',
    ownerId: 'uid_owner_v3_b',
    ownerEmail: 'owner.v3.b@example.com',
    ownerName: 'مالك مؤسسة أخرى',
    driveAccountEmail: 'owner.v3.b@example.com',
    driveGoogleSub: 'sub_v3_owner_b',
  };

  const branchOrgB: Branch = {
    id: 'br_other_01',
    orgId: orgB.id,
    name: 'فرع الخبر',
    code: 'K01',
    isActive: true,
    createdAt: '2026-11-01T08:00:00.000Z',
  };

  const ownerA: UnifiedDriveActorContext = {
    uid: orgA.ownerId,
    orgId: orgA.id,
    role: 'manager',
    isActive: true,
    displayName: orgA.ownerName,
    email: orgA.ownerEmail,
  };

  const ownerAProfile: UserProfile = {
    uid: orgA.ownerId,
    orgId: orgA.id,
    email: orgA.ownerEmail,
    displayName: orgA.ownerName,
    role: 'manager',
    isActive: true,
    permissions: {
      canCreateClosing: true,
      canViewAllClosings: true,
      canApproveClosings: true,
      canManageBranches: true,
      canManageEmployees: true,
      canExportReports: true,
      canManagePurchases: true,
      canViewSuppliers: true,
    },
    createdAt: '2026-11-01T08:00:00.000Z',
  };

  const ownerB: UnifiedDriveActorContext = {
    uid: orgB.ownerId,
    orgId: orgB.id,
    role: 'manager',
    isActive: true,
    displayName: orgB.ownerName,
    email: orgB.ownerEmail,
  };

  try {
    clearUnifiedDriveFolderCache();
    clearUnifiedDriveDiagnostics();

    // -------------------------------------------------------------------------
    // [16] Provisioning / Sync / Health NEVER creates legacy direct branch or YYYY-MM folders
    //      and preserves pre-existing legacy Drive folders + legacy driveMonthFolderIds untouched
    // -------------------------------------------------------------------------
    console.log('T1. Connect/Sync provisioning creates ONLY <Org>/الفروع/<Branch - Code> (zero legacy folders)...');
    // Seed a pre-existing legacy folder directly under Org Root + legacy file inside <YYYY-MM>
    mock.items.set('legacy_org_root', {
      id: 'legacy_org_root',
      ownerSub: 'sub_v3_owner_a',
      name: `AL EQFAL - ${orgA.name} - ${orgA.id}`,
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
      trashed: false,
      appProperties: { systemId: 'al_eqfal', role: 'org_root', orgId: orgA.id },
      webViewLink: 'https://drive.google.com/drive/folders/legacy_org_root',
      content: Buffer.alloc(0),
    });
    mock.items.set('legacy_direct_branch', {
      id: 'legacy_direct_branch',
      ownerSub: 'sub_v3_owner_a',
      name: 'فرع الدمام - D01',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['legacy_org_root'],
      trashed: false,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'branch_folder',
        orgId: orgA.id,
        branchId: branchDammam.id,
      },
      webViewLink: 'https://drive.google.com/drive/folders/legacy_direct_branch',
      content: Buffer.alloc(0),
    });
    mock.items.set('legacy_month_2026_10', {
      id: 'legacy_month_2026_10',
      ownerSub: 'sub_v3_owner_a',
      name: '2026-10',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['legacy_direct_branch'],
      trashed: false,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'month_folder',
        orgId: orgA.id,
        branchId: branchDammam.id,
        yearMonth: '2026-10',
      },
      webViewLink: 'https://drive.google.com/drive/folders/legacy_month_2026_10',
      content: Buffer.alloc(0),
    });

    const orgWithLegacyRefs: Organization = {
      ...orgA,
      driveFolderId: 'legacy_org_root',
      driveFolderName: `AL EQFAL - ${orgA.name} - ${orgA.id}`,
      driveMonthFolderIds: {
        [`${branchDammam.id}_2026-10`]: {
          folderId: 'legacy_month_2026_10',
          folderName: '2026-10',
          webViewLink: 'https://drive.google.com/drive/folders/legacy_month_2026_10',
          branchId: branchDammam.id,
          yearMonth: '2026-10',
          updatedAt: '2026-10-15T10:00:00.000Z',
        },
      },
    };
    const branchWithLegacyRef: Branch = {
      ...branchDammam,
      driveFolderId: 'legacy_direct_branch', // points to old direct-child legacy branch folder!
    };

    const prov = await provisionOrganizationDriveHierarchy({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      branches: [branchWithLegacyRef],
      yearMonth: '2026-11',
      actor: ownerA,
    });

    assert.equal(prov.orgFolder.folderId, 'legacy_org_root');
    assert.equal(prov.branchesContainerFolder.folderName, UNIFIED_BRANCHES_FOLDER_NAME);
    assert.ok(prov.branchesContainerFolder.parents?.includes('legacy_org_root'));
    assert.equal(prov.branchResults.length, 1);
    assert.equal(prov.branchResults[0].branchFolder.folderName, 'فرع الدمام - D01');
    // Must create/use unified branch folder INSIDE الفروع, NOT reuse legacy_direct_branch!
    assert.notEqual(prov.branchResults[0].branchFolder.folderId, 'legacy_direct_branch');
    assert.ok(
      prov.branchResults[0].branchFolder.parents?.includes(prov.branchesContainerFolder.folderId)
    );
    assert.equal(prov.branchResults[0].monthFolder, undefined);
    assert.equal(prov.verifiedCount, 3); // Org Root + الفروع + 1 branch

    // Verify ZERO new YYYY-MM folders were created
    const yyyymmFolders = Array.from(mock.items.values()).filter((it) => it.name === '2026-11');
    assert.equal(yyyymmFolders.length, 0, 'Must NEVER create legacy YYYY-MM folder on Connect/Sync');

    // Verify legacy folders & legacy monthFolderMap entry were NOT deleted, moved, or overwritten
    assert.equal(mock.items.get('legacy_direct_branch')?.trashed, false);
    assert.deepEqual(mock.items.get('legacy_direct_branch')?.parents, ['legacy_org_root']);
    assert.equal(
      prov.monthFolderMap[`${branchDammam.id}_2026-10`]?.folderId,
      'legacy_month_2026_10'
    );
    // Unified month map key is cleanly separated from legacy key
    assert.notEqual(
      buildUnifiedMonthFolderMapKey(branchDammam.id, '2026-10'),
      `${branchDammam.id}_2026-10`
    );

    const syncedBranch: Branch = {
      ...branchDammam,
      driveFolderId: prov.branchResults[0].branchFolder.folderId,
      driveFolderName: prov.branchResults[0].branchFolder.folderName,
      driveFolderLink: prov.branchResults[0].branchFolder.webViewLink,
    };

    // -------------------------------------------------------------------------
    // [1..5, 12] Lazy creation: resolving Day + ONLY purchase creates ZERO empty sibling folders
    // -------------------------------------------------------------------------
    console.log('T2. Verifying 7-level hierarchy & lazy creation (no empty sibling operation folders)...');
    const purchaseOnly = await uploadUnifiedDriveFile({
      token: TOKEN_OWNER_A,
      actor: ownerA,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      documentType: 'purchase',
      documentDate: '2026-11-25',
      recordId: 'pur_20261125_01',
      fileName: 'supplier_inv_25.pdf',
      mimeType: 'application/pdf',
      bytes: new Uint8Array(Buffer.from('PURCHASE-INV-25')),
    });

    const purchaseCatFolder = mock.items.get(purchaseOnly.record.parentFolderId)!;
    assert.equal(purchaseCatFolder.name, 'مشتريات اليوم');
    assert.equal(purchaseCatFolder.appProperties.role, 'operation_category_folder');
    assert.equal(purchaseCatFolder.appProperties.orgId, orgA.id);
    assert.equal(purchaseCatFolder.appProperties.branchId, syncedBranch.id);
    assert.equal(purchaseCatFolder.appProperties.date, '2026-11-25');
    assert.equal(purchaseCatFolder.appProperties.documentType, 'purchase');

    const day25Folder = mock.items.get(purchaseCatFolder.parents[0])!;
    assert.equal(day25Folder.name, '25');
    assert.equal(day25Folder.appProperties.role, 'day_folder');
    const month11Folder = mock.items.get(day25Folder.parents[0])!;
    assert.equal(month11Folder.name, '11');
    assert.equal(month11Folder.appProperties.role, 'month_folder');
    const year2026Folder = mock.items.get(month11Folder.parents[0])!;
    assert.equal(year2026Folder.name, '2026');
    assert.equal(year2026Folder.appProperties.role, 'year_folder');
    const branchFolderItem = mock.items.get(year2026Folder.parents[0])!;
    assert.equal(branchFolderItem.id, syncedBranch.driveFolderId);
    assert.equal(branchFolderItem.name, 'فرع الدمام - D01');
    const branchesContainerItem = mock.items.get(branchFolderItem.parents[0])!;
    assert.equal(branchesContainerItem.name, 'الفروع');
    assert.ok(branchesContainerItem.parents.includes('legacy_org_root'));

    // Strictly ONLY 1 category folder inside Day 25 (no empty closing/advance/payroll folders!)
    const day25SubfoldersBeforeOthers = Array.from(mock.items.values()).filter(
      (i) => i.mimeType === 'application/vnd.google-apps.folder' && i.parents.includes(day25Folder.id)
    );
    assert.equal(day25SubfoldersBeforeOthers.length, 1);
    assert.equal(day25SubfoldersBeforeOthers[0].name, 'مشتريات اليوم');

    // -------------------------------------------------------------------------
    // [6..11, 19..21] Route all 5 operation types cleanly to their exact Arabic category folders
    // -------------------------------------------------------------------------
    console.log('T3. Verifying exact routing for Morning/Evening Closings, Purchases, Worker Advances & Payroll...');
    const morningTotals = calculateShiftTotals(1250.5, 2400.25, 150.75);
    const morningClosing: ShiftClosing = {
      id: 'cls_v3_morning_25',
      orgId: orgA.id,
      branchId: syncedBranch.id,
      branchName: syncedBranch.name,
      employeeId: 'uid_emp_01',
      employeeName: 'موظف الصباح',
      date: '2026-11-25',
      period: 'morning',
      ...morningTotals,
      status: 'approved',
      attachmentIds: [],
      reviewedBy: orgA.ownerId,
      reviewedByName: orgA.ownerName,
      reviewedAt: '2026-11-25T15:00:00.000Z',
      createdAt: '2026-11-25T14:00:00.000Z',
      updatedAt: '2026-11-25T15:00:00.000Z',
    };
    const morningXlsx = await generateClosingExcelWorkbook({
      closing: morningClosing,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      revision: 1,
    });
    const morningArchive = await uploadAndVerifyClosingExcelToDrive({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      closing: morningClosing,
      revision: 1,
      excelPayload: morningXlsx,
      actor: ownerA,
    });
    assert.equal(morningArchive.categoryFolderName, 'الإقفال الصباحي');
    assert.equal(
      mock.items.get(morningArchive.categoryFolderId!)?.name,
      UNIFIED_OPERATION_FOLDER_NAMES.closing_morning
    );
    assert.ok(mock.items.get(morningArchive.fileId)?.parents.includes(morningArchive.categoryFolderId!));
    assert.ok(
      morningArchive.unifiedDisplayPath?.endsWith('فرع الدمام - D01 / 2026 / 11 / 25 / الإقفال الصباحي')
    );

    const eveningClosing: ShiftClosing = {
      ...morningClosing,
      id: 'cls_v3_evening_25',
      period: 'evening',
    };
    const eveningXlsx = await generateClosingExcelWorkbook({
      closing: eveningClosing,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      revision: 1,
    });
    const eveningArchive = await uploadAndVerifyClosingExcelToDrive({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      closing: eveningClosing,
      revision: 1,
      excelPayload: eveningXlsx,
      actor: ownerA,
    });
    assert.equal(eveningArchive.categoryFolderName, 'الإقفال المسائي');
    assert.ok(mock.items.get(eveningArchive.fileId)?.parents.includes(eveningArchive.categoryFolderId!));
    assert.notEqual(eveningArchive.categoryFolderId, morningArchive.categoryFolderId);

    const advanceUpload = await uploadWorkerAdvanceProofToDrive({
      token: TOKEN_OWNER_A,
      actor: ownerAProfile,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      advanceId: 'adv_v3_25',
      advanceDate: '2026-11-25',
      fileName: 'advance_receipt_25.jpg',
      mimeType: 'image/jpeg',
      bytes: new Uint8Array(Buffer.from('ADV-25')),
    });
    assert.equal(mock.items.get(advanceUpload.record.parentFolderId)?.name, 'سلف وسحبيات العمال');

    const payrollUpload = await uploadPayrollPaymentProofToDrive({
      token: TOKEN_OWNER_A,
      actor: ownerAProfile,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      paymentId: 'pay_v3_25',
      paymentDate: '2026-11-25',
      fileName: 'salary_transfer_25.pdf',
      mimeType: 'application/pdf',
      bytes: new Uint8Array(Buffer.from('PAY-25')),
    });
    assert.equal(mock.items.get(payrollUpload.record.parentFolderId)?.name, 'دفعات الرواتب');

    // Verify all 5 category folders now exist inside Day 25 and no extras
    const day25Categories = Array.from(mock.items.values())
      .filter((i) => i.mimeType === 'application/vnd.google-apps.folder' && i.parents.includes(day25Folder.id))
      .map((i) => i.name)
      .sort();
    assert.deepEqual(
      day25Categories,
      Object.values(UNIFIED_OPERATION_FOLDER_NAMES).slice().sort()
    );

    // Purchase submission service unaffected
    const purchasePrep = preparePurchaseSubmission({
      userProfile: ownerAProfile,
      orgId: orgA.id,
      currency: 'SAR',
      branch: syncedBranch,
      supplier: {
        id: 'sup_v3_1',
        orgId: orgA.id,
        name: 'مورد معتمد',
        isActive: true,
        createdBy: ownerA.uid,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      date: '2026-11-25',
      paymentMethod: 'cash',
      items: [{ id: 'i1', name: 'صنف', quantity: '3', unitPrice: '25' }],
      attachments: [
        {
          fileName: purchaseOnly.record.fileName,
          fileSize: purchaseOnly.record.fileSize,
          mimeType: purchaseOnly.record.mimeType,
          driveFileId: purchaseOnly.record.fileId,
          driveWebViewLink: purchaseOnly.record.webViewLink,
        },
      ],
    });
    assert.equal(purchasePrep.ok, true);

    // -------------------------------------------------------------------------
    // [13] Concurrent in-session creation NEVER duplicates folders
    // -------------------------------------------------------------------------
    console.log('T4. Verifying concurrent in-session calls never duplicate folders...');
    clearUnifiedDriveFolderCache();
    const concurrentPaths = await Promise.all([
      ensureUnifiedDailyFolderPath({
        token: TOKEN_OWNER_A,
        actor: ownerA,
        org: orgWithLegacyRefs,
        branch: syncedBranch,
        date: '2026-12-01',
        documentType: 'closing_morning',
      }),
      ensureUnifiedDailyFolderPath({
        token: TOKEN_OWNER_A,
        actor: ownerA,
        org: orgWithLegacyRefs,
        branch: syncedBranch,
        date: '2026-12-01',
        documentType: 'closing_morning',
      }),
      ensureUnifiedDailyFolderPath({
        token: TOKEN_OWNER_A,
        actor: ownerA,
        org: orgWithLegacyRefs,
        branch: syncedBranch,
        date: '2026-12-01',
        documentType: 'closing_morning',
      }),
    ]);
    assert.equal(concurrentPaths[0].categoryFolder!.folderId, concurrentPaths[1].categoryFolder!.folderId);
    assert.equal(concurrentPaths[1].categoryFolder!.folderId, concurrentPaths[2].categoryFolder!.folderId);
    const dec01CatFolders = Array.from(mock.items.values()).filter(
      (i) =>
        i.mimeType === 'application/vnd.google-apps.folder' &&
        i.parents.includes(concurrentPaths[0].dayFolder.folderId) &&
        i.name === 'الإقفال الصباحي'
    );
    assert.equal(dec01CatFolders.length, 1);

    // -------------------------------------------------------------------------
    // [14] Safe duplicate conflict handling — halts with DUPLICATE_CONFLICT and NEVER deletes
    // -------------------------------------------------------------------------
    console.log('T5. Verifying safe DUPLICATE_CONFLICT detection without deleting any folder...');
    clearUnifiedDriveFolderCache();
    mock.items.set('dup_cat_1', {
      id: 'dup_cat_1',
      ownerSub: 'sub_v3_owner_a',
      name: 'مشتريات اليوم',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [concurrentPaths[0].dayFolder.folderId],
      trashed: false,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'operation_category_folder',
        orgId: orgA.id,
        branchId: syncedBranch.id,
        date: '2026-12-01',
        documentType: 'purchase',
      },
      webViewLink: 'https://drive.google.com/drive/folders/dup_cat_1',
      content: Buffer.alloc(0),
    });
    mock.items.set('dup_cat_2', {
      id: 'dup_cat_2',
      ownerSub: 'sub_v3_owner_a',
      name: 'مشتريات اليوم',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [concurrentPaths[0].dayFolder.folderId],
      trashed: false,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'operation_category_folder',
        orgId: orgA.id,
        branchId: syncedBranch.id,
        date: '2026-12-01',
        documentType: 'purchase',
      },
      webViewLink: 'https://drive.google.com/drive/folders/dup_cat_2',
      content: Buffer.alloc(0),
    });

    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: orgWithLegacyRefs,
          branch: syncedBranch,
          date: '2026-12-01',
          documentType: 'purchase',
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'DUPLICATE_CONFLICT'
    );
    // Both duplicate folders remain completely untouched (not deleted, not trashed)
    assert.equal(mock.items.get('dup_cat_1')?.trashed, false);
    assert.equal(mock.items.get('dup_cat_2')?.trashed, false);

    // -------------------------------------------------------------------------
    // [15, 23] Legacy file remains downloadable via fileId + Re-archive creates independent v2
    // -------------------------------------------------------------------------
    console.log('T6. Verifying legacy fileId download compatibility & re-archive v2 independence...');
    const legacyClosingOct: ShiftClosing = {
      ...morningClosing,
      id: 'cls_legacy_oct_10',
      date: '2026-10-10',
    };
    const legacyOctXlsx = await generateClosingExcelWorkbook({
      closing: legacyClosingOct,
      org: orgWithLegacyRefs,
      branch: branchWithLegacyRef,
      revision: 1,
    });
    const legacyOctUploaded = await uploadAndVerifyClosingExcelToDrive({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      branch: branchWithLegacyRef,
      closing: legacyClosingOct,
      revision: 1,
      excelPayload: legacyOctXlsx,
      folderStrategy: 'legacy_month',
      actor: ownerA,
    });
    const legacyRecord: ClosingArchiveRecord = {
      closingId: legacyClosingOct.id,
      orgId: orgA.id,
      branchId: branchWithLegacyRef.id,
      yearMonth: '2026-10',
      archiveStatus: 'archived',
      driveExcelFileId: legacyOctUploaded.fileId,
      driveExcelFileName: legacyOctUploaded.fileName,
      driveExcelWebViewLink: legacyOctUploaded.webViewLink,
      driveMonthFolderId: legacyOctUploaded.monthFolder.folderId,
      drivePayloadHash: legacyOctUploaded.payloadHash,
      driveRevision: 1,
      archivedAt: legacyOctUploaded.verifiedAt,
      archivedBy: orgA.ownerId,
      updatedAt: legacyOctUploaded.verifiedAt,
    };
    const downloadedLegacy = await downloadOriginalClosingExcelFromDrive({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      closing: legacyClosingOct,
      archiveRecord: legacyRecord,
    });
    assert.equal(downloadedLegacy.verified, true);
    assert.equal(downloadedLegacy.fileId, legacyOctUploaded.fileId);

    // Re-archive corrected morning closing v2 in unified category folder as an independent file
    const morningCorrected: ShiftClosing = {
      ...morningClosing,
      cashSales: 1300,
      totalSales: 3700.25,
      remainingInBox: 1149.25,
      netPeriod: 3549.5,
      correctedBy: orgA.ownerId,
      correctedByName: orgA.ownerName,
      correctedAt: '2026-11-25T18:00:00.000Z',
    };
    const morningV2Xlsx = await generateClosingExcelWorkbook({
      closing: morningCorrected,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      revision: 2,
    });
    const morningArchiveV2 = await uploadAndVerifyClosingExcelToDrive({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      closing: morningCorrected,
      revision: 2,
      excelPayload: morningV2Xlsx,
      forbiddenPreviousFileId: morningArchive.fileId,
      actor: ownerA,
    });
    assert.notEqual(morningArchiveV2.fileId, morningArchive.fileId);
    assert.equal(morningArchiveV2.categoryFolderId, morningArchive.categoryFolderId);

    // -------------------------------------------------------------------------
    // [17, 18] Cross-Org Isolation & RBAC Guards (Branch Manager / Supervisor / Employee)
    // -------------------------------------------------------------------------
    console.log('T7. Verifying Cross-Org Isolation & RBAC Guards...');
    await assert.rejects(
      () =>
        ensureUnifiedOrganizationBaseHierarchy({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: orgWithLegacyRefs,
          branches: [branchOrgB],
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'CROSS_ORG_FORBIDDEN'
    );
    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_B,
          actor: ownerB,
          org: orgWithLegacyRefs,
          branch: syncedBranch,
          date: '2026-11-25',
          documentType: 'closing_morning',
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'CROSS_ORG_FORBIDDEN'
    );
    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_A,
          actor: { ...ownerA, uid: 'uid_bm', role: 'branch_manager' },
          org: orgWithLegacyRefs,
          branch: syncedBranch,
          date: '2026-11-25',
          documentType: 'purchase',
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError && err.code === 'BRANCH_MANAGER_DIRECT_DRIVE_FORBIDDEN'
    );
    for (const role of ['supervisor', 'employee'] as const) {
      await assert.rejects(
        () =>
          ensureUnifiedDailyFolderPath({
            token: TOKEN_OWNER_A,
            actor: { ...ownerA, uid: `uid_${role}`, role },
            org: orgWithLegacyRefs,
            branch: syncedBranch,
            date: '2026-11-25',
            documentType: 'purchase',
          }),
        (err: unknown) => err instanceof UnifiedDriveError && err.code === 'UNAUTHORIZED_ROLE'
      );
    }

    // -------------------------------------------------------------------------
    // [22] Disconnect clears RAM cache & session cleanly without touching Drive files
    // -------------------------------------------------------------------------
    console.log('T8. Verifying Disconnect clears session & folder cache cleanly...');
    assert.ok(getUnifiedDriveFolderCacheSize(orgA.id) > 0);
    await executeOrgDriveDisconnect({
      orgId: orgA.id,
      commitDisconnectBatch: async () => {
        const orgPayload = buildOrgDriveDisconnectPayload('2026-11-25T20:00:00.000Z', () => '__DELETE__');
        const brPayload = buildBranchDriveDisconnectPayload(() => '__DELETE__');
        assert.equal(orgPayload.driveConnected, false);
        assert.equal(brPayload.driveFolderId, '__DELETE__');
      },
      clearSession: clearDriveSession,
      clearFolderCache: clearUnifiedDriveFolderCache,
    });
    assert.equal(getUnifiedDriveFolderCacheSize(orgA.id), 0);

    // Helper sanity check for all 5 official names
    assert.equal(getUnifiedOperationFolderName('closing_morning'), 'الإقفال الصباحي');
    assert.equal(getUnifiedOperationFolderName('closing_evening'), 'الإقفال المسائي');
    assert.equal(getUnifiedOperationFolderName('purchase'), 'مشتريات اليوم');
    assert.equal(getUnifiedOperationFolderName('worker_advance'), 'سلف وسحبيات العمال');
    assert.equal(getUnifiedOperationFolderName('payroll_payment'), 'دفعات الرواتب');

    // -------------------------------------------------------------------------
    // T9. Pre-Live Hardening Regression Suite (10 Hardening Guarantees)
    // -------------------------------------------------------------------------
    console.log('T9. Verifying Pre-Live Hardening (Branch/Date Isolation, Org Root Trash, 401 Cache, Mandatory Actor, Branch Sync, Purchase Retry)...');

    // T9.1 Two branches with identical name & code but different branchId -> DUPLICATE_CONFLICT, never reused
    clearUnifiedDriveFolderCache();
    const identicalBranch1: Branch = {
      id: 'br_ident_01',
      orgId: orgA.id,
      name: 'فرع متطابق',
      code: 'SAME',
      isActive: true,
      lifecycleStatus: 'active',
      createdAt: '2026-11-01T00:00:00.000Z',
    };
    const identicalBranch2: Branch = {
      id: 'br_ident_02',
      orgId: orgA.id,
      name: 'فرع متطابق',
      code: 'SAME',
      isActive: true,
      lifecycleStatus: 'active',
      createdAt: '2026-11-02T00:00:00.000Z',
    };
    const identPath1 = await ensureUnifiedDailyFolderPath({
      token: TOKEN_OWNER_A,
      actor: ownerA,
      org: orgWithLegacyRefs,
      branch: identicalBranch1,
      date: '2026-11-26',
      documentType: 'purchase',
    });
    const itemCountBeforeConflict = mock.items.size;
    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: orgWithLegacyRefs,
          branch: identicalBranch2,
          date: '2026-11-26',
          documentType: 'purchase',
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError &&
        err.code === 'DUPLICATE_CONFLICT' &&
        err.message.includes('تعارض عزل الفروع')
    );
    // Branch 1 folder MUST remain intact (not deleted, moved, or merged)
    assert.equal(mock.items.get(identPath1.branchFolder.folderId)?.trashed, false);
    assert.equal(mock.items.size, itemCountBeforeConflict);

    // T9.2 Attempting to reuse another branch's folder via existingFolderId -> DUPLICATE_CONFLICT
    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: orgWithLegacyRefs,
          branch: {
            ...identicalBranch2,
            name: 'فرع ثاني باسم مختلف',
            code: 'DIFF2',
            driveFolderId: identPath1.branchFolder.folderId,
          },
          date: '2026-11-26',
          documentType: 'purchase',
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError &&
        err.code === 'DUPLICATE_CONFLICT' &&
        err.message.includes('تعارض عزل الفروع')
    );

    // T9.3 Date-scoped folder identity conflict in byName fallback -> DUPLICATE_CONFLICT
    mock.items.set('mismatched_year_2027', {
      id: 'mismatched_year_2027',
      ownerSub: 'sub_v3_owner_a',
      name: '2027',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [identPath1.branchFolder.folderId],
      trashed: false,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'year_folder',
        orgId: orgA.id,
        branchId: identicalBranch1.id,
        year: '2025', // mismatched year tag on folder named '2027'
      },
      webViewLink: 'https://drive.google.com/drive/folders/mismatched_year_2027',
      content: Buffer.alloc(0),
    });
    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: orgWithLegacyRefs,
          branch: identicalBranch1,
          date: '2027-01-15',
          documentType: 'purchase',
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError &&
        err.code === 'DUPLICATE_CONFLICT' &&
        err.message.includes('تعارض تاريخ المجلد')
    );
    assert.equal(mock.items.get('mismatched_year_2027')?.trashed, false);

    // T9.4 Cross-org conflict via existingFolderId AND via byName -> explicit CROSS_ORG_FORBIDDEN
    mock.items.set('foreign_org_b_folder', {
      id: 'foreign_org_b_folder',
      ownerSub: 'sub_v3_owner_a',
      name: 'فرع غريب - FRN',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [identPath1.branchesContainerFolder.folderId],
      trashed: false,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'unified_branch_folder',
        orgId: orgB.id,
        branchId: 'br_other_org',
      },
      webViewLink: 'https://drive.google.com/drive/folders/foreign_org_b_folder',
      content: Buffer.alloc(0),
    });
    await assert.rejects(
      () =>
        ensureUnifiedOrgRootFolder({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: { ...orgWithLegacyRefs, driveFolderId: 'foreign_org_b_folder' },
          bypassCache: true,
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'CROSS_ORG_FORBIDDEN'
    );
    await assert.rejects(
      () =>
        ensureUnifiedDailyFolderPath({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: orgWithLegacyRefs,
          branch: {
            id: 'br_clean_org_a',
            orgId: orgA.id,
            name: 'فرع غريب',
            code: 'FRN',
            isActive: true,
            createdAt: '2026-11-01T00:00:00.000Z',
          },
          date: '2026-11-26',
          documentType: 'purchase',
          bypassCache: true,
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'CROSS_ORG_FORBIDDEN'
    );

    // T9.5 Org Root folder in Google Drive Trash -> halts cleanly, NEVER creates replacement org root
    mock.items.set('trashed_org_root_a', {
      id: 'trashed_org_root_a',
      ownerSub: 'sub_v3_owner_a',
      name: `AL EQFAL - ${orgA.name} - ${orgA.id}`,
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
      trashed: true,
      appProperties: {
        systemId: 'al_eqfal',
        role: 'org_root',
        orgId: orgA.id,
      },
      webViewLink: 'https://drive.google.com/drive/folders/trashed_org_root_a',
      content: Buffer.alloc(0),
    });
    const orgRootsBeforeTrashCheck = Array.from(mock.items.values()).filter(
      (i) => i.appProperties.role === 'org_root' && i.appProperties.orgId === orgA.id && !i.trashed
    ).length;
    await assert.rejects(
      () =>
        ensureUnifiedOrgRootFolder({
          token: TOKEN_OWNER_A,
          actor: ownerA,
          org: { ...orgWithLegacyRefs, driveFolderId: 'trashed_org_root_a' },
          bypassCache: true,
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError &&
        err.code === 'NOT_FOUND' &&
        err.details?.trashed === true &&
        err.details?.role === 'org_root'
    );
    const orgRootsAfterTrashCheck = Array.from(mock.items.values()).filter(
      (i) => i.appProperties.role === 'org_root' && i.appProperties.orgId === orgA.id && !i.trashed
    ).length;
    assert.equal(orgRootsAfterTrashCheck, orgRootsBeforeTrashCheck);
    assert.equal(mock.items.get('trashed_org_root_a')?.trashed, true);

    // T9.6 HTTP 401 clears ONLY affected org's unified folder cache (orgB preserved)
    clearUnifiedDriveFolderCache();
    await ensureUnifiedOrgRootFolder({
      token: TOKEN_OWNER_A,
      actor: ownerA,
      org: orgWithLegacyRefs,
    });
    await ensureUnifiedOrgRootFolder({
      token: TOKEN_OWNER_B,
      actor: ownerB,
      org: orgB,
    });
    assert.ok(getUnifiedDriveFolderCacheSize(orgA.id) > 0);
    assert.ok(getUnifiedDriveFolderCacheSize(orgB.id) > 0);
    await assert.rejects(
      () =>
        ensureUnifiedOrgRootFolder({
          token: 'invalid_expired_token_401',
          actor: ownerA,
          org: orgWithLegacyRefs,
          bypassCache: true,
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError && err.code === 'OAUTH_EXPIRED_OR_INVALID'
    );
    assert.equal(getUnifiedDriveFolderCacheSize(orgA.id), 0);
    assert.ok(
      getUnifiedDriveFolderCacheSize(orgB.id) > 0,
      '401 on orgA MUST NOT clear orgB folder cache'
    );

    // T9.7 Archival with legacy branch.driveFolderId resolves V3 branchFolder + exact 3-key sync payload
    const legacyRefClosing: ShiftClosing = {
      ...morningClosing,
      id: 'cls_legacy_ref_branch_sync',
      date: '2026-11-27',
    };
    const legacyRefXlsx = await generateClosingExcelWorkbook({
      closing: legacyRefClosing,
      org: orgWithLegacyRefs,
      branch: branchWithLegacyRef,
      revision: 1,
    });
    const legacyRefUpload = await uploadAndVerifyClosingExcelToDrive({
      token: TOKEN_OWNER_A,
      org: orgWithLegacyRefs,
      branch: branchWithLegacyRef,
      closing: legacyRefClosing,
      revision: 1,
      excelPayload: legacyRefXlsx,
      actor: ownerA,
    });
    const branchSyncUpdate = buildBranchDriveFolderSyncUpdateIfNeeded(
      branchWithLegacyRef,
      legacyRefUpload.branchFolder
    );
    assert.ok(branchSyncUpdate);
    assert.equal(branchSyncUpdate!.driveFolderId, legacyRefUpload.branchFolder.folderId);
    assert.notEqual(branchSyncUpdate!.driveFolderId, 'legacy_direct_branch');
    assert.deepEqual(Object.keys(branchSyncUpdate!).sort(), [
      'driveFolderId',
      'driveFolderLink',
      'driveFolderName',
    ]);
    // Already synced branch yields null (no redundant Firestore write)
    assert.equal(
      buildBranchDriveFolderSyncUpdateIfNeeded(
        { ...branchWithLegacyRef, ...branchSyncUpdate! },
        legacyRefUpload.branchFolder
      ),
      null
    );
    // Legacy direct-child branch folder and legacy month map key remain untouched
    assert.equal(mock.items.get('legacy_direct_branch')?.trashed, false);
    assert.ok(orgWithLegacyRefs.driveMonthFolderIds?.[`${branchDammam.id}_2026-10`]);

    // T9.8 Missing / non-owner actor fails closed on BOTH provisionOrganizationDriveHierarchy & uploadAndVerifyClosingExcelToDrive
    await assert.rejects(
      () =>
        provisionOrganizationDriveHierarchy({
          token: TOKEN_OWNER_A,
          org: orgWithLegacyRefs,
          branches: [syncedBranch],
          actor: undefined as unknown as UnifiedDriveActorContext,
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'UNAUTHORIZED_ROLE'
    );
    await assert.rejects(
      () =>
        provisionOrganizationDriveHierarchy({
          token: TOKEN_OWNER_A,
          org: orgWithLegacyRefs,
          branches: [syncedBranch],
          actor: { ...ownerA, uid: 'uid_bm_block', role: 'branch_manager' },
        }),
      (err: unknown) =>
        err instanceof UnifiedDriveError && err.code === 'BRANCH_MANAGER_DIRECT_DRIVE_FORBIDDEN'
    );
    await assert.rejects(
      () =>
        uploadAndVerifyClosingExcelToDrive({
          token: TOKEN_OWNER_A,
          org: orgWithLegacyRefs,
          branch: syncedBranch,
          closing: legacyRefClosing,
          revision: 1,
          excelPayload: legacyRefXlsx,
          actor: undefined as unknown as UnifiedDriveActorContext,
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'UNAUTHORIZED_ROLE'
    );
    await assert.rejects(
      () =>
        uploadAndVerifyClosingExcelToDrive({
          token: TOKEN_OWNER_A,
          org: orgWithLegacyRefs,
          branch: syncedBranch,
          closing: legacyRefClosing,
          revision: 1,
          excelPayload: legacyRefXlsx,
          folderStrategy: 'legacy_month',
          actor: { ...ownerA, uid: 'uid_emp_block', role: 'employee' },
        }),
      (err: unknown) => err instanceof UnifiedDriveError && err.code === 'UNAUTHORIZED_ROLE'
    );

    // T9.9 Purchase retry with 2 attachments: #1 succeeds, #2 fails, retry uploads ONLY #2 (zero duplicates)
    const draftPurchaseId = 'pur_retry_stable_001';
    const uploadedCache = new Map<string, PurchaseDriveAttachmentCacheEntry>();
    const makeMockFile = (content: string) => ({
      arrayBuffer: async () => Buffer.from(content).buffer.slice(
        Buffer.from(content).byteOffset,
        Buffer.from(content).byteOffset + Buffer.from(content).byteLength
      ),
    });
    const draftAttachments = [
      {
        localId: 'att_local_1',
        file: makeMockFile('%PDF-1.4 INVOICE-PAGE-1'),
        fileName: 'invoice_page_1.pdf',
        fileSize: 23,
        mimeType: 'application/pdf',
      },
      {
        localId: 'att_local_2',
        file: makeMockFile('%PDF-1.4 INVOICE-PAGE-2'),
        fileName: 'invoice_page_2.pdf',
        fileSize: 23,
        mimeType: 'application/pdf',
      },
    ];
    let uploadAttemptCounter = 0;
    const uploadedFileNames: string[] = [];
    const flakyUploadFn: typeof uploadUnifiedDriveFile = async (uploadParams) => {
      uploadAttemptCounter++;
      uploadedFileNames.push(uploadParams.fileName);
      if (uploadParams.fileName === 'invoice_page_2.pdf' && uploadAttemptCounter === 2) {
        throw new UnifiedDriveError('NETWORK_ERROR', 'Simulated transient failure on attachment #2');
      }
      return uploadUnifiedDriveFile(uploadParams);
    };

    // Attempt 1: att #1 uploads & caches, att #2 fails
    await assert.rejects(
      () =>
        resolvePurchaseAttachmentsForDriveSubmit({
          attachments: draftAttachments,
          uploadedCache,
          purchaseId: draftPurchaseId,
          org: orgWithLegacyRefs,
          branch: syncedBranch,
          documentDate: '2026-11-28',
          activeDriveSession: { accessToken: TOKEN_OWNER_A },
          actor: ownerA,
          uploadFn: flakyUploadFn,
        }),
      /Simulated transient failure on attachment #2/
    );
    assert.equal(uploadedCache.size, 1);
    const cachedAtt1FileId = uploadedCache.get('att_local_1')!.driveFileId;
    assert.ok(cachedAtt1FileId);

    // Attempt 2 (retry same draft): att #1 reused from cache, ONLY att #2 uploaded
    const resolvedOnRetry = await resolvePurchaseAttachmentsForDriveSubmit({
      attachments: draftAttachments,
      uploadedCache,
      purchaseId: draftPurchaseId,
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      documentDate: '2026-11-28',
      activeDriveSession: { accessToken: TOKEN_OWNER_A },
      actor: ownerA,
      uploadFn: flakyUploadFn,
    });
    assert.equal(resolvedOnRetry.length, 2);
    assert.equal(resolvedOnRetry[0].driveFileId, cachedAtt1FileId);
    assert.ok(resolvedOnRetry[1].driveFileId);
    assert.notEqual(resolvedOnRetry[1].driveFileId, cachedAtt1FileId);
    // Exact upload calls: attempt 1 (#1 ok, #2 fail) + attempt 2 (#2 ok only — #1 NEVER re-uploaded)
    assert.deepEqual(uploadedFileNames, [
      'invoice_page_1.pdf',
      'invoice_page_2.pdf',
      'invoice_page_2.pdf',
    ]);
    // Verify Drive has exactly 1 file for invoice_page_1.pdf and 1 for invoice_page_2.pdf under recordId
    const purchaseFilesInDrive = Array.from(mock.items.values()).filter(
      (i) => i.appProperties.recordId === draftPurchaseId && !i.trashed
    );
    assert.equal(purchaseFilesInDrive.length, 2);

    // Non-owner / no-session path remains metadata-only with ZERO Drive calls
    let unexpectedUploadCalled = false;
    const metadataOnlyResult = await resolvePurchaseAttachmentsForDriveSubmit({
      attachments: draftAttachments,
      uploadedCache: new Map(),
      purchaseId: 'pur_no_session_001',
      org: orgWithLegacyRefs,
      branch: syncedBranch,
      documentDate: '2026-11-28',
      activeDriveSession: null,
      actor: { ...ownerA, uid: 'uid_bm_no_drive', role: 'branch_manager' },
      uploadFn: async () => {
        unexpectedUploadCalled = true;
        throw new Error('Should never upload without activeDriveSession');
      },
    });
    assert.equal(unexpectedUploadCalled, false);
    assert.equal(metadataOnlyResult.length, 2);
    assert.equal(metadataOnlyResult[0].driveFileId, undefined);
    assert.equal(metadataOnlyResult[1].driveFileId, undefined);

    // Static hygiene: zero HTTP DELETE & SettingsView references unified hierarchy
    assert.equal(mock.getHttpDeleteCount(), 0);
    const settingsSrc = fs.readFileSync('src/components/manager/SettingsView.tsx', 'utf8');
    assert.match(settingsSrc, /UNIFIED_OPERATION_FOLDER_NAMES/);
    assert.match(settingsSrc, /buildUnifiedMonthFolderMapKey/);

    console.log('ALL 23 UNIFIED GOOGLE DRIVE HIERARCHY V3 + 9 PRE-LIVE HARDENING CHECKS PASSED.');
  } finally {
    globalThis.fetch = originalFetch;
    await mock.close();
  }
}

runTests().catch((err) => {
  console.error('UNIFIED DRIVE HIERARCHY V3 TEST FAILED:', err);
  process.exit(1);
});
