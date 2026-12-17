/**
 * Firestore Adapter for the Central Archive Engine — الإقفال | AL EQFAL
 * -------------------------------------------------------------------
 * Uses the named Firestore database (`ai-studio-aleqfal-cf1d4528-a7af-44d6-b623-8a556a614788`)
 * initialized in `src/lib/firebase.ts`.
 *
 * Spark & safety guarantees:
 *   - ZERO localStorage / sessionStorage / IndexedDB usage (RAM cache only via `firestoreReadCache`).
 *   - Integrates with `firestoreQuotaGuard` (aborts immediately when in quota cooldown — zero retry loops!).
 *   - Uses single-field `where('orgId', '==', orgId)` queries so NO undeployed composite indexes are required.
 *   - Handles `permission-denied` on `archiveIndexes`, `archiveRuns`, and `archiveConfigs` by raising
 *     `ArchiveRulesNotDeployedError` so the engine degrades transparently until candidate rules are deployed.
 *   - Handles `permission-denied` on `deleteArchivedRefs` by returning `{ deleted, skippedReason: 'rules_protected' }`.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { Branch, Organization } from '../types';
import {
  ARCHIVE_CONFIGS_COLLECTION,
  ARCHIVE_INDEXES_COLLECTION,
  ARCHIVE_RUNS_COLLECTION,
  ArchiveDataPort,
  ArchiveIndexRecord,
  ArchivePurgeResult,
  ArchiveRecordRef,
  ArchiveRulesNotDeployedError,
  ArchiveRunRecord,
  ArchiveSchedulePolicy,
} from '../types/archive';
import {
  DEFAULT_READ_CACHE_TTL_MS,
  FirestoreQuotaCooldownError,
  firestoreQuotaGuard,
  firestoreReadCache,
  firestoreReadDiagnostics,
  isQuotaExceededError,
  orgCacheScope,
} from '../utils/firestoreReadCache';

const MAX_WRITE_BATCH_OPS = 400;

/**
 * Secondary collections whose `allow list` rules restrict non-Super-Admin reads
 * (e.g. `platformAuditLogs` is Super-Admin-only; `notifications` requires `feedKeys`).
 * Core financial collections (`closings`, `purchases`, `payrollRuns`, etc.) are NOT in this set
 * so any real permission error on core data surfaces explicitly.
 */
const OPTIONAL_RESTRICTED_LIST_COLLECTIONS = new Set([
  'platformAuditLogs',
  'notifications',
  'memberOrgHistory',
  'managerInvites',
]);

function getErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code.toLowerCase() : '';
}

function isPermissionDenied(err: unknown): boolean {
  const code = getErrorCode(err);
  if (code === 'permission-denied' || code.endsWith('/permission-denied')) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  return msg.includes('missing or insufficient permissions') || msg.includes('permission-denied');
}

function assertNotQuotaBlocked(source: string): void {
  if (firestoreQuotaGuard.isBlocked()) {
    const state = firestoreQuotaGuard.getState();
    firestoreReadDiagnostics.recordQuotaBlocked(source);
    throw new FirestoreQuotaCooldownError(source, state.remainingMs);
  }
}

function handleReadFailure(source: string, err: unknown): never {
  if (isQuotaExceededError(err)) {
    firestoreReadDiagnostics.recordQuotaError(source);
    const state = firestoreQuotaGuard.reportQuotaExceeded(source, err);
    throw new FirestoreQuotaCooldownError(source, state.remainingMs);
  }
  throw err;
}

/** Strips `undefined` recursively because Firestore rejects `undefined` field values. */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => stripUndefined(v)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefined(v);
    }
    return out as T;
  }
  return value;
}

