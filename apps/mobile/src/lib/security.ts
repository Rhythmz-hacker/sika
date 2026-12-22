import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

export const BACKGROUND_LOCK_MS = 5 * 60 * 1000;
const ACCESS_KEY = 'sika_wallet_access';
const REFRESH_KEY = 'sika_wallet_refresh';

export async function saveTokens(tokens: { accessToken: string; refreshToken: string }) {
  await SecureStore.setItemAsync(ACCESS_KEY, tokens.accessToken);
  await SecureStore.setItemAsync(REFRESH_KEY, tokens.refreshToken);
}

export async function getAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCESS_KEY);
}

export async function getRefreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(REFRESH_KEY);
}

export async function clearTokens() {
  await SecureStore.deleteItemAsync(ACCESS_KEY);
  await SecureStore.deleteItemAsync(REFRESH_KEY);
}

export async function unlockWithBiometrics(): Promise<boolean> {
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const enrolled = await LocalAuthentication.isEnrolledAsync();
  if (!hasHardware || !enrolled) return false;
  const res = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Sika Wallet',
    fallbackLabel: 'Use Sika PIN',
  });
  return res.success;
}

export function shouldLockAfterBackground(
  backgroundedAtMs: number | null,
  nowMs: number = Date.now(),
): boolean {
  if (backgroundedAtMs === null) return false;
  return nowMs - backgroundedAtMs >= BACKGROUND_LOCK_MS;
}

export function isBalanceHidden(appState: string, userHidden: boolean): boolean {
  // Always mask balance when app is in background/inactive (app switcher privacy)
  if (appState !== 'active') return true;
  return userHidden;
}
