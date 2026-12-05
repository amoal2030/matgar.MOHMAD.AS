import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const PLATFORM_ADMIN_UID = 'wInghI7CYhdgieTul96QLkhLyeB3';
const PLATFORM_ADMIN_EMAIL = 'amoal2030@gmail.com';
const ORG_A_MANAGER_UID = 'uid_org_a_manager';
const ORG_B_MANAGER_UID = 'uid_org_b_manager';
const CUSTOMER_UID = 'uid_customer_1';

let testEnv: RulesTestEnvironment;

function makeUserDoc(
  uid: string,
  email: string,
  role: 'platform_admin' | 'org_manager' | 'customer',
  organizationId: string | null = null,
  status: 'active' | 'suspended' = 'active'
) {
  return {
    uid,
    email,
    displayName: `User ${uid}`,
    role,
    organizationId,
    branchId: null,
    permissions: [],
    status,
    emailVerified: true,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    lastLoginAt: Timestamp.now(),
  };
}

function makeOrgDoc(orgId: string, slug: string, createdByUid: string, managerUid: string | null = null) {
  return {
    id: orgId,
    name: `Organization ${orgId}`,
    nameEn: `Org ${orgId}`,
    slug,
    businessType: 'retail',
    contactEmail: `contact@${slug}.example.com`,
    contactPhone: '+966500000000',
    city: 'Riyadh',
    country: 'SA',
    status: 'active',
    managerUid,
    createdByUid,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

function makeStoreDoc(storeId: string, orgId: string, slug: string, createdByUid: string) {
  return {
    id: storeId,
    organizationId: orgId,
    name: `Store ${storeId}`,
    nameEn: `Store ${storeId}`,
    slug,
    currency: 'SAR',
    defaultLanguage: 'ar',
    description: 'Independent store',
    status: 'active',
    createdByUid,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

function makeBranchDoc(branchId: string, orgId: string, createdByUid: string) {
  return {
    id: branchId,
    organizationId: orgId,
    storeId: null,
    name: `Branch ${branchId}`,
    city: 'Jeddah',
    address: 'King Road',
    status: 'active',
    managerUid: null,
    createdByUid,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

async function seedBaseData() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore() as unknown as Firestore;

    await setDoc(
      doc(db, 'users', PLATFORM_ADMIN_UID),
      makeUserDoc(PLATFORM_ADMIN_UID, PLATFORM_ADMIN_EMAIL, 'platform_admin')
    );
    await setDoc(
      doc(db, 'users', ORG_A_MANAGER_UID),
      makeUserDoc(ORG_A_MANAGER_UID, 'mgr-a@example.com', 'org_manager', 'org_a')
    );
    await setDoc(
      doc(db, 'users', ORG_B_MANAGER_UID),
      makeUserDoc(ORG_B_MANAGER_UID, 'mgr-b@example.com', 'org_manager', 'org_b')
    );
    await setDoc(
      doc(db, 'users', CUSTOMER_UID),
      makeUserDoc(CUSTOMER_UID, 'customer@example.com', 'customer')
    );

    await setDoc(doc(db, 'organizations', 'org_a'), makeOrgDoc('org_a', 'org-a', PLATFORM_ADMIN_UID, ORG_A_MANAGER_UID));
    await setDoc(doc(db, 'organizationSlugs', 'org-a'), {
      slug: 'org-a',
      organizationId: 'org_a',
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: Timestamp.now(),
    });

    await setDoc(doc(db, 'organizations', 'org_b'), makeOrgDoc('org_b', 'org-b', PLATFORM_ADMIN_UID, ORG_B_MANAGER_UID));
    await setDoc(doc(db, 'organizationSlugs', 'org-b'), {
      slug: 'org-b',
      organizationId: 'org_b',
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: Timestamp.now(),
    });

    await setDoc(doc(db, 'stores', 'store_a'), makeStoreDoc('store_a', 'org_a', 'store-a', PLATFORM_ADMIN_UID));
    await setDoc(doc(db, 'storeSlugs', 'store-a'), {
      slug: 'store-a',
      storeId: 'store_a',
      organizationId: 'org_a',
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: Timestamp.now(),
    });

    await setDoc(doc(db, 'stores', 'store_a2'), makeStoreDoc('store_a2', 'org_a', 'store-a2', PLATFORM_ADMIN_UID));
    await setDoc(doc(db, 'storeSlugs', 'store-a2'), {
      slug: 'store-a2',
      storeId: 'store_a2',
      organizationId: 'org_a',
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: Timestamp.now(),
    });

    await setDoc(doc(db, 'stores', 'store_b'), makeStoreDoc('store_b', 'org_b', 'store-b', PLATFORM_ADMIN_UID));
    await setDoc(doc(db, 'storeSlugs', 'store-b'), {
      slug: 'store-b',
      storeId: 'store_b',
      organizationId: 'org_b',
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: Timestamp.now(),
    });

    await setDoc(doc(db, 'branches', 'branch_a1'), makeBranchDoc('branch_a1', 'org_a', PLATFORM_ADMIN_UID));
    await setDoc(doc(db, 'branches', 'branch_b1'), makeBranchDoc('branch_b1', 'org_b', PLATFORM_ADMIN_UID));

    await setDoc(doc(db, 'invitations', 'MJ_ORG_EXISTING1'), {
      code: 'MJ_ORG_EXISTING1',
      email: 'invited@example.com',
      role: 'org_manager',
      organizationId: 'org_a',
      organizationName: 'Organization org_a',
      branchId: null,
      branchName: null,
      permissions: [],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: Timestamp.now(),
    });
  });
}

test.before(async () => {
  const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-metjar',
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

test.after(async () => {
  await testEnv?.cleanup();
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedBaseData();
});

test('Platform Admin (amoal2030@gmail.com) can LIST organizations, stores, invitations, and fetchOrganizationManager', async () => {
  const adminDb = testEnv
    .authenticatedContext(PLATFORM_ADMIN_UID, {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  const orgsSnap = await assertSucceeds(getDocs(collection(adminDb, 'organizations')));
  assert.equal(orgsSnap.size, 2);

  const storesSnap = await assertSucceeds(getDocs(collection(adminDb, 'stores')));
  assert.equal(storesSnap.size, 3);

  const invitesSnap = await assertSucceeds(getDocs(collection(adminDb, 'invitations')));
  assert.equal(invitesSnap.size, 1);

  const mgrSnap = await assertSucceeds(
    getDocs(
      query(
        collection(adminDb, 'users'),
        where('organizationId', '==', 'org_a'),
        where('role', '==', 'org_manager')
      )
    )
  );
  assert.equal(mgrSnap.size, 1);

  // Customer directory scraping without role filter must still be denied
  await assertFails(getDocs(collection(adminDb, 'users')));
});

test('isPlatformAdmin rejects wrong email, unverified email, suspended user, or missing users/{uid}', async () => {
  const wrongEmailDb = testEnv
    .authenticatedContext(PLATFORM_ADMIN_UID, {
      email: 'onlak2030@gmail.com',
      email_verified: true,
    })
    .firestore() as unknown as Firestore;
  await assertFails(getDocs(collection(wrongEmailDb, 'organizations')));
  await assertFails(getDocs(collection(wrongEmailDb, 'stores')));
  await assertFails(getDocs(collection(wrongEmailDb, 'invitations')));

  const unverifiedDb = testEnv
    .authenticatedContext(PLATFORM_ADMIN_UID, {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: false,
    })
    .firestore() as unknown as Firestore;
  await assertFails(getDocs(collection(unverifiedDb, 'organizations')));
  await assertFails(getDocs(collection(unverifiedDb, 'invitations')));

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore() as unknown as Firestore;
    await setDoc(
      doc(db, 'users', 'uid_suspended_admin'),
      makeUserDoc('uid_suspended_admin', PLATFORM_ADMIN_EMAIL, 'platform_admin', null, 'suspended')
    );
  });

  const suspendedDb = testEnv
    .authenticatedContext('uid_suspended_admin', {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore() as unknown as Firestore;
  await assertFails(getDocs(collection(suspendedDb, 'organizations')));
  await assertFails(getDocs(collection(suspendedDb, 'invitations')));

  const missingDocDb = testEnv
    .authenticatedContext('uid_missing_doc', {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore() as unknown as Firestore;
  await assertFails(getDocs(collection(missingDocDb, 'organizations')));
  await assertFails(getDocs(collection(missingDocDb, 'invitations')));
});

test('Org Manager isolation: can access own org/branches/stores, denied on another org', async () => {
  const mgrADb = testEnv
    .authenticatedContext(ORG_A_MANAGER_UID, {
      email: 'mgr-a@example.com',
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  await assertSucceeds(getDoc(doc(mgrADb, 'organizations', 'org_a')));
  await assertSucceeds(
    getDocs(query(collection(mgrADb, 'organizations'), where('id', '==', 'org_a')))
  );
  await assertSucceeds(
    getDocs(query(collection(mgrADb, 'stores'), where('organizationId', '==', 'org_a')))
  );
  await assertSucceeds(
    getDocs(query(collection(mgrADb, 'branches'), where('organizationId', '==', 'org_a')))
  );

  // Denied cross-tenant reads & writes
  await assertFails(getDoc(doc(mgrADb, 'organizations', 'org_b')));
  await assertFails(getDoc(doc(mgrADb, 'stores', 'store_b')));
  await assertFails(getDoc(doc(mgrADb, 'branches', 'branch_b1')));
  await assertFails(getDocs(collection(mgrADb, 'organizations')));
  await assertFails(getDocs(collection(mgrADb, 'branches')));
  await assertFails(
    setDoc(doc(mgrADb, 'branches', 'branch_b_hack'), {
      id: 'branch_b_hack',
      organizationId: 'org_b',
      storeId: null,
      name: 'Hack Branch',
      city: 'Riyadh',
      address: 'Test',
      status: 'active',
      managerUid: null,
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
});

test('Customer cannot list admin collections or escalate role', async () => {
  const custDb = testEnv
    .authenticatedContext(CUSTOMER_UID, {
      email: 'customer@example.com',
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  await assertFails(getDocs(collection(custDb, 'organizations')));
  await assertFails(getDocs(collection(custDb, 'stores')));
  await assertFails(getDocs(collection(custDb, 'invitations')));
  await assertFails(getDocs(collection(custDb, 'users')));
  await assertFails(
    updateDoc(doc(custDb, 'users', CUSTOMER_UID), {
      role: 'platform_admin',
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    })
  );
});

test('Invitations: missing org/branch or wrong branch org rejected; missing invite code cleanly returns exists=false for admin', async () => {
  const adminDb = testEnv
    .authenticatedContext(PLATFORM_ADMIN_UID, {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  const missingInvite = await assertSucceeds(getDoc(doc(adminDb, 'invitations', 'NO_SUCH_CODE')));
  assert.equal(missingInvite.exists(), false);

  // Existing org -> allowed
  await assertSucceeds(
    setDoc(doc(adminDb, 'invitations', 'MJ_ORG_VALID_1'), {
      code: 'MJ_ORG_VALID_1',
      email: 'new-mgr@example.com',
      role: 'org_manager',
      organizationId: 'org_a',
      organizationName: 'Organization org_a',
      branchId: null,
      branchName: null,
      permissions: [],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: serverTimestamp(),
    })
  );

  // Non-existent org -> denied
  await assertFails(
    setDoc(doc(adminDb, 'invitations', 'MJ_ORG_MISSING_1'), {
      code: 'MJ_ORG_MISSING_1',
      email: 'new-mgr@example.com',
      role: 'org_manager',
      organizationId: 'org_does_not_exist',
      organizationName: 'Fake Org',
      branchId: null,
      branchName: null,
      permissions: [],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: serverTimestamp(),
    })
  );

  // Org manager creating branch_manager invite for own branch vs cross-org branch
  const mgrADb = testEnv
    .authenticatedContext(ORG_A_MANAGER_UID, {
      email: 'mgr-a@example.com',
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  await assertSucceeds(
    setDoc(doc(mgrADb, 'invitations', 'MJ_BR_VALID_A1'), {
      code: 'MJ_BR_VALID_A1',
      email: 'branch-mgr@example.com',
      role: 'branch_manager',
      organizationId: 'org_a',
      branchId: 'branch_a1',
      permissions: [],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
    })
  );

  await assertFails(
    setDoc(doc(mgrADb, 'invitations', 'MJ_BR_CROSS_ORG'), {
      code: 'MJ_BR_CROSS_ORG',
      email: 'branch-mgr@example.com',
      role: 'branch_manager',
      organizationId: 'org_a',
      branchId: 'branch_b1',
      permissions: [],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
    })
  );

  await assertFails(
    setDoc(doc(mgrADb, 'invitations', 'MJ_BR_MISSING'), {
      code: 'MJ_BR_MISSING',
      email: 'branch-mgr@example.com',
      role: 'staff',
      organizationId: 'org_a',
      branchId: 'branch_missing',
      permissions: ['orders:read'],
      status: 'pending',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
    })
  );
});

test('Atomic runTransaction: create org+store, slug lock collision rejection, and atomic slug swap', async () => {
  const adminDb = testEnv
    .authenticatedContext(PLATFORM_ADMIN_UID, {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  // 1. Create org + store + both slug locks atomically (4 docs)
  await assertSucceeds(
    runTransaction(adminDb, async (tx) => {
      const orgSlugRef = doc(adminDb, 'organizationSlugs', 'new-org');
      const storeSlugRef = doc(adminDb, 'storeSlugs', 'new-store');
      const [s1, s2] = await Promise.all([tx.get(orgSlugRef), tx.get(storeSlugRef)]);
      assert.equal(s1.exists(), false);
      assert.equal(s2.exists(), false);

      tx.set(doc(adminDb, 'organizations', 'org_new'), {
        id: 'org_new',
        name: 'New Enterprise',
        nameEn: 'New Enterprise',
        slug: 'new-org',
        businessType: 'retail',
        contactEmail: 'info@new-org.com',
        contactPhone: '',
        city: 'Riyadh',
        country: 'SA',
        status: 'active',
        managerUid: null,
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(orgSlugRef, {
        slug: 'new-org',
        organizationId: 'org_new',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
      tx.set(doc(adminDb, 'stores', 'store_new'), {
        id: 'store_new',
        organizationId: 'org_new',
        name: 'New Store',
        nameEn: 'New Store',
        slug: 'new-store',
        currency: 'SAR',
        defaultLanguage: 'ar',
        description: '',
        status: 'active',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(storeSlugRef, {
        slug: 'new-store',
        storeId: 'store_new',
        organizationId: 'org_new',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
    })
  );

  // 2. Slug conflict: trying to reserve an already-taken slug fails
  await assertFails(
    setDoc(doc(adminDb, 'organizationSlugs', 'new-org'), {
      slug: 'new-org',
      organizationId: 'org_other',
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: serverTimestamp(),
    })
  );

  // 3. Creating org without its slug lock fails
  await assertFails(
    setDoc(doc(adminDb, 'organizations', 'org_nolock'), {
      id: 'org_nolock',
      name: 'No Lock Org',
      nameEn: null,
      slug: 'no-lock',
      businessType: 'retail',
      contactEmail: 'info@nolock.com',
      contactPhone: '',
      city: 'Riyadh',
      country: 'SA',
      status: 'active',
      managerUid: null,
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 4. Atomic slug change for org_new: new-org -> renamed-org
  await assertSucceeds(
    runTransaction(adminDb, async (tx) => {
      const orgRef = doc(adminDb, 'organizations', 'org_new');
      const oldLockRef = doc(adminDb, 'organizationSlugs', 'new-org');
      const newLockRef = doc(adminDb, 'organizationSlugs', 'renamed-org');
      await Promise.all([tx.get(orgRef), tx.get(oldLockRef), tx.get(newLockRef)]);

      tx.set(newLockRef, {
        slug: 'renamed-org',
        organizationId: 'org_new',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
      tx.update(orgRef, {
        slug: 'renamed-org',
        updatedAt: serverTimestamp(),
      });
      tx.delete(oldLockRef);
    })
  );

  const oldLockSnap = await assertSucceeds(getDoc(doc(adminDb, 'organizationSlugs', 'new-org')));
  assert.equal(oldLockSnap.exists(), false);
  const newLockSnap = await assertSucceeds(getDoc(doc(adminDb, 'organizationSlugs', 'renamed-org')));
  assert.equal(newLockSnap.exists(), true);

  // 5. Independent store creation: allowed for existing org, denied for missing org
  await assertSucceeds(
    runTransaction(adminDb, async (tx) => {
      const storeSlugRef = doc(adminDb, 'storeSlugs', 'indep-store-1');
      await tx.get(storeSlugRef);
      tx.set(doc(adminDb, 'stores', 'store_indep_1'), {
        id: 'store_indep_1',
        organizationId: 'org_new',
        name: 'Indep Store',
        nameEn: 'Indep Store',
        slug: 'indep-store-1',
        currency: 'SAR',
        defaultLanguage: 'ar',
        description: '',
        status: 'active',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(storeSlugRef, {
        slug: 'indep-store-1',
        storeId: 'store_indep_1',
        organizationId: 'org_new',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
    })
  );

  await assertFails(
    runTransaction(adminDb, async (tx) => {
      const storeSlugRef = doc(adminDb, 'storeSlugs', 'indep-store-missing');
      await tx.get(storeSlugRef);
      tx.set(doc(adminDb, 'stores', 'store_indep_missing'), {
        id: 'store_indep_missing',
        organizationId: 'org_missing',
        name: 'Orphan Store',
        nameEn: null,
        slug: 'indep-store-missing',
        currency: 'SAR',
        defaultLanguage: 'ar',
        description: '',
        status: 'active',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(storeSlugRef, {
        slug: 'indep-store-missing',
        storeId: 'store_indep_missing',
        organizationId: 'org_missing',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
    })
  );

  // 6. Atomic store slug swap: indep-store-1 -> indep-store-v2
  await assertSucceeds(
    runTransaction(adminDb, async (tx) => {
      const storeRef = doc(adminDb, 'stores', 'store_indep_1');
      const oldLockRef = doc(adminDb, 'storeSlugs', 'indep-store-1');
      const newLockRef = doc(adminDb, 'storeSlugs', 'indep-store-v2');
      await Promise.all([tx.get(storeRef), tx.get(oldLockRef), tx.get(newLockRef)]);

      tx.set(newLockRef, {
        slug: 'indep-store-v2',
        storeId: 'store_indep_1',
        organizationId: 'org_new',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
      tx.update(storeRef, {
        slug: 'indep-store-v2',
        updatedAt: serverTimestamp(),
      });
      tx.delete(oldLockRef);
    })
  );

  const oldStoreLock = await assertSucceeds(getDoc(doc(adminDb, 'storeSlugs', 'indep-store-1')));
  assert.equal(oldStoreLock.exists(), false);
  const newStoreLock = await assertSucceeds(getDoc(doc(adminDb, 'storeSlugs', 'indep-store-v2')));
  assert.equal(newStoreLock.exists(), true);

  // 7. Concurrent creation with identical slug: exactly one succeeds and the loser fails
  const raceResults = await Promise.allSettled([
    runTransaction(adminDb, async (tx) => {
      const slugRef = doc(adminDb, 'organizationSlugs', 'race-slug');
      const snap = await tx.get(slugRef);
      if (snap.exists()) throw new Error('slug-taken');
      tx.set(doc(adminDb, 'organizations', 'org_race_1'), {
        id: 'org_race_1',
        name: 'Race Org 1',
        nameEn: null,
        slug: 'race-slug',
        businessType: 'retail',
        contactEmail: 'r1@example.com',
        contactPhone: '',
        city: 'Riyadh',
        country: 'SA',
        status: 'active',
        managerUid: null,
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(slugRef, {
        slug: 'race-slug',
        organizationId: 'org_race_1',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
    }),
    runTransaction(adminDb, async (tx) => {
      const slugRef = doc(adminDb, 'organizationSlugs', 'race-slug');
      const snap = await tx.get(slugRef);
      if (snap.exists()) throw new Error('slug-taken');
      tx.set(doc(adminDb, 'organizations', 'org_race_2'), {
        id: 'org_race_2',
        name: 'Race Org 2',
        nameEn: null,
        slug: 'race-slug',
        businessType: 'retail',
        contactEmail: 'r2@example.com',
        contactPhone: '',
        city: 'Riyadh',
        country: 'SA',
        status: 'active',
        managerUid: null,
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(slugRef, {
        slug: 'race-slug',
        organizationId: 'org_race_2',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
    }),
  ]);
  const fulfilledCount = raceResults.filter((r) => r.status === 'fulfilled').length;
  const rejectedCount = raceResults.filter((r) => r.status === 'rejected').length;
  assert.equal(fulfilledCount, 1);
  assert.equal(rejectedCount, 1);

  // 8. storeSlugs organizationId mismatch must be rejected
  await assertFails(
    runTransaction(adminDb, async (tx) => {
      const storeSlugRef = doc(adminDb, 'storeSlugs', 'mismatch-org-slug');
      await tx.get(storeSlugRef);
      tx.set(doc(adminDb, 'stores', 'store_org_mismatch'), {
        id: 'store_org_mismatch',
        organizationId: 'org_a',
        name: 'Mismatch Store',
        nameEn: null,
        slug: 'mismatch-org-slug',
        currency: 'SAR',
        defaultLanguage: 'ar',
        description: '',
        status: 'active',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(storeSlugRef, {
        slug: 'mismatch-org-slug',
        storeId: 'store_org_mismatch',
        organizationId: 'org_b',
        createdByUid: PLATFORM_ADMIN_UID,
        createdAt: serverTimestamp(),
      });
    })
  );
});

test('Branches storeId enforcement: same-org store & null store allowed; cross-org or missing store rejected on create & update', async () => {
  const adminDb = testEnv
    .authenticatedContext(PLATFORM_ADMIN_UID, {
      email: PLATFORM_ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  const mgrADb = testEnv
    .authenticatedContext(ORG_A_MANAGER_UID, {
      email: 'mgr-a@example.com',
      email_verified: true,
    })
    .firestore() as unknown as Firestore;

  // 1. Create branch linked to a store from the SAME organization (org_a -> store_a)
  await assertSucceeds(
    setDoc(doc(mgrADb, 'branches', 'branch_a_store_ok'), {
      id: 'branch_a_store_ok',
      organizationId: 'org_a',
      storeId: 'store_a',
      name: 'Riyadh Main Branch',
      city: 'Riyadh',
      address: 'Olaya Street',
      status: 'active',
      managerUid: null,
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 2. Reject creating branch linked to a store from ANOTHER organization (org_a -> store_b)
  await assertFails(
    setDoc(doc(mgrADb, 'branches', 'branch_a_cross_store_mgr'), {
      id: 'branch_a_cross_store_mgr',
      organizationId: 'org_a',
      storeId: 'store_b',
      name: 'Cross Store Hack',
      city: 'Riyadh',
      address: 'Olaya Street',
      status: 'active',
      managerUid: null,
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Also rejected for platform_admin (no bypass path)
  await assertFails(
    setDoc(doc(adminDb, 'branches', 'branch_a_cross_store_admin'), {
      id: 'branch_a_cross_store_admin',
      organizationId: 'org_a',
      storeId: 'store_b',
      name: 'Cross Store Admin',
      city: 'Riyadh',
      address: 'Olaya Street',
      status: 'active',
      managerUid: null,
      createdByUid: PLATFORM_ADMIN_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Also reject creating branch with non-existent storeId
  await assertFails(
    setDoc(doc(mgrADb, 'branches', 'branch_a_missing_store'), {
      id: 'branch_a_missing_store',
      organizationId: 'org_a',
      storeId: 'store_does_not_exist',
      name: 'Missing Store Branch',
      city: 'Riyadh',
      address: 'Olaya Street',
      status: 'active',
      managerUid: null,
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 3. Create branch WITHOUT store (storeId: null)
  await assertSucceeds(
    setDoc(doc(mgrADb, 'branches', 'branch_a_no_store'), {
      id: 'branch_a_no_store',
      organizationId: 'org_a',
      storeId: null,
      name: 'Standalone Branch',
      city: 'Dammam',
      address: 'Corniche',
      status: 'active',
      managerUid: null,
      createdByUid: ORG_A_MANAGER_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 4. Update branch to ANOTHER store from the SAME organization (store_a -> store_a2)
  await assertSucceeds(
    updateDoc(doc(mgrADb, 'branches', 'branch_a_store_ok'), {
      storeId: 'store_a2',
      updatedAt: serverTimestamp(),
    })
  );

  // Also allow linking standalone branch to same-org store, and detaching back to null
  await assertSucceeds(
    updateDoc(doc(mgrADb, 'branches', 'branch_a_no_store'), {
      storeId: 'store_a',
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(mgrADb, 'branches', 'branch_a_no_store'), {
      storeId: null,
      updatedAt: serverTimestamp(),
    })
  );

  // 5. Reject updating branch to a store from ANOTHER organization (store_b)
  await assertFails(
    updateDoc(doc(mgrADb, 'branches', 'branch_a_store_ok'), {
      storeId: 'store_b',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(adminDb, 'branches', 'branch_a_store_ok'), {
      storeId: 'store_b',
      updatedAt: serverTimestamp(),
    })
  );

  // Also reject updating branch to a non-existent storeId
  await assertFails(
    updateDoc(doc(mgrADb, 'branches', 'branch_a_store_ok'), {
      storeId: 'store_missing_update',
      updatedAt: serverTimestamp(),
    })
  );
});

