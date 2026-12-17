/**
 * Tenant-Scoped In-Memory Firestore Read Cache, In-Flight Deduplicator,
 * Quota-Exceeded Circuit Breaker, Listener Registry & Read Diagnostics.
 *
 * Security & Isolation Guarantees:
 * - Strictly RAM-only (`Map`). NEVER reads or writes `localStorage`, `sessionStorage`, or IndexedDB,
 *   preserving zero-disk-leak tenant isolation on logout or shared-device user switching.
 * - Every entry is keyed by an explicit security `scope` (e.g. `org:<orgId>`, `user:<uid>`,
 *   `super_admin:<uid>`) plus a `resource` key. Callers MUST still enforce all role/org permission
 *   guards BEFORE invoking `getOrFetch`, so unauthorized callers never hit cached or stale data.
 * - Call `clearAll()` on logout or Firebase Auth UID change, and `invalidateScope()` on org change.
 */

import type { SupportedLanguage } from '../types';

export const DEFAULT_READ_CACHE_TTL_MS = 120_000;
export const LONG_READ_CACHE_TTL_MS = 300_000;
export const INVOICE_DETAIL_CACHE_TTL_MS = 600_000;
export const DEFAULT_READ_CACHE_MAX_ENTRIES = 250;
export const DEFAULT_QUOTA_COOLDOWN_MS = 120_000;
export const MAX_QUOTA_COOLDOWN_MS = 900_000;

interface CacheEntry<T> {
  scope: string;
  resource: string;
  value: T;
  expiresAtMs: number;
  storedAtMs: number;
}

interface StaleEntry<T> {
  scope: string;
  resource: string;
  value: T;
  storedAtMs: number;
  expiredAtMs: number;
}

interface InFlightEntry<T> {
  promise: Promise<T>;
  forced: boolean;
}

interface InvalidationRule {
  version: number;
  keyPrefix: string;
}

export interface GetOrFetchOptions {
  /** Bypass unexpired cached value and fetch fresh data (still deduplicates concurrent forced calls). */
  force?: boolean;
  /** Time-to-live in milliseconds for the fetched value. Defaults to `DEFAULT_READ_CACHE_TTL_MS`. */
  ttlMs?: number;
  /** Optional diagnostics source label (e.g. `org:branches`, `sa:organizations`). */
  source?: string;
  /**
   * When true (default), returns the last un-invalidated RAM value for the exact same `scope` +
   * `resource` if Firestore rejects with `resource-exhausted` or while the quota cooldown is active.
   */
  allowStaleOnQuota?: boolean;
  /** Optional explicit clock hook for deterministic testing. */
  nowMs?: () => number;
}

function buildCacheKey(scope: string, resource: string): string {
  const cleanScope = scope.trim();
  const cleanResource = resource.trim();
  if (!cleanScope) {
    throw new Error('FirestoreReadCache requires a non-empty security scope.');
  }
  if (!cleanResource) {
    throw new Error('FirestoreReadCache requires a non-empty resource key.');
  }
  return `${cleanScope}::${cleanResource}`;
}

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code.toLowerCase() : '';
  const msg = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';
  return (
    code === 'resource-exhausted' ||
    code.endsWith('/resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted')
  );
}

export class FirestoreQuotaCooldownError extends Error {
  readonly code = 'resource-exhausted';
  readonly remainingMs: number;
  readonly source: string;

  constructor(source: string, remainingMs: number) {
    const secs = Math.max(1, Math.ceil(remainingMs / 1000));
    super(
      `Quota exceeded cooldown active for ${source}. Pausing Firestore reads for ${secs}s without automatic retry.`
    );
    this.name = 'FirestoreQuotaCooldownError';
    this.remainingMs = Math.max(0, remainingMs);
    this.source = source;
  }
}

export function isFailedPreconditionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code.toLowerCase() : '';
  return code === 'failed-precondition' || code.endsWith('/failed-precondition');
}

/**
 * Only `failed-precondition` (e.g. missing composite index or unsupported aggregation)
 * is eligible for a secondary `getDocs` fallback after `getCountFromServer`.
 * Transient errors like `unavailable` or `deadline-exceeded`, as well as `resource-exhausted`
 * and `permission-denied`, MUST NOT trigger a second read.
 */
export function shouldFallbackFromCountAggregation(error: unknown): boolean {
  return isFailedPreconditionError(error);
}

export function isNonRetryableFirestoreReadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (isQuotaExceededError(error) || isFailedPreconditionError(error)) return true;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code.toLowerCase() : '';
  const msg = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';
  return (
    code === 'permission-denied' ||
    code.endsWith('/permission-denied') ||
    code === 'unauthenticated' ||
    code.endsWith('/unauthenticated') ||
    code === 'invalid-argument' ||
    code.endsWith('/invalid-argument') ||
    msg.includes('insufficient permissions') ||
    msg.includes('permission_denied') ||
    msg.includes('permission-denied')
  );
}

// =============================================================================
// RAM-Only Quota-Exceeded Circuit Breaker (No Automatic Retry Timers)
// =============================================================================

export interface FirestoreQuotaState {
  isBlocked: boolean;
  blockedUntilMs: number | null;
  remainingMs: number;
  consecutiveHits: number;
  lastErrorSource: string | null;
  lastErrorAtMs: number | null;
  lastErrorMessage: string | null;
  servingStaleData: boolean;
}

export class QuotaGuard {
  private blockedUntilMs: number | null = null;
  private consecutiveHits = 0;
  private lastErrorSource: string | null = null;
  private lastErrorAtMs: number | null = null;
  private lastErrorMessage: string | null = null;
  private servingStaleData = false;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly subscribers = new Set<(state: FirestoreQuotaState) => void>();

  constructor(
    baseCooldownMs = DEFAULT_QUOTA_COOLDOWN_MS,
    maxCooldownMs = MAX_QUOTA_COOLDOWN_MS
  ) {
    this.baseCooldownMs = Math.max(1_000, baseCooldownMs);
    this.maxCooldownMs = Math.max(this.baseCooldownMs, maxCooldownMs);
  }

