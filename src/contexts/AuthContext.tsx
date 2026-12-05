import { onIdTokenChanged, type User } from 'firebase/auth';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  logoutCurrentUser,
  reloadCurrentAuthUser,
} from '../services/authService';
import { auth, verifyFirestoreConnection, type ConnectionCheckResult } from '../services/firebase';
import { acceptInvitationByCode, type InviteAcceptResult } from '../services/invitationService';
import {
  createCustomerProfileIfMissing,
  fetchUserProfileFromFirestore,
} from '../services/userProfileService';
import type { AuthSessionInfo, ProfileErrorCode, UserProfile } from '../types/auth';
import { parseFirebaseAuthError } from '../utils/authErrors';

interface LoadOptions {
  forceTokenRefresh?: boolean;
  forceReload?: boolean;
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  sessionInfo: AuthSessionInfo | null;
  loading: boolean;
  profileLoading: boolean;
  profileErrorCode: ProfileErrorCode | null;
  profileErrorMessage: string | null;
  sessionNotice: string | null;
  connectionStatus: ConnectionCheckResult | null;
  refreshProfile: () => Promise<void>;
  refreshVerificationState: () => Promise<boolean>;
  signOut: () => Promise<void>;
  acceptInvitation: (code: string) => Promise<InviteAcceptResult>;
  clearSessionNotice: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessionInfo, setSessionInfo] = useState<AuthSessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileErrorCode, setProfileErrorCode] = useState<ProfileErrorCode | null>(null);
  const [profileErrorMessage, setProfileErrorMessage] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionCheckResult | null>(null);

  const expiryTimerRef = useRef<number | null>(null);
  const inFlightLoadRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);
  const tokenRefreshedUidsRef = useRef<Set<string>>(new Set());
  const loadedUidRef = useRef<string | null>(null);
  const profileRef = useRef<UserProfile | null>(null);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  const clearExpiryTimer = () => {
    if (expiryTimerRef.current !== null) {
      window.clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = null;
    }
  };

  const scheduleTokenExpiryRefresh = useCallback((user: User, expiresAt: string) => {
    clearExpiryTimer();
    const expiresMs = Date.parse(expiresAt);
    const msUntilRefresh = expiresMs - Date.now() - 60_000;
    if (msUntilRefresh > 5_000) {
      expiryTimerRef.current = window.setTimeout(async () => {
        try {
          await user.getIdToken(true);
        } catch (refreshErr) {
          const parsed = parseFirebaseAuthError(refreshErr);
          setSessionNotice(
            `انتهت صلاحية الجلسة أو تعذر تجديدها (${parsed.code}). يرجى تسجيل الدخول مجدداً باستخدام Google.`
          );
          await logoutCurrentUser();
        }
      }, Math.min(msUntilRefresh, 2_147_483_647));
    }
  }, []);

  const loadProfileForUser = useCallback(
    async (user: User, options?: LoadOptions): Promise<void> => {
      // In-flight lock prevents overlapping loads for the same user
      if (inFlightLoadRef.current && inFlightLoadRef.current.uid === user.uid) {
        return inFlightLoadRef.current.promise;
      }

      const promise = (async () => {
        setProfileLoading(true);
        setProfileErrorCode(null);
        setProfileErrorMessage(null);

        try {
          // Force refresh Firebase ID token before any Firestore call if not yet refreshed this session
          if (options?.forceTokenRefresh || !tokenRefreshedUidsRef.current.has(user.uid)) {
            tokenRefreshedUidsRef.current.add(user.uid);
            await user.getIdToken(true);
          }

          const tokenResult = await user.getIdTokenResult();
          const tokenEmailVerified =
            user.emailVerified === true && tokenResult.claims.email_verified === true;

          const info: AuthSessionInfo = {
            issuedAt: tokenResult.issuedAtTime,
            expiresAt: tokenResult.expirationTime,
            signInProvider: tokenResult.signInProvider || 'google.com',
            emailVerified: tokenEmailVerified,
          };
          setSessionInfo(info);
          scheduleTokenExpiryRefresh(user, info.expiresAt);

          // Ensure current user still matches active auth user
          if (auth.currentUser && auth.currentUser.uid !== user.uid) {
            return;
          }

          // Strictly verify email before reading or creating any Firestore profile
          if (!tokenEmailVerified) {
            setProfile(null);
            setProfileErrorCode('email-not-verified');
            setProfileErrorMessage(
              'البريد الإلكتروني غير مؤكد في حساب Google أو في رمز المصادقة. يرجى استخدام حساب ببريد مؤكد ثم إعادة المحاولة.'
            );
            loadedUidRef.current = null;
            return;
          }

          // 1. Read users/{uid}
          let result = await fetchUserProfileFromFirestore(user.uid, true);

          // 2. Only if the read succeeded cleanly and the document does not exist, create a customer-only profile
          if (!result.profile && !result.errorCode) {
            result = await createCustomerProfileIfMissing(user);
          }

          if (result.errorCode) {
            setProfile(null);
            setProfileErrorCode(result.errorCode);
            setProfileErrorMessage(
              result.errorMessage ?? 'تعذر التحقق من ملف المستخدم في قاعدة البيانات.'
            );
            loadedUidRef.current = null;
            return;
          }

          if (!result.profile) {
            setProfile(null);
            setProfileErrorCode('profile-read-denied');
            setProfileErrorMessage('تعذر العثور على سجل الحساب أو قراءته من قاعدة البيانات.');
            loadedUidRef.current = null;
            return;
          }

          if (result.profile.status !== 'active') {
            setProfile(result.profile);
            setProfileErrorCode('account-suspended');
            setProfileErrorMessage(
              'حسابك موقوف أو بانتظار التفعيل الإداري في قاعدة البيانات. يرجى التواصل مع مدير المؤسسة أو المنصة.'
            );
            loadedUidRef.current = user.uid;
            return;
          }

          setProfile(result.profile);
          setProfileErrorCode(null);
          setProfileErrorMessage(null);
          loadedUidRef.current = user.uid;
        } catch (error: unknown) {
          const parsed = parseFirebaseAuthError(error);
          if (parsed.code === 'network-error') {
            tokenRefreshedUidsRef.current.delete(user.uid);
          }
          setProfile(null);
          setProfileErrorCode(parsed.code);
          setProfileErrorMessage(parsed.messageAr);
          loadedUidRef.current = null;
        } finally {
          setProfileLoading(false);
        }
      })();

      inFlightLoadRef.current = { uid: user.uid, promise };

      try {
        await promise;
      } finally {
        if (inFlightLoadRef.current?.promise === promise) {
          inFlightLoadRef.current = null;
        }
      }
    },
    [scheduleTokenExpiryRefresh]
  );

  useEffect(() => {
    // Safe read-only connection check on app boot
    verifyFirestoreConnection().then(setConnectionStatus).catch(() => {});

    const unsubscribe = onIdTokenChanged(auth, async (user) => {
      setFirebaseUser(user);

      if (!user) {
        clearExpiryTimer();
        inFlightLoadRef.current = null;
        tokenRefreshedUidsRef.current.clear();
        loadedUidRef.current = null;
        setProfile(null);
        setSessionInfo(null);
        setProfileErrorCode(null);
        setProfileErrorMessage(null);
        setLoading(false);
        return;
      }

      // If profile for this UID is already loaded (e.g., background token refresh),
      // refresh session metadata without issuing duplicate Firestore reads.
      if (loadedUidRef.current === user.uid && profileRef.current) {
        try {
          const tokenResult = await user.getIdTokenResult();
          const info: AuthSessionInfo = {
            issuedAt: tokenResult.issuedAtTime,
            expiresAt: tokenResult.expirationTime,
            signInProvider: tokenResult.signInProvider || 'google.com',
            emailVerified: user.emailVerified === true && tokenResult.claims.email_verified === true,
          };
          setSessionInfo(info);
          scheduleTokenExpiryRefresh(user, info.expiresAt);
        } catch {
          // Ignore background metadata sync error
        }
        setLoading(false);
        return;
      }

      await loadProfileForUser(user);
      setLoading(false);
    });

    return () => {
      clearExpiryTimer();
      unsubscribe();
    };
  }, [loadProfileForUser, scheduleTokenExpiryRefresh]);

  const refreshProfile = useCallback(async () => {
    if (!auth.currentUser) return;
    await loadProfileForUser(auth.currentUser, {
      forceTokenRefresh: true,
      forceReload: true,
    });
  }, [loadProfileForUser]);

  const refreshVerificationState = useCallback(async (): Promise<boolean> => {
    const updatedUser = await reloadCurrentAuthUser();
    if (!updatedUser) return false;
    setFirebaseUser(updatedUser);
    await loadProfileForUser(updatedUser, {
      forceTokenRefresh: true,
      forceReload: true,
    });
    const tokenResult = await updatedUser.getIdTokenResult();
    return updatedUser.emailVerified === true && tokenResult.claims.email_verified === true;
  }, [loadProfileForUser]);

  const signOut = useCallback(async () => {
    clearExpiryTimer();
    inFlightLoadRef.current = null;
    tokenRefreshedUidsRef.current.clear();
    loadedUidRef.current = null;
    await logoutCurrentUser();
    setProfile(null);
    setSessionInfo(null);
    setProfileErrorCode(null);
    setProfileErrorMessage(null);
  }, []);

  const acceptInvitation = useCallback(
    async (code: string): Promise<InviteAcceptResult> => {
      if (!auth.currentUser) {
        return {
          success: false,
          errorCode: 'unauthenticated',
          errorMessage: 'يجب تسجيل الدخول عبر Google أولاً قبل تفعيل الدعوة.',
        };
      }
      const res = await acceptInvitationByCode(code, auth.currentUser);
      if (res.success) {
        await loadProfileForUser(auth.currentUser, {
          forceTokenRefresh: true,
          forceReload: true,
        });
      }
      return res;
    },
    [loadProfileForUser]
  );

  const clearSessionNotice = useCallback(() => setSessionNotice(null), []);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        sessionInfo,
        loading,
        profileLoading,
        profileErrorCode,
        profileErrorMessage,
        sessionNotice,
        connectionStatus,
        refreshProfile,
        refreshVerificationState,
        signOut,
        acceptInvitation,
        clearSessionNotice,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuthContext(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuthContext must be used inside AuthProvider');
  }
  return ctx;
}
