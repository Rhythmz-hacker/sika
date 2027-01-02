import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMinor } from '@sika/shared/money';

export interface ConfirmPinScreenProps {
  recipientName: string;
  recipientDetail: string;
  amountMinor: bigint;
  onConfirmPin: (pin: string) => void;
  onBack: () => void;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '⌫'] as const;

export function ConfirmPinScreen(props: ConfirmPinScreenProps) {
  const [pin, setPin] = useState('');

  function handleKey(k: string) {
    if (k === '⌫') {
      setPin((p) => p.slice(0, -1));
      return;
    }
    const next = `${pin}${k}`.slice(0, 4);
    setPin(next);
    if (next.length === 4) {
      props.onConfirmPin(next);
    }
  }

  return (
    <View style={styles.root}>
      <View style={styles.topBar}>
        <Pressable accessibilityRole="button" onPress={props.onBack} style={styles.backBtn}>
          <Text style={styles.backText}>←</Text>
        </Pressable>
        <Text style={styles.title}>Check and confirm</Text>
      </View>

      <View style={styles.summaryCard}>
        <View style={styles.summaryHeader}>
          <View>
            <Text style={styles.muted}>Sending to</Text>
            <Text style={styles.bold}>{props.recipientName}</Text>
          </View>
          <Text style={styles.amount}>{formatMinor(props.amountMinor)}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.muted}>To</Text>
          <Text style={styles.bold}>{props.recipientDetail}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.muted}>From</Text>
          <Text style={styles.bold}>Sika balance</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.muted}>Fee</Text>
          <Text style={styles.bold}>₵0.00</Text>
        </View>
      </View>

      <Text style={styles.pinHeading}>Enter your Sika PIN</Text>
      <View style={styles.dotsRow}>
        {[0, 1, 2, 3].map((idx) => (
          <View key={idx} style={[styles.dot, pin.length > idx && styles.dotFilled]} />
        ))}
      </View>
      <Text style={styles.warning}>Never share your PIN, even with Sika staff.</Text>

      <View style={styles.keypad}>
        {KEYS.map((k) => (
          <Pressable
            key={k}
            accessibilityRole="button"
            accessibilityLabel={`PIN key ${k}`}
            onPress={() => handleKey(k)}
            style={styles.keyBtn}
          >
            <Text style={styles.keyText}>{k}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F3EBDD', padding: 20, gap: 16 },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  backText: { fontSize: 20, fontWeight: '700', color: '#14201B' },
  title: { fontSize: 22, fontWeight: '800', color: '#14201B' },
  summaryCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, gap: 10 },
  summaryHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderColor: '#EDE4D3', paddingBottom: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  muted: { color: '#14201B', opacity: 0.7, fontSize: 13 },
  bold: { color: '#14201B', fontWeight: '700', fontSize: 14 },
  amount: { color: '#14201B', fontWeight: '800', fontSize: 22 },
  pinHeading: { textAlign: 'center', fontWeight: '700', fontSize: 15, color: '#14201B', marginTop: 8 },
  dotsRow: { flexDirection: 'row', justifyContent: 'center', gap: 16 },
  dot: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: '#0F3D2E' },
  dotFilled: { backgroundColor: '#0F3D2E' },
  warning: { textAlign: 'center', fontSize: 12, color: '#14201B', opacity: 0.7 },
  keypad: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 'auto' },
  keyBtn: { width: '30%', minHeight: 52, backgroundColor: '#FFFFFF', borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  keyText: { fontSize: 20, fontWeight: '700', color: '#14201B' },
});