  private emit(nowMs = Date.now()): void {
    const snapshot = this.getState(nowMs);
    for (const listener of Array.from(this.subscribers)) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  isBlocked(nowMs = Date.now()): boolean {
    if (this.blockedUntilMs === null) return false;
    return nowMs < this.blockedUntilMs;
  }

  getRemainingMs(nowMs = Date.now()): number {
    if (this.blockedUntilMs === null) return 0;
    return Math.max(0, this.blockedUntilMs - nowMs);
  }

  getState(nowMs = Date.now()): FirestoreQuotaState {
    const remainingMs = this.getRemainingMs(nowMs);
    const isBlocked = remainingMs > 0;
    return {
      isBlocked,
      blockedUntilMs: isBlocked ? this.blockedUntilMs : null,
      remainingMs,
      consecutiveHits: this.consecutiveHits,
      lastErrorSource: this.lastErrorSource,
      lastErrorAtMs: this.lastErrorAtMs,
      lastErrorMessage: this.lastErrorMessage,
      servingStaleData: isBlocked && this.servingStaleData,
    };
  }

  reportQuotaExceeded(
    source: string,
    error?: unknown,
    options?: { nowMs?: number; cooldownMs?: number; servingStale?: boolean }
  ): FirestoreQuotaState {
    const nowMs = options?.nowMs ?? Date.now();
    const alreadyBlocked = this.isBlocked(nowMs);
    // Only escalate backoff when a fresh failure happens outside an already-active cooldown window
    // (or when this is the first hit), so concurrent failing requests do not immediately jump to max.
    if (!alreadyBlocked) {
      this.consecutiveHits += 1;
      const computedCooldown =
        typeof options?.cooldownMs === 'number' && options.cooldownMs >= 0
          ? options.cooldownMs
          : Math.min(this.maxCooldownMs, this.baseCooldownMs * Math.pow(2, Math.max(0, this.consecutiveHits - 1)));
      this.blockedUntilMs = nowMs + computedCooldown;
    }
    this.lastErrorSource = source;
    this.lastErrorAtMs = nowMs;
    this.lastErrorMessage =
      error instanceof Error
        ? error.message
        : typeof (error as { message?: unknown } | null)?.message === 'string'
          ? String((error as { message: string }).message)
          : 'Quota exceeded';
    if (options?.servingStale) {
      this.servingStaleData = true;
    }
    this.emit(nowMs);
    return this.getState(nowMs);
  }

  markServingStale(nowMs = Date.now()): void {
    if (!this.isBlocked(nowMs) || this.servingStaleData) return;
    this.servingStaleData = true;
    this.emit(nowMs);
  }

  recordSuccess(nowMs = Date.now()): void {
    if (this.consecutiveHits === 0 && this.blockedUntilMs === null && !this.servingStaleData) {
      return;
    }
    this.blockedUntilMs = null;
    this.consecutiveHits = 0;
    this.servingStaleData = false;
    this.emit(nowMs);
  }

  reset(nowMs = Date.now()): void {
    const hadState =
      this.blockedUntilMs !== null ||
      this.consecutiveHits > 0 ||
      this.lastErrorSource !== null ||
      this.servingStaleData;
    this.blockedUntilMs = null;
    this.consecutiveHits = 0;
    this.lastErrorSource = null;
    this.lastErrorAtMs = null;
    this.lastErrorMessage = null;
    this.servingStaleData = false;
    if (hadState) {
      this.emit(nowMs);
    }
  }

  subscribe(listener: (state: FirestoreQuotaState) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }
}

export function formatQuotaExceededMessage(
  language: SupportedLanguage | string | null | undefined,
  options?: { remainingMs?: number; servingStale?: boolean }
): string {
  const remainingSec = Math.max(0, Math.ceil((options?.remainingMs ?? 0) / 1000));
  const servingStale = options?.servingStale === true;
  if (language === 'en') {
    const staleNote = servingStale ? ' Showing cached in-memory data when available.' : '';
    const waitNote = remainingSec > 0 ? ` Requests are paused for ~${remainingSec}s (no auto-retry).` : ' No automatic retries are running.';
    return `Daily Cloud Firestore read quota has been temporarily reached.${staleNote}${waitNote} Quota resets at midnight Pacific Time.`;
  }
  if (language === 'ur') {
    const staleNote = servingStale ? ' دستیاب ہونے پر میموری میں محفوظ ڈیٹا دکھایا جا رہا ہے۔' : '';
    const waitNote = remainingSec > 0 ? ` درخواستیں تقریباً ${remainingSec} سیکنڈ کے لیے روک دی گئی ہیں (کوئی خودکار کوشش نہیں)۔` : ' کوئی خودکار دوبارہ کوشش نہیں کی جا رہی۔';
    return `Cloud Firestore کا روزانہ ریڈ کوٹہ عارضی طور پر مکمل ہو گیا ہے۔${staleNote}${waitNote} کوٹہ پیسفک ٹائم کی آدھی رات کو ری سیٹ ہوگا۔`;
  }
  const staleNote = servingStale ? ' يتم عرض آخر بيانات متاحة في الذاكرة المؤقتة حالياً.' : '';
  const waitNote =
    remainingSec > 0
      ? ` تم إيقاف الطلبات الجديدة مؤقتاً لمدة ~${remainingSec} ثانية دون إعادة محاولة تلقائية.`
      : ' لا يتم إرسال أي إعادة محاولة تلقائية.';
  return `تم بلوغ حصة القراءات اليومية لـ Cloud Firestore مؤقتاً.${staleNote}${waitNote} تُعاد ضبط الحصة تلقائياً عند منتصف الليل بتوقيت المحيط الهادئ (Pacific Time).`;
}

// =============================================================================
// RAM-Only Firestore Read Diagnostics (Zero PII, Zero Browser Storage)
// =============================================================================

export interface ReadSourceStats {
  source: string;
  cacheHits: number;
  staleQuotaHits: number;
  dedupeHits: number;
  quotaBlocked: number;
  networkReads: number;
  docsRead: number;
  listenerAttachments: number;
  listenerDedupeHits: number;
  listenerEmissions: number;
  listenerErrors: number;
  quotaErrors: number;
  lastActivityMs: number;
}

export class FirestoreReadDiagnostics {
  private readonly sources = new Map<string, ReadSourceStats>();

  private getOrCreate(source: string): ReadSourceStats {
    const key = source.trim() || 'unknown';
    let entry = this.sources.get(key);
    if (!entry) {
      entry = {
        source: key,
        cacheHits: 0,
        staleQuotaHits: 0,
        dedupeHits: 0,
        quotaBlocked: 0,
        networkReads: 0,
        docsRead: 0,
        listenerAttachments: 0,
        listenerDedupeHits: 0,
        listenerEmissions: 0,
        listenerErrors: 0,
        quotaErrors: 0,
        lastActivityMs: 0,
      };
      this.sources.set(key, entry);
    }
    return entry;
  }

  recordCacheHit(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.cacheHits += 1;
    s.lastActivityMs = nowMs;
  }

  recordStaleQuotaHit(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.staleQuotaHits += 1;
    s.lastActivityMs = nowMs;
  }

  recordDedupeHit(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.dedupeHits += 1;
    s.lastActivityMs = nowMs;
  }

