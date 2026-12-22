import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

export interface ReceiveScreenProps {
  fullName: string;
  sikaTag: string;
  phoneDisplay: string;
  signedQrPayload: string;
  onShareLink: () => void;
  onRequestAmount: () => void;
  onBack: () => void;
}

export function ReceiveScreen(props: ReceiveScreenProps) {
  return (
    <View style={styles.root}>
      <View style={styles.topBar}>
        <Pressable accessibilityRole="button" onPress={props.onBack} style={styles.backBtn}>
          <Text style={styles.backText}>←</Text>
        </Pressable>
        <Text style={styles.title}>Receive money</Text>
      </View>

      <View style={styles.qrCard}>
        <View style={styles.kenteTop} />
        <Text style={styles.name}>{props.fullName}</Text>
        <Text style={styles.tag}>{props.sikaTag}</Text>
        <View testID="signed-qr-box" style={styles.qrBox}>
          <Text style={styles.qrLabel}>SIKA SIGNED QR</Text>
          <Text numberOfLines={2} style={styles.qrPayload}>
            {props.signedQrPayload}
          </Text>
        </View>
        <Text style={styles.hint}>
          Anyone can scan this with their phone camera to pay you, from any network.
        </Text>
      </View>

      <View style={styles.infoBox}>
        <View style={styles.infoRow}>
          <View>
            <Text style={styles.infoLabel}>Your phone number</Text>
            <Text style={styles.infoValue}>{props.phoneDisplay}</Text>
          </View>
        </View>
        <View style={styles.infoRow}>
          <View>
            <Text style={styles.infoLabel}>Your Sika tag</Text>
            <Text style={styles.infoValue}>{props.sikaTag}</Text>
          </View>
        </View>
      </View>

      <View style={styles.actionsRow}>
        <Pressable accessibilityRole="button" onPress={props.onShareLink} style={styles.shareBtn}>
          <Text style={styles.shareText}>Share link</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={props.onRequestAmount} style={styles.reqBtn}>
          <Text style={styles.reqText}>Request an amount</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#23305C', padding: 20, gap: 16 },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  backText: { fontSize: 20, fontWeight: '700', color: '#F3EBDD' },
  title: { fontSize: 22, fontWeight: '800', color: '#F3EBDD' },
  qrCard: { backgroundColor: '#FFFFFF', borderRadius: 20, overflow: 'hidden', padding: 20, alignItems: 'center', gap: 8 },
  kenteTop: { position: 'absolute', top: 0, left: 0, right: 0, height: 6, backgroundColor: '#E2A72E' },
  name: { fontSize: 18, fontWeight: '800', color: '#14201B', marginTop: 6 },
  tag: { fontSize: 13, color: '#14201B', opacity: 0.7 },
  qrBox: { width: 180, height: 180, borderWidth: 3, borderColor: '#0F3D2E', borderRadius: 16, padding: 12, justifyContent: 'center', alignItems: 'center', marginVertical: 8 },
  qrLabel: { fontSize: 11, fontWeight: '800', color: '#0F3D2E' },
  qrPayload: { fontSize: 10, color: '#14201B', textAlign: 'center', marginTop: 4 },
  hint: { textAlign: 'center', fontSize: 12, color: '#14201B', opacity: 0.75 },
  infoBox: { backgroundColor: '#2E3D70', borderRadius: 16, padding: 14, gap: 10 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  infoLabel: { color: '#F3EBDD', opacity: 0.75, fontSize: 11 },
  infoValue: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  actionsRow: { flexDirection: 'row', gap: 10, marginTop: 'auto' },
  shareBtn: { flex: 1, minHeight: 48, backgroundColor: '#2E3D70', borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  shareText: { color: '#F3EBDD', fontWeight: '700' },
  reqBtn: { flex: 1, minHeight: 48, backgroundColor: '#E2A72E', borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  reqText: { color: '#14201B', fontWeight: '700' },
});
