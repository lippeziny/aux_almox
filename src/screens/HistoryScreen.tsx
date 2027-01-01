import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  Chip,
  EmptyState,
  Header,
  LoadingView,
  Screen,
  SectionLabel,
} from '../ui/components';
import { colors, radius, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import { isoToBr, shiftIsoDate, todayIso } from '../core/format';
import { requesterDisplay } from '../core/validation';
import { filterHistoryByNumber, sortHistoryOps, type HistorySortKey, type SortDir } from '../core/history';
import type { Operation, OperationStatus, OperationType } from '../core/types';
import { Dialog, DateField } from '../ui/components';
import { deleteDraftOperation, describeOperation } from '../services/operations';

type Props = NativeStackScreenProps<RootStackParamList, 'History'>;

const TYPE_FILTERS: { value: OperationType | 'all'; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'withdrawal', label: 'Baixa' },
  { value: 'transfer', label: 'Transferência' },
  { value: 'manifest', label: 'Romaneio' },
];

const STATUS_FILTERS: { value: OperationStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'draft', label: 'Rascunho' },
  { value: 'finalized', label: 'Finalizado' },
  { value: 'sent_printed', label: 'Enviado/Impresso' },
  { value: 'cancelled', label: 'Estornado' },
];

const STATUS_LABEL: Record<OperationStatus, string> = {
  draft: 'Rascunho',
  finalized: 'Finalizado',
  sent_printed: 'Enviado/Impresso',
  cancelled: 'Estornado',
};

const TYPE_LABEL: Record<OperationType, string> = {
  withdrawal: 'Baixa',
  transfer: 'Transferência',
  manifest: 'Romaneio',
};

const COLUMNS: { key: HistorySortKey; label: string; width: number }[] = [
  { key: 'number', label: 'Nº', width: 148 },
  { key: 'type', label: 'Tipo', width: 132 },
  { key: 'date', label: 'Data', width: 112 },
  { key: 'status', label: 'Status', width: 138 },
  { key: 'items', label: 'Itens', width: 64 },
  { key: 'requester', label: 'Solicitante/Obra', width: 210 },
];