  recordQuotaBlocked(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.quotaBlocked += 1;
    s.lastActivityMs = nowMs;
  }

  recordNetworkRead(source: string, docsCount = 1, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.networkReads += 1;
    s.docsRead += Math.max(0, docsCount);
    s.lastActivityMs = nowMs;
  }

  recordListenerAttached(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.listenerAttachments += 1;
    s.lastActivityMs = nowMs;
  }

  recordListenerDedupe(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.listenerDedupeHits += 1;
    s.lastActivityMs = nowMs;
  }

  recordListenerEmission(source: string, docsCount = 1, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.listenerEmissions += 1;
    s.docsRead += Math.max(0, docsCount);
    s.lastActivityMs = nowMs;
  }

  recordListenerError(source: string, isQuota = false, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.listenerErrors += 1;
    if (isQuota) s.quotaErrors += 1;
    s.lastActivityMs = nowMs;
  }

  recordQuotaError(source: string, nowMs = Date.now()): void {
    const s = this.getOrCreate(source);
    s.quotaErrors += 1;
    s.lastActivityMs = nowMs;
  }

  getSourceStats(source: string): ReadSourceStats | undefined {
    const entry = this.sources.get(source.trim() || 'unknown');
    return entry ? { ...entry } : undefined;
  }

  getTopSources(limitCount = 15): ReadSourceStats[] {
    return Array.from(this.sources.values())
      .map((s) => ({ ...s }))
      .sort((a, b) => {
        if (b.docsRead !== a.docsRead) return b.docsRead - a.docsRead;
        if (b.networkReads !== a.networkReads) return b.networkReads - a.networkReads;
        return b.listenerEmissions - a.listenerEmissions;
      })
      .slice(0, Math.max(1, limitCount));
  }

  getSummary(): {
    totalNetworkReads: number;
    totalDocsRead: number;
    totalCacheHits: number;
    totalStaleQuotaHits: number;
    totalDedupeHits: number;
    totalQuotaBlocked: number;
    totalListenerAttachments: number;
    totalListenerDedupeHits: number;
    totalQuotaErrors: number;
    estimatedReadsSaved: number;
    sourceCount: number;
  } {
    let totalNetworkReads = 0;
    let totalDocsRead = 0;
    let totalCacheHits = 0;
    let totalStaleQuotaHits = 0;
    let totalDedupeHits = 0;
    let totalQuotaBlocked = 0;
    let totalListenerAttachments = 0;
    let totalListenerDedupeHits = 0;
    let totalQuotaErrors = 0;

    for (const s of this.sources.values()) {
      totalNetworkReads += s.networkReads;
      totalDocsRead += s.docsRead;
      totalCacheHits += s.cacheHits;
      totalStaleQuotaHits += s.staleQuotaHits;
      totalDedupeHits += s.dedupeHits;
      totalQuotaBlocked += s.quotaBlocked;
      totalListenerAttachments += s.listenerAttachments;
      totalListenerDedupeHits += s.listenerDedupeHits;
      totalQuotaErrors += s.quotaErrors;
    }

    return {
      totalNetworkReads,
      totalDocsRead,
      totalCacheHits,
      totalStaleQuotaHits,
      totalDedupeHits,
      totalQuotaBlocked,
      totalListenerAttachments,
      totalListenerDedupeHits,
      totalQuotaErrors,
      estimatedReadsSaved:
        totalCacheHits + totalStaleQuotaHits + totalDedupeHits + totalQuotaBlocked + totalListenerDedupeHits,
      sourceCount: this.sources.size,
    };
  }

  reset(): void {
    this.sources.clear();
  }
}

// =============================================================================
// RAM-Only Listener Registry (Prevents Duplicate Active `onSnapshot` Streams)
// =============================================================================

interface ActiveListenerRecord {
  key: string;
  source: string;
  refCount: number;
  attachedAtMs: number;
  unsubscribe: () => void;
}

export class FirestoreListenerRegistry {
  private readonly active = new Map<string, ActiveListenerRecord>();
  private readonly diagnostics: FirestoreReadDiagnostics;

  constructor(diagnostics?: FirestoreReadDiagnostics) {
    this.diagnostics = diagnostics ?? new FirestoreReadDiagnostics();
  }

