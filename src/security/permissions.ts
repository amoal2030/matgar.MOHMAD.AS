import type { StaffPermission, UserProfile, UserRole } from '../types/auth';

export type AppRouteKey =
  | 'auth'
  | 'verify-email'
  | 'accept-invite'
  | 'platform-admin'
  | 'org-manager'
  | 'branch-manager'
  | 'staff'
  | 'customer';

const VALID_ROLES: ReadonlySet<UserRole> = new Set([
  'platform_admin',
  'org_manager',
  'branch_manager',
  'staff',
  'customer',
]);

export const VALID_STAFF_PERMISSIONS: ReadonlySet<StaffPermission> = new Set([
  'orders:read',
  'orders:update',
  'products:read',
  'products:write',
  'inventory:update',
  'reports:read',
]);

const BRANCH_MANAGER_BASE_PERMISSIONS: ReadonlySet<StaffPermission> = new Set([
  'orders:read',
  'orders:update',
  'products:read',
  'inventory:update',
  'reports:read',
]);

export function isValidUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && VALID_ROLES.has(value as UserRole);
}

export function normalizePermissions(raw: unknown): StaffPermission[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<StaffPermission>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_STAFF_PERMISSIONS.has(item as StaffPermission)) {
      unique.add(item as StaffPermission);
    }
  }
  return Array.from(unique);
}

export const ROLE_LABELS: Record<UserRole, { ar: string; en: string }> = {
  platform_admin: { ar: 'مدير المنصة الرئيسي', en: 'Platform Super Admin' },
  org_manager: { ar: 'مدير المؤسسة', en: 'Organization Manager' },
  branch_manager: { ar: 'مدير الفرع', en: 'Branch Manager' },
  staff: { ar: 'موظف', en: 'Staff Member' },
  customer: { ar: 'عميل', en: 'Customer' },
};

export const PERMISSION_LABELS: Record<StaffPermission, { ar: string; en: string }> = {
  'orders:read': { ar: 'عرض الطلبات', en: 'View Orders' },
  'orders:update': { ar: 'تحديث حالات الطلبات', en: 'Update Order Status' },
  'products:read': { ar: 'عرض المنتجات', en: 'View Products' },
  'products:write': { ar: 'إدارة المنتجات', en: 'Manage Products' },
  'inventory:update': { ar: 'تحديث المخزون', en: 'Update Inventory' },
  'reports:read': { ar: 'عرض التقارير', en: 'View Reports' },
};

export function canAcceptInvitation(profile: UserProfile | null): boolean {
  if (!profile) return false;
  return (
    profile.status === 'active' &&
    profile.emailVerified === true &&
    profile.role === 'customer' &&
    profile.organizationId === null &&
    profile.branchId === null
  );
}

export function resolveHomeRouteForRole(role: UserRole): AppRouteKey {
  switch (role) {
    case 'platform_admin':
      return 'platform-admin';
    case 'org_manager':
      return 'org-manager';
    case 'branch_manager':
      return 'branch-manager';
    case 'staff':
      return 'staff';
    case 'customer':
    default:
      return 'customer';
  }
}

export function canAccessRoute(profile: UserProfile | null, route: AppRouteKey): boolean {
  if (!profile) {
    return route === 'auth';
  }
  if (profile.status !== 'active') {
    return false;
  }
  if (!profile.emailVerified && route !== 'verify-email') {
    return false;
  }
  if (route === 'accept-invite') {
    return canAcceptInvitation(profile);
  }

  return resolveHomeRouteForRole(profile.role) === route;
}

export function hasStaffPermission(
  profile: UserProfile | null,
  permission: StaffPermission
): boolean {
  if (!profile || profile.status !== 'active' || !profile.emailVerified) {
    return false;
  }
  if (!VALID_STAFF_PERMISSIONS.has(permission)) {
    return false;
  }
  if (!profile.organizationId) {
    return false;
  }

  if (profile.role === 'org_manager') {
    return true;
  }

  if (profile.role === 'branch_manager') {
    if (!profile.branchId) return false;
    return (
      BRANCH_MANAGER_BASE_PERMISSIONS.has(permission) ||
      profile.permissions.includes(permission)
    );
  }

  if (profile.role === 'staff') {
    if (!profile.branchId) return false;
    return profile.permissions.includes(permission);
  }

  return false;
}
