import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import {
  applyFirestorePatchToLocalObject,
  DEFAULT_READ_CACHE_TTL_MS,
  detectUserProfileSecurityScopeChange,
  FirestoreListenerRegistry,
  FirestoreQuotaCooldownError,
  FirestoreReadDiagnostics,
  formatQuotaExceededMessage,
  INVOICE_DETAIL_CACHE_TTL_MS,
  isQuotaExceededError,
  LONG_READ_CACHE_TTL_MS,
  orgCacheScope,
  QuotaGuard,
  ScopedFirestoreReadCache,
  superAdminCacheScope,
  userCacheScope,
} from '../utils/firestoreReadCache';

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

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

async function main() {
  // Category 1: No repeated reads on page/tab navigation
  await runTest('1. RAM cache avoids repeated reads across repeated page/tab navigation', async () => {
    const cache = new ScopedFirestoreReadCache(50);
    const scope = orgCacheScope('org_1');
    let now = 1_000_000;
    let fetches = 0;
    const fetcher = async () => {
      fetches += 1;
      cache.diagnostics.recordNetworkRead('org:branches', 4, now);
      return [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }, { id: 'b4' }];
    };

    for (let i = 0; i < 6; i += 1) {
      const res = await cache.getOrFetch(scope, 'branches_org', fetcher, {
        ttlMs: LONG_READ_CACHE_TTL_MS,
        source: 'org:branches',
        nowMs: () => now,
      });
      assert.equal(res.length, 4);
      now += 15_000;
    }

    assert.equal(fetches, 1, 'Expected only 1 Firestore read across 6 tab visits within TTL');
    const stats = cache.diagnostics.getSourceStats('org:branches');
    assert.equal(stats?.networkReads, 1);
    assert.equal(stats?.docsRead, 4);
    assert.equal(stats?.cacheHits, 5);
  });

  // Category 2: No duplicate concurrent requests (both normal and forced)
  await runTest('2. Deduplicates concurrent normal AND concurrent forced requests', async () => {
    const cache = new ScopedFirestoreReadCache(50);
    const scope = orgCacheScope('org_dedupe');
    let normalCalls = 0;
    let resolveNormal!: (v: string[]) => void;
    const normalFetcher = () => {
      normalCalls += 1;
      return new Promise<string[]>((resolve) => {
        resolveNormal = resolve;
      });
    };

    const p1 = cache.getOrFetch(scope, 'users_org', normalFetcher, { source: 'org:users' });
    const p2 = cache.getOrFetch(scope, 'users_org', normalFetcher, { source: 'org:users' });
    const p3 = cache.getOrFetch(scope, 'users_org', normalFetcher, { source: 'org:users' });
    assert.equal(normalCalls, 1);
    resolveNormal(['u1', 'u2']);
    assert.deepEqual(await Promise.all([p1, p2, p3]), [
      ['u1', 'u2'],
      ['u1', 'u2'],
      ['u1', 'u2'],
    ]);

    let forcedCalls = 0;
    let resolveForced!: (v: string[]) => void;
    const forcedFetcher = () => {
      forcedCalls += 1;
      return new Promise<string[]>((resolve) => {
        resolveForced = resolve;
      });
    };

    const f1 = cache.getOrFetch(scope, 'users_org', forcedFetcher, {
      force: true,
      source: 'org:users',
    });
    const f2 = cache.getOrFetch(scope, 'users_org', forcedFetcher, {
      force: true,
      source: 'org:users',
    });
    assert.equal(forcedCalls, 1, 'Concurrent force:true calls MUST deduplicate');
    resolveForced(['u1', 'u2', 'u3']);
    assert.deepEqual(await Promise.all([f1, f2]), [
      ['u1', 'u2', 'u3'],
      ['u1', 'u2', 'u3'],
    ]);

    const stats = cache.diagnostics.getSourceStats('org:users');
    assert.equal(stats?.dedupeHits, 3);
  });

  // Category 2b: Scoped invalidation does not discard unrelated concurrent write-backs
  await runTest('2b. Prefix invalidation preserves unrelated concurrent in-flight write-back', async () => {
    const cache = new ScopedFirestoreReadCache(50);
    let resolveA!: (v: string) => void;
    let resolveB!: (v: string) => void;

    const reqA = cache.getOrFetch(
      orgCacheScope('org_a'),
      'audit_logs',
      () => new Promise<string>((r) => (resolveA = r))
    );
    const reqB = cache.getOrFetch(
      orgCacheScope('org_b'),
      'suppliers_all',
      () => new Promise<string>((r) => (resolveB = r))
    );

    cache.invalidateResource(orgCacheScope('org_a'), 'audit_logs');
    resolveA('stale_audit');
    resolveB('fresh_suppliers');
    await Promise.all([reqA, reqB]);

    assert.equal(cache.get(orgCacheScope('org_a'), 'audit_logs'), undefined);
    assert.equal(cache.get(orgCacheScope('org_b'), 'suppliers_all'), 'fresh_suppliers');
  });

  // Category 3: Cache TTL expiry and fresh reload
  await runTest('3. Cache expires after TTL and reloads fresh data (keeping stale copy separately)', async () => {
    assert.equal(DEFAULT_READ_CACHE_TTL_MS, 120_000);
    assert.equal(LONG_READ_CACHE_TTL_MS, 300_000);
    assert.equal(INVOICE_DETAIL_CACHE_TTL_MS, 600_000);

    const cache = new ScopedFirestoreReadCache(50);
    const scope = orgCacheScope('org_ttl');
    let now = 5_000;
    let version = 0;

    const first = await cache.getOrFetch(
      scope,
      'branches_org',
      async () => `v${++version}`,
      { ttlMs: 30_000, nowMs: () => now }
    );
    assert.equal(first, 'v1');

    now = 34_999;
    assert.equal(cache.get(scope, 'branches_org', now), 'v1');

    now = 35_000;
    assert.equal(cache.get(scope, 'branches_org', now), undefined);
    assert.equal(cache.size(), 0);
    assert.equal(cache.getStale(scope, 'branches_org'), 'v1');

    const second = await cache.getOrFetch(
      scope,
      'branches_org',
      async () => `v${++version}`,
      { ttlMs: 30_000, nowMs: () => now }
    );
    assert.equal(second, 'v2');
  });

  // Category 4: Cache clear on logout and user switch (including stale backup)
  await runTest('4. clearAll wipes active AND stale RAM entries on logout/user switch', async () => {
    const cache = new ScopedFirestoreReadCache(50);
    cache.set(userCacheScope('uid_1'), 'self_profile', { uid: 'uid_1', orgId: 'org_1' }, 10_000, 1_000);
    cache.set(orgCacheScope('org_1'), 'users_org', [{ uid: 'uid_1' }], 10_000, 1_000);
    cache.set(superAdminCacheScope('sa_1'), 'released_members', [], 10_000, 1_000);
    // Force one entry into staleEntries by reading past expiry
    assert.equal(cache.get(orgCacheScope('org_1'), 'users_org', 20_000), undefined);
    assert.ok(cache.staleSize() >= 1);

    cache.clearAll();
    assert.equal(cache.size(), 0);
    assert.equal(cache.staleSize(), 0);
    assert.equal(cache.getStale(userCacheScope('uid_1'), 'self_profile'), undefined);
    assert.equal(cache.getStale(orgCacheScope('org_1'), 'users_org'), undefined);
    assert.equal(cache.getStale(superAdminCacheScope('sa_1'), 'released_members'), undefined);
  });

  // Category 5: Zero cross-tenant leakage between organizations
  await runTest('5. Zero cross-tenant leakage (active + stale-while-quota fallback)', async () => {
    const cache = new ScopedFirestoreReadCache(50);
    let now = 1_000;
    await cache.getOrFetch(orgCacheScope('org_alpha'), 'branches_org', async () => ['alpha_branch'], {
      ttlMs: 1_000,
      nowMs: () => now,
    });
    await cache.getOrFetch(orgCacheScope('org_beta'), 'branches_org', async () => ['beta_branch'], {
      ttlMs: 1_000,
      nowMs: () => now,
    });

    // Advance past TTL and trigger quota exceeded
    now = 5_000;
    cache.quotaGuard.reportQuotaExceeded('test', { code: 'resource-exhausted' }, { nowMs: now });

    const alphaStale = await cache.getOrFetch(
      orgCacheScope('org_alpha'),
      'branches_org',
      async () => {
        throw new Error('should not fetch');
      },
      { nowMs: () => now }
    );
    assert.deepEqual(alphaStale, ['alpha_branch']);

    // Unrelated org_gamma must NOT receive org_alpha or org_beta stale data
    await assert.rejects(
      () =>
        cache.getOrFetch(
          orgCacheScope('org_gamma'),
          'branches_org',
          async () => ['gamma'],
          { nowMs: () => now }
        ),
      (err: unknown) => err instanceof FirestoreQuotaCooldownError
    );

    // Invalidating org_alpha does not leak or remove org_beta
    cache.invalidateScope(orgCacheScope('org_alpha'));
    assert.equal(cache.getStale(orgCacheScope('org_alpha'), 'branches_org'), undefined);
    assert.deepEqual(cache.getStale(orgCacheScope('org_beta'), 'branches_org'), ['beta_branch']);
  });

  // Category 6: Listener unsubscription & deduplication
  await runTest('6. FirestoreListenerRegistry deduplicates active listeners and unsubscribes on final release / unsubscribeAll', () => {
    const diag = new FirestoreReadDiagnostics();
    const registry = new FirestoreListenerRegistry(diag);
    let attaches = 0;
    let unsubs = 0;

    const release1 = registry.acquire('org:o1:u1', 'listener:organizations', () => {
      attaches += 1;
      return () => {
        unsubs += 1;
      };
    });
    const release2 = registry.acquire('org:o1:u1', 'listener:organizations', () => {
      attaches += 1;
      return () => {
        unsubs += 1;
      };
    });

    assert.equal(attaches, 1, 'Duplicate listener key must reuse existing stream');
    assert.equal(registry.activeCount(), 1);
    assert.equal(diag.getSourceStats('listener:organizations')?.listenerAttachments, 1);
    assert.equal(diag.getSourceStats('listener:organizations')?.listenerDedupeHits, 1);

    release1();
    assert.equal(unsubs, 0, 'Must stay subscribed while another holder remains');
    release1(); // idempotent double release
    assert.equal(unsubs, 0);

    release2();
    assert.equal(unsubs, 1, 'Must unsubscribe immediately when last holder leaves');
    assert.equal(registry.activeCount(), 0);

    // unsubscribeAll on logout clears every active listener
    let unsubsA = 0;
    let unsubsB = 0;
    registry.acquire('closings:o1', 'listener:closings', () => () => {
      unsubsA += 1;
    });
    registry.acquire('user:u1', 'listener:users_self', () => () => {
      unsubsB += 1;
    });
    assert.equal(registry.activeCount(), 2);
    registry.unsubscribeAll();
    assert.equal(registry.activeCount(), 0);
    assert.equal(unsubsA, 1);
    assert.equal(unsubsB, 1);
  });

  // Category 7: Proper quota exceeded handling (cooldown, backoff, stale fallback, no auto-retry, trilingual)
  await runTest('7. QuotaGuard cooldown, backoff, stale fallback, zero auto-retry, and ar/en/ur messages', async () => {
    const guard = new QuotaGuard(10_000, 40_000);
    const cache = new ScopedFirestoreReadCache(50, { quotaGuard: guard });
    const events: boolean[] = [];
    const unsub = guard.subscribe((s) => events.push(s.isBlocked));

    let now = 100_000;
    await cache.getOrFetch(orgCacheScope('o1'), 'users_org', async () => ['alice'], {
      ttlMs: 5_000,
      nowMs: () => now,
    });

    // Expire and fail with quota exceeded
    now = 110_000;
    let fetchAttempts = 0;
    const staleResult = await cache.getOrFetch(
      orgCacheScope('o1'),
      'users_org',
      async () => {
        fetchAttempts += 1;
        const err = Object.assign(new Error('Quota limit exceeded'), { code: 'resource-exhausted' });
        throw err;
      },
      { ttlMs: 5_000, nowMs: () => now, source: 'org:users' }
    );
    assert.deepEqual(staleResult, ['alice']);
    assert.equal(fetchAttempts, 1);
    assert.equal(guard.isBlocked(now), true);
    assert.equal(guard.getRemainingMs(now), 10_000);
    assert.equal(guard.getState(now).servingStaleData, true);

    // Concurrent/subsequent hit during cooldown must NOT call fetcher or escalate cooldown
    now = 112_000;
    guard.reportQuotaExceeded('other', { code: 'resource-exhausted' }, { nowMs: now });
    assert.equal(guard.getState(now).consecutiveHits, 1);

    await cache.getOrFetch(
      orgCacheScope('o1'),
      'users_org',
      async () => {
        fetchAttempts += 1;
        return ['should_not_run'];
      },
      { nowMs: () => now, source: 'org:users' }
    );
    assert.equal(fetchAttempts, 1, 'Zero reads allowed during cooldown');

    // Missing key during cooldown throws FirestoreQuotaCooldownError (no auto-retry)
    await assert.rejects(
      () =>
        cache.getOrFetch(
          orgCacheScope('o1'),
          'missing_key',
          async () => {
            fetchAttempts += 1;
            return [];
          },
          { nowMs: () => now }
        ),
      (err: unknown) => err instanceof FirestoreQuotaCooldownError && isQuotaExceededError(err)
    );
    assert.equal(fetchAttempts, 1);

    // After cooldown expires, a second quota failure doubles cooldown to 20s
    now = 120_000;
    assert.equal(guard.isBlocked(now), false);
    guard.reportQuotaExceeded('org:users', { code: 'resource-exhausted' }, { nowMs: now });
    assert.equal(guard.getRemainingMs(now), 20_000);

    // Success clears backoff
    guard.recordSuccess(now + 20_000);
    assert.equal(guard.isBlocked(now + 20_000), false);
    assert.equal(guard.getState(now + 20_000).consecutiveHits, 0);
    assert.ok(events.includes(true) && events.includes(false));
    unsub();

    // Trilingual localized messages
    const ar = formatQuotaExceededMessage('ar', { remainingMs: 45_000, servingStale: true });
    const en = formatQuotaExceededMessage('en', { remainingMs: 45_000, servingStale: true });
    const ur = formatQuotaExceededMessage('ur', { remainingMs: 45_000, servingStale: true });
    assert.ok(ar.includes('45') && ar.includes('الذاكرة'));
    assert.ok(en.includes('45s') && en.includes('no auto-retry'));
    assert.ok(ur.includes('45') && ur.includes('کوٹہ'));

    // Ensure QuotaGuard uses ZERO setTimeout/setInterval timers
    const cacheSrc = stripComments(fs.readFileSync('src/utils/firestoreReadCache.ts', 'utf8'));
    assert.equal(/\b(setTimeout|setInterval)\s*\(/.test(cacheSrc), false);
  });

  // Category 8: CRUD helpers, diagnostics ranking, and security scope change detection
  await runTest('8. applyFirestorePatchToLocalObject handles deleteField sentinels cleanly', () => {
    const prev = {
      uid: 'u1',
      displayName: 'Old',
      branchId: 'b1',
      branchIds: ['b1'],
      archivedAt: '2026-01-01',
    };
    const next = applyFirestorePatchToLocalObject(prev, {
      displayName: 'New',
      branchId: { _methodName: 'deleteField' },
      branchIds: undefined,
      archivedAt: { __sentinel: 'deleteField' },
    });
    assert.equal(next.displayName, 'New');
    assert.equal('branchId' in next, false);
    assert.equal('branchIds' in next, false);
    assert.equal('archivedAt' in next, false);
    assert.equal(prev.branchId, 'b1', 'Must not mutate original object');
  });

  await runTest('8b. FirestoreReadDiagnostics ranks top read-consuming sources and resets cleanly', () => {
    const diag = new FirestoreReadDiagnostics();
    diag.recordNetworkRead('org:branches', 5);
    diag.recordNetworkRead('org:users', 12);
    diag.recordNetworkRead('superAdmin:organizations', 40);
    diag.recordCacheHit('org:branches');
    diag.recordCacheHit('org:branches');
    diag.recordDedupeHit('org:users');

    const top = diag.getTopSources(2);
    assert.equal(top[0].source, 'superAdmin:organizations');
    assert.equal(top[0].docsRead, 40);
    assert.equal(top[1].source, 'org:users');

    const summary = diag.getSummary();
    assert.equal(summary.totalNetworkReads, 3);
    assert.equal(summary.totalDocsRead, 57);
    assert.equal(summary.estimatedReadsSaved, 3);

    diag.reset();
    assert.equal(diag.getSummary().sourceCount, 0);
  });

  await runTest('8c. Role/org/branch change still invalidates cache & clears sensitive scope', () => {
    const sameBenign = detectUserProfileSecurityScopeChange(
      { orgId: 'o1', role: 'supervisor', permissions: { canViewAllClosings: true } },
      { orgId: 'o1', role: 'supervisor', permissions: { canViewAllClosings: true } },
      'o1'
    );
    assert.equal(sameBenign.shouldInvalidateCache, false);

    const orgSwitch = detectUserProfileSecurityScopeChange(
      { orgId: 'o1', role: 'manager' },
      { orgId: 'o2', role: 'manager' },
      'o1'
    );
    assert.equal(orgSwitch.shouldInvalidateCache, true);
    assert.equal(orgSwitch.shouldClearOperationalState, true);

    const roleDrop = detectUserProfileSecurityScopeChange(
      { orgId: 'o1', role: 'manager' },
      { orgId: 'o1', role: 'employee', branchId: 'b1' },
      'o1'
    );
    assert.equal(roleDrop.shouldInvalidateCache, true);
    assert.equal(roleDrop.shouldClearAuditLogs, true);
    assert.equal(roleDrop.shouldClearBranchScopedData, true);
  });

  // Category 9: Static security & rules invariants + zero browser storage for Firestore
  await runTest('9. Firestore Security Rules SHA-256 unchanged, zero IndexedDB/storage for Firestore, and Super Admin optimizations wired', () => {
    assert.equal(
      sha256File('firestore.rules'),
      'f7f662564509e26dea7fc5cb0ed5a65fac37495b5fd3c5b142de7d31ad14a26e'
    );
    assert.equal(
      sha256File('firestore.rules.phase1.candidate'),
      'acdc1c0dc74fee418cb6bb69a179d1e8a8dd372ea3927063048610d2f3b949d9'
    );
    assert.equal(
      sha256File('firestore.workers-payroll.phase1.merged.rules'),
      '0a7ec3ee5d9118fc481e1d3e7e9f7e610ebfe89fdf99781080ca55ecc1241639'
    );

    const firestoreFiles = [
      'src/lib/firebase.ts',
      'src/utils/firestoreReadCache.ts',
      'src/context/AuthContext.tsx',
      'src/services/supplierService.ts',
      'src/services/purchaseService.ts',
      'src/services/purchaseReportService.ts',
      'src/services/workersPayrollService.ts',
    ];
    for (const file of firestoreFiles) {
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      assert.equal(
        /\b(indexedDB|enableIndexedDbPersistence|persistentLocalCache|persistentMultipleTabManager|localStorage|sessionStorage)\b/.test(
          code
        ),
        false,
        `Forbidden storage/persistence API found in ${file}`
      );
    }

    const authSrc = fs.readFileSync('src/context/AuthContext.tsx', 'utf8');
    assert.ok(authSrc.includes('const SA_CORE_PAGE_SIZE = 100;'));
    assert.ok(authSrc.includes('const SA_AUDIT_PAGE_SIZE = 30;'));
    assert.ok(authSrc.includes('const SA_HISTORY_PAGE_SIZE = 50;'));
    assert.ok(authSrc.includes('!tenantListenersPaused'));
    assert.ok(authSrc.includes('firestoreListenerRegistry.unsubscribeAll()'));
    assert.ok(authSrc.includes('const logout = async () => {'));
    assert.ok(authSrc.includes('const authContextValue = useMemo<AuthContextType>('));
    assert.ok(authSrc.includes('docIds?:'));
    assert.ok(authSrc.includes('appendAuditLogs?:'));

    // Ensure workersPayrollService uses targeted invalidation while preserving sync_failed fallback
    const wpSrc = fs.readFileSync('src/services/workersPayrollService.ts', 'utf8');
    assert.ok(wpSrc.includes("['wp_workers_', 'wp_audit_logs_org']"));
    assert.ok(wpSrc.includes("['wp_advances_', 'wp_audit_logs_org']"));
    assert.ok(wpSrc.includes("['wp_payments_', 'wp_items_', 'wp_runs_', 'wp_audit_logs_org']"));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
