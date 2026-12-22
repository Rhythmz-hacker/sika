import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { formatMinor } from '@sika/shared/money';

export interface SendScreenProps {
  balanceMinor: string;
  recipient?: { resolvedName: string; detail: string };
  onLookup: (identifier: string) => void;
  onContinue: (payload: { identifier: string; amountMinor: bigint; note: string }) => void;
  onBack: () => void;
}

const QUICK_AMOUNTS = [2000n, 5000n, 10000n, 20000n] as const;

export function SendScreen(props: SendScreenProps) {
  const [identifier, setIdentifier] = useState('');
  const [amountMinor, setAmountMinor] = useState<bigint>(5000n);
  const [note, setNote] = useState('');

  return (
    <View style={styles.root}>
      <View style={styles.topBar}>
        <Pressable accessibilityRole="button" onPress={props.onBack} style={styles.backBtn}>
          <Text style={styles.backText}>←</Text>
        </Pressable>
        <Text style={styles.title}>Send money</Text>
      </View>

      <TextInput
        placeholder="Name, phone number or @tag"
        value={identifier}
        onChangeText={setIdentifier}
        onBlur={() => identifier.trim() && props.onLookup(identifier.trim())}
        style={styles.input}
      />

      {props.recipient && (
        <View style={styles.verifiedCard}>
          <View>
            <Text style={styles.recipientName}>{props.recipient.resolvedName}</Text>
            <Text style={styles.recipientDetail}>{props.recipient.detail}</Text>
          </View>
          <Text style={styles.verifiedBadge}>✓ Name checked</Text>
        </View>
      )}

      <Text style={styles.amountHero}>{formatMinor(amountMinor)}</Text>
      <Text style={styles.balanceHint}>Balance {formatMinor(props.balanceMinor)}</Text>

      <View style={styles.chipsRow}>
        {QUICK_AMOUNTS.map((amt) => (
          <Pressable
            key={amt.toString()}
            accessibilityRole="button"
            onPress={() => setAmountMinor(amt)}
            style={[styles.chip, amountMinor === amt && styles.chipActive]}
          >
            <Text style={amountMinor === amt ? styles.chipActiveText : styles.chipText}>
              {formatMinor(amt)}
            </Text>
          </Pressable>
        ))}
      </View>

      <TextInput
        placeholder="What's it for? (optional) e.g. Chop money"
        value={note}
        onChangeText={setNote}
        style={styles.input}
      />

      <View style={styles.footer}>
        <View style={styles.feeRow}>
          <Text style={styles.feeText}>Fee ₵0.00</Text>
          <Text style={styles.feeText}>Arrives in seconds</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={() => props.onContinue({ identifier, amountMinor, note })}
          style={styles.continueBtn}
        >
          <Text style={styles.continueText}>Continue</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F3EBDD', padding: 20, gap: 14 },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  backText: { fontSize: 20, fontWeight: '700', color: '#14201B' },
  title: { fontSize: 22, fontWeight: '800', color: '#14201B' },
  input: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, minHeight: 48, fontSize: 15 },
  verifiedCard: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#FFFFFF', padding: 14, borderRadius: 14 },
  recipientName: { fontWeight: '700', color: '#14201B', fontSize: 15 },
  recipientDetail: { color: '#14201B', opacity: 0.7, fontSize: 12 },
  verifiedBadge: { color: '#0F3D2E', fontWeight: '700', fontSize: 12 },
  amountHero: { fontSize: 38, fontWeight: '800', textAlign: 'center', color: '#14201B', marginTop: 8 },
  balanceHint: { textAlign: 'center', color: '#14201B', opacity: 0.7, fontSize: 13 },
  chipsRow: { flexDirection: 'row', gap: 8 },
  chip: { flex: 1, minHeight: 44, backgroundColor: '#FFFFFF', borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  chipActive: { backgroundColor: '#0F3D2E' },
  chipText: { fontWeight: '700', color: '#14201B', fontSize: 13 },
  chipActiveText: { fontWeight: '700', color: '#F3EBDD', fontSize: 13 },
  footer: { marginTop: 'auto', gap: 10 },
  feeRow: { flexDirection: 'row', justifyContent: 'space-between' },
  feeText: { fontSize: 12, color: '#14201B', opacity: 0.8 },
  continueBtn: { backgroundColor: '#0F3D2E', minHeight: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  continueText: { color: '#F3EBDD', fontWeight: '700', fontSize: 16 },
});
