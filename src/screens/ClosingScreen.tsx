import React, { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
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
import { operationWarnings, totalValue, validateForFinalize } from '../core/validation';
import { formatMoneyBr, formatNumberBr, isoToBr, nowIso } from '../core/format';
import {
  BigButton,
  Card,
  Chip,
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
import type { Operation, RequesterMode, SignatureKey, Site, StockEntry, Warehouse } from '../core/types';
import { normalizeText } from '../core/text';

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
  const [sites, setSites] = useState<Site[]>([]);
  const [names, setNames] = useState<NamesState>(EMPTY_NAMES);
  const [requesterMode, setRequesterMode] = useState<RequesterMode>('text');
  const [requesterText, setRequesterText] = useState('');
  const [newSite, setNewSite] = useState('');
  const [siteError, setSiteError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [pendingFinalize, setPendingFinalize] = useState<{ merged: Operation; warnings: string[] } | null>(null);
  const [removing, setRemoving] = useState(false);
  const initialized = useRef(false);
  const opRef = useRef<Operation | null>(null);
  opRef.current = op;
  const namesRef = useRef<NamesState>(names);
  namesRef.current = names;
  const requesterRef = useRef('');
  requesterRef.current = requesterText;

  const load = useCallback(async () => {
    const [o, w, siteList] = await Promise.all([
      repo.getOperation(opId),
      repo.listWarehouses(false, true),
      repo.listSites(),
    ]);
    setWarehouses(w);
    setSites(siteList);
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
      const rawMode: RequesterMode =
        o.requesterMode || (o.requesterSignature || o.signatures?.requester ? 'signature' : 'text');
      const mode: RequesterMode = rawMode === 'cost_center' ? 'site' : rawMode;
      setRequesterMode(mode);
      setRequesterText(mode === 'site' || mode === 'text' ? o.requesterText || o.requesterName || '' : '');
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

  const saveRequester = async (mode: RequesterMode, text: string) => {
    const current = opRef.current;
    if (!current) return;
    const clean = text.trim();
    const signatures = { ...(current.signatures ?? {}) };
    if (mode !== 'signature') delete signatures.requester;
    const patch: Parameters<typeof repo.updateOperationFields>[1] = {
      requesterMode: mode,
      requesterText: mode === 'signature' ? '' : clean,
      requesterName: mode === 'signature' ? '' : clean,
      signatures,
      requesterSignature: mode === 'signature' ? current.requesterSignature ?? null : null,
      updatedAt: nowIso(),
    };
    setRequesterMode(mode);
    setRequesterText(mode === 'signature' ? '' : clean);
    setOp((prev) => (prev ? { ...prev, ...patch } as Operation : prev));
    await repo.updateOperationFields(opId, patch);
  };

  const addAndChooseSite = async () => {
    const value = newSite.trim();
    if (!value) {
      setSiteError('Informe o nome da obra.');
      return;
    }
    try {
      const created = await repo.addSite(value);
      const list = await repo.listSites();
      setSites(list);
      setNewSite('');
      setSiteError(null);
      await saveRequester('site', created.name);
    } catch (err) {
      setSiteError(err instanceof Error ? err.message : String(err));
    }
  };

  const runFinalize = async (merged: Operation) => {
    if (generating) return;
    setGenerating(true);
    try {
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

  const generate = async () => {
    const current = opRef.current;
    if (!current || generating) return;
    if (current.status !== 'draft') {
      navigation.replace('Result', { opId });
      return;
    }
    try {
      const isManifest = current.type === 'manifest';
      let patch: Parameters<typeof repo.updateOperationFields>[1];
      let merged: Operation;
      if (isManifest) {
        const trimmed: NamesState = {
          requesterName: namesRef.current.requesterName.trim(),
          authorizerName: namesRef.current.authorizerName.trim(),
          clerkName: namesRef.current.clerkName.trim(),
        };
        patch = { ...trimmed, updatedAt: nowIso() };
        merged = { ...current, ...trimmed };
      } else {
        const text = requesterRef.current.trim();
        const signatures = { ...(current.signatures ?? {}) };
        if (requesterMode !== 'signature') delete signatures.requester;
        patch = {
          requesterMode,
          requesterText: requesterMode === 'signature' ? '' : text,
          requesterName: requesterMode === 'signature' ? '' : text,
          requesterSignature: requesterMode === 'signature' ? current.requesterSignature ?? null : null,
          signatures,
          updatedAt: nowIso(),
        };
        merged = { ...current, ...patch } as Operation;
      }
      await repo.updateOperationFields(opId, patch);
      setOp(merged);
      let stock: StockEntry[] | undefined;
      if (merged.type !== 'manifest') {
        stock = await repo.getStockEntries(merged.items.map((i) => i.code));
      }
      const errs = validateForFinalize(merged, stock);
      if (errs.length > 0) {
        setErrors(errs);
        return;
      }
      const warns = operationWarnings(merged);
      if (warns.length > 0) {
        setPendingFinalize({ merged, warnings: warns });
        return;
      }
      await runFinalize(merged);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : String(err)]);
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
        <LoadingView label="Carregando operação…" />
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

  const isManifest = op.type === 'manifest';
  const total = totalValue(op.items);
  const requesterSigned = !!(op.requesterSignature || op.signatures?.requester);

  const sigCard = (sigKey: SignatureKey, label: string, signed: boolean, hint: string) => (
    <Card key={sigKey} style={styles.signCard}>
      <View style={styles.signHead}>
        <Text style={styles.signTitle}>{label}</Text>
        <View style={[styles.signBadge, signed ? styles.signBadgeOk : styles.signBadgeOff]}>
          <Icon name={signed ? 'check' : 'signature'} size={18} color={signed ? colors.white : colors.ink} />
          <Text style={[styles.signBadgeText, !signed && { color: colors.ink }]}>
            {signed ? 'Assinada' : 'Sem assinatura'}
          </Text>
        </View>
      </View>
      <Text style={styles.signHint}>{hint}</Text>
      <BigButton
        label={signed ? 'Refazer assinatura' : 'Assinar na tela'}
        icon="signature"
        rightIcon={null}
        variant={signed ? 'secondary' : 'primary'}
        onPress={() =>
          navigation.navigate('Signature', {
            opId,
            sigKey,
            title: label,
            subtitle: sigKey === 'requester' ? 'Assine para registrar o solicitante' : 'Assine na tela com o dedo',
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
          onPress={() => void removeSignature(sigKey)}
        />
      ) : null}
    </Card>
  );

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
            onPress={() => void generate()}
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
            {op.items.map((it, idx) => {
              const whName = !isManifest ? warehouses.find((w) => w.id === it.warehouseId)?.name ?? '' : '';
              const parts = [
                it.code ? `Cód. ${it.code}` : '',
                whName ? `Depósito: ${whName}` : '',
                it.costCenter ? `CC: ${it.costCenter}` : '',
                it.application || '',
                isManifest && it.unitPrice !== null ? formatMoneyBr(it.quantity * it.unitPrice) : '',
              ].filter(Boolean);
              return (
                <View key={`${it.code}-${idx}`} style={styles.summaryItem}>
                  <Text style={styles.summaryItemMain} numberOfLines={2}>
                    <Text style={styles.mono}>{formatNumberBr(it.quantity, 3)} {it.unit}</Text> · {it.description}
                  </Text>
                  {parts.length > 0 ? (
                    <Text style={styles.summaryItemSub} numberOfLines={2}>
                      {parts.join(' · ')}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        </Card>

        {isManifest ? (
          <>
            <SectionLabel>Nomes no documento</SectionLabel>
            <Card style={styles.formCard}>
              <Field
                label="Entregue por"
                required
                value={names.clerkName}
                onChangeText={(t) => setNames((prev) => ({ ...prev, clerkName: t }))}
                onBlur={() => void persistName('clerkName')}
                placeholder="Nome legível"
                hint="Quem entrega o material"
                autoCapitalize="words"
                returnKeyType="done"
              />
              <Field
                label="Recebido por"
                required
                value={names.requesterName}
                onChangeText={(t) => setNames((prev) => ({ ...prev, requesterName: t }))}
                onBlur={() => void persistName('requesterName')}
                placeholder="Nome legível"
                hint="Quem retira o material"
                autoCapitalize="words"
                returnKeyType="done"
              />
            </Card>
            <SectionLabel>Assinaturas (opcional)</SectionLabel>
            {sigCard('clerk', 'Entregue por', !!op.signatures.clerk, names.clerkName.trim() ? `Assinatura de ${names.clerkName.trim()}` : 'Assinatura opcional.')}
            {sigCard('requester', 'Recebido por', !!op.signatures.requester, names.requesterName.trim() ? `Assinatura de ${names.requesterName.trim()}` : 'Assinatura opcional.')}
          </>
        ) : (
          <>
            <SectionLabel>Solicitante</SectionLabel>
            <Card style={styles.formCard}>
              <Text style={styles.formHint}>Escolha como o solicitante aparece no documento.</Text>
              <View style={styles.modeRow}>
                <Chip
                  label="Assinar na tela"
                  icon="signature"
                  selected={requesterMode === 'signature'}
                  onPress={() => void saveRequester('signature', '')}
                  accessibilityLabel="Solicitante por assinatura na tela"
                />
                <Chip
                  label="Escolher obra"
                  icon="list"
                  selected={requesterMode === 'site'}
                  onPress={() => void saveRequester('site', requesterRef.current)}
                  accessibilityLabel="Solicitante por obra"
                />
                <Chip
                  label="Digitar nome"
                  icon="edit"
                  selected={requesterMode === 'text'}
                  onPress={() => void saveRequester('text', requesterRef.current)}
                  accessibilityLabel="Solicitante por nome digitado"
                />
              </View>

              {requesterMode === 'signature' ? (
                <>
                  <Text style={styles.formHint}>
                    Toque em “Assinar na tela”. A assinatura entra no espaço do solicitante no Excel.
                  </Text>
                  <BigButton
                    label={requesterSigned ? 'Refazer assinatura do solicitante' : 'Assinar solicitante'}
                    icon="signature"
                    rightIcon={null}
                    variant={requesterSigned ? 'secondary' : 'primary'}
                    onPress={() =>
                      navigation.navigate('Signature', {
                        opId,
                        sigKey: 'requester',
                        title: 'Solicitante',
                        subtitle: 'Assine para registrar o solicitante',
                      })
                    }
                    style={styles.signBtn}
                  />
                  {requesterSigned ? (
                    <BigButton
                      label="Remover assinatura do solicitante"
                      icon="trash"
                      rightIcon={null}
                      variant="ghost"
                      disabled={removing}
                      onPress={() => void removeSignature('requester')}
                    />
                  ) : null}
                </>
              ) : requesterMode === 'site' || requesterMode === 'cost_center' ? (
                <>
                  <Field
                    label="Obra do solicitante"
                    value={requesterText}
                    onChangeText={setRequesterText}
                    onBlur={() => void saveRequester('site', requesterRef.current)}
                    placeholder="Escolha abaixo ou digite"
                    hint="O nome da obra aparece centralizado acima da linha do solicitante."
                    autoCapitalize="characters"
                  />
                  {sites.length > 0 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRow}>
                      {sites.map((site) => (
                        <Chip
                          key={site.id}
                          label={site.name}
                          selected={normalizeText(requesterText) === normalizeText(site.name)}
                          onPress={() => void saveRequester('site', site.name)}
                        />
                      ))}
                    </ScrollView>
                  ) : (
                    <Text style={styles.formHint}>Nenhuma obra cadastrada ainda. Cadastre abaixo.</Text>
                  )}
                  <Field
                    label="Nova obra"
                    value={newSite}
                    onChangeText={(t) => {
                      setNewSite(t);
                      setSiteError(null);
                    }}
                    placeholder="Ex.: Obra Norte"
                    error={siteError ?? undefined}
                    autoCapitalize="characters"
                  />
                  <BigButton
                    label="Cadastrar e usar"
                    icon="plus"
                    rightIcon={null}
                    variant="secondary"
                    onPress={() => void addAndChooseSite()}
                  />
                </>
              ) : (
                <Field
                  label="Nome do solicitante"
                  value={requesterText}
                  onChangeText={setRequesterText}
                  onBlur={() => void saveRequester('text', requesterRef.current)}
                  placeholder="Digite o nome"
                  hint="O nome aparece centralizado acima da linha do solicitante."
                  autoCapitalize="words"
                  returnKeyType="done"
                />
              )}
            </Card>

            <SectionLabel>Assinaturas</SectionLabel>
            <Text style={styles.formHint}>
              Autorizada por e Almoxarife são registrados somente pela assinatura na tela.
            </Text>
            {sigCard('authorizer', 'Autorizada por', !!op.signatures.authorizer, 'Somente assinatura na tela, sem nome digitado.')}
            {sigCard('clerk', 'Almoxarife', !!op.signatures.clerk, 'Somente assinatura na tela, sem nome digitado.')}
            {warehouses.length === 0 ? (
              <Text style={styles.formHint}>
                Nenhum depósito sob sua responsabilidade. Marque os depósitos em Configurações antes de finalizar baixas ou transferências.
              </Text>
            ) : null}
          </>
        )}
      </Screen>

      <Dialog
        visible={!!errors}
        title="Não foi possível gerar o Excel"
        message={(errors ?? []).join('\n')}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setErrors(null)}
      />
      <Dialog
        visible={!!pendingFinalize}
        title="Campos opcionais vazios"
        message="Você pode continuar e gerar o Excel assim mesmo. Deseja continuar?"
        icon="alert"
        confirmLabel={generating ? 'Gerando…' : 'Continuar e gerar'}
        cancelLabel="Revisar"
        onConfirm={() => {
          const p = pendingFinalize;
          setPendingFinalize(null);
          if (p) void runFinalize(p.merged);
        }}
        onCancel={() => {
          if (!generating) setPendingFinalize(null);
        }}
      >
        {(pendingFinalize?.warnings ?? []).map((w) => (
          <Text key={w} style={styles.warnItem}>
            • {w}
          </Text>
        ))}
      </Dialog>
      <Toast toast={toast} onHide={clear} />
    </>
  );
}

const styles = StyleSheet.create({
  summaryCard: { marginBottom: space.md },
  summaryTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.sm },
  summaryDate: { fontSize: 20, fontWeight: '700', color: colors.inkSoft, fontFamily: mono },
  summaryRoute: { fontSize: 24, fontWeight: '800', color: colors.ink },
  summaryMeta: { fontSize: 19, color: colors.inkSoft, marginTop: 2 },
  summaryItems: { marginTop: space.md, borderTopWidth: 2, borderTopColor: colors.line },
  summaryItem: { paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: colors.line },
  summaryItemMain: { fontSize: 19, color: colors.ink, lineHeight: 26 },
  summaryItemSub: { fontSize: 18, color: colors.muted, marginTop: 2 },
  mono: { fontFamily: mono, fontWeight: '700' },
  formCard: { marginBottom: space.md },
  formHint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginBottom: space.sm },
  modeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  quickRow: { gap: space.sm, paddingVertical: space.xs, paddingRight: space.sm, marginBottom: space.sm },
  signCard: { marginBottom: space.md },
  signHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  signTitle: { flex: 1, fontSize: 22, fontWeight: '800', color: colors.ink },
  signBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.pill,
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
  warnItem: { fontSize: 19, color: colors.ink, lineHeight: 27, marginBottom: space.xs },
});
