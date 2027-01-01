import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Field } from '../ui/components';
import { colors, radius, space } from '../theme';
import { formatMoneyBr, formatNumberBr } from '../core/format';
import { groupStockConsult } from '../core/consult';
import type { SapItem, SearchResult } from '../core/types';
import { SheetModal } from './document/parts';

export interface StockConsultProps {
  visible: boolean;
  onClose: () => void;
  searchStock: (query: string) => Promise<SearchResult[]>;
  getSapItem: (code: string) => Promise<SapItem | null>;
}

export function StockConsultModal({ visible, onClose, searchStock, getSapItem }: StockConsultProps) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [detail, setDetail] = useState<{ group: ReturnType<typeof groupStockConsult>[number]; sap: SapItem | null; loading: boolean } | null>(null);

  useEffect(() => {
    if (!visible) return;
    setQuery('');
    setRows([]);
    setSearched(false);
    setDetail(null);
  }, [visible]);

  useEffect(() => {
    if (!visible || detail) return;
    const q = query.trim();
    if (!q) {
      setRows([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      searchStock(q)
        .then((list) => {
          if (!alive) return;
          setRows(list);
          setSearched(true);
          setLoading(false);
        })
        .catch(() => {
          if (!alive) return;
          setRows([]);
          setSearched(true);
          setLoading(false);
        });
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [visible, query, searchStock, detail]);

  const groups = useMemo(() => groupStockConsult(rows), [rows]);

  const openDetail = (group: ReturnType<typeof groupStockConsult>[number]) => {
    setDetail({ group, sap: null, loading: true });
    getSapItem(group.code)
      .then((sap) => setDetail((d) => (d && d.group.code === group.code ? { ...d, sap, loading: false } : d)))
      .catch(() => setDetail((d) => (d && d.group.code === group.code ? { ...d, sap: null, loading: false } : d)));
  };

  if (detail) {
    const { group, sap, loading: sapLoading } = detail;
    return (
      <SheetModal visible={visible} title="Dados do item" onClose={() => setDetail(null)}>
        <Text style={styles.detailCode}>{group.code}</Text>
        <Text style={styles.detailDesc}>{group.description || sap?.description || '—'}</Text>
        <Text style={styles.muted}>Saldo por depósito (sob sua responsabilidade)</Text>
        {group.balances.length === 0 ? (
          <Text style={styles.muted}>Sem saldo nos depósitos sob sua responsabilidade.</Text>
        ) : (
          group.balances.map((b) => (
            <View key={`${b.warehouseId}-${b.warehouseName}`} style={styles.balanceRow}>
              <Text style={styles.rowTitle}>{b.warehouseName || '—'}</Text>
              <Text style={styles.balanceQty}>
                {formatNumberBr(b.quantity, 3)} {b.unit}
              </Text>
            </View>
          ))
        )}
        <Text style={styles.section}>Base SAP</Text>
        {sapLoading ? (
          <Text style={styles.muted}>Consultando a Base SAP…</Text>
        ) : sap ? (
          <View style={styles.sapCard}>
            <Text style={styles.sapLine}>
              <Text style={styles.sapKey}>Descrição: </Text>
              {sap.description || '—'}
            </Text>
            <Text style={styles.sapLine}>
              <Text style={styles.sapKey}>Unidade: </Text>
              {sap.unit || '—'}
            </Text>
            <Text style={styles.sapLine}>
              <Text style={styles.sapKey}>Preço: </Text>
              {sap.unitPrice !== null && sap.unitPrice !== undefined ? formatMoneyBr(sap.unitPrice) : '—'}
            </Text>
          </View>
        ) : (
          <Text style={styles.muted}>Item não cadastrado na Base SAP.</Text>
        )}
        <Pressable
          onPress={() => setDetail(null)}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Voltar para a busca"
        >
          <Text style={styles.backText}>Voltar para a busca</Text>
        </Pressable>
      </SheetModal>
    );
  }

  return (
    <SheetModal visible={visible} title="Consulta de estoque" onClose={onClose}>
      <Field
        label="Buscar"
        value={query}
        onChangeText={setQuery}
        autoCapitalize="characters"
        autoCorrect={false}
        placeholder="Código ou descrição"
        autoFocus
      />
      {loading ? <Text style={styles.muted}>Buscando…</Text> : null}
      {!loading && searched && groups.length === 0 ? (
        <Text style={styles.muted}>Nenhum item encontrado nos depósitos sob sua responsabilidade.</Text>
      ) : null}
      <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
        {groups.map((g) => (
          <Pressable
            key={g.code}
            onPress={() => openDetail(g)}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={`${g.code} ${g.description}, saldo total ${formatNumberBr(g.total, 3)} ${g.unit}`}
          >
            <View style={styles.flex}>
              <Text style={styles.rowTitle}>
                {g.code} · {g.description}
              </Text>
              {g.balances.map((b) => (
                <Text key={`${b.warehouseId}-${b.warehouseName}`} style={styles.rowSub}>
                  {b.warehouseName || '—'}: {formatNumberBr(b.quantity, 3)} {b.unit}
                </Text>
              ))}
            </View>
            <Text style={styles.total}>
              {formatNumberBr(g.total, 3)} {g.unit}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  muted: { fontSize: 16, color: colors.muted, marginTop: space.sm },
  list: { marginTop: space.md, maxHeight: 420 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    marginBottom: space.sm,
  },
  pressed: { opacity: 0.75 },
  rowTitle: { fontSize: 17, fontWeight: '700', color: colors.ink },
  rowSub: { fontSize: 15, color: colors.inkSoft, marginTop: 2 },
  total: { fontSize: 16, fontWeight: '800', color: colors.primary },
  detailCode: { fontSize: 24, fontWeight: '900', color: colors.ink },
  detailDesc: { fontSize: 18, color: colors.inkSoft, marginTop: 2, marginBottom: space.md },
  balanceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  balanceQty: { fontSize: 17, fontWeight: '800', color: colors.ink },
  section: { fontSize: 16, fontWeight: '800', color: colors.muted, marginTop: space.lg, marginBottom: space.xs },
  sapCard: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    padding: space.md,
    gap: 4,
  },
  sapLine: { fontSize: 17, color: colors.ink, lineHeight: 24 },
  sapKey: { fontWeight: '800' },
  backBtn: {
    marginTop: space.lg,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.ink,
  },
  backText: { fontSize: 17, fontWeight: '800', color: colors.ink },
});
