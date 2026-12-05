import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  canAcceptInvitation,
  canAccessRoute,
  hasStaffPermission,
} from '../src/security/permissions.ts';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../src/services/firebase.ts';
import { INVITATION_BACKEND_CONTRACT } from '../src/services/invitationService.ts';
import { formatFirestoreErrorMessage } from '../src/services/organizationService.ts';
import type { UserProfile } from '../src/types/auth.ts';
import { OperationType, attachFirestoreDiagnostic } from '../src/utils/firestoreErrors.ts';
import {
  normalizeSlug,
  validateEmail,
  validateInviteCode,
  validateSlug,
} from '../src/utils/validators.ts';

const ROOT = process.cwd();
const rulesText = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const blueprintText = fs.readFileSync(path.join(ROOT, 'firebase-blueprint.json'), 'utf8');
const backendContractText = fs.readFileSync(
  path.join(ROOT, 'docs', 'BACKEND_API_CONTRACT.md'),
  'utf8'
);

test('Firebase configuration targets metjar-platform and designated database ID', () => {
  assert.equal(FIREBASE_PROJECT_ID, 'metjar-platform');
  assert.equal(FIRESTORE_DATABASE_ID, 'ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463');
});

test('firestore.rules structural syntax: balanced braces/parentheses and default-deny gate', () => {
  assert.match(rulesText, /^rules_version\s*=\s*'2';/m);
  assert.match(rulesText, /service cloud\.firestore\s*\{/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  // Strip comments and single-quoted string literals before checking delimiter balance
  const stripped = rulesText
    .replace(/\/\/.*$/gm, '')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");

  let braces = 0;
  let parens = 0;
  for (const ch of stripped) {
    if (ch === '{') braces += 1;
    if (ch === '}') braces -= 1;
    if (ch === '(') parens += 1;
    if (ch === ')') parens -= 1;
    assert.ok(braces >= 0, 'Unexpected closing brace in firestore.rules');
    assert.ok(parens >= 0, 'Unexpected closing parenthesis in firestore.rules');
  }
  assert.equal(braces, 0, 'Unbalanced braces in firestore.rules');
  assert.equal(parens, 0, 'Unbalanced parentheses in firestore.rules');
});

test('firestore.rules enforces organization and branch existence/ownership on invitation creation', () => {
  const invitationsMatch = rulesText.match(
    /match \/invitations\/\{code\}\s*\{[\s\S]*?\n    \}/
  );
  assert.ok(invitationsMatch, 'Missing /invitations/{code} block');
  const invBlock = invitationsMatch[0];

  assert.match(
    invBlock,
    /exists\(\/databases\/\$\(database\)\/documents\/organizations\/\$\(incoming\(\)\.organizationId\)\)/
  );
  assert.match(
    invBlock,
    /incoming\(\)\.role == 'org_manager'\s*&&\s*incoming\(\)\.branchId == null\s*&&\s*isPlatformAdmin\(\)/
  );
  assert.match(
    invBlock,
    /incoming\(\)\.role in \['branch_manager', 'staff'\]\s*&&\s*isValidId\(incoming\(\)\.branchId\)\s*&&\s*exists\(\/databases\/\$\(database\)\/documents\/branches\/\$\(incoming\(\)\.branchId\)\)\s*&&\s*get\(\/databases\/\$\(database\)\/documents\/branches\/\$\(incoming\(\)\.branchId\)\)\.data\.organizationId == incoming\(\)\.organizationId/
  );
});

test('firestore.rules enforces atomic slug locks and multi-tenant isolation for orgs, stores, and branches', () => {
  assert.match(rulesText, /match \/organizationSlugs\/\{slug\}/);
  assert.match(rulesText, /match \/storeSlugs\/\{slug\}/);
  assert.match(
    rulesText,
    /existsAfter\(\/databases\/\$\(database\)\/documents\/organizationSlugs\/\$\(incoming\(\)\.slug\)\)/
  );
  assert.match(
    rulesText,
    /existsAfter\(\/databases\/\$\(database\)\/documents\/storeSlugs\/\$\(incoming\(\)\.slug\)\)/
  );
  assert.match(
    rulesText,
    /match \/branches\/\{branchId\}[\s\S]*?isOrgManager\(existing\(\)\.organizationId\)/
  );
  assert.match(
    rulesText,
    /match \/branches\/\{branchId\}[\s\S]*?incoming\(\)\.storeId == null[\s\S]*?get\(\/databases\/\$\(database\)\/documents\/stores\/\$\(incoming\(\)\.storeId\)\)\.data\.organizationId == incoming\(\)\.organizationId/
  );
  assert.match(
    rulesText,
    /match \/branches\/\{branchId\}[\s\S]*?allow update:[\s\S]*?incoming\(\)\.storeId == null[\s\S]*?get\(\/databases\/\$\(database\)\/documents\/stores\/\$\(incoming\(\)\.storeId\)\)\.data\.organizationId == existing\(\)\.organizationId/
  );
  assert.match(
    rulesText,
    /getAfter\(\/databases\/\$\(database\)\/documents\/storeSlugs\/\$\(incoming\(\)\.slug\)\)\.data\.organizationId == incoming\(\)\.organizationId/
  );
  assert.ok(JSON.parse(blueprintText).firestore['/organizationSlugs/{slug}']);
  assert.ok(JSON.parse(blueprintText).firestore['/storeSlugs/{slug}']);
});

test('Invitation Backend contract enforces org existence, rejects existing managerUid, and uses atomic transaction', () => {
  const checks = INVITATION_BACKEND_CONTRACT.requiredServerChecks.join('\n');
  assert.match(checks, /single atomic db\.runTransaction/i);
  assert.match(checks, /organizations\/\{invite\.organizationId\} exists/i);
  assert.match(checks, /409 org-manager-already-assigned/i);
  assert.match(checks, /branches\/\{invite\.branchId\} exists/i);

  assert.match(backendContractText, /404 org-not-found/);
  assert.match(backendContractText, /409 org-manager-already-assigned/);
  assert.doesNotMatch(backendContractText, /حسب سياسة النقل الإداري/);
});

test('formatFirestoreErrorMessage preserves permission-denied with exact operation, path, DB ID, and zero PII', () => {
  const rawErr = attachFirestoreDiagnostic(
    { code: 'permission-denied', message: 'Missing or insufficient permissions.' },
    {
      operation: OperationType.LIST,
      path: 'organizations',
      source: 'PlatformAdminDashboard.loadConsoleData',
    }
  );

  const formatted = formatFirestoreErrorMessage(rawErr, 'ar');
  assert.equal(formatted.code, 'permission-denied');
  assert.match(formatted.message, /permission-denied/);
  assert.match(formatted.message, /LIST/);
  assert.match(formatted.message, /organizations/);
  assert.match(formatted.message, /ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463/);
  assert.doesNotMatch(formatted.message, /amoal2030@gmail\.com/);
});

test('Validators and RBAC permission helpers behave strictly', () => {
  assert.equal(normalizeSlug('  Al Ruwad Store!!  '), 'al-ruwad-store');
  assert.equal(validateSlug('al-ruwad').valid, true);
  assert.equal(validateSlug('Al_Ruwad').valid, false);
  assert.equal(validateEmail('owner@example.com').valid, true);
  assert.equal(validateEmail('bad-email').valid, false);
  assert.equal(validateInviteCode('MJ_ORG_A8K2P9Q4R7M2').valid, true);
  assert.equal(validateInviteCode('bad code!').valid, false);

  const customer: UserProfile = {
    uid: 'u1',
    email: 'c@example.com',
    displayName: 'Customer',
    role: 'customer',
    organizationId: null,
    branchId: null,
    permissions: [],
    status: 'active',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastLoginAt: new Date(),
  };
  assert.equal(canAcceptInvitation(customer), true);
  assert.equal(canAccessRoute(customer, 'platform-admin'), false);

  const orgManager: UserProfile = {
    ...customer,
    role: 'org_manager',
    organizationId: 'org_1',
  };
  assert.equal(canAcceptInvitation(orgManager), false);
  assert.equal(canAccessRoute(orgManager, 'org-manager'), true);
  assert.equal(hasStaffPermission(orgManager, 'products:write'), true);
});
