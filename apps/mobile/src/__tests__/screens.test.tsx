import React from 'react';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
});

vi.mock('react-native', () => {
  const mk = (tag: string) => {
    return ({ children, onPress, onChangeText, testID, accessibilityLabel, ...rest }: any) =>
      React.createElement(
        tag === 'Pressable' ? 'button' : tag === 'TextInput' ? 'input' : 'div',
        {
          ...rest,
          'data-testid': testID,
          'aria-label': accessibilityLabel,
          onClick: onPress,
          onChange: onChangeText ? (e: any) => onChangeText(e.target.value) : undefined,
        },
        children,
      );
  };
  return {
    View: mk('View'),
    ScrollView: mk('ScrollView'),
    Text: mk('Text'),
    Pressable: mk('Pressable'),
    TextInput: mk('TextInput'),
    StyleSheet: { create: (s: any) => s },
  };
});

const secureMem = new Map<string, string>();
vi.mock('expo-secure-store', () => ({
  setItemAsync: vi.fn(async (k: string, v: string) => {
    secureMem.set(k, v);
  }),
  getItemAsync: vi.fn(async (k: string) => secureMem.get(k) ?? null),
  deleteItemAsync: vi.fn(async (k: string) => {
    secureMem.delete(k);
  }),
}));

vi.mock('expo-local-authentication', () => ({
  hasHardwareAsync: vi.fn(async () => true),
  isEnrolledAsync: vi.fn(async () => true),
  authenticateAsync: vi.fn(async () => ({ success: true })),
}));

import { HomeScreen } from '../screens/HomeScreen';
import { SendScreen } from '../screens/SendScreen';
import { ConfirmPinScreen } from '../screens/ConfirmPinScreen';
import { ReceiveScreen } from '../screens/ReceiveScreen';
import { ActivityScreen } from '../screens/ActivityScreen';
import {
  BACKGROUND_LOCK_MS,
  getAccessToken,
  isBalanceHidden,
  saveTokens,
  shouldLockAfterBackground,
  unlockWithBiometrics,
} from '../lib/security';
import { logoutMobile, SessionRevokedError, walletFetch } from '../lib/api';

describe('Sika Consumer Mobile App (Phase 10)', () => {
  it('HomeScreen renders balance in cedis and hides balance in app switcher (background/inactive)', () => {
    const active = render(
      <HomeScreen
        userName="Ama Serwaa"
        balanceMinor="128450"
        weeklyInMinor="35000"
        appState="active"
        userHidden={false}
        onToggleHide={() => {}}
        onNavigate={() => {}}
        linkedAccounts={[{ id: '1', label: 'MTN MoMo', last4: '3456' }]}
        susuSummary={{
          name: 'Serwaa family',
          amountMinor: '20000',
          frequency: 'a week',
          statusNote: '3 of 6 members have collected.',
        }}
        recentItems={[]}
      />,
    );
    expect(active.getByTestId('wallet-balance').textContent).toBe('₵1,284.50');
    active.unmount();

    const inactive = render(
      <HomeScreen
        userName="Ama Serwaa"
        balanceMinor="128450"
        appState="background"
        userHidden={false}
        onToggleHide={() => {}}
        onNavigate={() => {}}
        linkedAccounts={[]}
        recentItems={[]}
      />,
    );
    expect(inactive.getByTestId('wallet-balance').textContent).toBe('₵••••••');
    expect(isBalanceHidden('background', false)).toBe(true);
  });

  it('SendScreen shows verified recipient name before continuing', () => {
    const onContinue = vi.fn();
    const { getByText } = render(
      <SendScreen
        balanceMinor="128450"
        recipient={{ resolvedName: 'Kofi Mensah', detail: '027 553 0190 · AT Money' }}
        onLookup={() => {}}
        onContinue={onContinue}
        onBack={() => {}}
      />,
    );
    expect(getByText('Kofi Mensah')).toBeTruthy();
    expect(getByText('✓ Name checked')).toBeTruthy();
    fireEvent.click(getByText('Continue'));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('ConfirmPinScreen collects 4-digit PIN and submits confirmation', () => {
    const onConfirm = vi.fn();
    const { getByLabelText, getByText } = render(
      <ConfirmPinScreen
        recipientName="Kofi Mensah"
        recipientDetail="AT Money · 027 553 0190"
        amountMinor={5000n}
        onConfirmPin={onConfirm}
        onBack={() => {}}
      />,
    );
    expect(getByText('Never share your PIN, even with Sika staff.')).toBeTruthy();
    fireEvent.click(getByLabelText('PIN key 4'));
    fireEvent.click(getByLabelText('PIN key 8'));
    fireEvent.click(getByLabelText('PIN key 2'));
    fireEvent.click(getByLabelText('PIN key 9'));
    expect(onConfirm).toHaveBeenCalledWith('4829');
  });

  it('ReceiveScreen renders signed QR payload, phone number, and Sika tag', () => {
    const { getByText, getByTestId } = render(
      <ReceiveScreen
        fullName="Ama Serwaa Mensah"
        sikaTag="@amaserwaa"
        phoneDisplay="024 412 3456"
        signedQrPayload='{"v":1,"tag":"@amaserwaa"}'
        onShareLink={() => {}}
        onRequestAmount={() => {}}
        onBack={() => {}}
      />,
    );
    expect(getByText('Receive money')).toBeTruthy();
    expect(getByTestId('signed-qr-box').textContent).toContain('@amaserwaa');
  });

  it('ActivityScreen filters Money in, Money out, and Bills', () => {
    const { getByText, queryByText } = render(
      <ActivityScreen
        monthInMinor="214000"
        monthOutMinor="141550"
        items={[
          { id: '1', title: 'Kofi Mensah', subtitle: 'Sent you money', amountMinor: '5000', category: 'in' },
          { id: '2', title: 'ECG prepaid', subtitle: 'Electricity', amountMinor: '12000', category: 'bills' },
        ]}
      />,
    );
    fireEvent.click(getByText('Bills'));
    expect(getByText('ECG prepaid')).toBeTruthy();
    expect(queryByText('Kofi Mensah')).toBeNull();
  });

  it('stores tokens in SecureStore only, unlocks with biometrics, and locks after 5 minutes in background', async () => {
    await saveTokens({ accessToken: 'tok-acc', refreshToken: 'tok-ref' });
    expect(await getAccessToken()).toBe('tok-acc');
    expect(await unlockWithBiometrics()).toBe(true);

    const t0 = 1_000_000;
    expect(shouldLockAfterBackground(t0, t0 + 60_000)).toBe(false);
    expect(shouldLockAfterBackground(t0, t0 + BACKGROUND_LOCK_MS)).toBe(true);
  });

  it('clears SecureStore on sign out and sends user to sign-in on 401 revoked session', async () => {
    await saveTokens({ accessToken: 'tok-acc', refreshToken: 'tok-ref' });
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    await logoutMobile('http://127.0.0.1:4000');
    expect(await getAccessToken()).toBeNull();

    await saveTokens({ accessToken: 'revoked-tok', refreshToken: 'revoked-ref' });
    const onSessionRevoked = vi.fn();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ message: 'Revoked' }), { status: 401 })) as unknown as typeof fetch;
    await expect(
      walletFetch('http://127.0.0.1:4000', '/v1/wallet/summary', 'revoked-tok', {
        onSessionRevoked,
      }),
    ).rejects.toThrow(SessionRevokedError);
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
    expect(await getAccessToken()).toBeNull();
    globalThis.fetch = origFetch;
  });
});