  /**
   * Acquires a shared reference to a named realtime listener.
   * If a listener with the exact same `key` is already active, `attachFn` is NOT invoked again;
   * instead the reference count is incremented. When the final holder calls the returned release
   * function, the underlying Firestore `unsubscribe()` is invoked immediately.
   */
  acquire(key: string, source: string, attachFn: () => () => void): () => void {
    const cleanKey = key.trim();
    if (!cleanKey) {
      throw new Error('FirestoreListenerRegistry requires a non-empty listener key.');
    }

    let record = this.active.get(cleanKey);
    if (record) {
      record.refCount += 1;
      this.diagnostics.recordListenerDedupe(source);
    } else {
      const unsubscribe = attachFn();
      record = {
        key: cleanKey,
        source,
        refCount: 1,
        attachedAtMs: Date.now(),
        unsubscribe,
      };
      this.active.set(cleanKey, record);
      this.diagnostics.recordListenerAttached(source);
    }

    const capturedRecord = record;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.active.get(cleanKey);
      if (current !== capturedRecord) return;
      current.refCount -= 1;
      if (current.refCount <= 0) {
        this.active.delete(cleanKey);
        try {
          current.unsubscribe();
        } catch {
          // Ignore double-unsubscribe errors
        }
      }
    };
  }

  releaseKey(key: string): void {
    const cleanKey = key.trim();
    const current = this.active.get(cleanKey);
    if (!current) return;
    this.active.delete(cleanKey);
    try {
      current.unsubscribe();
    } catch {
      // Ignore unsubscribe errors
    }
  }

  unsubscribeAll(): void {
    const entries = Array.from(this.active.values());
    this.active.clear();
    for (const record of entries) {
      try {
        record.unsubscribe();
      } catch {
        // Ignore unsubscribe errors
      }
    }
  }

  activeCount(): number {
    return this.active.size;
  }

  has(key: string): boolean {
    return this.active.has(key.trim());
  }

  getActiveListeners(): Array<{ key: string; source: string; refCount: number; attachedAtMs: number }> {
    return Array.from(this.active.values()).map(({ key, source, refCount, attachedAtMs }) => ({
      key,
      source,
      refCount,
      attachedAtMs,
    }));
  }
}

// =============================================================================
// Tenant-Scoped RAM Cache with Stale-While-Quota & Forced-Call Deduplication
// =============================================================================

