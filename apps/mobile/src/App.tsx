import React, { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import { logoutMobile, walletFetch } from './lib/api';
import {
  clearTokens,
  getAccessToken,
  shouldLockAfterBackground,
  unlockWithBiometrics,
} from './lib/security';
import { ActivityScreen } from './screens/ActivityScreen';
import { ConfirmPinScreen } from './screens/ConfirmPinScreen';
import { HomeScreen } from './screens/HomeScreen';
import { ReceiveScreen } from './screens/ReceiveScreen';
import { SendScreen } from './screens/SendScreen';

type Screen = 'signin' | 'home' | 'send' | 'confirm' | 'receive' | 'activity';

export function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [appState, setAppState] = useState<string>(AppState.currentState || 'active');
  const [locked, setLocked] = useState(false);
  const [userHidden, setUserHidden] = useState(false);
  const backgroundedAtRef = useRef<number | null>(null);

  const [balanceMinor, setBalanceMinor] = useState('0');
  const [userName, setUserName] = useState('Ama');
  const [sikaTag, setSikaTag] = useState('@ama.mensah');
  const [phoneDisplay, setPhoneDisplay] = useState('024 412 3456');
  const [signedQrPayload, setSignedQrPayload] = useState('');

  const [recipient, setRecipient] = useState<{ resolvedName: string; detail: string } | undefined>();
  const [pendingSend, setPendingSend] = useState<{
    identifier: string;
    amountMinor: bigint;
    note: string;
  } | null>(null);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      setAppState(nextState);
      if (nextState === 'background' || nextState === 'inactive') {
        if (backgroundedAtRef.current === null) {
          backgroundedAtRef.current = Date.now();
        }
      } else if (nextState === 'active') {
        if (shouldLockAfterBackground(backgroundedAtRef.current)) {
          setLocked(true);
        }
        backgroundedAtRef.current = null;
      }
    });
    return () => subscription.remove();
  }, []);

  async function handleBiometricUnlock() {
    const ok = await unlockWithBiometrics();
    if (ok) {
      setLocked(false);
    }
  }

  const apiBaseUrl = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001';

  async function handleSignOut() {
    await logoutMobile(apiBaseUrl);
    setScreen('signin');
  }

  function handleSessionRevoked() {
    void clearTokens();
    setScreen('signin');
  }

  async function handleLookup(identifier: string) {
    const token = await getAccessToken();
    if (!token) {
      setScreen('signin');
      return;
    }
    const data = await walletFetch<{ resolvedName: string; detail: string }>(
      apiBaseUrl,
      `/v1/wallet/lookup?identifier=${encodeURIComponent(identifier)}`,
      token,
      { method: 'GET', onSessionRevoked: handleSessionRevoked },
    );
    setRecipient(data);
  }

  async function handleConfirmPin(pin: string) {
    if (!pendingSend) return;
    const token = await getAccessToken();
    if (!token) {
      setScreen('signin');
      return;
    }
    await walletFetch(apiBaseUrl, '/v1/wallet/p2p', token, {
      method: 'POST',
      onSessionRevoked: handleSessionRevoked,
      body: JSON.stringify({
        recipientIdentifier: pendingSend.identifier,
        amountMinor: pendingSend.amountMinor.toString(),
        note: pendingSend.note,
        pin,
      }),
    });
    setPendingSend(null);
    setScreen('home');
  }

  if (locked) {
    return (
      <SafeAreaView style={styles.lockContainer}>
        <Text style={styles.lockTitle}>Sika is locked</Text>
        <Text style={styles.lockSub}>
          For your security, Sika locks after 5 minutes in the background.
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void handleBiometricUnlock()}
          style={styles.unlockBtn}
        >
          <Text style={styles.unlockText}>Unlock with Face ID / Fingerprint</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.body}>
        {screen === 'signin' && (
          <View style={styles.lockContainer}>
            <Text style={styles.lockTitle}>Sign in to Sika</Text>
            <Text style={styles.lockSub}>
              Your session ended. Sign in again with your phone number and SMS code.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setScreen('home')}
              style={styles.unlockBtn}
            >
              <Text style={styles.unlockText}>Continue to Sign in</Text>
            </Pressable>
          </View>
        )}

        {screen === 'home' && (
          <HomeScreen
            userName={userName}
            balanceMinor={balanceMinor}
            appState={appState}
            userHidden={userHidden}
            onToggleHide={() => setUserHidden((v) => !v)}
            onSignOut={() => void handleSignOut()}
            onNavigate={(target) => {
              if (target === 'send' || target === 'receive' || target === 'activity') {
                setScreen(target);
              }
            }}
            linkedAccounts={[]}
            recentItems={[]}
          />
        )}

        {screen === 'send' && (
          <SendScreen
            balanceMinor={balanceMinor}
            recipient={recipient}
            onLookup={(id) => void handleLookup(id)}
            onContinue={(payload) => {
              setPendingSend(payload);
              setScreen('confirm');
            }}
            onBack={() => setScreen('home')}
          />
        )}

        {screen === 'confirm' && pendingSend && (
          <ConfirmPinScreen
            recipientName={recipient?.resolvedName ?? pendingSend.identifier}
            recipientDetail={recipient?.detail ?? pendingSend.identifier}
            amountMinor={pendingSend.amountMinor}
            onConfirmPin={(pin) => void handleConfirmPin(pin)}
            onBack={() => setScreen('send')}
          />
        )}

        {screen === 'receive' && (
          <ReceiveScreen
            fullName={userName}
            sikaTag={sikaTag}
            phoneDisplay={phoneDisplay}
            signedQrPayload={signedQrPayload}
            onShareLink={() => {}}
            onRequestAmount={() => {}}
            onBack={() => setScreen('home')}
          />
        )}

        {screen === 'activity' && (
          <ActivityScreen monthInMinor="0" monthOutMinor="0" items={[]} />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F3EBDD' },
  body: { flex: 1 },
  lockContainer: {
    flex: 1,
    backgroundColor: '#0F3D2E',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  lockTitle: { color: '#F3EBDD', fontSize: 22, fontWeight: '700', marginBottom: 8 },
  lockSub: { color: '#C7D3CC', fontSize: 14, textAlign: 'center', marginBottom: 24 },
  unlockBtn: {
    backgroundColor: '#E2A72E',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: 12,
    minHeight: 44,
  },
  unlockText: { color: '#14201B', fontWeight: '700', fontSize: 15 },
});

export default App;
