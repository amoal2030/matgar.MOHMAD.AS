import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {
  areFirestoreValuesEquivalent,
  detectUserProfileSecurityScopeChange,
  isFailedPreconditionError,
  isNonRetryableFirestoreReadError,
  isQuotaExceededError,
  orgCacheScope,
  ScopedFirestoreReadCache,
  shouldFallbackFromCountAggregation,
  superAdminCacheScope,
  toStableTimestampKey,
} from '../utils/firestoreReadCache';
import {
  fetchSuperAdminOverviewWithDiagnostics,
  type MonitoringCollectionName,
  SuperAdminMonitoringError,
} from '../utils/superAdminMonitoring';
import { evaluateFirestoreErrorCategory } from '../utils/tenantAccess';
import {
  fetchFirestoreDocWithFreshServerCheck,
  isRetryableServerCacheFallbackError,
  validateLoadedUserProfileBinding,
} from '../utils/authCredentials';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

async function main() {
  await runTest('1. TTL expiry and cache hit/miss semantics', () => {
    const cache = new ScopedFirestoreReadCache(50);
    const scope = orgCacheScope('org_a');
    cache.set(scope, 'suppliers_all', ['s1', 's2'], 1000, 10_000);

    assert.deepEqual(cache.get(scope, 'suppliers_all', 10_500), ['s1', 's2']);
    assert.deepEqual(cache.get(scope, 'suppliers_all', 10_999), ['s1', 's2']);
    assert.equal(cache.get(scope, 'suppliers_all', 11_000), undefined);
    assert.equal(cache.size(), 0);
  });

  await runTest('2. Strict cross-tenant & Super Admin scope isolation', () => {
    const cache = new ScopedFirestoreReadCache(50);
    cache.set(orgCacheScope('org_a'), 'purchases_all', [{ id: 'pa' }], 60_000, 1000);
    cache.set(orgCacheScope('org_b'), 'purchases_all', [{ id: 'pb' }], 60_000, 1000);
    cache.set(superAdminCacheScope('sa_1'), 'released_members', [{ uid: 'u1' }], 60_000, 1000);

    assert.deepEqual(cache.get(orgCacheScope('org_a'), 'purchases_all', 2000), [{ id: 'pa' }]);
    assert.deepEqual(cache.get(orgCacheScope('org_b'), 'purchases_all', 2000), [{ id: 'pb' }]);
    assert.equal(cache.get(orgCacheScope('org_c'), 'purchases_all', 2000), undefined);

    cache.invalidateScope(orgCacheScope('org_a'));
    assert.equal(cache.get(orgCacheScope('org_a'), 'purchases_all', 2000), undefined);
    assert.deepEqual(cache.get(orgCacheScope('org_b'), 'purchases_all', 2000), [{ id: 'pb' }]);
    assert.deepEqual(cache.get(superAdminCacheScope('sa_1'), 'released_members', 2000), [{ uid: 'u1' }]);

    cache.clearAll();
    assert.equal(cache.size(), 0);
    assert.equal(cache.get(orgCacheScope('org_b'), 'purchases_all', 2000), undefined);
  });

  await runTest('3. Rejects empty scope or empty resource key', () => {
    const cache = new ScopedFirestoreReadCache();
    assert.throws(() => cache.set('   ', 'k', 1));
    assert.throws(() => cache.set('org:1', '   ', 1));
  });

  await runTest('4. LRU eviction respects maxEntries and refreshes on get()', () => {
    const cache = new ScopedFirestoreReadCache(10); // min capacity is 10
    const scope = orgCacheScope('org_lru');
    for (let i = 0; i < 10; i += 1) {
      cache.set(scope, `k${i}`, i, 60_000, 1000 + i);
    }
    // Touch k0 so k1 becomes the least recently used
    assert.equal(cache.get(scope, 'k0', 2000), 0);
    cache.set(scope, 'k10', 10, 60_000, 2001);

    assert.equal(cache.size(), 10);
    assert.equal(cache.get(scope, 'k0', 2002), 0);
    assert.equal(cache.get(scope, 'k1', 2002), undefined);
    assert.equal(cache.get(scope, 'k10', 2002), 10);
  });

  await runTest('5. Prefix-based invalidateResource only removes matching entries in scope', () => {
    const cache = new ScopedFirestoreReadCache();
    const scopeA = orgCacheScope('org_a');
    const scopeB = orgCacheScope('org_b');
    cache.set(scopeA, 'purchases_all', [1], 60_000, 1000);
    cache.set(scopeA, 'purchases_branch:b1', [2], 60_000, 1000);
    cache.set(scopeA, 'suppliers_all', [3], 60_000, 1000);
    cache.set(scopeB, 'purchases_all', [4], 60_000, 1000);

    cache.invalidateResource(scopeA, 'purchases_');
    assert.equal(cache.get(scopeA, 'purchases_all', 2000), undefined);
    assert.equal(cache.get(scopeA, 'purchases_branch:b1', 2000), undefined);
    assert.deepEqual(cache.get(scopeA, 'suppliers_all', 2000), [3]);
    assert.deepEqual(cache.get(scopeB, 'purchases_all', 2000), [4]);
  });

  await runTest('6. In-flight deduplication and force refresh bypass', async () => {
    const cache = new ScopedFirestoreReadCache();
    const scope = orgCacheScope('org_dedup');
    let calls = 0;
    let resolveFirst!: (v: string) => void;

    const fetcher = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise<string>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(`v${calls}`);
    };

    const p1 = cache.getOrFetch(scope, 'audit_logs', fetcher);
    const p2 = cache.getOrFetch(scope, 'audit_logs', fetcher);
    assert.equal(calls, 1, 'Concurrent calls must share one in-flight request');

    resolveFirst('v1');
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, 'v1');
    assert.equal(r2, 'v1');

    // Cached hit
    const r3 = await cache.getOrFetch(scope, 'audit_logs', fetcher);
    assert.equal(r3, 'v1');
    assert.equal(calls, 1);

    // Forced bypass
    const r4 = await cache.getOrFetch(scope, 'audit_logs', fetcher, { force: true });
    assert.equal(r4, 'v2');
    assert.equal(calls, 2);
  });

  await runTest('7. Generation guard prevents stale in-flight write-back after invalidation/logout', async () => {
    const cache = new ScopedFirestoreReadCache();
    const scope = orgCacheScope('org_race');
    let resolveStale!: (v: string) => void;

    const pStale = cache.getOrFetch(scope, 'wp_workers', () => {
      return new Promise<string>((resolve) => {
        resolveStale = resolve;
      });
    });

    // Simulate logout or org-switch invalidation before fetch finishes
    cache.clearAll();
    resolveStale('stale_org_data');
    await pStale;

    assert.equal(cache.get(scope, 'wp_workers'), undefined);
    assert.equal(cache.size(), 0);
  });

  await runTest('8. Error classification helpers & value equivalence / timestamp keys', () => {
    assert.equal(isQuotaExceededError({ code: 'resource-exhausted' }), true);
    assert.equal(isQuotaExceededError({ code: 'firestore/resource-exhausted' }), true);
    assert.equal(isQuotaExceededError({ message: 'Quota exceeded for quota metric' }), true);
    assert.equal(isQuotaExceededError({ code: 'unavailable' }), false);

    assert.equal(isFailedPreconditionError({ code: 'failed-precondition' }), true);
    assert.equal(isFailedPreconditionError({ code: 'permission-denied' }), false);

    assert.equal(isNonRetryableFirestoreReadError({ code: 'resource-exhausted' }), true);
    assert.equal(isNonRetryableFirestoreReadError({ code: 'permission-denied' }), true);
    assert.equal(isNonRetryableFirestoreReadError({ code: 'unauthenticated' }), true);
    assert.equal(isNonRetryableFirestoreReadError({ code: 'failed-precondition' }), true);
    assert.equal(isNonRetryableFirestoreReadError({ code: 'unavailable' }), false);
    assert.equal(isNonRetryableFirestoreReadError({ code: 'deadline-exceeded' }), false);

    assert.equal(areFirestoreValuesEquivalent({ a: 1, b: 'x' }, { a: 1, b: 'x' }), true);
    assert.equal(areFirestoreValuesEquivalent({ a: 1 }, { a: 2 }), false);
    assert.equal(areFirestoreValuesEquivalent(null, {}), false);

    assert.equal(toStableTimestampKey('2026-01-01T00:00:00.000Z'), '2026-01-01T00:00:00.000Z');
    assert.equal(toStableTimestampKey({ seconds: 1700000000, nanoseconds: 500 }), '1700000000.500');
    assert.equal(toStableTimestampKey({ toMillis: () => 12345 }), '12345');
    assert.equal(toStableTimestampKey(null), '');
  });

  await runTest('9. fetchSuperAdminOverviewWithDiagnostics selectively retries ONLY denied collections', async () => {
    const attempts: Record<MonitoringCollectionName, number> = {
      organizations: 0,
      branches: 0,
      users: 0,
      managerInvites: 0,
      platformAuditLogs: 0,
    };
    let forcedRefreshCount = 0;

    const overview = await fetchSuperAdminOverviewWithDiagnostics({
      user: {
        email: 'amoal2030@gmail.com',
        emailVerified: true,
        getIdTokenResult: async (force?: boolean) => {
          if (force) forcedRefreshCount += 1;
          return { claims: { email: 'amoal2030@gmail.com', email_verified: true } };
        },
      },
      fetchCollection: async <T,>(col: MonitoringCollectionName): Promise<T[]> => {
        attempts[col] += 1;
        if (col === 'organizations' && attempts[col] === 1) {
          throw { code: 'permission-denied', message: 'stale token' };
        }
        return [] as T[];
      },
    });

    assert.ok(overview);
    assert.equal(forcedRefreshCount, 1);
    assert.equal(attempts.organizations, 2, 'Only denied collection should be retried once');
    assert.equal(attempts.branches, 1, 'Already-succeeded collection must NOT be re-read');
    assert.equal(attempts.users, 1, 'Already-succeeded collection must NOT be re-read');
    assert.equal(attempts.managerInvites, 1, 'Already-succeeded collection must NOT be re-read');
    assert.equal(attempts.platformAuditLogs, 1, 'Already-succeeded collection must NOT be re-read');
  });

  await runTest('10. fetchSuperAdminOverviewWithDiagnostics surfaces quota-exceeded without retry', async () => {
    let attempts = 0;
    let forcedRefreshCount = 0;

    await assert.rejects(
      async () =>
        fetchSuperAdminOverviewWithDiagnostics({
          user: {
            email: 'amoal2030@gmail.com',
            emailVerified: true,
            getIdTokenResult: async (force?: boolean) => {
              if (force) forcedRefreshCount += 1;
              return { claims: { email: 'amoal2030@gmail.com', email_verified: true } };
            },
          },
          fetchCollection: async (col) => {
            attempts += 1;
            if (col === 'branches') {
              throw { code: 'resource-exhausted', message: 'Quota exceeded' };
            }
            return [];
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof SuperAdminMonitoringError);
        assert.equal(err.code, 'quota-exceeded');
        return true;
      }
    );

    assert.equal(attempts, 5, 'Quota error must NOT trigger retry reads');
    assert.equal(forcedRefreshCount, 0);
  });

  await runTest('11. Role change (manager -> employee) invalidates org cache and clears audit/branch-scoped state', () => {
    const cache = new ScopedFirestoreReadCache();
    const scope = orgCacheScope('org_1');
    cache.set(scope, 'audit_logs', [{ id: 'log1' }], 60_000, 1000);
    cache.set(scope, 'purchases_all', [{ id: 'p1' }], 60_000, 1000);
    cache.set(orgCacheScope('org_2'), 'audit_logs', [{ id: 'other' }], 60_000, 1000);

    const prev = {
      orgId: 'org_1',
      role: 'manager',
      branchId: undefined,
      permissions: { canManageEmployees: true, canViewAllClosings: true },
    };
    const next = {
      orgId: 'org_1',
      role: 'employee',
      branchId: 'branch_a',
      permissions: { canManageEmployees: false, canViewAllClosings: false },
    };

    const diff = detectUserProfileSecurityScopeChange(prev, next, 'org_1');
    assert.equal(diff.orgChanged, false);
    assert.equal(diff.roleChanged, true);
    assert.equal(diff.permissionsChanged, true);
    assert.equal(diff.branchChanged, true);
    assert.equal(diff.shouldInvalidateCache, true);
    assert.equal(diff.shouldClearAuditLogs, true);
    assert.equal(diff.shouldClearBranchScopedData, true);
    assert.equal(diff.shouldClearOperationalState, false);

    if (diff.shouldInvalidateCache) {
      cache.invalidateScope(scope);
    }
    assert.equal(cache.get(scope, 'audit_logs', 2000), undefined);
    assert.equal(cache.get(scope, 'purchases_all', 2000), undefined);
    assert.deepEqual(cache.get(orgCacheScope('org_2'), 'audit_logs', 2000), [{ id: 'other' }]);
  });

  await runTest('12. Branch change, org change, permission change, and benign profile edits', () => {
    const base = {
      orgId: 'org_a',
      role: 'branch_manager',
      branchId: 'b1',
      branchIds: ['b2', 'b1'],
      permissions: { canCreateClosing: true, canExportReports: false },
    };

    // Benign edit (reordered branchIds / permission keys, same logical security scope)
    const benign = detectUserProfileSecurityScopeChange(
      base,
      {
        orgId: 'org_a',
        role: 'branch_manager',
        branchId: 'b1',
        branchIds: ['b1', 'b2'],
        permissions: { canExportReports: false, canCreateClosing: true },
      },
      'org_a'
    );
    assert.equal(benign.shouldInvalidateCache, false);
    assert.equal(benign.shouldClearAuditLogs, false);
    assert.equal(benign.shouldClearBranchScopedData, false);
    assert.equal(benign.shouldClearOperationalState, false);

    // Initial snapshot with matching activeOrgId must NOT trigger invalidation
    const initial = detectUserProfileSecurityScopeChange(null, base, 'org_a');
    assert.equal(initial.shouldInvalidateCache, false);

    // Permissions-only change clears cache & auditLogs without wiping operational state or branch data
    const permOnly = detectUserProfileSecurityScopeChange(
      base,
      { ...base, permissions: { canCreateClosing: true, canExportReports: true } },
      'org_a'
    );
    assert.equal(permOnly.permissionsChanged, true);
    assert.equal(permOnly.roleChanged, false);
    assert.equal(permOnly.branchChanged, false);
    assert.equal(permOnly.shouldInvalidateCache, true);
    assert.equal(permOnly.shouldClearAuditLogs, true);
    assert.equal(permOnly.shouldClearBranchScopedData, false);
    assert.equal(permOnly.shouldClearOperationalState, false);

    // Branch change clears branch-scoped data & cache, not full org operational state
    const branchMove = detectUserProfileSecurityScopeChange(
      base,
      { ...base, branchId: 'b3', branchIds: ['b3'] },
      'org_a'
    );
    assert.equal(branchMove.branchChanged, true);
    assert.equal(branchMove.orgChanged, false);
    assert.equal(branchMove.shouldInvalidateCache, true);
    assert.equal(branchMove.shouldClearAuditLogs, true);
    assert.equal(branchMove.shouldClearBranchScopedData, true);
    assert.equal(branchMove.shouldClearOperationalState, false);

    // Organization change triggers full operational state reset
    const orgMove = detectUserProfileSecurityScopeChange(base, { ...base, orgId: 'org_b' }, 'org_a');
    assert.equal(orgMove.orgChanged, true);
    assert.equal(orgMove.shouldInvalidateCache, true);
    assert.equal(orgMove.shouldClearOperationalState, true);
    assert.equal(orgMove.shouldClearAuditLogs, true);
    assert.equal(orgMove.shouldClearBranchScopedData, true);
  });

  await runTest('13. resource-exhausted classifies as quota_exceeded with zero retry/fallback reads', async () => {
    const quotaErr = {
      code: 'resource-exhausted',
      message: "Quota exceeded for quota metric 'Free daily read units per project'.",
    };
    const hybridNetworkMsgErr = {
      code: 'firestore/resource-exhausted',
      message: 'Quota exceeded while network request was open',
    };

    assert.equal(evaluateFirestoreErrorCategory(quotaErr), 'quota_exceeded');
    assert.equal(evaluateFirestoreErrorCategory(hybridNetworkMsgErr), 'quota_exceeded');
    assert.equal(isRetryableServerCacheFallbackError(quotaErr), false);
    assert.equal(isRetryableServerCacheFallbackError(hybridNetworkMsgErr), false);

    const bindingRes = validateLoadedUserProfileBinding({
      authUid: 'uid_1',
      docId: 'uid_1',
      docExists: false,
      rawProfile: null,
      readError: quotaErr,
    });
    assert.deepEqual(bindingRes, { status: 'read_error', reason: 'quota_exceeded' });

    let serverReads = 0;
    let fallbackReads = 0;
    await assert.rejects(
      () =>
        fetchFirestoreDocWithFreshServerCheck(
          async () => {
            serverReads += 1;
            throw quotaErr;
          },
          async () => {
            fallbackReads += 1;
            return { exists: () => true };
          }
        ),
      (err: unknown) => err === quotaErr
    );
    assert.equal(serverReads, 1);
    assert.equal(fallbackReads, 0, 'resource-exhausted must NOT invoke fallback read');
  });

  await runTest('14. Count aggregation fallback is allowed ONLY on failed-precondition (never unavailable)', () => {
    assert.equal(shouldFallbackFromCountAggregation({ code: 'failed-precondition' }), true);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'firestore/failed-precondition' }), true);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'unavailable' }), false);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'firestore/unavailable' }), false);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'deadline-exceeded' }), false);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'resource-exhausted' }), false);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'permission-denied' }), false);
    assert.equal(shouldFallbackFromCountAggregation({ code: 'unauthenticated' }), false);
    assert.equal(shouldFallbackFromCountAggregation(new Error('network failure')), false);
  });

  await runTest('15. Rejected getOrFetch (transient/quota error) is NEVER cached; genuine empty result IS cached', async () => {
    const cache = new ScopedFirestoreReadCache();
    const scope = orgCacheScope('org_inv');
    let itemCalls = 0;

    // Mimic outer try/catch in fetchPurchaseItemsForInvoice / fetchPurchaseAttachmentsForInvoice
    const loadItems = async () => {
      try {
        return await cache.getOrFetch(
          scope,
          'purchase_items:p1',
          async () => {
            itemCalls += 1;
            if (itemCalls === 1) {
              throw { code: 'unavailable', message: 'offline' };
            }
            return [{ id: 'i1', name: 'Milk', quantity: 2, unitPrice: 5, total: 10 }];
          },
          { ttlMs: 300_000 }
        );
      } catch {
        return [];
      }
    };

    const first = await loadItems();
    assert.deepEqual(first, []);
    assert.equal(cache.get(scope, 'purchase_items:p1'), undefined, 'Failed fetch fallback must NOT be cached');

    const second = await loadItems();
    assert.equal(second.length, 1);
    assert.equal(itemCalls, 2, 'Subsequent call after transient error must fetch fresh data');

    // Genuine empty attachments array IS cached
    let attCalls = 0;
    const loadAttachments = () =>
      cache.getOrFetch(
        scope,
        'purchase_attachments:p1',
        async () => {
          attCalls += 1;
          return [] as string[];
        },
        { ttlMs: 300_000 }
      );
    assert.deepEqual(await loadAttachments(), []);
    assert.deepEqual(await loadAttachments(), []);
    assert.equal(attCalls, 1, 'Genuine empty result should be cached');
  });

  await runTest('16. Supplier linked-purchase fallback uses dedicated key without polluting purchases_all', () => {
    const cache = new ScopedFirestoreReadCache();
    const scopeA = orgCacheScope('org_a');
    const scopeB = orgCacheScope('org_b');
    const supplierSource = fs.readFileSync('src/services/supplierService.ts', 'utf8');

    assert.ok(
      supplierSource.includes("SUPPLIER_PURCHASE_COUNTS_FALLBACK_CACHE_KEY =\n  'purchases_supplier_counts_fallback'")
    );
    const fnStart = supplierSource.indexOf('export async function countSupplierLinkedPurchases(');
    const fnEnd = supplierSource.indexOf('export async function createSupplier(');
    const fnBody = supplierSource.slice(fnStart, fnEnd);
    assert.ok(fnBody.includes('SUPPLIER_PURCHASE_COUNTS_FALLBACK_CACHE_KEY'));
    assert.equal(
      fnBody.includes("getOrFetch(\n        scope,\n        'purchases_all'"),
      false,
      'countSupplierLinkedPurchases fallback MUST NOT write raw docs into purchases_all'
    );

    cache.set(scopeA, 'purchases_supplier_counts_fallback', { sup_1: 3 }, 60_000, 1000);
    cache.set(scopeB, 'purchases_supplier_counts_fallback', { sup_1: 9 }, 60_000, 1000);
    assert.equal(cache.get(scopeA, 'purchases_all', 2000), undefined);
    assert.deepEqual(cache.get(scopeA, 'purchases_supplier_counts_fallback', 2000), { sup_1: 3 });
    assert.deepEqual(cache.get(scopeB, 'purchases_supplier_counts_fallback', 2000), { sup_1: 9 });

    // Prefix invalidation used by savePurchaseInvoice clears the fallback counts key for org_a only
    cache.invalidateResource(scopeA, 'purchases_');
    assert.equal(cache.get(scopeA, 'purchases_supplier_counts_fallback', 2000), undefined);
    assert.deepEqual(cache.get(scopeB, 'purchases_supplier_counts_fallback', 2000), { sup_1: 9 });
  });

  await runTest('17. Workers & Payroll Drive sync_failed catch paths invalidate cache strictly after batch.commit()', () => {
    const wpSource = fs.readFileSync('src/services/workersPayrollService.ts', 'utf8');

    const advStart = wpSource.indexOf('export async function syncWorkerAdvanceProofToDrive(');
    const advEnd = wpSource.indexOf('export async function syncPayrollPaymentProofToDrive(');
    const advBody = wpSource.slice(advStart, advEnd);
    const advCatch = advBody.slice(advBody.indexOf('} catch (err) {'));
    assert.ok(
      /await batch\.commit\(\);\s*invalidateWpOrgCache\(firestore,\s*params\.actor\.orgId\);\s*\}\s*catch\s*\{/.test(
        advCatch
      ),
      'syncWorkerAdvanceProofToDrive catch block must call invalidateWpOrgCache strictly after await batch.commit() inside inner try'
    );

    const payEnd = wpSource.indexOf('export async function trashWorkerAdvanceProofSafely(');
    const payBody = wpSource.slice(advEnd, payEnd);
    const payCatch = payBody.slice(payBody.indexOf('} catch (err) {'));
    assert.ok(
      /await batch\.commit\(\);\s*invalidateWpOrgCache\(firestore,\s*params\.actor\.orgId\);\s*\}\s*catch\s*\{/.test(
        payCatch
      ),
      'syncPayrollPaymentProofToDrive catch block must call invalidateWpOrgCache strictly after await batch.commit() inside inner try'
    );
  });

  await runTest('18. AuthContext & purchaseReportService hardening invariants & zero browser storage', () => {
    const authSource = fs.readFileSync('src/context/AuthContext.tsx', 'utf8');
    const cacheSource = fs.readFileSync('src/utils/firestoreReadCache.ts', 'utf8');
    const reportSource = fs.readFileSync('src/services/purchaseReportService.ts', 'utf8');

    // No localStorage/sessionStorage/indexedDB usage in cache or AuthContext
    for (const [label, src] of [
      ['AuthContext.tsx', authSource],
      ['firestoreReadCache.ts', cacheSource],
    ] as const) {
      assert.equal(/\blocalStorage\b/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')), false, `${label} must not reference localStorage`);
      assert.equal(/\bsessionStorage\b/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')), false, `${label} must not reference sessionStorage`);
      assert.equal(/\bindexedDB\b/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')), false, `${label} must not reference indexedDB`);
    }

    // unsubSelf uses detectUserProfileSecurityScopeChange
    assert.ok(authSource.includes('detectUserProfileSecurityScopeChange(prevProfile, data, orgId)'));
    // countQueryOrFallback & probeCollection use shouldFallbackFromCountAggregation
    assert.ok(authSource.includes('if (!shouldFallbackFromCountAggregation(err))'));
    assert.ok(authSource.includes('!shouldFallbackFromCountAggregation(countErr)'));
    // quota_exceeded handled explicitly
    assert.ok(authSource.includes("errCategory === 'quota_exceeded'"));
    assert.ok(authSource.includes("orgErrCategory === 'quota_exceeded'"));

    // purchaseReportService places try/catch outside firestoreReadCache.getOrFetch
    const itemsStart = reportSource.indexOf('export async function fetchPurchaseItemsForInvoice(');
    const attStart = reportSource.indexOf('export async function fetchPurchaseAttachmentsForInvoice(');
    const exportStart = reportSource.indexOf('export async function loadAllInvoiceItemsForExport(');
    const itemsBody = reportSource.slice(itemsStart, attStart);
    const attBody = reportSource.slice(attStart, exportStart);
    assert.ok(/try\s*\{\s*return await firestoreReadCache\.getOrFetch\(/.test(itemsBody));
    assert.ok(/try\s*\{\s*return await firestoreReadCache\.getOrFetch\(/.test(attBody));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
