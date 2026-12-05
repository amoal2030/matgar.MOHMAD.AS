import type { Timestamp } from 'firebase/firestore';

export type UserRole =
  | 'platform_admin'
  | 'org_manager'
  | 'branch_manager'
  | 'staff'
  | 'customer';

export type StaffPermission =
  | 'orders:read'
  | 'orders:update'
  | 'products:read'
  | 'products:write'
  | 'inventory:update'
  | 'reports:read';

export type AccountStatus = 'active' | 'suspended' | 'pending';

export type FirestoreTimestampValue =
  | Timestamp
  | Date
  | string
  | number
  | { seconds: number; nanoseconds: number; toMillis?: () => number; toDate?: () => Date };

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  organizationId: string | null;
  branchId: string | null;
  permissions: StaffPermission[];
  status: AccountStatus;
  emailVerified: boolean;
  createdAt?: FirestoreTimestampValue;
  updatedAt?: FirestoreTimestampValue;
  lastLoginAt?: FirestoreTimestampValue;
}

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export interface InvitationRecord {
  id: string;
  code: string;
  email: string;
  role: Exclude<UserRole, 'platform_admin' | 'customer'>;
  organizationId: string;
  organizationName?: string;
  branchId: string | null;
  branchName?: string | null;
  permissions: StaffPermission[];
  status: InvitationStatus;
  expiresAt: Timestamp | FirestoreTimestampValue;
  createdByUid: string;
  createdAt?: FirestoreTimestampValue;
  usedByUid?: string | null;
  usedAt?: FirestoreTimestampValue;
}

export interface AuthSessionInfo {
  issuedAt: string;
  expiresAt: string;
  signInProvider: string;
  emailVerified: boolean;
}

export interface BackendManageUserAccessRequest {
  targetUid: string;
  role: Exclude<UserRole, 'platform_admin'>;
  organizationId: string | null;
  branchId: string | null;
  permissions: StaffPermission[];
  status: AccountStatus;
}

export interface BackendManageUserAccessResult {
  success: boolean;
  updatedProfile?: UserProfile;
  errorCode?: string;
  errorMessage?: string;
}

export type ProfileErrorCode =
  | 'profile-read-denied'
  | 'profile-create-denied'
  | 'email-not-verified'
  | 'account-suspended'
  | 'network-error'
  | 'invalid-role'
  | (string & {});

export interface ProfileFetchResult {
  profile: UserProfile | null;
  source: 'firestore' | 'none';
  errorCode?: ProfileErrorCode;
  errorMessage?: string;
}
