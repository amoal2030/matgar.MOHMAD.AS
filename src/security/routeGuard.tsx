import type { ReactNode } from 'react';
import { useAuth } from '../hooks/useAuth';
import { canAccessRoute, type AppRouteKey } from '../security/permissions';

interface RouteGuardProps {
  requiredRoute: AppRouteKey;
  children: ReactNode;
  fallback: ReactNode;
}

export function RouteGuard({ requiredRoute, children, fallback }: RouteGuardProps) {
  const { profile } = useAuth();

  if (!canAccessRoute(profile, requiredRoute)) {
    return <>{fallback}</>;
  }

  return <>{children}</>;
}
