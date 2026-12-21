import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { ValidationError, cancelOperation, deleteDraftOperation, describeOperation } from '../services/operations';
import { displayName, nameFields, requesterDisplay, totalValue } from '../core/validation';
import { formatDateTimeBr, formatMoneyBr, formatNumberBr, isoToBr } from '../core/format';
import {
  BigButton,
  Card,
  Dialog,
  EmptyState,
  Header,
  LoadingView,
  Screen,
  SectionLabel,
  StatusBadge,
  Toast,
  TYPE_LABEL,
  TypeBadge,
} from '../ui/components';
import { colors, mono, space } from '../theme';
import { useReloadOnFocus, useToast } from '../ui/hooks';
import type { Operation, StockChange, Warehouse } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'OperationDetail'>;

function changeLine(c: StockChange): string {
  const before = formatNumberBr(c.before, 3);
  const after = formatNumberBr(c.after, 3);
  const created = c.existedBefore === false && c.before === 0 && c.after > 0;
  return `${c.code} · ${c.warehouseName}: ${before} → ${after}${created ? '  (item criado)' : ''}`;
}

export function OperationDetailScreen({ navigation, route }: Props) {
  const { opId } = route.params;
  const { repo, fs } = useRuntime();
  const { toast, notify, clear } = useToast();
  const [op, setOp] = useState<Operation | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelAsk, setCancelAsk] = useState(false);
  const [deleteAsk, setDeleteAsk] = useState(false);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const [dialog, setDialog] = useState<{ title: string; message: string } | null>(null);
  const opRef = useRef<Operation | null>(null);
  opRef.current = op;

  const load = useCallback(async () => {
    const [o, w] = await Promise.all([repo.getOperation(opId), repo.listWarehouses(false)]);
    setWarehouses(w);
    if (!o) {
      setMissing(true);
      setLoading(false);
      return;
    }
    setOp(o);
    setLoading(false);
  }, [repo, opId]);
  useReloadOnFocus(load);

  const doDeleteDraft = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await deleteDraftOperation(repo, fs, opId);
      navigation.goBack();
    } catch (err) {
      setDeleteAsk(false);
      setDialog({ title: 'Não foi possível excluir', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const doCancel = async (revertStock: boolean) => {
    if (busy) return;
    setCancelAsk(false);
    setBusy(true);
    try {
      const res = await cancelOperation(repo, fs, opId, revertStock);
      setOp(res.operation);
      if (res.warnings.length > 0) {
        setWarnings(res.warnings);
      } else {
        notify('Operação cancelada.', 'success');
      }
    } catch (err) {
      if (err instanceof ValidationError) {
        setDialog({ title: 'Não foi possível cancelar', message: err.errors.join('\n') });
      } else {
        setDialog({
          title: 'Não foi possível cancelar',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <Header title="Detalhes" onBack={() => navigation.goBack()} />
        <LoadingView label="Carregando operação…" />
      </Screen>
    );
  }

  if (missing || !op) {
    return (
      <Screen>
        <Header title="Detalhes" onBack={() => navigation.goBack()} />
        <EmptyState icon="alert" title="Operação não encontrada" message="Ela pode ter sido removida do banco local." />
        <BigButton label="Voltar ao histórico" variant="secondary" icon="arrow-left" rightIcon={null} onPress={() => navigation.goBack()} />
      </Screen>
    );
  }

  const fields = nameFields(op.type);
  const isManifest = op.type === 'manifest';
  const total = totalValue(op.items);
  const changes = op.stockEffect?.changes ?? [];
  const reverted = !!op.stockEffect?.revertedAt;
  const fileName = op.generatedFilePath ? op.generatedFilePath.split('/').pop() : null;
  const canRevert = op.status === 'sent_printed' && op.stockApplied && !isManifest && changes.length > 0;

  return (
    <>
      <Screen testID="operation-detail-screen">
        <Header
          eyebrow="HISTÓRICO"
          title={TYPE_LABEL[op.type]}
          subtitle={`Operação nº ${op.id} · ${isoToBr(op.operationDate)}`}
          onBack={() => navigation.goBack()}
        />

        <Card style={styles.card}>
          <View style={styles.badges}>
            <TypeBadge type={op.type} />
            <StatusBadge status={op.status} />
          </View>
          <Text style={styles.route}>{describeOperation(op)}</Text>
          <Text style={styles.meta}>
            {op.items.length} item(ns)
            {isManifest ? ` · Valor total ${formatMoneyBr(total)}` : ''}
            {displayName(op) ? ` · ${displayName(op)}` : ''}
          </Text>
          <View style={styles.timeline}>
            <Text style={styles.timelineLine}>Criada em {formatDateTimeBr(op.createdAt)}</Text>
            {op.finalizedAt ? <Text style={styles.timelineLine}>Finalizada em {formatDateTimeBr(op.finalizedAt)}</Text> : null}
            {op.sentAt ? <Text style={styles.timelineLine}>Enviada/impressa em {formatDateTimeBr(op.sentAt)}</Text> : null}
            <Text style={styles.timelineLine}>Última alteração em {formatDateTimeBr(op.updatedAt)}</Text>
          </View>
        </Card>

        <SectionLabel>Assinaturas e solicitante</SectionLabel>
        <Card style={styles.card}>
          {isManifest ? (
            fields.map((f) => {
              const value = (op[f.nameKey] ?? '').trim();
              return (
                <View key={f.nameKey} style={styles.nameRow}>
                  <Text style={styles.nameLabel}>{f.label}</Text>
                  <Text style={styles.nameValue}>
                    {value || '—'}
                    {op.signatures[f.sigKey] ? '  ·  assinado' : '  ·  sem assinatura'}
                  </Text>
                </View>
              );
            })
          ) : (
            <>
              <View style={styles.nameRow}>
                <Text style={styles.nameLabel}>Solicitante</Text>
                <Text style={styles.nameValue}>
                  {requesterDisplay(op) || (op.requesterSignature || op.signatures.requester ? 'Assinatura na tela' : '—')}
                  {op.requesterMode === 'signature' || op.requesterSignature || op.signatures.requester
                    ? op.requesterSignature || op.signatures.requester
                      ? '  ·  assinado'
                      : '  ·  sem assinatura'
                    : ''}
                </Text>
              </View>
              <View style={styles.nameRow}>
                <Text style={styles.nameLabel}>Autorizada por</Text>
                <Text style={styles.nameValue}>
                  {op.signatures.authorizer ? 'Assinado  ·  assinado' : '—  ·  sem assinatura'}
                </Text>
              </View>
              <View style={styles.nameRow}>
                <Text style={styles.nameLabel}>Almoxarife</Text>
                <Text style={styles.nameValue}>
                  {op.signatures.clerk ? 'Assinado  ·  assinado' : '—  ·  sem assinatura'}
                </Text>
              </View>
            </>
          )}
        </Card>

        <SectionLabel right={<Text style={styles.count}>{op.items.length} item(ns)</Text>}>Itens</SectionLabel>
        <Card style={styles.card}>
          {op.items.map((it, idx) => {
            const whName = warehouses.find((w) => w.id === it.warehouseId)?.name ?? '';
            return (
              <View key={`${it.code}-${idx}`} style={[styles.itemRow, idx > 0 && styles.itemRowBorder]}>
                <Text style={styles.itemMain}>
                  <Text style={styles.mono}>
                    {formatNumberBr(it.quantity, 3)} {it.unit}
                  </Text>
                  {'  '}
                  {it.description}
                </Text>
                <Text style={styles.itemSub}>
                  {it.code ? <Text style={styles.mono}>{it.code}</Text> : 'sem código'}
                  {whName ? ` · ${whName}` : ''}
                  {it.costCenter ? ` · CC: ${it.costCenter}` : ''}
                  {it.application ? ` · ${it.application}` : ''}
                  {isManifest ? ` · ${formatMoneyBr((it.unitPrice ?? 0) * it.quantity)}` : ''}
                </Text>
              </View>
            );
          })}
        </Card>

        {op.generatedFilePath || op.stockEffect ? (
          <>
            {op.generatedFilePath ? (
              <>
                <SectionLabel>Arquivo gerado</SectionLabel>
                <Card style={styles.card}>
                  <Text style={styles.fileName}>{fileName}</Text>
                  <Text style={styles.meta}>{op.generatedFilePath}</Text>
                </Card>
              </>
            ) : null}

            {changes.length > 0 ? (
              <>
                <SectionLabel>Estoque</SectionLabel>
                <Card style={styles.card}>
                  {changes.map((c, i) => (
                    <Text key={`${c.code}-${c.warehouseId}-${i}`} style={[styles.changeLine, i > 0 && styles.changeBorder]}>
                      {changeLine(c)}
                    </Text>
                  ))}
                  {op.stockEffect?.appliedAt ? (
                    <Text style={styles.meta}>
                      {reverted
                        ? `Estoque revertido em ${formatDateTimeBr(op.stockEffect.revertedAt)}.`
                        : `Aplicado em ${formatDateTimeBr(op.stockEffect.appliedAt)}.`}
                    </Text>
                  ) : null}
                </Card>
              </>
            ) : isManifest && op.stockApplied ? (
              <>
                <SectionLabel>Estoque</SectionLabel>
                <Card style={styles.card}>
                  <Text style={styles.meta}>Romaneio confirmado como enviado/impresso. Não altera o estoque local.</Text>
                </Card>
              </>
            ) : null}
          </>
        ) : null}

        <SectionLabel>Ações</SectionLabel>
        {op.status === 'draft' ? (
          <>
            <BigButton
              label="Continuar rascunho"
              sublabel="Abrir o editor e retomar de onde parou"
              icon="edit"
              variant="primary"
              onPress={() => navigation.navigate('Operation', { opId })}
              style={styles.action}
            />
            <BigButton
              label="Excluir rascunho"
              sublabel="Apaga itens e assinaturas do rascunho. O estoque não muda."
              icon="trash"
              variant="secondary"
              disabled={busy}
              onPress={() => setDeleteAsk(true)}
              style={styles.action}
            />
          </>
        ) : null}

        {op.status === 'finalized' ? (
          <>
            <BigButton
              label="Abrir resultado / reenviar"
              sublabel="Compartilhar, abrir, imprimir e confirmar envio"
              icon="share"
              variant="primary"
              onPress={() => navigation.navigate('Result', { opId })}
              style={styles.action}
            />
            <BigButton
              label="Cancelar operação"
              sublabel="Ainda não alterou o estoque"
              icon="trash"
              variant="secondary"
              disabled={busy}
              onPress={() => setCancelAsk(true)}
              style={styles.action}
            />
          </>
        ) : null}

        {op.status === 'sent_printed' ? (
          <>
            {op.generatedFilePath ? (
              <BigButton
                label="Abrir resultado / reenviar"
                sublabel="Compartilhar o arquivo novamente (não atualiza o estoque de novo)"
                icon="share"
                variant="primary"
                onPress={() => navigation.navigate('Result', { opId })}
                style={styles.action}
              />
            ) : null}
            <BigButton
              label={canRevert ? 'Cancelar e voltar o estoque' : 'Cancelar operação'}
              sublabel={
                canRevert
                  ? 'Marca como cancelada; você escolhe se o estoque volta ao estado anterior'
                  : 'O romaneio não altera o estoque local'
              }
              icon="trash"
              variant="secondary"
              disabled={busy}
              onPress={() => setCancelAsk(true)}
              style={styles.action}
            />
          </>
        ) : null}

        {op.status === 'cancelled' ? (
          <Card tone="flat">
            <Text style={styles.meta}>
              {op.stockApplied && !reverted
                ? 'Operação cancelada. O estoque foi mantido como estava depois da aplicação.'
                : reverted
                  ? `Operação cancelada e estoque revertido ao estado anterior${op.stockEffect?.revertedAt ? ` em ${formatDateTimeBr(op.stockEffect.revertedAt)}` : ''}.`
                  : 'Operação cancelada. Nenhuma alteração de estoque está registrada.'}
            </Text>
          </Card>
        ) : null}
      </Screen>

      {canRevert ? (
        <Dialog
          visible={cancelAsk}
          title="Cancelar operação"
          message="Voltar o estoque como estava antes?"
          icon="undo"
          confirmLabel="Sim, voltar estoque"
          confirmVariant="danger"
          hideCancel
          onConfirm={() => void doCancel(true)}
          onCancel={() => setCancelAsk(false)}
        >
          <Text style={styles.dialogHint}>
            Se o item mudou de saldo depois desta operação, o saldo anterior será restaurado e um aviso será mostrado.
          </Text>
          <BigButton
            label="Cancelar sem voltar o estoque"
            variant="secondary"
            rightIcon={null}
            disabled={busy}
            onPress={() => void doCancel(false)}
          />
          <BigButton
            label="Não cancelar"
            variant="ghost"
            rightIcon={null}
            onPress={() => setCancelAsk(false)}
          />
        </Dialog>
      ) : (
        <Dialog
          visible={cancelAsk}
          title="Cancelar operação?"
          message="A operação será marcada como cancelada e continuará no histórico. Nenhuma alteração será feita no estoque."
          icon="alert"
          confirmLabel="Cancelar operação"
          confirmVariant="danger"
          cancelLabel="Manter"
          onConfirm={() => void doCancel(false)}
          onCancel={() => setCancelAsk(false)}
        />
      )}

      <Dialog
        visible={deleteAsk}
        title="Excluir rascunho"
        message="Apagar definitivamente este rascunho? Itens e assinaturas do rascunho serão removidos. O estoque não muda."
        icon="trash"
        confirmLabel={busy ? 'Excluindo…' : 'Excluir rascunho'}
        confirmVariant="danger"
        cancelLabel="Manter"
        onConfirm={() => void doDeleteDraft()}
        onCancel={() => {
          if (!busy) setDeleteAsk(false);
        }}
      />
      <Dialog
        visible={!!warnings}
        title="Estoque revertido com avisos"
        message={(warnings ?? []).join('\n\n')}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setWarnings(null)}
      />
      <Dialog
        visible={!!dialog}
        title={dialog?.title ?? ''}
        message={dialog?.message ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setDialog(null)}
      />
      <Toast toast={toast} onHide={clear} />
    </>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: space.sm },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm },
  route: { fontSize: 22, fontWeight: '800', color: colors.ink },
  meta: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: 2 },
  timeline: { marginTop: space.sm, paddingTop: space.sm, borderTopWidth: 2, borderTopColor: colors.line },
  timelineLine: { fontSize: 18, color: colors.inkSoft, lineHeight: 25 },
  count: { fontSize: 18, color: colors.muted, fontWeight: '700' },
  nameRow: { paddingVertical: space.xs },
  nameLabel: { fontSize: 18, color: colors.muted, fontWeight: '700' },
  nameValue: { fontSize: 20, color: colors.ink, marginTop: 2 },
  itemRow: { paddingVertical: space.sm },
  itemRowBorder: { borderTopWidth: 1, borderTopColor: colors.line },
  itemMain: { fontSize: 19, color: colors.ink, lineHeight: 26 },
  itemSub: { fontSize: 18, color: colors.muted, lineHeight: 24, marginTop: 2 },
  mono: { fontFamily: mono, fontWeight: '800' },
  fileName: { fontSize: 20, fontWeight: '800', color: colors.ink, fontFamily: mono },
  changeLine: { fontSize: 19, color: colors.ink, fontFamily: mono, lineHeight: 26, paddingVertical: space.xs },
  changeBorder: { borderTopWidth: 1, borderTopColor: colors.line },
  action: { marginBottom: space.md },
  dialogHint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginBottom: space.sm },
});
