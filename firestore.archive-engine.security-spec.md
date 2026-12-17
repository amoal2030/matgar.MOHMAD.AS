# Central Archive Engine — Security Specification (`AL EQFAL | الإقفال`)

**Candidate Rules File:** `firestore.archive-engine.candidate.rules` (standalone snippet: `firestore.archive-engine.snippet.rules`)  
**Emulator Test Suite:** `src/tests/archiveEngineEmulatorRules.test.ts`  
**Status:** Candidate only — **NOT deployed**. Production `firestore.rules`, `firestore.rules.phase1.candidate`, and `firestore.workers-payroll.phase1.merged.rules` remain completely untouched.

---

## 1. Data Invariants

1. **Strict Multi-Tenant Isolation:** Every `archiveIndexes/{indexId}`, `archiveRuns/{runId}` (with `scope == 'organization'`), and `archiveConfigs/{orgId}` document carries `orgId` matching the owning organization (`orgId != 'platform'`). Platform runs strictly require `scope == 'platform'`, `orgId == 'platform'`, and `trigger == 'manual_platform'`.
2. **Owner-Only Writes (or Verified Super Admin):** Only the verified Super Admin (`amoal2030@gmail.com` with `email_verified == true`) or the active organization owner (`users/{uid}.role == 'manager'`, `isActive == true`, `orgId == targetOrgId`, `organizations/{orgId}.ownerId == uid`, active subscription) may create or update archive metadata. Employees, `branch_manager`, `supervisor`, and non-owner managers are strictly denied writes.
3. **Zero OAuth Tokens in Firestore:** None of the three collections allows OAuth `accessToken`, `refreshToken`, `idToken`, or `clientSecret` keys; `keys().hasOnly(...)` blocks any shadow field.
4. **Cross-Org Reference & URL Validation:**
   - `archiveIndexes` `create` verifies that `organizations/{orgId}` exists and (whenever `branchId != null`) that `branches/{branchId}.orgId == orgId`.
   - `driveWebViewLink` must be empty or match `^https://drive\.google\.com/(file/d/|drive/folders/|drive/u/[0-9]+/folders/|open\?id=).*$` (blocks `javascript:`, `data:`, and non-Drive URLs).
5. **Immutable Audit Trail & Monotonic Counters:**
   - `archiveIndexes`: `allow delete: if false;`; `id`, `orgId`, `branchId`, `sectionId`, `isMasterSnapshot`, `period`, `slotKey`, and `createdAt` are immutable on update; `purgedCount` and `verifiedAt` are monotonically non-decreasing.
   - `archiveRuns`: `allow update, delete: if false;` (strictly append-only); `actorUid == request.auth.uid`; `actorEmail` matches the authenticated caller (`isAuthEmailStr`); `finishedAt >= startedAt`.
   - `archiveConfigs`: `allow delete: if false;` and `orgId` is immutable.
6. **Cryptographic Digest Enforcement:** `checksumSha256` and `recordIdsSha256` must match `^[0-9a-f]{64}$`; `slotKey` must match `^slot_[0-9a-f]{32}$`; `status` must equal `'verified'`.
7. **Denial-of-Wallet & ID Poisoning Guards:** All single-doc operations validate `isValidId()` (`^[a-zA-Z0-9_-]{1,128}$`) before performing `get()`/`exists()`. All strings, numbers (`fileSizeBytes <= 512 MiB`, `bytesArchived <= 1 TiB`), maps (`totals.keys().size() <= 30`), and lists (`orgResults.size() <= 100`, `errors.size() <= 100`) are strictly bounded.
8. **Index-Free Secure List Queries:** Both `archiveIndexes` and `archiveRuns` use `isArchiveOrgManagerForList(existing().orgId)` (checking `u.orgId != 'platform'` on the constant caller profile doc and `u.orgId == existing().orgId` on the query target), so single-field `where('orgId', '==', orgId)` passes without a composite index while blocking cross-org and `platform` run listing.

---

## 2. Adversarial Payloads Covered (Expected: `PERMISSION_DENIED`)

1. **Shadow Field Injection:** Create `archiveIndexes/idx1` with all valid fields plus `"refreshToken": "ya29.xxx"` -> rejected by `hasOnly()`.
2. **Cross-Org Index Write:** Owner of `orgA` creates `archiveIndexes/idx2` with `orgId: "orgB"` -> rejected by `isArchiveOrgOwner("orgB")`.
3. **Cross-Org Index List:** Manager of `orgA` runs `getDocs(collection(db, "archiveIndexes"))` without `where("orgId", "==", "orgA")` -> rejected by `isArchiveOrgManagerForList(existing().orgId)`.
4. **Cross-Org Branch Reference:** Owner of `orgA` creates `archiveIndexes` with `orgId: "orgA"` and `branchId: "br_b_active"` -> rejected by `isArchiveBranchInOrg()`.
5. **Malicious Drive URL Scheme:** Owner creates `archiveIndexes` with `driveWebViewLink: "javascript:alert(1)"` -> rejected by `isValidArchiveDriveUrl()`.
6. **Employee / Branch Manager Escalation:** `branch_manager` of `orgA` creates `archiveConfigs/orgA` -> rejected (`role != 'manager'`).
7. **Non-Owner Manager Spoof:** Second manager in `orgA` (`uid != orgA.ownerId`) creates `archiveIndexes/idx3` -> rejected by `org.ownerId == request.auth.uid`.
8. **Identity Spoofing (`verifiedByUid` / `actorEmail`):** Owner `u1` creates `archiveIndexes` with `verifiedByUid: "u2"`, or `archiveRuns` with another user's `actorEmail` -> rejected by `verifiedByUid == request.auth.uid` and `isAuthEmailStr()`.
9. **Unverified Admin Email Spoof:** Auth token `{ email: "amoal2030@gmail.com", email_verified: false }` reads `archiveRuns` -> rejected by `isSuperAdmin()`.
10. **Malformed Checksum:** Create `archiveIndexes` with `checksumSha256: "not-a-sha256"` -> rejected by `isValidSha256Hex()`.
11. **Immutable Slot Re-Binding / Decreasing `purgedCount`:** Update `archiveIndexes` changing `orgId`, `slotKey`, `isMasterSnapshot`, `createdAt`, or lowering `purgedCount` -> rejected by immutability & monotonicity checks.
12. **Platform Run Spoof by Org Owner:** Owner of `orgA` creates `archiveRuns` with `scope: "platform", orgId: "platform"` -> rejected (Super Admin only).
13. **Archive Run Tampering / Deletion:** Owner attempts `updateDoc` or `deleteDoc` on `archiveRuns`, or `deleteDoc` on `archiveIndexes` / `archiveConfigs` -> rejected (`allow update, delete: if false`).
14. **Resource Poisoning / Oversized Payload / Reversed Timestamps:** Create `archiveRuns` with 101 `errors`, 200-char doc ID, or `finishedAt < startedAt` -> rejected by `isValidId`, `errors.size() <= 100`, and `finishedAt >= startedAt`.