export function createFirestoreArchiveDataPort(): ArchiveDataPort {
  return {
    isQuotaBlocked() {
      return firestoreQuotaGuard.isBlocked();
    },

    invalidateOrgCache(orgId: string) {
      if (!orgId) return;
      firestoreReadCache.invalidateResource(orgCacheScope(orgId), 'archive:');
    },

    async listOrganizations(): Promise<Organization[]> {
      const source = 'archive:listOrganizations';
      assertNotQuotaBlocked(source);
      try {
        const snap = await getDocs(collection(db, 'organizations'));
        firestoreQuotaGuard.recordSuccess();
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Organization, 'id'>) }));
      } catch (err) {
        handleReadFailure(source, err);
      }
    },

    async getOrganization(orgId: string): Promise<Organization | null> {
      const source = `archive:getOrganization:${orgId}`;
      assertNotQuotaBlocked(source);
      try {
        const snap = await getDoc(doc(db, 'organizations', orgId));
        firestoreQuotaGuard.recordSuccess();
        if (!snap.exists()) return null;
        return { id: snap.id, ...(snap.data() as Omit<Organization, 'id'>) };
      } catch (err) {
        handleReadFailure(source, err);
      }
    },

    async listBranchesByOrg(orgId: string): Promise<Branch[]> {
      const source = `archive:listBranches:${orgId}`;
      assertNotQuotaBlocked(source);
      try {
        const q = query(collection(db, 'branches'), where('orgId', '==', orgId));
        const snap = await getDocs(q);
        firestoreQuotaGuard.recordSuccess();
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Branch, 'id'>) }));
      } catch (err) {
        handleReadFailure(source, err);
      }
    },

    async queryCollectionByOrg(
      collectionName: string,
      orgId: string
    ): Promise<Record<string, unknown>[]> {
      const source = `archive:query:${collectionName}`;
      assertNotQuotaBlocked(source);
      try {
        const q = query(collection(db, collectionName), where('orgId', '==', orgId));
        const snap = await getDocs(q);
        firestoreQuotaGuard.recordSuccess();
        return snap.docs.map((d) => ({
          ...(d.data() as Record<string, unknown>),
          id: d.id,
        }));
      } catch (err) {
        if (isPermissionDenied(err) && OPTIONAL_RESTRICTED_LIST_COLLECTIONS.has(collectionName)) {
          return [];
        }
        handleReadFailure(source, err);
      }
    },

    async listSubcollectionDocs(subcollectionPath: string): Promise<Record<string, unknown>[]> {
      const source = `archive:subcol:${subcollectionPath.split('/')[0]}`;
      assertNotQuotaBlocked(source);
      try {
        const snap = await getDocs(collection(db, subcollectionPath));
        firestoreQuotaGuard.recordSuccess();
        return snap.docs.map((d) => ({
          ...(d.data() as Record<string, unknown>),
          id: d.id,
        }));
      } catch (err) {
        handleReadFailure(source, err);
      }
    },

    async listArchiveIndexes(orgId?: string): Promise<ArchiveIndexRecord[]> {
      const scope = orgId ? orgCacheScope(orgId) : 'platform:archive';
      const resource = orgId ? 'archive:indexes:org' : 'archive:indexes:all';
      return firestoreReadCache.getOrFetch(
        scope,
        resource,
        async () => {
          const source = 'archive:listArchiveIndexes';
          assertNotQuotaBlocked(source);
          try {
            const q = orgId
              ? query(collection(db, ARCHIVE_INDEXES_COLLECTION), where('orgId', '==', orgId))
              : query(collection(db, ARCHIVE_INDEXES_COLLECTION));
            const snap = await getDocs(q);
            firestoreQuotaGuard.recordSuccess();
            const list = snap.docs.map((d) => ({
              ...(d.data() as ArchiveIndexRecord),
              id: d.id,
            }));
            list.sort((a, b) => (a.verifiedAt < b.verifiedAt ? 1 : a.verifiedAt > b.verifiedAt ? -1 : 0));
            return list;
          } catch (err) {
            if (isPermissionDenied(err)) {
              throw new ArchiveRulesNotDeployedError(ARCHIVE_INDEXES_COLLECTION);
            }
            handleReadFailure(source, err);
          }
        },
        { ttlMs: DEFAULT_READ_CACHE_TTL_MS, source: 'archive:listArchiveIndexes' }
      );
    },

    async saveArchiveIndex(index: ArchiveIndexRecord): Promise<void> {
      const source = 'archive:saveArchiveIndex';
      assertNotQuotaBlocked(source);
      try {
        await setDoc(doc(db, ARCHIVE_INDEXES_COLLECTION, index.id), stripUndefined(index));
        firestoreQuotaGuard.recordSuccess();
        firestoreReadCache.invalidateResource(orgCacheScope(index.orgId), 'archive:indexes');
        firestoreReadCache.invalidateResource('platform:archive', 'archive:indexes');
      } catch (err) {
        if (isPermissionDenied(err)) {
          throw new ArchiveRulesNotDeployedError(`${ARCHIVE_INDEXES_COLLECTION}/${index.id}`);
        }
        handleReadFailure(source, err);
      }
    },

    async listArchiveRuns(orgId?: string): Promise<ArchiveRunRecord[]> {
      const scope = orgId ? orgCacheScope(orgId) : 'platform:archive';
      const resource = orgId ? 'archive:runs:org' : 'archive:runs:all';
      return firestoreReadCache.getOrFetch(
        scope,
        resource,
        async () => {
          const source = 'archive:listArchiveRuns';
          assertNotQuotaBlocked(source);
          try {
            const q = orgId
              ? query(collection(db, ARCHIVE_RUNS_COLLECTION), where('orgId', '==', orgId))
              : query(collection(db, ARCHIVE_RUNS_COLLECTION));
            const snap = await getDocs(q);
            firestoreQuotaGuard.recordSuccess();
            const list = snap.docs.map((d) => ({
              ...(d.data() as ArchiveRunRecord),
              id: d.id,
              persistedToFirestore: true,
            }));
            list.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
            return list;
          } catch (err) {
            if (isPermissionDenied(err)) {
              throw new ArchiveRulesNotDeployedError(ARCHIVE_RUNS_COLLECTION);
            }
            handleReadFailure(source, err);
          }
        },
        { ttlMs: DEFAULT_READ_CACHE_TTL_MS, source: 'archive:listArchiveRuns' }
      );
    },

    async saveArchiveRun(run: ArchiveRunRecord): Promise<void> {
      const source = 'archive:saveArchiveRun';
      assertNotQuotaBlocked(source);
      // Keep the persisted run document compact (cap nested chunks/errors arrays)
      const compactRun = stripUndefined({
        ...run,
        persistedToFirestore: true,
        errors: run.errors.slice(0, 100),
        orgResults: run.orgResults.slice(0, 100).map((o) => ({
          ...o,
          chunks: o.chunks.slice(0, 200),
        })),
      });
      try {
        await setDoc(doc(db, ARCHIVE_RUNS_COLLECTION, run.id), compactRun);
        firestoreQuotaGuard.recordSuccess();
        if (run.orgId && run.orgId !== 'platform') {
          firestoreReadCache.invalidateResource(orgCacheScope(run.orgId), 'archive:runs');
        }
        firestoreReadCache.invalidateResource('platform:archive', 'archive:runs');
      } catch (err) {
        if (isPermissionDenied(err)) {
          throw new ArchiveRulesNotDeployedError(`${ARCHIVE_RUNS_COLLECTION}/${run.id}`);
        }
        handleReadFailure(source, err);
      }
    },

    async getArchivePolicy(orgId: string): Promise<ArchiveSchedulePolicy | null> {
      const scope = orgCacheScope(orgId);
      return firestoreReadCache.getOrFetch(
        scope,
        'archive:policy',
        async () => {
          const source = 'archive:getArchivePolicy';
          assertNotQuotaBlocked(source);
          try {
            const snap = await getDoc(doc(db, ARCHIVE_CONFIGS_COLLECTION, orgId));
            firestoreQuotaGuard.recordSuccess();
            if (!snap.exists()) return null;
            return { ...(snap.data() as ArchiveSchedulePolicy), orgId: snap.id };
          } catch (err) {
            if (isPermissionDenied(err)) {
              throw new ArchiveRulesNotDeployedError(`${ARCHIVE_CONFIGS_COLLECTION}/${orgId}`);
            }
            handleReadFailure(source, err);
          }
        },
        { ttlMs: DEFAULT_READ_CACHE_TTL_MS, source: 'archive:getArchivePolicy' }
      );
    },

    async saveArchivePolicy(policy: ArchiveSchedulePolicy): Promise<void> {
      const source = 'archive:saveArchivePolicy';
      assertNotQuotaBlocked(source);
      try {
        await setDoc(doc(db, ARCHIVE_CONFIGS_COLLECTION, policy.orgId), stripUndefined(policy));
        firestoreQuotaGuard.recordSuccess();
        firestoreReadCache.invalidateResource(orgCacheScope(policy.orgId), 'archive:policy');
      } catch (err) {
        if (isPermissionDenied(err)) {
          throw new ArchiveRulesNotDeployedError(`${ARCHIVE_CONFIGS_COLLECTION}/${policy.orgId}`);
        }
        handleReadFailure(source, err);
      }
    },

    async deleteArchivedRefs(_orgId: string, refs: ArchiveRecordRef[]): Promise<ArchivePurgeResult> {
      if (!refs || refs.length === 0) {
        return { deleted: 0, skippedReason: 'empty' };
      }
      if (firestoreQuotaGuard.isBlocked()) {
        return { deleted: 0, skippedReason: 'quota_blocked' };
      }

      // Group refs by collectionPath so a rules-protected collection does not abort another
      const byCollection = new Map<string, ArchiveRecordRef[]>();
      for (const ref of refs) {
        if (!ref.collectionPath || !ref.id) continue;
        const list = byCollection.get(ref.collectionPath) || [];
        list.push(ref);
        byCollection.set(ref.collectionPath, list);
      }

      let deleted = 0;
      let anyRulesProtected = false;

      for (const group of byCollection.values()) {
        for (let i = 0; i < group.length; i += MAX_WRITE_BATCH_OPS) {
          const slice = group.slice(i, i + MAX_WRITE_BATCH_OPS);
          try {
            const batch = writeBatch(db);
            for (const ref of slice) {
              batch.delete(doc(db, ref.collectionPath, ref.id));
            }
            await batch.commit();
            deleted += slice.length;
          } catch (err) {
            if (isPermissionDenied(err)) {
              anyRulesProtected = true;
              break;
            }
            if (isQuotaExceededError(err)) {
              firestoreQuotaGuard.reportQuotaExceeded('archive:deleteArchivedRefs', err);
              return { deleted, skippedReason: 'quota_blocked' };
            }
            throw err;
          }
        }
      }

      return {
        deleted,
        ...(anyRulesProtected ? { skippedReason: 'rules_protected' as const } : {}),
      };
    },
  };
}
