import {
  reload,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import type { AuthSessionInfo } from '../types/auth';
import { auth, googleProvider } from './firebase';

/**
 * Signs in via Google Popup and immediately force-refreshes the Firebase ID Token
 * before returning so Firestore requests receive the verified token claims.
 */
export async function loginWithGooglePopup(): Promise<User> {
  const credential = await signInWithPopup(auth, googleProvider);
  await credential.user.getIdToken(true);
  return credential.user;
}

export async function reloadCurrentAuthUser(): Promise<User | null> {
  if (!auth.currentUser) return null;
  await reload(auth.currentUser);
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}

export async function extractSessionInfo(user: User): Promise<AuthSessionInfo> {
  const tokenResult = await user.getIdTokenResult();
  return {
    issuedAt: tokenResult.issuedAtTime,
    expiresAt: tokenResult.expirationTime,
    signInProvider: tokenResult.signInProvider || 'google.com',
    emailVerified: user.emailVerified && tokenResult.claims.email_verified === true,
  };
}

export async function logoutCurrentUser(): Promise<void> {
  await signOut(auth);
}
