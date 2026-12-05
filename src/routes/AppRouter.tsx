import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TopHeader } from '../components/layout/TopHeader';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import { AuthPortalPage } from '../pages/AuthPortalPage';
import { EmailVerificationPage } from '../pages/EmailVerificationPage';
import { InviteAcceptPage } from '../pages/InviteAcceptPage';
import { PermissionDeniedPage } from '../pages/PermissionDeniedPage';
import {
  BranchManagerHomeView,
  CustomerHomeView,
  OrgManagerHomeView,
  PlatformAdminHomeView,
  StaffHomeView,
} from '../pages/RoleHomePage';
import { canAcceptInvitation, resolveHomeRouteForRole } from '../security/permissions';
import { RouteGuard } from '../security/routeGuard';

export function AppRouter() {
  const { firebaseUser, profile, loading, profileLoading, profileErrorCode, signOut } =
    useAuth();
  const { lang } = useLanguage();

  const [inviteFromUrl] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('invite');
    } catch {
      return null;
    }
  });

  const [activeView, setActiveView] = useState<'home' | 'invite'>(
    inviteFromUrl ? 'invite' : 'home'
  );

  const isInviteEligible = canAcceptInvitation(profile);

  useEffect(() => {
    if (!firebaseUser) {
      setActiveView(inviteFromUrl ? 'invite' : 'home');
      return;
    }
    if (profile && !canAcceptInvitation(profile) && activeView === 'invite') {
      setActiveView('home');
    }
  }, [firebaseUser, profile, inviteFromUrl, activeView]);

  if (loading || (firebaseUser && profileLoading && !profile && !profileErrorCode)) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F4F7FC] dark:bg-[#0B1623] gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-[#1764FF]" />
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {lang === 'ar'
            ? 'جاري التحقق من الجلسة وصلاحيات الحساب...'
            : 'Verifying session and account permissions...'}
        </p>
      </div>
    );
  }

  if (!firebaseUser) {
    return <AuthPortalPage initialInviteCode={inviteFromUrl} />;
  }

  if (profileErrorCode === 'email-not-verified' || !firebaseUser.emailVerified) {
    return <EmailVerificationPage />;
  }

  if (profileErrorCode) {
    return <PermissionDeniedPage />;
  }

  if (!profile) {
    return (
      <div className="min-h-screen flex flex-col bg-[#F4F7FC] dark:bg-[#0B1623]">
        <TopHeader />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-8 space-y-4">
            <h1 className="text-lg font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'لا يوجد سجل دور لهذا الحساب' : 'No Role Record Found'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {lang === 'ar'
                ? 'تم تسجيل الدخول ولكن تعذر العثور على سجل المستخدم في قاعدة البيانات.'
                : 'Signed in, but no user record was found in Firestore.'}
            </p>
            <button
              type="button"
              onClick={signOut}
              className="px-4 py-2 rounded-lg bg-[#10243A] text-white text-xs font-semibold cursor-pointer"
            >
              {lang === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (profile.status !== 'active') {
    return (
      <div className="min-h-screen flex flex-col bg-[#F4F7FC] dark:bg-[#0B1623]">
        <TopHeader />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white dark:bg-[#111E2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-8 space-y-4">
            <h1 className="text-lg font-bold text-[#10243A] dark:text-white">
              {lang === 'ar' ? 'الحساب غير نشط حالياً' : 'Account Inactive'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {lang === 'ar'
                ? 'حالة هذا الحساب موقوفة أو بانتظار التفعيل الإداري. يرجى التواصل مع مدير المؤسسة أو المنصة.'
                : 'This account is currently suspended or pending activation.'}
            </p>
            <button
              type="button"
              onClick={signOut}
              className="px-4 py-2 rounded-lg bg-[#10243A] text-white text-xs font-semibold cursor-pointer"
            >
              {lang === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
            </button>
          </div>
        </main>
      </div>
    );
  }

  const targetRoute = resolveHomeRouteForRole(profile.role);

  const renderRoleView = () => {
    const openInvite = () => {
      if (canAcceptInvitation(profile)) {
        setActiveView('invite');
      }
    };
    switch (targetRoute) {
      case 'platform-admin':
        return <PlatformAdminHomeView profile={profile} onOpenInvite={openInvite} />;
      case 'org-manager':
        return <OrgManagerHomeView profile={profile} onOpenInvite={openInvite} />;
      case 'branch-manager':
        return <BranchManagerHomeView profile={profile} onOpenInvite={openInvite} />;
      case 'staff':
        return <StaffHomeView profile={profile} onOpenInvite={openInvite} />;
      case 'customer':
      default:
        return <CustomerHomeView profile={profile} onOpenInvite={openInvite} />;
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F7FC] dark:bg-[#0B1623]">
      <TopHeader activeView={activeView} onNavigate={setActiveView} />
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-8 py-8">
        {activeView === 'invite' && isInviteEligible ? (
          <RouteGuard
            requiredRoute="accept-invite"
            fallback={renderRoleView()}
          >
            <InviteAcceptPage
              initialCode={inviteFromUrl}
              onSuccessRedirect={() => setActiveView('home')}
            />
          </RouteGuard>
        ) : (
          <RouteGuard
            requiredRoute={targetRoute}
            fallback={<AuthPortalPage initialInviteCode={inviteFromUrl} />}
          >
            {renderRoleView()}
          </RouteGuard>
        )}
      </main>
    </div>
  );
}
