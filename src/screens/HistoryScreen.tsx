import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  BigButton,
  Card,
  Dialog,
  Chip,
  DateField,
  EmptyState,
  Header,
  LoadingView,
  Screen,
  SectionLabel,
  StatusBadge,
  TypeBadge,
} from '../ui/components';
import { colors, mono, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import { formatDateTimeBr, formatMoneyBr, isoToBr, shiftIsoDate, todayIso } from '../core/format';
import { totalValue, displayName } from '../core/validation';
import { deleteDraftOperation, describeOperation } from '../services/operations';
import type { Operation, OperationStatus, OperationType } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'History'>;

const TYPE_FILTERS: { value: OperationType | 'all'; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'withdrawal', label: 'Baixa' },
  { value: 'transfer', label: 'Transferência' },
  { value: 'manifest', label: 'Romaneio' },
];

const STATUS_FILTERS: { value: OperationStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'Todas' },
  { value: 'draft', label: 'Rascunho' },
  { value: 'finalized', label: 'Finalizada' },
  { value: 'sent_printed', label: 'Enviada/Impressa' },
  { value: 'cancelled', label: 'Cancelada' },
];

export function HistoryScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const [typeFilter, setTypeFilter] = useState<OperationType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<OperationStatus | 'all'>('all');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [useDates, setUseDates] = useState(false);
  const [dateFrom, setDateFrom] = useState(shiftIsoDate(todayIso(), -30));
  const [dateTo, setDateTo] = useState(todayIso());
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

  return (
    <Screen testID="history-screen">
      <Header
        eyebrow="HISTÓRICO"
        title="Histórico"
        subtitle="Todas as operações salvas no aparelho"
        onBack={() => navigation.goBack()}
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
          label="Pendentes de envio/impressão"
          icon="clock"
          selected={pendingOnly}
          onPress={() => setPendingOnly((v) => !v)}
          accessibilityLabel="Filtrar pendentes de envio ou impressão (rascunhos e finalizadas)"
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
        <Text style={styles.note}>Mostrando rascunhos e finalizadas, que ainda precisam ser enviadas ou impressas.</Text>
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

      <SectionLabel right={loaded ? <Text style={styles.count}>{ops.length} operação(ões)</Text> : undefined}>
        Operações
      </SectionLabel>

      {!loaded ? (
        <LoadingView label="Carregando histórico…" />
      ) : ops.length === 0 ? (
        <EmptyState
          icon="list"
          title="Nenhuma operação encontrada"
          message="Ajuste os filtros ou volte ao início para começar uma nova operação."
        />
      ) : (
        ops.map((op) => {
          const isManifest = op.type === 'manifest';
          const total = isManifest ? totalValue(op.items) : 0;
          return (
            <Card
              key={op.id}
              onPress={() => navigation.navigate('OperationDetail', { opId: op.id })}
              accessibilityLabel={`Abrir operação ${describeOperation(op)}, ${op.status}`}
              style={styles.opCard}
            >
              <View style={styles.opTop}>
                <TypeBadge type={op.type} />
                <StatusBadge status={op.status} />
              </View>
              <Text style={styles.opRoute}>{describeOperation(op)}</Text>
              <Text style={styles.opMeta}>
                {isoToBr(op.operationDate)} · {op.itemCount ?? op.items.length} item(ns)
                {isManifest ? ` · ${formatMoneyBr(total)}` : ''}
              </Text>
              <Text style={styles.opMeta}>
                {displayName(op) || 'Sem nomes preenchidos'} · atualizada em {formatDateTimeBr(op.updatedAt)}
              </Text>
              {op.status === 'draft' ? (
                <BigButton
                  label="Excluir rascunho"
                  icon="trash"
                  rightIcon={null}
                  variant="secondary"
                  onPress={() => setDeleting(op)}
                  style={{ marginTop: space.sm }}
                  accessibilityLabel={`Excluir rascunho de ${describeOperation(op)}`}
                />
              ) : null}
            </Card>
          );
        })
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
  note: { fontSize: 18, color: colors.muted, marginTop: space.xs, lineHeight: 25 },
  count: { fontSize: 18, color: colors.muted, fontWeight: '700' },
  opCard: { marginBottom: space.md },
  opTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  opRoute: { fontSize: 22, fontWeight: '800', color: colors.ink },
  opMeta: { fontSize: 18, color: colors.inkSoft, marginTop: 3, lineHeight: 25 },
});