export class ScopedFirestoreReadCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly staleEntries = new Map<string, StaleEntry<unknown>>();
  private readonly inFlight = new Map<string, InFlightEntry<unknown>>();
  private readonly maxEntries: number;
  private globalGeneration = 0;
  private invalidationSeq = 0;
  private readonly recentInvalidations: InvalidationRule[] = [];
  readonly quotaGuard: QuotaGuard;
  readonly diagnostics: FirestoreReadDiagnostics;

  constructor(
    maxEntries = DEFAULT_READ_CACHE_MAX_ENTRIES,
    deps?: { quotaGuard?: QuotaGuard; diagnostics?: FirestoreReadDiagnostics }
  ) {
    this.maxEntries = Math.max(10, maxEntries);
    this.quotaGuard = deps?.quotaGuard ?? new QuotaGuard();
    this.diagnostics = deps?.diagnostics ?? new FirestoreReadDiagnostics();
  }

  private evictIfNeeded(): void {
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  private saveStale(key: string, entry: StaleEntry<unknown>): void {
    if (this.staleEntries.has(key)) {
      this.staleEntries.delete(key);
    } else {
      while (this.staleEntries.size >= this.maxEntries) {
        const oldestKey = this.staleEntries.keys().next().value;
        if (oldestKey === undefined) break;
        this.staleEntries.delete(oldestKey);
      }
    }
    this.staleEntries.set(key, entry);
  }

  private recordInvalidation(keyPrefix: string): void {
    this.invalidationSeq += 1;
    this.recentInvalidations.push({ version: this.invalidationSeq, keyPrefix });
    if (this.recentInvalidations.length > 500) {
      this.recentInvalidations.splice(0, this.recentInvalidations.length - 500);
    }
  }

  private wasInvalidatedSince(
    key: string,
    startGlobalGen: number,
    startInvalidationSeq: number
  ): boolean {
    if (this.globalGeneration !== startGlobalGen) return true;
    for (let i = this.recentInvalidations.length - 1; i >= 0; i -= 1) {
      const rule = this.recentInvalidations[i];
      if (rule.version <= startInvalidationSeq) break;
      if (key.startsWith(rule.keyPrefix)) return true;
    }
    return false;
  }

  get<T>(scope: string, resource: string, nowMs = Date.now()): T | undefined {
    const key = buildCacheKey(scope, resource);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (nowMs >= entry.expiresAtMs) {
      this.entries.delete(key);
      // Preserve expired snapshot in bounded RAM-only stale map strictly for quota-exceeded fallback.
      // Cleared immediately on invalidateResource / invalidateScope / clearAll.
      this.saveStale(key, {
        scope: entry.scope,
        resource: entry.resource,
        value: entry.value,
        storedAtMs: entry.storedAtMs,
        expiredAtMs: nowMs,
      });
      return undefined;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value as T;
  }

  /** Returns an expired-but-uninvalidated RAM snapshot (used strictly for quota-exceeded fallback). */
  getStale<T>(scope: string, resource: string): T | undefined {
    const key = buildCacheKey(scope, resource);
    const fresh = this.entries.get(key);
    if (fresh) return fresh.value as T;
    const stale = this.staleEntries.get(key);
    return stale ? (stale.value as T) : undefined;
  }

  set<T>(
    scope: string,
    resource: string,
    value: T,
    ttlMs = DEFAULT_READ_CACHE_TTL_MS,
    nowMs = Date.now()
  ): void {
    const key = buildCacheKey(scope, resource);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else {
      this.evictIfNeeded();
    }
    const safeTtl = Math.max(0, Number.isFinite(ttlMs) ? ttlMs : DEFAULT_READ_CACHE_TTL_MS);
    this.entries.set(key, {
      scope: scope.trim(),
      resource: resource.trim(),
      value,
      storedAtMs: nowMs,
      expiresAtMs: nowMs + safeTtl,
    });
    // Also keep stale copy updated in case this key expires later right before a quota error.
    this.saveStale(key, {
      scope: scope.trim(),
      resource: resource.trim(),
      value,
      storedAtMs: nowMs,
      expiredAtMs: nowMs + safeTtl,
    });
  }

  async getOrFetch<T>(
    scope: string,
    resource: string,
    fetcher: () => Promise<T>,
    options: GetOrFetchOptions = {}
  ): Promise<T> {
    const key = buildCacheKey(scope, resource);
    const ttlMs = options.ttlMs ?? DEFAULT_READ_CACHE_TTL_MS;
    const force = options.force === true;
    const allowStaleOnQuota = options.allowStaleOnQuota !== false;
    const source = options.source || resource.trim();
    const nowFn = options.nowMs ?? Date.now;
    const nowMs = nowFn();

    if (!force) {
      const cached = this.get<T>(scope, resource, nowMs);
      if (cached !== undefined) {
        this.diagnostics.recordCacheHit(source, nowMs);
        return cached;
      }
      const pending = this.inFlight.get(key);
      if (pending) {
        this.diagnostics.recordDedupeHit(source, nowMs);
        return pending.promise as Promise<T>;
      }
    } else {
      // Deduplicate concurrent forced refreshes (never launch duplicate forced reads simultaneously)
      const pending = this.inFlight.get(key);
      if (pending && pending.forced) {
        this.diagnostics.recordDedupeHit(source, nowMs);
        return pending.promise as Promise<T>;
      }
    }

    // Circuit breaker: when quota cooldown is active, NEVER fire a Firestore read.
    if (this.quotaGuard.isBlocked(nowMs)) {
      if (allowStaleOnQuota) {
        const stale = this.getStale<T>(scope, resource);
        if (stale !== undefined) {
          this.quotaGuard.markServingStale(nowMs);
          this.diagnostics.recordStaleQuotaHit(source, nowMs);
          return stale;
        }
      }
      this.diagnostics.recordQuotaBlocked(source, nowMs);
      throw new FirestoreQuotaCooldownError(source, this.quotaGuard.getRemainingMs(nowMs));
    }

    const startGlobalGen = this.globalGeneration;
    const startInvalidationSeq = this.invalidationSeq;
    let promise!: Promise<T>;
    promise = (async () => {
      try {
        const result = await fetcher();
        const doneMs = nowFn();
        this.quotaGuard.recordSuccess(doneMs);
        // Only write back if no clearAll / matching invalidation raced with this request
        if (!this.wasInvalidatedSince(key, startGlobalGen, startInvalidationSeq)) {
          this.set(scope, resource, result, ttlMs, doneMs);
        }
        return result;
      } catch (err) {
        const errMs = nowFn();
        if (isQuotaExceededError(err)) {
          const canServeStale =
            allowStaleOnQuota &&
            !this.wasInvalidatedSince(key, startGlobalGen, startInvalidationSeq);
          const stale = canServeStale ? this.getStale<T>(scope, resource) : undefined;
          this.diagnostics.recordQuotaError(source, errMs);
          this.quotaGuard.reportQuotaExceeded(source, err, {
            nowMs: errMs,
            servingStale: stale !== undefined,
          });
          if (stale !== undefined) {
            this.diagnostics.recordStaleQuotaHit(source, errMs);
            return stale;
          }
        }
        throw err;
      } finally {
        if (this.inFlight.get(key)?.promise === promise) {
          this.inFlight.delete(key);
        }
      }
    })();

    this.inFlight.set(key, { promise, forced: force });
    return promise;
  }

  /** Invalidates all cached (and stale) entries whose `resource` starts with `resourcePrefix` inside `scope`. */
  invalidateResource(scope: string, resourcePrefix: string): void {
    const cleanScope = scope.trim();
    const cleanPrefix = resourcePrefix.trim();
    if (!cleanScope || !cleanPrefix) return;
    const keyPrefix = `${cleanScope}::${cleanPrefix}`;
    this.recordInvalidation(keyPrefix);
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(keyPrefix)) {
        this.entries.delete(key);
      }
    }
    for (const key of Array.from(this.staleEntries.keys())) {
      if (key.startsWith(keyPrefix)) {
        this.staleEntries.delete(key);
      }
    }
    for (const key of Array.from(this.inFlight.keys())) {
      if (key.startsWith(keyPrefix)) {
        this.inFlight.delete(key);
      }
    }
  }

  /** Invalidates every cached (and stale) entry belonging to `scope` (e.g., on organization switch). */
  invalidateScope(scope: string): void {
    const cleanScope = scope.trim();
    if (!cleanScope) return;
    const keyPrefix = `${cleanScope}::`;
    this.recordInvalidation(keyPrefix);
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(keyPrefix)) {
        this.entries.delete(key);
      }
    }
    for (const key of Array.from(this.staleEntries.keys())) {
      if (key.startsWith(keyPrefix)) {
        this.staleEntries.delete(key);
      }
    }
    for (const key of Array.from(this.inFlight.keys())) {
      if (key.startsWith(keyPrefix)) {
        this.inFlight.delete(key);
      }
    }
  }

  /** Clears all cached entries, stale snapshots, and in-flight references (call on logout or UID change). */
  clearAll(): void {
    this.globalGeneration += 1;
    this.recentInvalidations.length = 0;
    this.entries.clear();
    this.staleEntries.clear();
    this.inFlight.clear();
  }

  size(): number {
    return this.entries.size;
  }

  staleSize(): number {
    return this.staleEntries.size;
  }
}

