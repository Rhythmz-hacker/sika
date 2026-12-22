import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatMinor } from '@sika/shared/money';

export type ActivityFilter = 'all' | 'in' | 'out' | 'bills';

export interface ActivityScreenProps {
  monthInMinor: string;
  monthOutMinor: string;
  items: Array<{
    id: string;
    title: string;
    subtitle: string;
    amountMinor: string;
    category: 'in' | 'out' | 'bills';
  }>;
}

export function ActivityScreen(props: ActivityScreenProps) {
  const [filter, setFilter] = useState<ActivityFilter>('all');

  const filtered = props.items.filter((it) => filter === 'all' || it.category === filter);

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Activity</Text>

      <View style={styles.summaryRow}>
        <View style={styles.inCard}>
          <Text style={styles.inLabel}>In this month</Text>
          <Text style={styles.inVal}>+{formatMinor(props.monthInMinor)}</Text>
        </View>
        <View style={styles.outCard}>
          <Text style={styles.outLabel}>Out this month</Text>
          <Text style={styles.outVal}>−{formatMinor(props.monthOutMinor)}</Text>
        </View>
      </View>

      <View style={styles.filtersRow}>
        {(
          [
            ['all', 'All'],
            ['in', 'Money in'],
            ['out', 'Money out'],
            ['bills', 'Bills'],
          ] as const
        ).map(([key, label]) => (
          <Pressable
            key={key}
            accessibilityRole="button"
            onPress={() => setFilter(key)}
            style={[styles.pill, filter === key && styles.pillActive]}
          >
            <Text style={filter === key ? styles.pillActiveText : styles.pillText}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.list}>
        {filtered.map((item) => (
          <View key={item.id} style={styles.row}>
            <View>
              <Text style={styles.itemTitle}>{item.title}</Text>
              <Text style={styles.itemSub}>{item.subtitle}</Text>
            </View>
            <Text style={item.category === 'in' ? styles.amtPos : styles.amtNeg}>
              {item.category === 'in' ? '+' : '−'}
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
  content: { padding: 20, gap: 16 },
  title: { fontSize: 28, fontWeight: '800', color: '#14201B' },
  summaryRow: { flexDirection: 'row', gap: 10 },
  inCard: { flex: 1, backgroundColor: '#0F3D2E', borderRadius: 14, padding: 14 },
  inLabel: { color: '#F3EBDD', opacity: 0.8, fontSize: 12 },
  inVal: { color: '#FFFFFF', fontWeight: '800', fontSize: 18, marginTop: 4 },
  outCard: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 14, padding: 14 },
  outLabel: { color: '#14201B', opacity: 0.7, fontSize: 12 },
  outVal: { color: '#14201B', fontWeight: '800', fontSize: 18, marginTop: 4 },
  filtersRow: { flexDirection: 'row', gap: 8 },
  pill: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, backgroundColor: '#FFFFFF', justifyContent: 'center' },
  pillActive: { backgroundColor: '#14201B' },
  pillText: { color: '#14201B', fontWeight: '600', fontSize: 13 },
  pillActiveText: { color: '#F3EBDD', fontWeight: '600', fontSize: 13 },
  list: { gap: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#FFFFFF', padding: 14, borderRadius: 14 },
  itemTitle: { fontWeight: '700', color: '#14201B', fontSize: 14 },
  itemSub: { color: '#14201B', opacity: 0.65, fontSize: 12 },
  amtPos: { color: '#0F3D2E', fontWeight: '700', fontSize: 14 },
  amtNeg: { color: '#14201B', fontWeight: '700', fontSize: 14 },
});