export function HistoryScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const [typeFilter, setTypeFilter] = useState<OperationType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<OperationStatus | 'all'>('all');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [useDates, setUseDates] = useState(false);
  const [dateFrom, setDateFrom] = useState(shiftIsoDate(todayIso(), -30));
  const [dateTo, setDateTo] = useState(todayIso());
  const [numberQuery, setNumberQuery] = useState('');
  const [sortKey, setSortKey] = useState<HistorySortKey>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [ops, setOps] = useState<Operation[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [deleting, setDeleting] = useState<Operation | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await repo.listOperations({
      type: typeFilter === 'all' ? undefined : typeFilter,
      status: pendingOnly || statusFilter === 'all' ? undefined : statusFilter,
      pendingOnly: pendingOnly || undefined,
      dateFrom: useDates ? dateFrom : undefined,
      dateTo: useDates ? dateTo : undefined,
      limit: 300,
    });
    setOps(list);
    setLoaded(true);
  }, [repo, typeFilter, statusFilter, pendingOnly, useDates, dateFrom, dateTo]);

  useReloadOnFocus(load);
  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(
    () => sortHistoryOps(filterHistoryByNumber(ops, numberQuery), sortKey, sortDir),
    [ops, numberQuery, sortKey, sortDir],
  );

  const toggleSort = (key: HistorySortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'date' || key === 'number' || key === 'items' ? 'desc' : 'asc');
    }
  };

  const confirmDelete = async () => {
    if (!deleting || busyDelete) return;
    setBusyDelete(true);
    try {
      await deleteDraftOperation(repo, fs, deleting.id);
      setDeleting(null);
      await load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyDelete(false);
    }
  };

  const cellText = (op: Operation, key: HistorySortKey): string => {
    switch (key) {
      case 'number':
        return op.documentNumber || (op.status === 'draft' ? 'Rascunho' : '—');
      case 'type':
        return TYPE_LABEL[op.type];
      case 'date':
        return isoToBr(op.operationDate);
      case 'status':
        return STATUS_LABEL[op.status];
      case 'items':
        return String(op.itemCount ?? op.items.length);
      case 'requester':
        return requesterDisplay(op) || '—';
    }
  };

  return (
    <Screen testID="history-screen">
      <Header
        eyebrow="HISTÓRICO"
        title="Histórico"
        subtitle="Documentos salvos no aparelho"
        onBack={() => navigation.goBack()}
      />

      <SectionLabel>Número</SectionLabel>
      <TextInput
        value={numberQuery}
        onChangeText={setNumberQuery}
        placeholder="Buscar por número (ex.: BX-2026-000123)"
        placeholderTextColor={colors.muted}
        autoCapitalize="characters"
        autoCorrect={false}
        style={styles.search}
        accessibilityLabel="Buscar por número do documento"
      />

      <SectionLabel>Tipo</SectionLabel>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        {TYPE_FILTERS.map((f) => (
          <Chip key={f.value} label={f.label} selected={typeFilter === f.value} onPress={() => setTypeFilter(f.value)} />
        ))}
      </ScrollView>

      <SectionLabel>Situação</SectionLabel>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        <Chip
          label="Pendentes"
          icon="clock"
          selected={pendingOnly}
          onPress={() => setPendingOnly((v) => !v)}
          accessibilityLabel="Mostrar apenas pendentes de envio ou impressão"
        />
        {STATUS_FILTERS.map((f) => (
          <Chip
            key={f.value}
            label={f.label}
            selected={!pendingOnly && statusFilter === f.value}
            disabled={pendingOnly}
            onPress={() => {
              setPendingOnly(false);
              setStatusFilter(f.value);
            }}
          />
        ))}
      </ScrollView>
      {pendingOnly ? (
        <Text style={styles.note}>Mostrando rascunhos e finalizados ainda pendentes de envio ou impressão.</Text>
      ) : null}

      <SectionLabel
        right={
          useDates && (dateFrom || dateTo) ? (
            <Chip label="Limpar datas" onPress={() => setUseDates(false)} />
          ) : undefined
        }
      >
        Período
      </SectionLabel>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        <Chip
          label="Filtrar por data"
          icon="clock"
          selected={useDates}
          onPress={() => setUseDates((v) => !v)}
          accessibilityLabel="Filtrar por período"
        />
      </ScrollView>
      {useDates ? (
        <View style={styles.datesRow}>
          <View style={styles.dateCol}>
            <DateField label="De" value={dateFrom} onChange={setDateFrom} />
          </View>
          <View style={styles.dateCol}>
            <DateField label="Até" value={dateTo} onChange={setDateTo} />
          </View>
        </View>
      ) : null}

      <SectionLabel right={loaded ? <Text style={styles.count}>{rows.length} documento(s)</Text> : undefined}>
        Documentos
      </SectionLabel>

      {!loaded ? (
        <LoadingView label="Carregando histórico…" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon="list"
          title="Nenhum documento encontrado"
          message="Ajuste os filtros ou volte ao início para começar uma nova operação."
        />
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={styles.tableScroll}>
          <View style={styles.table}>
            <View style={styles.tHead}>
              {COLUMNS.map((c) => (
                <Pressable
                  key={c.key}
                  onPress={() => toggleSort(c.key)}
                  style={({ pressed }) => [styles.th, { width: c.width }, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={`Ordenar por ${c.label}${
                    sortKey === c.key ? `, ${sortDir === 'asc' ? 'crescente' : 'decrescente'}` : ''
                  }`}
                >
                  <Text style={styles.thText} numberOfLines={1}>
                    {c.label}
                    {sortKey === c.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                  </Text>
                </Pressable>
              ))}
            </View>
            {rows.map((op) => (
              <Pressable
                key={op.id}
                onPress={() => navigation.navigate('Operation', { opId: op.id })}
                onLongPress={() => {
                  if (op.status === 'draft') setDeleting(op);
                }}
                delayLongPress={420}
                style={({ pressed }) => [styles.tRow, pressed && styles.rowPressed]}
                accessibilityRole="button"
                accessibilityLabel={`Abrir documento ${describeOperation(op)}, ${STATUS_LABEL[op.status]}`}
                accessibilityHint={op.status === 'draft' ? 'Toque longo para excluir o rascunho' : undefined}
              >
                {COLUMNS.map((c) => (
                  <View key={c.key} style={[styles.td, { width: c.width }]}>
                    <Text
                      style={[
                        styles.tdText,
                        c.key === 'number' && styles.tdStrong,
                        c.key === 'status' && op.status === 'cancelled' && styles.tdCancelled,
                        c.key === 'status' && op.status === 'draft' && styles.tdDraft,
                      ]}
                      numberOfLines={2}
                    >
                      {cellText(op, c.key)}
                    </Text>
                  </View>
                ))}
              </Pressable>
            ))}
          </View>
        </ScrollView>
      )}

      <Dialog
        visible={!!deleting}
        title="Excluir rascunho"
        message={`Apagar definitivamente o rascunho de ${deleting ? describeOperation(deleting) : ''}? Itens e assinaturas do rascunho serão removidos. O estoque não muda.`}
        icon="trash"
        confirmLabel={busyDelete ? 'Excluindo…' : 'Excluir rascunho'}
        confirmVariant="danger"
        cancelLabel="Manter"
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!busyDelete) setDeleting(null);
        }}
      />
      <Dialog
        visible={!!deleteError}
        title="Não foi possível excluir"
        message={deleteError ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setDeleteError(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipRow: { gap: space.sm, paddingVertical: space.xs, paddingRight: space.sm },
  datesRow: { flexDirection: 'row', gap: space.md },
  dateCol: { flex: 1 },
  note: { fontSize: 16, color: colors.muted, marginTop: space.xs, lineHeight: 22 },
  count: { fontSize: 16, color: colors.muted, fontWeight: '700' },
  search: {
    minHeight: 52,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: space.md,
    fontSize: 17,
    color: colors.ink,
  },
  tableScroll: { paddingBottom: space.md },
  table: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  tHead: { flexDirection: 'row', backgroundColor: colors.ink },
  th: { paddingHorizontal: space.sm, height: 44, justifyContent: 'center' },
  thText: { fontSize: 14, fontWeight: '800', color: colors.white },
  pressed: { opacity: 0.7 },
  tRow: {
    flexDirection: 'row',
    minHeight: 56,
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  rowPressed: { backgroundColor: colors.surfaceAlt },
  td: { paddingHorizontal: space.sm, paddingVertical: space.xs, justifyContent: 'center' },
  tdText: { fontSize: 15, color: colors.ink, lineHeight: 20 },
  tdStrong: { fontWeight: '800', fontFamily: undefined },
  tdCancelled: { color: colors.dangerDark, fontWeight: '800' },
  tdDraft: { color: colors.muted, fontWeight: '700' },
});