export const firestoreQuotaGuard = new QuotaGuard();
export const firestoreReadDiagnostics = new FirestoreReadDiagnostics();
export const firestoreListenerRegistry = new FirestoreListenerRegistry(firestoreReadDiagnostics);
export const firestoreReadCache = new ScopedFirestoreReadCache(DEFAULT_READ_CACHE_MAX_ENTRIES, {
  quotaGuard: firestoreQuotaGuard,
  diagnostics: firestoreReadDiagnostics,
});

// Expose a safe, read-only RAM diagnostics handle in browser devtools (zero PII / zero UI clutter)
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__ALEQFAL_FIRESTORE_DIAG__ = {
    summary: () => firestoreReadDiagnostics.getSummary(),
    topSources: (limitCount = 15) => firestoreReadDiagnostics.getTopSources(limitCount),
    activeListeners: () => firestoreListenerRegistry.getActiveListeners(),
    quotaStatus: () => firestoreQuotaGuard.getState(),
    cacheSize: () => ({
      active: firestoreReadCache.size(),
      staleBackup: firestoreReadCache.staleSize(),
    }),
    reset: () => {
      firestoreReadDiagnostics.reset();
    },
  };
}

export function orgCacheScope(orgId: string): string {
  return `org:${orgId.trim()}`;
}

export function userCacheScope(uid: string): string {
  return `user:${uid.trim()}`;
}

export function superAdminCacheScope(uid: string): string {
  return `super_admin:${uid.trim()}`;
}

/**
 * Applies a Firestore-style partial update object onto an in-memory object, converting
 * `deleteField()` sentinels (or explicit `undefined` values) into property removals so
 * local RAM state and cache stay clean without requiring an extra `getDoc`/`getDocs` read.
 */
