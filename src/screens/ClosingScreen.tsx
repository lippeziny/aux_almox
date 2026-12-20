import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  ValidationError,
  describeOperation,
  finalizeOperation,
  removeOperationSignature,
} from '../services/operations';
import { nameFields, totalValue, validateForFinalize } from '../core/validation';
import { formatMoneyBr, formatNumberBr, isoToBr, nowIso } from '../core/format';
import {
  BigButton,
  Card,
  Dialog,
  Field,
  Header,
  LoadingView,
  Screen,
  SectionLabel,
  Toast,
  TYPE_LABEL,
  TypeBadge,
  statusLabel,
} from '../ui/components';
import { Icon } from '../ui/icons';
import { colors, mono, radius, space } from '../theme';
import { useReloadOnFocus, useToast } from '../ui/hooks';
import type { Operation, SignatureKey, StockEntry, Warehouse } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Closing'>;

type NameKey = 'requesterName' | 'authorizerName' | 'clerkName';
type NamesState = Record<NameKey, string>;

const EMPTY_NAMES: NamesState = { requesterName: '', authorizerName: '', clerkName: '' };

export function ClosingScreen({ navigation, route }: Props) {
  const { opId } = route.params;
  const { repo, fs } = useRuntime();
  const { toast, notify, clear } = useToast();
  const [op, setOp] = useState<Operation | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [names, setNames] = useState<NamesState>(EMPTY_NAMES);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState(false);
  const initialized = useRef(false);
  const opRef = useRef<Operation | null>(null);
  opRef.current = op;
  const namesRef = useRef<NamesState>(names);
  namesRef.current = names;

  const load = useCallback(async () => {
    const [o, w] = await Promise.all([repo.getOperation(opId), repo.listWarehouses(false)]);
    setWarehouses(w);
    if (!o) {
      setMissing(true);
      setLoading(false);
      return;
    }
    setOp(o);
    if (!initialized.current) {
      initialized.current = true;
      setNames({
        requesterName: o.requesterName ?? '',
        authorizerName: o.authorizerName ?? '',
        clerkName: o.clerkName ?? '',
      });
    }
    setLoading(false);
  }, [repo, opId]);
  useReloadOnFocus(load);

  const persistName = async (key: NameKey) => {
    try {
      await repo.updateOperationFields(opId, { [key]: namesRef.current[key].trim(), updatedAt: nowIso() });
    } catch {
      // o nome será salvo novamente ao gerar o Excel
    }
  };

  const generate = async () => {
    const current = opRef.current;
    if (!current || generating) return;
    if (current.status !== 'draft') {
      navigation.replace('Result', { opId });
      return;
    }
    setGenerating(true);
    try {
      const trimmed: NamesState = {
        requesterName: namesRef.current.requesterName.trim(),
        authorizerName: namesRef.current.authorizerName.trim(),
        clerkName: namesRef.current.clerkName.trim(),
      };
      await repo.updateOperationFields(opId, { ...trimmed, updatedAt: nowIso() });
      const merged: Operation = { ...current, ...trimmed };
      let stock: StockEntry[] | undefined;
      if (merged.type !== 'manifest') {
        stock = await repo.getStockEntries(merged.items.map((i) => i.code));
      }
      const errs = validateForFinalize(merged, stock);
      if (errs.length > 0) {
        setErrors(errs);
        return;
      }
      await finalizeOperation(repo, fs, opId);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      navigation.reset({
        index: 1,
        routes: [{ name: 'Home' }, { name: 'Result', params: { opId } }],
      });
    } catch (err) {
      if (err instanceof ValidationError) setErrors(err.errors);
      else setErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setGenerating(false);
    }
  };

  const removeSignature = async (sigKey: SignatureKey) => {
    if (removing) return;
    setRemoving(true);
    try {
      await removeOperationSignature(repo, fs, opId, sigKey);
      await load();
      notify('Assinatura removida.', 'info');
    } catch (err) {
      setErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setRemoving(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <Header title="Fechamento" onBack={() => navigation.goBack()} />
        <LoadingView label="Carregando resumo…" />
      </Screen>
    );
  }

  if (missing || !op) {
    return (
      <Screen>
        <Header title="Fechamento" onBack={() => navigation.goBack()} />
        <Card>
          <Text style={styles.bodyText}>Operação não encontrada.</Text>
        </Card>
      </Screen>
    );
  }

  if (op.status !== 'draft') {
    return (
      <Screen>
        <Header
          eyebrow={TYPE_LABEL[op.type]}
          title="Fechamento"
          subtitle="Esta operação já saiu do rascunho."
          onBack={() => navigation.goBack()}
        />
        <Card style={styles.summaryCard}>
          <TypeBadge type={op.type} />
          <Text style={styles.bodyText}>Status atual: {statusLabel(op.status)}.</Text>
        </Card>
        {op.generatedFilePath ? (
          <BigButton
            label="Abrir resultado / reenviar"
            icon="share"
            variant="primary"
            onPress={() => navigation.replace('Result', { opId })}
            style={styles.mb}
          />
        ) : null}
        <BigButton
          label="Ver detalhes"
          icon="list"
          variant="secondary"
          onPress={() => navigation.replace('OperationDetail', { opId })}
          style={styles.mb}
        />
      </Screen>
    );
  }

  const fields = nameFields(op.type);
  const isManifest = op.type === 'manifest';
  const total = totalValue(op.items);

  return (
    <>
      <Screen
        testID="closing-screen"
        keyboard
        footer={
          <BigButton
            label="Gerar Excel"
            sublabel="Gera o arquivo e guarda uma cópia de backup. O estoque ainda não muda."
            icon="doc"
            rightIcon={null}
            variant="primary"
            size="large"
            loading={generating}
            onPress={generate}
            testID="generate-excel"
          />
        }
      >
        <Header
          eyebrow="FECHAMENTO"
          title="Revisar e gerar Excel"
          subtitle={`${TYPE_LABEL[op.type]} · ${isoToBr(op.operationDate)}`}
          onBack={() => navigation.goBack()}
        />

        <SectionLabel>Resumo</SectionLabel>
        <Card style={styles.summaryCard}>
          <View style={styles.summaryTop}>
            <TypeBadge type={op.type} />
            <Text style={styles.summaryDate}>{isoToBr(op.operationDate)}</Text>
          </View>
          <Text style={styles.summaryRoute}>{describeOperation(op)}</Text>
          <Text style={styles.summaryMeta}>
            {op.items.length} item(ns)
            {isManifest ? ` · Valor total ${formatMoneyBr(total)}` : ''}
          </Text>
          <View style={styles.summaryItems}>
            {op.items.map((it, idx) => (
              <View key={`${it.code}-${idx}`} style={styles.summaryItem}>
                <Text style={styles.summaryItemMain} numberOfLines={2}>
                  <Text style={styles.mono}>{formatNumberBr(it.quantity, 3)} {it.unit}</Text> · {it.description}
                </Text>
                <Text style={styles.summaryItemSub} numberOfLines={1}>
                  {it.code ? <Text style={styles.mono}>{it.code}</Text> : null}
                  {it.code && (it.costCenter || it.application) ? ' · ' : ''}
                  {it.costCenter ? `CC: ${it.costCenter}` : ''}
                  {it.costCenter && it.application ? ' · ' : ''}
                  {it.application ? it.application : ''}
                  {isManifest && it.unitPrice !== null
                    ? `${it.code || it.costCenter || it.application ? ' · ' : ''}${formatMoneyBr(it.quantity * it.unitPrice)}`
                    : ''}
                </Text>
              </View>
            ))}
          </View>
        </Card>

        <SectionLabel>Nomes no documento</SectionLabel>
        <Card style={styles.formCard}>
          {fields.map((f) => (
            <Field
              key={f.nameKey}
              label={f.label}
              required
              value={names[f.nameKey]}
              onChangeText={(t) => setNames((prev) => ({ ...prev, [f.nameKey]: t }))}
              onBlur={() => void persistName(f.nameKey)}
              placeholder="Nome legível"
              hint={f.hint}
              autoCapitalize="words"
              returnKeyType="done"
            />
          ))}
          <Text style={styles.formHint}>
            Esses nomes são impressos no formulário. A assinatura é opcional e pode ser feita abaixo.
          </Text>
        </Card>

        <SectionLabel>Assinaturas (opcional)</SectionLabel>
        {fields.map((f) => {
          const signed = !!op.signatures[f.sigKey];
          return (
            <Card key={f.sigKey} style={styles.signCard}>
              <View style={styles.signHead}>
                <Text style={styles.signTitle}>{f.label}</Text>
                <View style={[styles.signBadge, signed ? styles.signBadgeOk : styles.signBadgeOff]}>
                  <Icon name={signed ? 'check' : 'signature'} size={18} color={signed ? colors.white : colors.ink} />
                  <Text style={[styles.signBadgeText, !signed && { color: colors.ink }]}>
                    {signed ? 'Assinada' : 'Sem assinatura'}
                  </Text>
                </View>
              </View>
              <Text style={styles.signHint}>
                {names[f.nameKey]?.trim()
                  ? `Assinatura de ${names[f.nameKey].trim()}`
                  : `Dica: preencha o nome em “${f.label}” antes de assinar.`}
              </Text>
              <BigButton
                label={signed ? 'Refazer assinatura' : 'Assinar na tela'}
                icon="signature"
                rightIcon={null}
                variant={signed ? 'secondary' : 'primary'}
                onPress={() =>
                  navigation.navigate('Signature', {
                    opId,
                    sigKey: f.sigKey,
                    title: f.label,
                    subtitle: names[f.nameKey]?.trim() || f.hint,
                  })
                }
                style={styles.signBtn}
              />
              {signed ? (
                <BigButton
                  label="Remover assinatura"
                  icon="trash"
                  rightIcon={null}
                  variant="ghost"
                  disabled={removing}
                  onPress={() => void removeSignature(f.sigKey)}
                />
              ) : null}
            </Card>
          );
        })}
        {warehouses.length === 0 && !isManifest ? (
          <Text style={styles.formHint}>
            Nenhum depósito cadastrado ainda. Importe o estoque em Configurações antes de finalizar baixas ou transferências.
          </Text>
        ) : null}
      </Screen>

      <Dialog
        visible={!!errors}
        title="Não foi possível finalizar"
        message={(errors ?? []).join('\n')}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setErrors(null)}
      />
      <Toast toast={toast} onHide={clear} />
    </>
  );
}

