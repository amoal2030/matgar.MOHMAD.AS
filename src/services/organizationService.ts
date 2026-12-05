import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { isValidUserRole, normalizePermissions } from '../security/permissions';
import type { UserProfile } from '../types/auth';
import type {
  BranchRecord,
  BusinessType,
  CreateOrganizationInput,
  CreateStoreInput,
  OrganizationRecord,
  OrganizationStatus,
  StoreCurrency,
  StoreRecord,
  StoreStatus,
  UpdateOrganizationInput,
  UpdateStoreInput,
} from '../types/organization';
import { parseFirebaseAuthError } from '../utils/authErrors';
import {
  OperationType,
  attachFirestoreDiagnostic,
  extractFirestoreDiagnostic,
  type FirestoreDiagnosticMeta,
} from '../utils/firestoreErrors';
import { FIRESTORE_DATABASE_ID, auth, db } from './firebase';

function generateEntityId(prefix: 'org' | 'store'): string {
  const bytes = new Uint8Array(6);
  window.crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${Date.now().toString(36)}_${suffix}`;
}

export function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'object' && val !== null) {
    const ts = val as { toMillis?: () => number; toDate?: () => Date; seconds?: number };
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function mapOrganizationDoc(id: string, data: Record<string, unknown>): OrganizationRecord {
  const businessType = (
    typeof data.businessType === 'string' ? data.businessType : 'retail'
  ) as BusinessType;
  const status: OrganizationStatus = data.status === 'inactive' ? 'inactive' : 'active';

  return {
    id: typeof data.id === 'string' ? data.id : id,
    name: typeof data.name === 'string' ? data.name : '',
    nameEn: typeof data.nameEn === 'string' && data.nameEn.trim() ? data.nameEn.trim() : null,
    slug: typeof data.slug === 'string' ? data.slug : '',
    businessType,
    contactEmail: typeof data.contactEmail === 'string' ? data.contactEmail : '',
    contactPhone: typeof data.contactPhone === 'string' ? data.contactPhone : '',
    city: typeof data.city === 'string' ? data.city : '',
    country: typeof data.country === 'string' ? data.country : 'SA',
    status,
    managerUid:
      typeof data.managerUid === 'string' && data.managerUid.trim()
        ? data.managerUid.trim()
        : null,
    createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : '',
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function mapStoreDoc(id: string, data: Record<string, unknown>): StoreRecord {
  const currency = (typeof data.currency === 'string' ? data.currency : 'SAR') as StoreCurrency;
  const status: StoreStatus =
    data.status === 'draft' || data.status === 'suspended' ? data.status : 'active';

  return {
    id: typeof data.id === 'string' ? data.id : id,
    organizationId: typeof data.organizationId === 'string' ? data.organizationId : '',
    name: typeof data.name === 'string' ? data.name : '',
    nameEn: typeof data.nameEn === 'string' && data.nameEn.trim() ? data.nameEn.trim() : null,
    slug: typeof data.slug === 'string' ? data.slug : '',
    currency,
    defaultLanguage: data.defaultLanguage === 'en' ? 'en' : 'ar',
    description: typeof data.description === 'string' ? data.description : '',
    status,
    createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : '',
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function mapBranchDoc(id: string, data: Record<string, unknown>): BranchRecord {
  return {
    id: typeof data.id === 'string' ? data.id : id,
    organizationId: typeof data.organizationId === 'string' ? data.organizationId : '',
    storeId:
      typeof data.storeId === 'string' && data.storeId.trim() ? data.storeId.trim() : null,
    name: typeof data.name === 'string' ? data.name : '',
    city: typeof data.city === 'string' ? data.city : '',
    address: typeof data.address === 'string' ? data.address : '',
    status: data.status === 'inactive' ? 'inactive' : 'active',
    managerUid:
      typeof data.managerUid === 'string' && data.managerUid.trim()
        ? data.managerUid.trim()
        : null,
    createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : '',
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

async function isSlugTaken(
  collectionName: 'organizations' | 'stores',
  slug: string,
  excludeId?: string
): Promise<boolean> {
  const q = query(collection(db, collectionName), where('slug', '==', slug));
  const snap = await getDocsFromServer(q).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path: `${collectionName} (where slug == "${slug}")`,
      source: 'organizationService.isSlugTaken',
    });
  });
  return snap.docs.some((d) => d.id !== excludeId);
}

function buildOrgPayload(
  orgId: string,
  input: CreateOrganizationInput,
  createdByUid: string
) {
  const cleanNameEn = input.nameEn?.trim();
  return {
    id: orgId,
    name: input.name.trim().slice(0, 120),
    nameEn: cleanNameEn ? cleanNameEn.slice(0, 120) : null,
    slug: input.slug.trim().toLowerCase(),
    businessType: input.businessType,
    contactEmail: input.contactEmail.trim().toLowerCase(),
    contactPhone: (input.contactPhone || '').trim().slice(0, 30),
    city: input.city.trim().slice(0, 80),
    country: input.country.trim().slice(0, 80) || 'SA',
    status: input.status,
    managerUid: null,
    createdByUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildStorePayload(
  storeId: string,
  input: CreateStoreInput,
  createdByUid: string
) {
  const cleanNameEn = input.nameEn?.trim();
  return {
    id: storeId,
    organizationId: input.organizationId,
    name: input.name.trim().slice(0, 120),
    nameEn: cleanNameEn ? cleanNameEn.slice(0, 120) : null,
    slug: input.slug.trim().toLowerCase(),
    currency: input.currency,
    defaultLanguage: input.defaultLanguage,
    description: (input.description || '').trim().slice(0, 500),
    status: input.status,
    createdByUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export async function listOrganizations(): Promise<OrganizationRecord[]> {
  const snap = await getDocsFromServer(collection(db, 'organizations')).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path: 'organizations',
      source: 'organizationService.listOrganizations',
    });
  });
  return snap.docs
    .map((d) => mapOrganizationDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
}

export async function getOrganizationById(orgId: string): Promise<OrganizationRecord | null> {
  const path = `organizations/${orgId}`;
  const snap = await getDocFromServer(doc(db, 'organizations', orgId)).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.GET,
      path,
      source: 'organizationService.getOrganizationById',
    });
  });
  if (!snap.exists()) return null;
  return mapOrganizationDoc(snap.id, snap.data() as Record<string, unknown>);
}

export async function listAllStores(): Promise<StoreRecord[]> {
  const snap = await getDocsFromServer(collection(db, 'stores')).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path: 'stores',
      source: 'organizationService.listAllStores',
    });
  });
  return snap.docs
    .map((d) => mapStoreDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
}

export async function listStoresByOrganization(orgId: string): Promise<StoreRecord[]> {
  const q = query(collection(db, 'stores'), where('organizationId', '==', orgId));
  const snap = await getDocsFromServer(q).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path: `stores (organizationId=${orgId})`,
      source: 'organizationService.listStoresByOrganization',
    });
  });
  return snap.docs
    .map((d) => mapStoreDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
}

export async function listBranchesByOrganization(orgId: string): Promise<BranchRecord[]> {
  const q = query(collection(db, 'branches'), where('organizationId', '==', orgId));
  const snap = await getDocsFromServer(q).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path: `branches (organizationId=${orgId})`,
      source: 'organizationService.listBranchesByOrganization',
    });
  });
  return snap.docs
    .map((d) => mapBranchDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
}

export async function fetchOrganizationManager(
  org: OrganizationRecord
): Promise<UserProfile | null> {
  if (org.managerUid) {
    const snap = await getDocFromServer(doc(db, 'users', org.managerUid)).catch((err) => {
      throw attachFirestoreDiagnostic(err, {
        operation: OperationType.GET,
        path: 'users/{managerUid}',
        source: 'organizationService.fetchOrganizationManager',
      });
    });
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      if (!isValidUserRole(data.role)) {
        throw {
          code: 'invalid-role',
          message: 'بيانات دور مدير المؤسسة المسجلة غير صالحة.',
        };
      }
      return {
        uid: snap.id,
        email: typeof data.email === 'string' ? data.email : '',
        displayName: typeof data.displayName === 'string' ? data.displayName : '',
        role: data.role,
        organizationId:
          typeof data.organizationId === 'string' ? data.organizationId : null,
        branchId: typeof data.branchId === 'string' ? data.branchId : null,
        permissions: normalizePermissions(data.permissions),
        status:
          data.status === 'active' || data.status === 'pending'
            ? data.status
            : 'suspended',
        emailVerified: data.emailVerified === true,
        createdAt: data.createdAt as UserProfile['createdAt'],
        updatedAt: data.updatedAt as UserProfile['updatedAt'],
        lastLoginAt: data.lastLoginAt as UserProfile['lastLoginAt'],
      };
    }
  }

  const q = query(
    collection(db, 'users'),
    where('organizationId', '==', org.id),
    where('role', '==', 'org_manager')
  );
  const snap = await getDocsFromServer(q).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.LIST,
      path: `users (organizationId=${org.id}, role=org_manager)`,
      source: 'organizationService.fetchOrganizationManager',
    });
  });
  if (snap.empty) return null;
  const first = snap.docs[0];
  const data = first.data() as Record<string, unknown>;
  if (!isValidUserRole(data.role)) {
    throw {
      code: 'invalid-role',
      message: 'بيانات دور مدير المؤسسة المسجلة غير صالحة.',
    };
  }
  return {
    uid: first.id,
    email: typeof data.email === 'string' ? data.email : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    role: data.role,
    organizationId:
      typeof data.organizationId === 'string' ? data.organizationId : null,
    branchId: typeof data.branchId === 'string' ? data.branchId : null,
    permissions: normalizePermissions(data.permissions),
    status:
      data.status === 'active' || data.status === 'pending' ? data.status : 'suspended',
    emailVerified: data.emailVerified === true,
    createdAt: data.createdAt as UserProfile['createdAt'],
    updatedAt: data.updatedAt as UserProfile['updatedAt'],
    lastLoginAt: data.lastLoginAt as UserProfile['lastLoginAt'],
  };
}

export async function createOrganizationOnly(
  input: CreateOrganizationInput,
  createdByUid: string
): Promise<OrganizationRecord> {
  const cleanSlug = input.slug.trim().toLowerCase();
  if (await isSlugTaken('organizations', cleanSlug)) {
    throw {
      code: 'org-slug-exists',
      message: 'معرّف المؤسسة (Slug) مستخدم لمؤسسة أخرى بالفعل.',
    };
  }

  const orgId = generateEntityId('org');
  const orgRef = doc(db, 'organizations', orgId);
  const orgSlugRef = doc(db, 'organizationSlugs', cleanSlug);

  await runTransaction(db, async (tx) => {
    const slugSnap = await tx.get(orgSlugRef);
    if (slugSnap.exists()) {
      throw {
        code: 'org-slug-exists',
        message: 'معرّف المؤسسة (Slug) محجوز لمؤسسة أخرى بالفعل.',
      };
    }

    tx.set(orgRef, buildOrgPayload(orgId, input, createdByUid));
    tx.set(orgSlugRef, {
      slug: cleanSlug,
      organizationId: orgId,
      createdByUid,
      createdAt: serverTimestamp(),
    });
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.TRANSACTION,
      path: `organizations/${orgId} + organizationSlugs/${cleanSlug}`,
      source: 'organizationService.createOrganizationOnly',
    });
  });

  const created = await getOrganizationById(orgId);
  if (!created) {
    throw { code: 'create-verification-failed', message: 'تعذر قراءة المؤسسة بعد إنشائها.' };
  }
  return created;
}

export async function createOrganizationWithStore(
  orgInput: CreateOrganizationInput,
  storeInput: Omit<CreateStoreInput, 'organizationId'>,
  createdByUid: string
): Promise<{ organization: OrganizationRecord; store: StoreRecord }> {
  const orgSlug = orgInput.slug.trim().toLowerCase();
  const storeSlug = storeInput.slug.trim().toLowerCase();

  const [orgTaken, storeTaken] = await Promise.all([
    isSlugTaken('organizations', orgSlug),
    isSlugTaken('stores', storeSlug),
  ]);

  if (orgTaken) {
    throw {
      code: 'org-slug-exists',
      message: 'معرّف المؤسسة (Slug) مستخدم لمؤسسة أخرى بالفعل.',
    };
  }
  if (storeTaken) {
    throw {
      code: 'store-slug-exists',
      message: 'معرّف المتجر (Slug) مستخدم لمتجر آخر بالفعل.',
    };
  }

  const orgId = generateEntityId('org');
  const storeId = generateEntityId('store');
  const orgRef = doc(db, 'organizations', orgId);
  const storeRef = doc(db, 'stores', storeId);
  const orgSlugRef = doc(db, 'organizationSlugs', orgSlug);
  const storeSlugRef = doc(db, 'storeSlugs', storeSlug);

  await runTransaction(db, async (tx) => {
    const [orgSlugSnap, storeSlugSnap] = await Promise.all([
      tx.get(orgSlugRef),
      tx.get(storeSlugRef),
    ]);

    if (orgSlugSnap.exists()) {
      throw {
        code: 'org-slug-exists',
        message: 'معرّف المؤسسة (Slug) محجوز لمؤسسة أخرى بالفعل.',
      };
    }
    if (storeSlugSnap.exists()) {
      throw {
        code: 'store-slug-exists',
        message: 'معرّف المتجر (Slug) محجوز لمتجر آخر بالفعل.',
      };
    }

    tx.set(orgRef, buildOrgPayload(orgId, orgInput, createdByUid));
    tx.set(orgSlugRef, {
      slug: orgSlug,
      organizationId: orgId,
      createdByUid,
      createdAt: serverTimestamp(),
    });
    tx.set(
      storeRef,
      buildStorePayload(storeId, { ...storeInput, organizationId: orgId }, createdByUid)
    );
    tx.set(storeSlugRef, {
      slug: storeSlug,
      storeId,
      organizationId: orgId,
      createdByUid,
      createdAt: serverTimestamp(),
    });
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.TRANSACTION,
      path: `organizations/${orgId} + organizationSlugs/${orgSlug} + stores/${storeId} + storeSlugs/${storeSlug}`,
      source: 'organizationService.createOrganizationWithStore',
    });
  });

  const [organization, stores] = await Promise.all([
    getOrganizationById(orgId),
    listStoresByOrganization(orgId),
  ]);

  if (!organization || stores.length === 0) {
    throw {
      code: 'create-verification-failed',
      message: 'تم الإرسال لكن تعذر التحقق من سجل المؤسسة أو المتجر في قاعدة البيانات.',
    };
  }

  return { organization, store: stores[0] };
}

export async function updateOrganization(
  orgId: string,
  updates: UpdateOrganizationInput,
  actorUid?: string
): Promise<OrganizationRecord> {
  const cleanSlug = updates.slug.trim().toLowerCase();
  if (await isSlugTaken('organizations', cleanSlug, orgId)) {
    throw {
      code: 'org-slug-exists',
      message: 'معرّف المؤسسة (Slug) مستخدم لمؤسسة أخرى بالفعل.',
    };
  }

  const uid = actorUid || auth.currentUser?.uid;
  if (!uid) {
    throw { code: 'unauthenticated', message: 'يجب تسجيل الدخول لإجراء هذا التحديث.' };
  }

  const orgRef = doc(db, 'organizations', orgId);
  const newSlugRef = doc(db, 'organizationSlugs', cleanSlug);
  const cleanNameEn = updates.nameEn?.trim();

  await runTransaction(db, async (tx) => {
    const orgSnap = await tx.get(orgRef);
    if (!orgSnap.exists()) {
      throw { code: 'not-found', message: 'تعذر العثور على المؤسسة المطلوب تحديثها.' };
    }

    const currentData = orgSnap.data() as Record<string, unknown>;
    const oldSlug = typeof currentData.slug === 'string' ? currentData.slug : '';
    const slugChanged = cleanSlug !== oldSlug;

    let oldSlugSnap = null;
    if (slugChanged) {
      const oldSlugRef = oldSlug ? doc(db, 'organizationSlugs', oldSlug) : null;
      const [newSlugSnap, existingOldSnap] = await Promise.all([
        tx.get(newSlugRef),
        oldSlugRef ? tx.get(oldSlugRef) : Promise.resolve(null),
      ]);
      oldSlugSnap = existingOldSnap;

      if (newSlugSnap.exists() && newSlugSnap.data()?.organizationId !== orgId) {
        throw {
          code: 'org-slug-exists',
          message: 'معرّف المؤسسة (Slug) محجوز لمؤسسة أخرى بالفعل.',
        };
      }

      if (!newSlugSnap.exists()) {
        tx.set(newSlugRef, {
          slug: cleanSlug,
          organizationId: orgId,
          createdByUid: uid,
          createdAt: serverTimestamp(),
        });
      }
    }

    tx.update(orgRef, {
      name: updates.name.trim().slice(0, 120),
      nameEn: cleanNameEn ? cleanNameEn.slice(0, 120) : null,
      slug: cleanSlug,
      businessType: updates.businessType,
      contactEmail: updates.contactEmail.trim().toLowerCase(),
      contactPhone: (updates.contactPhone || '').trim().slice(0, 30),
      city: updates.city.trim().slice(0, 80),
      country: updates.country.trim().slice(0, 80) || 'SA',
      status: updates.status,
      updatedAt: serverTimestamp(),
    });

    if (slugChanged && oldSlug && oldSlugSnap?.exists()) {
      tx.delete(doc(db, 'organizationSlugs', oldSlug));
    }
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.TRANSACTION,
      path: `organizations/${orgId} + organizationSlugs/${cleanSlug}`,
      source: 'organizationService.updateOrganization',
    });
  });

  const updated = await getOrganizationById(orgId);
  if (!updated) {
    throw { code: 'not-found', message: 'تعذر العثور على المؤسسة بعد التحديث.' };
  }
  return updated;
}

export async function toggleOrganizationStatus(
  orgId: string,
  nextStatus: OrganizationStatus
): Promise<void> {
  await updateDoc(doc(db, 'organizations', orgId), {
    status: nextStatus,
    updatedAt: serverTimestamp(),
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.UPDATE,
      path: `organizations/${orgId}`,
      source: 'organizationService.toggleOrganizationStatus',
    });
  });
}

export async function createIndependentStore(
  input: CreateStoreInput,
  createdByUid: string
): Promise<StoreRecord> {
  const cleanSlug = input.slug.trim().toLowerCase();
  if (await isSlugTaken('stores', cleanSlug)) {
    throw {
      code: 'store-slug-exists',
      message: 'معرّف المتجر (Slug) مستخدم لمتجر آخر بالفعل.',
    };
  }

  const storeId = generateEntityId('store');
  const storeRef = doc(db, 'stores', storeId);
  const storeSlugRef = doc(db, 'storeSlugs', cleanSlug);

  await runTransaction(db, async (tx) => {
    const slugSnap = await tx.get(storeSlugRef);
    if (slugSnap.exists()) {
      throw {
        code: 'store-slug-exists',
        message: 'معرّف المتجر (Slug) محجوز لمتجر آخر بالفعل.',
      };
    }

    tx.set(storeRef, buildStorePayload(storeId, input, createdByUid));
    tx.set(storeSlugRef, {
      slug: cleanSlug,
      storeId,
      organizationId: input.organizationId,
      createdByUid,
      createdAt: serverTimestamp(),
    });
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.TRANSACTION,
      path: `stores/${storeId} + storeSlugs/${cleanSlug}`,
      source: 'organizationService.createIndependentStore',
    });
  });

  const snap = await getDocFromServer(storeRef).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.GET,
      path: `stores/${storeId}`,
      source: 'organizationService.createIndependentStore',
    });
  });
  if (!snap.exists()) {
    throw { code: 'create-verification-failed', message: 'تعذر قراءة المتجر بعد إنشائه.' };
  }
  return mapStoreDoc(snap.id, snap.data() as Record<string, unknown>);
}

export async function updateStore(
  storeId: string,
  updates: UpdateStoreInput,
  actorUid?: string
): Promise<StoreRecord> {
  const cleanSlug = updates.slug.trim().toLowerCase();
  if (await isSlugTaken('stores', cleanSlug, storeId)) {
    throw {
      code: 'store-slug-exists',
      message: 'معرّف المتجر (Slug) مستخدم لمتجر آخر بالفعل.',
    };
  }

  const uid = actorUid || auth.currentUser?.uid;
  if (!uid) {
    throw { code: 'unauthenticated', message: 'يجب تسجيل الدخول لإجراء هذا التحديث.' };
  }

  const storeRef = doc(db, 'stores', storeId);
  const newSlugRef = doc(db, 'storeSlugs', cleanSlug);
  const cleanNameEn = updates.nameEn?.trim();

  await runTransaction(db, async (tx) => {
    const storeSnap = await tx.get(storeRef);
    if (!storeSnap.exists()) {
      throw { code: 'not-found', message: 'تعذر العثور على المتجر المطلوب تحديثه.' };
    }

    const currentData = storeSnap.data() as Record<string, unknown>;
    const oldSlug = typeof currentData.slug === 'string' ? currentData.slug : '';
    const organizationId =
      typeof currentData.organizationId === 'string' ? currentData.organizationId : '';
    const slugChanged = cleanSlug !== oldSlug;

    let oldSlugSnap = null;
    if (slugChanged) {
      const oldSlugRef = oldSlug ? doc(db, 'storeSlugs', oldSlug) : null;
      const [newSlugSnap, existingOldSnap] = await Promise.all([
        tx.get(newSlugRef),
        oldSlugRef ? tx.get(oldSlugRef) : Promise.resolve(null),
      ]);
      oldSlugSnap = existingOldSnap;

      if (newSlugSnap.exists() && newSlugSnap.data()?.storeId !== storeId) {
        throw {
          code: 'store-slug-exists',
          message: 'معرّف المتجر (Slug) محجوز لمتجر آخر بالفعل.',
        };
      }

      if (!newSlugSnap.exists()) {
        tx.set(newSlugRef, {
          slug: cleanSlug,
          storeId,
          organizationId,
          createdByUid: uid,
          createdAt: serverTimestamp(),
        });
      }
    }

    tx.update(storeRef, {
      name: updates.name.trim().slice(0, 120),
      nameEn: cleanNameEn ? cleanNameEn.slice(0, 120) : null,
      slug: cleanSlug,
      currency: updates.currency,
      defaultLanguage: updates.defaultLanguage,
      description: (updates.description || '').trim().slice(0, 500),
      status: updates.status,
      updatedAt: serverTimestamp(),
    });

    if (slugChanged && oldSlug && oldSlugSnap?.exists()) {
      tx.delete(doc(db, 'storeSlugs', oldSlug));
    }
  }).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.TRANSACTION,
      path: `stores/${storeId} + storeSlugs/${cleanSlug}`,
      source: 'organizationService.updateStore',
    });
  });

  const snap = await getDocFromServer(storeRef).catch((err) => {
    throw attachFirestoreDiagnostic(err, {
      operation: OperationType.GET,
      path: `stores/${storeId}`,
      source: 'organizationService.updateStore',
    });
  });
  if (!snap.exists()) {
    throw { code: 'not-found', message: 'تعذر العثور على المتجر بعد التحديث.' };
  }
  return mapStoreDoc(snap.id, snap.data() as Record<string, unknown>);
}

function formatDiagnosticSuffix(
  diag: FirestoreDiagnosticMeta | null,
  lang: 'ar' | 'en'
): string {
  if (!diag) {
    return lang === 'ar'
      ? ` — القاعدة: ${FIRESTORE_DATABASE_ID}`
      : ` — DB: ${FIRESTORE_DATABASE_ID}`;
  }
  return lang === 'ar'
    ? ` — العملية: ${diag.operation.toUpperCase()} — الوثيقة/المسار: ${diag.path} — القاعدة: ${diag.databaseId}`
    : ` — Operation: ${diag.operation.toUpperCase()} — Path: ${diag.path} — DB: ${diag.databaseId}`;
}

export function formatFirestoreErrorMessage(
  error: unknown,
  lang: 'ar' | 'en' = 'ar',
  fallbackDiagnostic?: Omit<FirestoreDiagnosticMeta, 'databaseId'>
): { code: string; message: string } {
  const custom = error as { code?: string; message?: string };
  const diag =
    extractFirestoreDiagnostic(error) ||
    (fallbackDiagnostic
      ? { ...fallbackDiagnostic, databaseId: FIRESTORE_DATABASE_ID }
      : null);

  if (
    custom?.code === 'org-slug-exists' ||
    custom?.code === 'store-slug-exists' ||
    custom?.code === 'slug-already-exists'
  ) {
    return {
      code: custom.code,
      message:
        lang === 'ar'
          ? custom.message || 'المعرّف المختصر (Slug) مستخدم بالفعل.'
          : 'This URL slug is already in use.',
    };
  }

  if (custom?.code === 'org-not-found') {
    return {
      code: 'org-not-found',
      message:
        lang === 'ar'
          ? `${custom.message || 'المؤسسة المحددة غير موجودة في قاعدة البيانات.'}${formatDiagnosticSuffix(diag, lang)}`
          : `Target organization does not exist in Firestore.${formatDiagnosticSuffix(diag, lang)}`,
    };
  }

  if (custom?.code === 'already-exists') {
    return {
      code: 'already-exists',
      message:
        lang === 'ar'
          ? `المعرّف المختصر (Slug) أو السجل محجوز بالفعل لعملية متزامنة أخرى.${formatDiagnosticSuffix(diag, lang)}`
          : `This slug or record was already reserved by another operation.${formatDiagnosticSuffix(diag, lang)}`,
    };
  }

  if (custom?.code === 'failed-precondition') {
    return {
      code: 'failed-precondition',
      message:
        lang === 'ar'
          ? `تعذر تنفيذ الاستعلام لعدم توفر فهرس مركب (Index) في Firestore أو عدم استيفاء شرط العملية (failed-precondition)${formatDiagnosticSuffix(diag, lang)}.`
          : `Firestore query requires a composite index or failed a precondition (failed-precondition)${formatDiagnosticSuffix(diag, lang)}.`,
    };
  }

  if (custom?.code === 'invalid-role') {
    return {
      code: 'invalid-role',
      message:
        lang === 'ar'
          ? custom.message || 'قيمة الدور المسجلة في قاعدة البيانات غير صالحة.'
          : 'Invalid role record stored in database.',
    };
  }

  const parsed = parseFirebaseAuthError(error);
  if (parsed.isPermissionDenied || parsed.code === 'permission-denied') {
    return {
      code: 'permission-denied',
      message:
        lang === 'ar'
          ? `رفضت قواعد Firestore المنشورة هذه العملية (permission-denied)${formatDiagnosticSuffix(diag, lang)}. تأكد من مراجعة ونشر قواعد المرحلة الثانية في Firebase Console على القاعدة المحددة.`
          : `Published Firestore rules denied this operation (permission-denied)${formatDiagnosticSuffix(diag, lang)}. Ensure Phase 2 rules are reviewed and published on the designated database.`,
    };
  }
  return {
    code: parsed.code,
    message: `${lang === 'ar' ? parsed.messageAr : parsed.messageEn}${diag ? formatDiagnosticSuffix(diag, lang) : ''}`,
  };
}