export function applyFirestorePatchToLocalObject<T extends Record<string, any>>(
  prev: T,
  patch: Record<string, unknown>
): T {
  const next: Record<string, any> = { ...prev };
  for (const [key, value] of Object.entries(patch)) {
    const isDeleteSentinel =
      value !== null &&
      typeof value === 'object' &&
      ((value as { _methodName?: unknown })._methodName === 'deleteField' ||
        (value as { __sentinel?: unknown }).__sentinel === 'deleteField');
    if (isDeleteSentinel || value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next as T;
}

/**
 * Shallow JSON-based equivalence helper for avoiding unnecessary React state reference updates
 * when a Firestore `onSnapshot` emits an unchanged document payload.
 */
export function areFirestoreValuesEquivalent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Normalizes a Firestore Timestamp, Date, ISO string, or nullish value into a stable primitive key
 * for use inside React `useEffect` / `useMemo` dependency arrays.
 */
export function toStableTimestampKey(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : String(value.getTime());
  }
  if (typeof value === 'object') {
    const obj = value as { seconds?: unknown; nanoseconds?: unknown; toMillis?: () => number };
    if (typeof obj.toMillis === 'function') {
      try {
        return String(obj.toMillis());
      } catch {
        // fall through
      }
    }
    if (typeof obj.seconds === 'number') {
      return `${obj.seconds}.${typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0}`;
    }
  }
  return '';
}

export interface UserProfileSecurityScopeSnapshot {
  orgId?: string | null;
  role?: string | null;
  branchId?: string | null;
  branchIds?: readonly string[] | null;
  permissions?: object | null;
}

export interface UserProfileSecurityScopeChange {
  orgChanged: boolean;
  roleChanged: boolean;
  permissionsChanged: boolean;
  branchChanged: boolean;
  shouldInvalidateCache: boolean;
  shouldClearOperationalState: boolean;
  shouldClearAuditLogs: boolean;
  shouldClearBranchScopedData: boolean;
}

function canonicalizePermissionFlags(permissions: object | null | undefined): string {
  if (!permissions || typeof permissions !== 'object') return '{}';
  const record = permissions as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (value !== undefined) {
      sorted[key] = value;
    }
  }
  try {
    return JSON.stringify(sorted);
  } catch {
    return '';
  }
}

function canonicalizeAssignedBranches(
  branchId: string | null | undefined,
  branchIds: readonly string[] | null | undefined
): string {
  const primary = typeof branchId === 'string' ? branchId.trim() : '';
  const extra = Array.isArray(branchIds)
    ? Array.from(
        new Set(branchIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))
      ).sort()
    : [];
  return `${primary}|${extra.join(',')}`;
}

/**
 * Detects security-sensitive changes (`orgId`, `role`, `permissions`, `branchId`/`branchIds`)
 * on a live `users/{uid}` snapshot so stale cache entries and permission-scoped React state
 * are cleared immediately without disrupting benign profile edits (e.g. displayName/phone).
 */
export function detectUserProfileSecurityScopeChange(
  prev: UserProfileSecurityScopeSnapshot | null | undefined,
  next: UserProfileSecurityScopeSnapshot,
  activeOrgId?: string | null
): UserProfileSecurityScopeChange {
  const prevOrg = typeof prev?.orgId === 'string' ? prev.orgId.trim() : '';
  const nextOrg = typeof next?.orgId === 'string' ? next.orgId.trim() : '';
  const cleanActiveOrg = typeof activeOrgId === 'string' ? activeOrgId.trim() : '';

  const orgChanged = Boolean(
    (prevOrg && nextOrg !== prevOrg) || (cleanActiveOrg && nextOrg !== cleanActiveOrg)
  );
  const roleChanged = Boolean(prev && (prev.role ?? '') !== (next.role ?? ''));
  const permissionsChanged = Boolean(
    prev &&
      canonicalizePermissionFlags(prev.permissions) !==
        canonicalizePermissionFlags(next.permissions)
  );
  const branchChanged = Boolean(
    prev &&
      canonicalizeAssignedBranches(prev.branchId, prev.branchIds) !==
        canonicalizeAssignedBranches(next.branchId, next.branchIds)
  );

  const shouldInvalidateCache = orgChanged || roleChanged || permissionsChanged || branchChanged;
  return {
    orgChanged,
    roleChanged,
    permissionsChanged,
    branchChanged,
    shouldInvalidateCache,
    shouldClearOperationalState: orgChanged,
    shouldClearAuditLogs: shouldInvalidateCache,
    shouldClearBranchScopedData: orgChanged || roleChanged || branchChanged,
  };
}
