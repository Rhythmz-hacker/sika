import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatMinor } from '@sika/shared/money';
import { isBalanceHidden } from '../lib/security';

export interface HomeScreenProps {
  userName: string;
  balanceMinor: string;
  weeklyInMinor?: string;
  appState: string;
  userHidden: boolean;
  onToggleHide: () => void;
  onNavigate: (screen: 'send' | 'receive' | 'topup' | 'bills' | 'activity' | 'susu') => void;
  onSignOut?: () => void;
  linkedAccounts: Array<{ id: string; label: string; last4: string }>;
  susuSummary?: { name: string; amountMinor: string; frequency: string; statusNote: string };
  recentItems: Array<{ id: string; title: string; subtitle: string; amountMinor: string; positive: boolean }>;
}

export function HomeScreen(props: HomeScreenProps) {
  const hidden = isBalanceHidden(props.appState, props.userHidden);
  const displayBalance = hidden ? '₵••••••' : formatMinor(props.balanceMinor);

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.heroCard}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.greeting}>Maadwo,</Text>
            <Text style={styles.userName}>{props.userName}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={hidden ? 'Show balance' : 'Hide balance'}
              onPress={props.onToggleHide}
              style={styles.eyeButton}
            >
              <Text style={styles.eyeText}>{hidden ? 'Show' : 'Hide'}</Text>
            </Pressable>
            {props.onSignOut && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Sign out"
                onPress={props.onSignOut}
                style={styles.eyeButton}
              >
                <Text style={styles.eyeText}>Sign out</Text>
              </Pressable>
            )}
          </View>
        </View>

        <Text style={styles.balanceLabel}>Sika balance</Text>
        <Text testID="wallet-balance" style={styles.balanceValue}>
          {displayBalance}
        </Text>
        {props.weeklyInMinor && !hidden && (
          <Text style={styles.weeklyIn}>+{formatMinor(props.weeklyInMinor)} came in this week</Text>
        )}

        <View style={styles.actionsRow}>
          {(
            [
              ['send', 'Send', true],
              ['receive', 'Receive', false],
              ['topup', 'Top up', false],
              ['bills', 'Pay bills', false],
            ] as const
          ).map(([key, label, isGold]) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              onPress={() => props.onNavigate(key)}
              style={[styles.actionBtn, isGold ? styles.actionGold : styles.actionGreen]}
            >
              <Text style={isGold ? styles.actionGoldText : styles.actionGreenText}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.kenteBand} />

      <View style={styles.section}>
        <View style={styles.accountsRow}>
          {props.linkedAccounts.map((a) => (
            <View key={a.id} style={styles.accountPill}>
              <Text style={styles.accountTitle}>{a.label}</Text>
              <Text style={styles.accountLast4}>·· {a.last4}</Text>
            </View>
          ))}
        </View>

        {props.susuSummary && (
          <Pressable onPress={() => props.onNavigate('susu')} style={styles.susuCard}>
            <Text style={styles.susuKicker}>SUSU CIRCLE</Text>
            <Text style={styles.susuTitle}>
              {props.susuSummary.name} · {formatMinor(props.susuSummary.amountMinor)} {props.susuSummary.frequency}
            </Text>
            <Text style={styles.susuSub}>{props.susuSummary.statusNote}</Text>
          </Pressable>
        )}

        <View style={styles.activityHeader}>
          <Text style={styles.sectionTitle}>Recent activity</Text>
          <Pressable onPress={() => props.onNavigate('activity')}>
            <Text style={styles.seeAll}>See all</Text>
          </Pressable>
        </View>

        {props.recentItems.map((item) => (
          <View key={item.id} style={styles.activityRow}>
            <View>
              <Text style={styles.itemTitle}>{item.title}</Text>
              <Text style={styles.itemSub}>{item.subtitle}</Text>
            </View>
            <Text style={item.positive ? styles.amtPos : styles.amtNeg}>
              {item.positive ? '+' : '−'}
              {formatMinor(item.amountMinor)}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F3EBDD' },
  content: { paddingBottom: 32 },
  heroCard: { backgroundColor: '#0F3D2E', padding: 20, paddingTop: 28 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  greeting: { color: '#E2A72E', fontSize: 14, fontStyle: 'italic' },
  userName: { color: '#F3EBDD', fontSize: 18, fontWeight: '700' },
  eyeButton: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  eyeText: { color: '#F3EBDD', fontSize: 12, fontWeight: '600' },
  balanceLabel: { color: '#F3EBDD', opacity: 0.8, marginTop: 18, fontSize: 13 },
  balanceValue: { color: '#FFFFFF', fontSize: 34, fontWeight: '800', marginTop: 4 },
  weeklyIn: { color: '#E2A72E', fontSize: 12, marginTop: 4 },
  actionsRow: { flexDirection: 'row', gap: 10, marginTop: 20 },
  actionBtn: { flex: 1, minHeight: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center', paddingVertical: 10 },
  actionGold: { backgroundColor: '#E2A72E' },
  actionGreen: { backgroundColor: '#1B523F' },
  actionGoldText: { color: '#14201B', fontWeight: '700', fontSize: 12 },
  actionGreenText: { color: '#F3EBDD', fontWeight: '600', fontSize: 12 },
  kenteBand: { height: 6, backgroundColor: '#E2A72E' },
  section: { padding: 16, gap: 14 },
  accountsRow: { flexDirection: 'row', gap: 10 },
  accountPill: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 14, padding: 12 },
  accountTitle: { fontWeight: '700', color: '#14201B', fontSize: 13 },
  accountLast4: { color: '#14201B', opacity: 0.7, fontSize: 12 },
  susuCard: { backgroundColor: '#B4442B', borderRadius: 16, padding: 16 },
  susuKicker: { color: '#F3EBDD', fontSize: 11, fontWeight: '700', opacity: 0.85 },
  susuTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginTop: 4 },
  susuSub: { color: '#F3EBDD', fontSize: 12, marginTop: 6 },
  activityHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#14201B' },
  seeAll: { fontSize: 13, fontWeight: '600', color: '#0F3D2E' },
  activityRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#FFFFFF', padding: 12, borderRadius: 12 },
  itemTitle: { fontWeight: '700', color: '#14201B', fontSize: 14 },
  itemSub: { color: '#14201B', opacity: 0.65, fontSize: 12 },
  amtPos: { color: '#0F3D2E', fontWeight: '700', fontSize: 14 },
  amtNeg: { color: '#14201B', fontWeight: '700', fontSize: 14 },
});