const styles = StyleSheet.create({
  summaryCard: { marginBottom: space.sm },
  summaryTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  summaryDate: { fontSize: 20, fontWeight: '800', color: colors.ink, fontFamily: mono },
  summaryRoute: { fontSize: 22, fontWeight: '800', color: colors.ink, marginTop: space.sm },
  summaryMeta: { fontSize: 19, color: colors.inkSoft, marginTop: 2 },
  summaryItems: { marginTop: space.md, borderTopWidth: 2, borderTopColor: colors.line },
  summaryItem: { paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: colors.line },
  summaryItemMain: { fontSize: 19, color: colors.ink, lineHeight: 26 },
  summaryItemSub: { fontSize: 18, color: colors.muted, marginTop: 2, lineHeight: 24 },
  mono: { fontFamily: mono, fontWeight: '800' },
  formCard: { marginBottom: space.sm },
  formHint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: space.xs },
  signCard: { marginBottom: space.md },
  signHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  signTitle: { flex: 1, fontSize: 22, fontWeight: '800', color: colors.ink },
  signBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: colors.ink,
    paddingHorizontal: space.md,
    paddingVertical: 4,
  },
  signBadgeOk: { backgroundColor: colors.success },
  signBadgeOff: { backgroundColor: colors.surfaceAlt },
  signBadgeText: { fontSize: 17, fontWeight: '800', color: colors.white },
  signHint: { fontSize: 18, color: colors.muted, marginTop: space.xs, lineHeight: 25 },
  signBtn: { marginTop: space.md },
  bodyText: { fontSize: 20, color: colors.inkSoft, lineHeight: 28 },
  mb: { marginBottom: space.md },
});
