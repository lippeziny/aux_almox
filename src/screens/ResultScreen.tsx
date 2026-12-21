import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import * as Sharing from 'expo-sharing';
import * as Haptics from 'expo-haptics';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { ValidationError, confirmSentPrinted, describeOperation } from '../services/operations';
import { nameFields, requesterDisplay, totalValue } from '../core/validation';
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
  TypeBadge,
  TYPE_LABEL,
} from '../ui/components';
import { Icon } from '../ui/icons';
import { colors, mono, radius, space } from '../theme';
import { useReloadOnFocus, useToast } from '../ui/hooks';
import type { Operation, StockChange } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Result'>;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function changeText(c: StockChange): string {
  const before = formatNumberBr(c.before, 3);
  const after = formatNumberBr(c.after, 3);
  const created = c.existedBefore === false && c.before === 0 && c.after > 0;
  return `${c.code} · ${c.warehouseName}: ${before} → ${after}${created ? '  (item criado)' : ''}`;
}

export function ResultScreen({ navigation, route }: Props) {
  const { opId } = route.params;
  const { repo, fs } = useRuntime();
  const { toast, notify, clear } = useToast();
  const [op, setOp] = useState<Operation | null>(null);
  const [fileExists, setFileExists] = useState(true);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dialog, setDialog] = useState<{ title: string; message: string } | null>(null);
  const opRef = useRef<Operation | null>(null);
  opRef.current = op;

  const load = useCallback(async () => {
    const o = await repo.getOperation(opId);
    if (!o) {
      setMissing(true);
      setLoading(false);
      return;
    }
    setOp(o);
    if (o.generatedFilePath) {
      try {
        setFileExists(await fs.exists(o.generatedFilePath));
      } catch {
        setFileExists(false);
      }
    } else {
      setFileExists(false);
    }
    setLoading(false);
  }, [repo, fs, opId]);
  useReloadOnFocus(load);

  const share = async () => {
    const current = opRef.current;
    if (!current || !current.generatedFilePath || sharing) return;
    setSharing(true);
    try {
      const available = await Sharing.isAvailableAsync();
      if (!available) throw new Error('Este aparelho não oferece o compartilhamento de arquivos.');
      const exists = await fs.exists(current.generatedFilePath);
      if (!exists) {
        setFileExists(false);
        throw new Error('O arquivo Excel não foi encontrado no aparelho.');
      }
      await Sharing.shareAsync(fs.uri(current.generatedFilePath), {
        mimeType: XLSX_MIME,
        dialogTitle: 'Compartilhar, abrir ou imprimir a planilha',
        UTI: 'org.openxmlformats.spreadsheetml.sheet',
      });
      if (opRef.current?.status === 'finalized') {
        setAsking(true);
      }
    } catch (err) {
      setDialog({
        title: 'Não foi possível compartilhar',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSharing(false);
    }
  };

  const confirmSent = async () => {
    if (confirming) return;
    setAsking(false);
    setConfirming(true);
    try {
      const updated = await confirmSentPrinted(repo, fs, opId);
      setOp(updated);
      opRef.current = updated;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      notify(
        updated.type === 'manifest'
          ? 'Status atualizado. O romaneio não altera o estoque.'
          : 'Enviada/impressa confirmada. Estoque atualizado.',
        'success',
      );
    } catch (err) {
      if (err instanceof ValidationError) {
        setDialog({ title: 'Não foi possível atualizar o estoque', message: err.errors.join('\n') });
      } else {
        setDialog({
          title: 'Não foi possível confirmar',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      setConfirming(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <Header title="Resultado" onBack={() => navigation.goBack()} />
        <LoadingView label="Carregando documento…" />
      </Screen>
    );
  }

  if (missing || !op) {
    return (
      <Screen>
        <Header title="Resultado" onBack={() => navigation.goBack()} />
        <EmptyState icon="alert" title="Operação não encontrada" message="Ela pode ter sido removida do banco local." />
        <BigButton label="Voltar ao início" variant="secondary" icon="arrow-left" rightIcon={null} onPress={() => navigation.popToTop()} />
      </Screen>
    );
  }

  if (op.status === 'draft' || op.status === 'cancelled') {
    return (
      <Screen>
        <Header
          eyebrow={TYPE_LABEL[op.type]}
          title="Resultado"
          onBack={() => navigation.goBack()}
        />
        <Card style={styles.card}>
          <StatusBadge status={op.status} />
          <Text style={styles.bodyText}>
            {op.status === 'draft'
              ? 'Esta operação ainda é um rascunho. Finalize para gerar o Excel.'
              : 'Esta operação foi cancelada e não tem documento para compartilhar.'}
          </Text>
        </Card>
        <BigButton
          label={op.status === 'draft' ? 'Continuar rascunho' : 'Ver detalhes'}
          icon={op.status === 'draft' ? 'edit' : 'list'}
          variant="primary"
          onPress={() =>
            op.status === 'draft'
              ? navigation.replace('Operation', { opId })
              : navigation.replace('OperationDetail', { opId })
          }
          style={styles.mb}
        />
        <BigButton label="Voltar ao início" icon="arrow-left" rightIcon={null} variant="secondary" onPress={() => navigation.popToTop()} />
      </Screen>
    );
  }

  const finalized = op.status === 'finalized';
  const isManifest = op.type === 'manifest';
  const fileName = op.generatedFilePath ? op.generatedFilePath.split('/').pop() ?? 'arquivo.xlsx' : 'arquivo.xlsx';
  const fields = nameFields(op.type);
  const total = totalValue(op.items);
  const changes = op.stockEffect?.changes ?? [];
  const reverted = !!op.stockEffect?.revertedAt;

  return (
    <>
      <Screen testID="result-screen">
        <Header
          eyebrow="RESULTADO"
          title={finalized ? 'Documento pronto' : 'Enviada ou impressa'}
          subtitle={`${TYPE_LABEL[op.type]} · ${isoToBr(op.operationDate)}`}
          onBack={() => navigation.goBack()}
        />

        {finalized ? (
          <Card tone="accent" style={styles.card}>
            <View style={styles.calloutHead}>
              <Icon name="share" size={26} color={colors.accentInk} />
              <Text style={styles.calloutTitle}>Aguardando envio ou impressão</Text>
            </View>
            <Text style={styles.calloutText}>
              {isManifest
                ? 'Compartilhe, abra ou imprima o romaneio. Depois confirme que ele foi enviado ou impresso para mudar o status. O romaneio não altera o estoque.'
                : 'Compartilhe, abra ou imprima a planilha. O estoque ainda não mudou: ele só é atualizado quando você confirmar que o documento foi enviado ou impresso — e isso acontece uma única vez.'}
            </Text>
          </Card>
        ) : (
          <Card style={[styles.card, styles.successCard]}>
            <View style={styles.calloutHead}>
              <View style={styles.successIcon}>
                <Icon name="check" size={24} color={colors.white} />
              </View>
              <Text style={styles.successTitle}>Enviada/impressa</Text>
            </View>
            <Text style={styles.bodyText}>
              {isManifest
                ? 'Status confirmado. O romaneio fora de estoque não altera o estoque local.'
                : reverted
                  ? 'O estoque desta operação foi revertido ao estado anterior.'
                  : 'Status confirmado e estoque local atualizado uma única vez. Um backup foi criado antes da atualização.'}
            </Text>
          </Card>
        )}

        <SectionLabel>Arquivo gerado</SectionLabel>
        <Card style={styles.card}>
          <View style={styles.fileRow}>
            <View style={styles.fileIcon}>
              <Icon name="doc" size={28} color={colors.ink} />
            </View>
            <View style={styles.fileInfo}>
              <Text style={styles.fileName}>{fileName}</Text>
              <Text style={styles.fileMeta}>
                Gerado em {formatDateTimeBr(op.finalizedAt)}
                {op.generatedFilePath ? ` · ${op.generatedFilePath}` : ''}
              </Text>
            </View>
          </View>
          {!fileExists ? (
            <View style={styles.warnBox}>
              <Icon name="alert" size={22} color={colors.danger} />
              <Text style={styles.warnText}>
                O arquivo não foi encontrado no aparelho. Sem ele não é possível compartilhar nem imprimir.
              </Text>
            </View>
          ) : null}
        </Card>

        {!isManifest && changes.length > 0 ? (
          <>
            <SectionLabel>Alteração no estoque</SectionLabel>
            <Card style={styles.card}>
              {changes.map((c, i) => (
                <View key={`${c.code}-${c.warehouseId}-${i}`} style={styles.changeRow}>
                  <Text style={styles.changeText}>{changeText(c)}</Text>
                </View>
              ))}
              {isManifest ? null : (
                <Text style={styles.fileMeta}>
                  {reverted
                    ? `Estoque revertido em ${formatDateTimeBr(op.stockEffect?.revertedAt)}.`
                    : `Aplicada em ${formatDateTimeBr(op.stockEffect?.appliedAt)}.`}
                </Text>
              )}
            </Card>
          </>
        ) : null}

        <SectionLabel>Resumo</SectionLabel>
        <Card style={styles.card}>
          <View style={styles.badges}>
            <TypeBadge type={op.type} />
            <StatusBadge status={op.status} />
          </View>
          <Text style={styles.summaryRoute}>{describeOperation(op)}</Text>
          <Text style={styles.summaryMeta}>
            {op.items.length} item(ns)
            {isManifest ? ` · Valor total ${formatMoneyBr(total)}` : ''}
          </Text>
          {isManifest
            ? fields.map((f) => {
                const value = (op[f.nameKey] ?? '').trim();
                if (!value) return null;
                return (
                  <Text key={f.nameKey} style={styles.nameLine}>
                    <Text style={styles.nameLabel}>{f.label}: </Text>
                    {value}
                    {op.signatures[f.sigKey] ? '  ·  assinado' : ''}
                  </Text>
                );
              })
            : (
              <>
                {op.requesterMode === 'signature' || op.requesterSignature ? (
                  <Text style={styles.nameLine}>
                    <Text style={styles.nameLabel}>Solicitante: </Text>
                    {op.requesterSignature || op.signatures.requester ? 'assinatura na tela' : 'sem assinatura'}
                  </Text>
                ) : requesterDisplay(op) ? (
                  <Text style={styles.nameLine}>
                    <Text style={styles.nameLabel}>Solicitante: </Text>
                    {requesterDisplay(op)}
                  </Text>
                ) : null}
                <Text style={styles.nameLine}>
                  <Text style={styles.nameLabel}>Autorizada por: </Text>
                  {op.signatures.authorizer ? 'assinado' : 'sem assinatura'}
                </Text>
                <Text style={styles.nameLine}>
                  <Text style={styles.nameLabel}>Almoxarife: </Text>
                  {op.signatures.clerk ? 'assinado' : 'sem assinatura'}
                </Text>
              </>
            )}
        </Card>

        {finalized ? (
          <>
            <BigButton
              label="Compartilhar, abrir ou imprimir"
              sublabel="Abre o compartilhamento do aparelho: Excel, WhatsApp, Drive, impressão…"
              icon="share"
              rightIcon={null}
              variant="primary"
              size="large"
              loading={sharing}
              disabled={!fileExists}
              onPress={() => void share()}
              style={styles.bigBtn}
              testID="share-file"
            />
            <BigButton
              label="Já enviei ou imprimi"
              sublabel={isManifest ? 'Confirmar o status' : 'Confirmar e atualizar o estoque'}
              icon="check"
              rightIcon={null}
              variant="accent"
              loading={confirming}
              disabled={confirming}
              onPress={() => setAsking(true)}
              style={styles.bigBtn}
              testID="confirm-sent-manual"
            />
          </>
        ) : (
          <BigButton
            label="Compartilhar novamente"
            sublabel="O estoque não é atualizado de novo"
            icon="share"
            rightIcon={null}
            variant="secondary"
            loading={sharing}
            disabled={!fileExists}
            onPress={() => void share()}
            style={styles.bigBtn}
          />
        )}

        <BigButton
          label="Voltar ao início"
          icon="arrow-left"
          rightIcon={null}
          variant="ghost"
          onPress={() => navigation.popToTop()}
        />
      </Screen>

      <Dialog
        visible={asking}
        title="Foi enviada ou impressa?"
        message={
          isManifest
            ? 'Ao confirmar, o status vira Enviada/Impressa. O romaneio não altera o estoque.'
            : 'Ao confirmar, o status vira Enviada/Impressa e o estoque local é atualizado uma única vez. Um backup do estoque é criado antes. Se o arquivo não foi enviado nem impresso, escolha “Ainda não”.'
        }
        icon="check"
        confirmLabel="Sim, foi enviada/impressa"
        cancelLabel="Ainda não"
        onConfirm={() => void confirmSent()}
        onCancel={() => setAsking(false)}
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
  mb: { marginBottom: space.md },
  bigBtn: { marginTop: space.md },
  calloutHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs },
  calloutTitle: { flex: 1, fontSize: 22, fontWeight: '900', color: colors.accentInk },
  calloutText: { fontSize: 19, color: colors.accentInk, lineHeight: 27 },
  successCard: { borderColor: colors.success, backgroundColor: '#E8F3EC' },
  successIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successTitle: { flex: 1, fontSize: 24, fontWeight: '900', color: colors.success },
  bodyText: { fontSize: 19, color: colors.inkSoft, lineHeight: 27, marginTop: space.xs },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  fileIcon: {
    width: 52,
    height: 52,
    borderRadius: radius.sm,
    borderWidth: 2,
    borderColor: colors.ink,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileInfo: { flex: 1 },
  fileName: { fontSize: 20, fontWeight: '800', color: colors.ink, fontFamily: mono },
  fileMeta: { fontSize: 18, color: colors.muted, marginTop: 2, lineHeight: 24 },
  warnBox: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'flex-start',
    marginTop: space.md,
    padding: space.sm,
    borderWidth: 2,
    borderColor: colors.danger,
    borderRadius: radius.md,
    backgroundColor: '#FBE9E7',
  },
  warnText: { flex: 1, fontSize: 18, color: colors.danger, fontWeight: '700', lineHeight: 25 },
  changeRow: { paddingVertical: space.xs, borderBottomWidth: 1, borderBottomColor: colors.line },
  changeText: { fontSize: 19, color: colors.ink, fontFamily: mono, lineHeight: 26 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm },
  summaryRoute: { fontSize: 22, fontWeight: '800', color: colors.ink },
  summaryMeta: { fontSize: 19, color: colors.inkSoft, marginTop: 2 },
  nameLine: { fontSize: 19, color: colors.ink, marginTop: space.xs, lineHeight: 26 },
  nameLabel: { fontWeight: '800' },
});
