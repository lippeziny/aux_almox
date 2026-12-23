import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  BigButton,
  Card,
  Chip,
  DateField,
  Dialog,
  EmptyState,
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
import {
  formatMoneyBr,
  formatNumberBr,
  parseMoney,
  parseQuantity,
} from '../core/format';
import { isDuplicateItem, totalValue } from '../core/validation';
import { normalizeText } from '../core/text';
import type {
  CostCenter,
  Operation,
  OperationItem,
  OperationType,
  SearchResult,
  Site,
  Warehouse,
} from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Operation'>;

const SUBTITLE: Record<OperationType, string> = {
  withdrawal: 'Escolha o depósito, busque os itens e informe a quantidade de cada um.',
  transfer: 'O item é transferido pelo saldo inteiro do depósito de origem.',
  manifest: 'Busque no estoque, na Base SAP ou digite o item à mão.',
};

interface EditorState {
  index: number | null;
  draft: OperationItem;
  balance: number | null;
  sapHint: boolean;
}

interface CostCenterSuggestion {
  value: string;
  label: string;
  siteId: number | null;
  siteName: string;
}

interface OriginChoice {
  scope: string;
  name: string;
}

function sourceLabel(it: OperationItem, type: OperationType, whName: string): string {
  if (type === 'manifest') {
    if (it.source === 'sap') return 'Base SAP';
    if (it.source === 'manual') return 'Digitado à mão';
    return whName ? `Estoque · ${whName}` : 'Estoque local';
  }
  return whName || 'Depósito';
}

export function OperationEditorScreen({ navigation, route }: Props) {
  const { opId } = route.params;
  const { repo } = useRuntime();
  const { toast, notify, clear } = useToast();

  const [op, setOp] = useState<Operation | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [historyCenters, setHistoryCenters] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<'stock' | 'sap'>('stock');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null);
  const [pendingOrigin, setPendingOrigin] = useState<OriginChoice | null>(null);
  const [finishing, setFinishing] = useState(false);
  const opRef = useRef<Operation | null>(null);
  opRef.current = op;
  const searchSeq = useRef(0);

  const activeWarehouses = useMemo(() => warehouses.filter((w) => w.active && w.managed), [warehouses]);

  const load = useCallback(async () => {
    const [o, w, siteList, ccList, ccUsed] = await Promise.all([
      repo.getOperation(opId),
      repo.listWarehouses(false, false),
      repo.listSites(),
      repo.listCostCenters(),
      repo.distinctCostCenters(8),
    ]);
    setWarehouses(w);
    setSites(siteList);
    setCostCenters(ccList);
    setHistoryCenters(ccUsed);
    if (!o) {
      setMissing(true);
      setLoading(false);
      return;
    }
    setOp(o);
    setLoading(false);
  }, [repo, opId]);
  useReloadOnFocus(load);

  const saveOp = useCallback(
    async (next: Operation) => {
      const items = next.items.map((it, i) => ({ ...it, position: i + 1 }));
      await repo.saveDraft({ ...next, items });
      const fresh = await repo.getOperation(next.id);
      if (fresh) setOp(fresh);
    },
    [repo],
  );

  const patchLocal = useCallback((patch: Partial<Operation>) => {
    setOp((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const persistCurrent = useCallback(() => {
    const current = opRef.current;
    if (current && current.status === 'draft') void saveOp(current);
  }, [saveOp]);

  const originWarehouse = useMemo(() => {
    if (!op) return null;
    const scope = op.originScope ?? 'all';
    if (scope !== 'all') {
      const byId = activeWarehouses.find((w) => String(w.id) === String(scope));
      if (byId) return byId;
    }
    return activeWarehouses.find((w) => normalizeText(w.name) === normalizeText(op.originWarehouse)) ?? null;
  }, [op, activeWarehouses]);
  const originAll = (op?.originScope ?? 'all') === 'all';

  // Busca ao vivo (RN-05, RN-06, RN-07)
  const searchWarehouseFilter = op?.type === 'manifest' ? null : originAll ? null : originWarehouse?.id ?? null;
  const effectiveSource: 'stock' | 'sap' = op?.type === 'manifest' ? source : 'stock';

  React.useEffect(() => {
    const q = query.trim();
    const seq = ++searchSeq.current;
    if (!op || op.status !== 'draft' || !q) {
      setResults([]);
      setSearchBusy(false);
      return;
    }
    setSearchBusy(true);
    const timer = setTimeout(async () => {
      try {
        let res: SearchResult[];
        if (effectiveSource === 'sap') {
          res = await repo.searchSap(q, 30);
        } else {
          res = await repo.searchStock(q, { warehouseId: searchWarehouseFilter, limit: 30 });
          if (op.type !== 'manifest') res = res.filter((r) => (r.quantity ?? 0) > 0);
        }
        if (seq === searchSeq.current) setResults(res);
      } catch {
        if (seq === searchSeq.current) setResults([]);
      } finally {
        if (seq === searchSeq.current) setSearchBusy(false);
      }
    }, 110);
    return () => clearTimeout(timer);
  }, [query, effectiveSource, searchWarehouseFilter, op?.id, op?.status, op?.type, repo]);

  const openEditor = useCallback((state: EditorState) => {
    setEditor(state);
    setEditorKey((k) => k + 1);
  }, []);

  const applyOriginChoice = (choice: OriginChoice) => {
    const current = opRef.current;
    if (!current) return;
    const next: Operation = {
      ...current,
      originScope: choice.scope,
      originWarehouse: choice.name,
    };
    setOp(next);
    void saveOp(next);
  };

  const chooseOrigin = (choice: OriginChoice) => {
    const current = opRef.current;
    if (!current) return;
    const currentScope = current.originScope ?? 'all';
    const currentNorm = normalizeText(current.originWarehouse || '');
    if (currentScope === choice.scope && currentNorm === normalizeText(choice.name || '')) return;
    if (current.items.length > 0) {
      setPendingOrigin(choice);
      return;
    }
    applyOriginChoice(choice);
  };

  const confirmOriginChange = () => {
    const choice = pendingOrigin;
    const current = opRef.current;
    setPendingOrigin(null);
    if (!choice || !current) return;
    const next: Operation = {
      ...current,
      originScope: choice.scope,
      originWarehouse: choice.name,
      items: [],
    };
    setOp(next);
    void saveOp(next);
    notify('Depósito de origem alterado; itens removidos.', 'info');
  };

  const chooseDestinationChip = (w: Warehouse) => {
    const current = opRef.current;
    if (!current) return;
    const same = normalizeText(current.destinationWarehouse) === normalizeText(w.name);
    const next: Operation = { ...current, destinationWarehouse: same ? '' : w.name };
    setOp(next);
    void saveOp(next);
  };

  const lastItem = op && op.items.length > 0 ? op.items[op.items.length - 1] : null;

  const requesterNameText = (op?.requesterText || op?.requesterName || '').trim();
  const requesterSiteId = useMemo(() => {
    if (!requesterNameText) return null;
    return sites.find((s) => normalizeText(s.name) === normalizeText(requesterNameText))?.id ?? null;
  }, [sites, requesterNameText]);

  const itemCostCenterSiteId = useMemo(() => {
    if (!op) return null;
    for (const it of op.items) {
      const code = (it.costCenter || '').trim();
      if (!code) continue;
      const hit = costCenters.find((c) => normalizeText(c.code) === normalizeText(code));
      if (hit?.siteId) return hit.siteId;
    }
    return null;
  }, [op, costCenters]);
  const preferredSiteId = requesterSiteId ?? itemCostCenterSiteId;

  const costCenterSuggestions = useMemo<CostCenterSuggestion[]>(() => {
    const out: CostCenterSuggestion[] = [];
    const seen = new Set<string>();
    for (const c of costCenters) {
      const value = c.code.trim();
      if (!value) continue;
      const key = normalizeText(value);
      if (seen.has(key)) continue;
      seen.add(key);
      const label = c.siteName ? `${value} - ${c.siteName}` : c.description ? `${value} - ${c.description}` : value;
      out.push({ value, label, siteId: c.siteId, siteName: c.siteName || '' });
    }
    for (const name of historyCenters) {
      const value = name.trim();
      if (!value) continue;
      const key = normalizeText(value);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ value, label: value, siteId: null, siteName: '' });
    }
    out.sort((a, b) => {
      const ap = preferredSiteId !== null && a.siteId === preferredSiteId ? 0 : 1;
      const bp = preferredSiteId !== null && b.siteId === preferredSiteId ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return a.label.localeCompare(b.label, 'pt-BR', { sensitivity: 'base' });
    });
    return out;
  }, [costCenters, historyCenters, preferredSiteId]);

  const destinationWarehouses = useMemo(() => {
    return [...warehouses].sort((a, b) => {
      const ap = preferredSiteId !== null && a.siteId === preferredSiteId ? 0 : 1;
      const bp = preferredSiteId !== null && b.siteId === preferredSiteId ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
    });
  }, [warehouses, preferredSiteId]);

  const setRequesterSite = useCallback((siteName: string) => {
    const current = opRef.current;
    if (!current) return;
    const next: Operation = {
      ...current,
      requesterMode: 'site',
      requesterText: siteName,
      requesterName: siteName,
      requesterSignature: null,
      signatures: (() => {
        const sigs = { ...(current.signatures ?? {}) };
        delete sigs.requester;
        return sigs;
      })(),
    };
    setOp(next);
    void saveOp(next);
    notify(`Solicitante definido como ${siteName}.`, 'info');
  }, [saveOp, notify]);

  const selectResult = async (r: SearchResult) => {
    const current = opRef.current;
    if (!current) return;
    if (current.type === 'manifest') {
      let unitPrice: number | null = null;
      let sapHint = false;
      if (r.source === 'sap') {
        unitPrice = r.unitPrice;
        sapHint = r.unitPrice !== null;
      } else {
        try {
          const sap = await repo.getSapItem(r.code);
          unitPrice = sap?.unitPrice ?? null;
          sapHint = !!(sap && sap.unitPrice !== null);
        } catch {
          unitPrice = null;
        }
      }
      openEditor({
        index: null,
        balance: null,
        sapHint,
        draft: {
          position: 0,
          code: r.code,
          description: r.description,
          quantity: 1,
          unit: r.unit || 'UN',
          costCenter: lastItem?.costCenter ?? '',
          application: '',
          unitPrice,
          source: r.source === 'sap' ? 'sap' : 'stock',
          warehouseId: r.warehouseId,
        },
      });
      return;
    }
    if (r.source !== 'stock' || r.warehouseId === null) return;
    if (!originAll) {
      const originId = originWarehouse?.id ?? null;
      if (originId === null) {
        notify('Escolha o depósito de origem primeiro.', 'warn');
        return;
      }
      if (r.warehouseId !== originId) {
        notify('Este item não está no depósito de origem.', 'warn');
        return;
      }
    }
    const balance = r.quantity ?? 0;
    openEditor({
      index: null,
      balance,
      sapHint: false,
      draft: {
        position: 0,
        code: r.code,
        description: r.description,
        quantity: 1,
        unit: r.unit || 'UN',
        costCenter: lastItem?.costCenter ?? '',
        application: '',
        unitPrice: null,
        source: 'stock',
        warehouseId: r.warehouseId,
      },
    });
  };

  const openManual = () => {
    openEditor({
      index: null,
      balance: null,
      sapHint: false,
      draft: {
        position: 0,
        code: '',
        description: '',
        quantity: 1,
        unit: 'UN',
        costCenter: lastItem?.costCenter ?? '',
        application: '',
        unitPrice: null,
        source: 'manual',
        warehouseId: null,
      },
    });
  };

  const openEditItem = async (index: number) => {
    const current = opRef.current;
    if (!current) return;
    const it = current.items[index];
    if (!it) return;
    let balance: number | null = null;
    if ((current.type === 'withdrawal' || current.type === 'transfer') && it.warehouseId !== null) {
      try {
        const entries = await repo.getStockEntries([it.code]);
        balance = entries.find((e) => e.warehouseId === it.warehouseId)?.quantity ?? null;
      } catch {
        balance = null;
      }
    }
    openEditor({ index, draft: { ...it }, balance, sapHint: it.source === 'sap' && it.unitPrice !== null });
  };

  const submitEditor = (item: OperationItem) => {
    const current = opRef.current;
    if (!current || !editor) return;
    const editingIndex = editor.index;
    setEditor(null);
    if (editingIndex === null && isDuplicateItem(current.items, item, current.type)) {
      notify('Item já está na tabela', 'warn');
      return;
    }
    const items =
      editingIndex === null
        ? [...current.items, item]
        : current.items.map((it, i) => (i === editingIndex ? item : it));
    const next: Operation = { ...current, items };
    setOp(next);
    void saveOp(next);
  };

  const applyCenterToAll = (center: string) => {
    const current = opRef.current;
    if (!current) return;
    const items = current.items.map((it) => ({ ...it, costCenter: center }));
    const next: Operation = { ...current, items };
    setOp(next);
    setEditor(null);
    void saveOp(next);
    notify('Centro de custo / obra aplicado a todas as linhas.', 'info');
  };

  const confirmDelete = () => {
    const current = opRef.current;
    const idx = deleteIndex;
    setDeleteIndex(null);
    if (!current || idx === null) return;
    const items = current.items.filter((_, i) => i !== idx);
    const next: Operation = { ...current, items };
    setOp(next);
    void saveOp(next);
    notify('Item excluído.', 'info');
  };

  const goClosing = async () => {
    const current = opRef.current;
    if (!current || finishing) return;
    if (
      current.type === 'transfer' &&
      current.items.length > 0 &&
      !current.destinationWarehouse.trim() &&
      !current.items.some((it) => it.costCenter.trim())
    ) {
      notify('Informe o centro de custo/obra ou o depósito destino.', 'warn');
      return;
    }
    setFinishing(true);
    try {
      await saveOp(current);
      navigation.navigate('Closing', { opId: current.id });
    } finally {
      setFinishing(false);
    }
  };

  // ----- render -----
  if (loading) {
    return (
      <Screen>
        <Header title="Operação" onBack={() => navigation.goBack()} />
        <LoadingView label="Abrindo operação…" />
      </Screen>
    );
  }

  if (missing) {
    return (
      <Screen>
        <Header title="Operação" onBack={() => navigation.goBack()} />
        <EmptyState icon="alert" title="Operação não encontrada" message="Ela pode ter sido removida do banco local." />
        <BigButton label="Voltar ao início" variant="secondary" icon="arrow-left" rightIcon={null} onPress={() => navigation.popToTop()} />
      </Screen>
    );
  }

  if (!op) return null;

  if (op.status !== 'draft') {
    return (
      <Screen>
        <Header
          eyebrow={TYPE_LABEL[op.type]}
          title={`Operação ${statusLabel(op.status).toLowerCase()}`}
          subtitle="Esta operação não está mais em rascunho, por isso não pode ser editada."
          onBack={() => navigation.goBack()}
        />
        <Card style={styles.readonlyCard}>
          <TypeBadge type={op.type} />
          <Text style={styles.readonlyText}>
            Status atual: {statusLabel(op.status)}. Para mudar o status ou cancelar, abra o histórico ou o resultado.
          </Text>
        </Card>
        {op.generatedFilePath ? (
          <BigButton
            label="Ver resultado / reenviar"
            icon="share"
            variant="primary"
            onPress={() => navigation.replace('Result', { opId: op.id })}
            style={styles.mb}
          />
        ) : null}
        <BigButton
          label="Ver detalhes no histórico"
          icon="list"
          variant="secondary"
          onPress={() => navigation.replace('OperationDetail', { opId: op.id })}
          style={styles.mb}
        />
        <BigButton
          label="Voltar ao início"
          icon="arrow-left"
          rightIcon={null}
          variant="ghost"
          onPress={() => navigation.popToTop()}
        />
      </Screen>
    );
  }

  const type = op.type;
  const isManifest = type === 'manifest';
  const isTransfer = type === 'transfer';
  const isWithdrawal = type === 'withdrawal';
  const total = totalValue(op.items);
  const searchOriginName = originWarehouse?.name || op.originWarehouse || '';
  const typedQuery = query.trim();
  const requesterEmpty = !requesterNameText;

  return (
    <>
      <Screen
        testID="operation-editor"
        keyboard
        footer={
          <>
            {isManifest && op.items.length > 0 ? (
              <View style={styles.footerTotal}>
                <Text style={styles.footerTotalLabel}>{op.items.length} item(ns)</Text>
                <Text style={styles.footerTotalValue}>{formatMoneyBr(total)}</Text>
              </View>
            ) : null}
            <BigButton
              label="Finalizar"
              sublabel={op.items.length === 0 ? 'Adicione ao menos um item' : 'Revisar nomes, assinaturas e gerar o Excel'}
              icon="check"
              rightIcon="arrow-right"
              variant="primary"
              size="large"
              loading={finishing}
              onPress={goClosing}
              testID="go-closing"
            />
          </>
        }
      >
        <Header
          eyebrow="RASCUNHO SALVO AUTOMATICAMENTE"
          title={TYPE_LABEL[type]}
          subtitle={SUBTITLE[type]}
          onBack={() => navigation.goBack()}
        />

        <Card style={styles.sectionCard}>
          <DateField
            label="Data da operação"
            value={op.operationDate}
            onChange={(iso) => {
              const current = opRef.current;
              if (!current) return;
              const next: Operation = { ...current, operationDate: iso };
              setOp(next);
              void saveOp(next);
            }}
          />

          {isWithdrawal || isTransfer ? (
            <View style={styles.block}>
              <Text style={styles.blockLabel}>Depósito de origem *</Text>
              {activeWarehouses.length === 0 ? (
                <View style={styles.errorBox}>
                  <Icon name="alert" size={22} color={colors.danger} />
                  <Text style={styles.errorBoxText}>
                    Nenhum depósito ativo. Importe o estoque ou ative um depósito em Configurações.
                  </Text>
                </View>
              ) : (
                <View style={styles.wrapRow}>
                  <Chip
                    label="Todos"
                    icon="warehouse"
                    selected={originAll}
                    onPress={() => chooseOrigin({ scope: 'all', name: '' })}
                    accessibilityLabel="Usar todos os depósitos de origem"
                  />
                  {activeWarehouses.map((w) => (
                    <Chip
                      key={w.id}
                      label={w.name}
                      icon="warehouse"
                      selected={!originAll && originWarehouse?.id === w.id}
                      onPress={() => chooseOrigin({ scope: String(w.id), name: w.name })}
                    />
                  ))}
                </View>
              )}
              {activeWarehouses.length > 0 && op.items.length > 0 ? (
                <Text style={styles.hint}>Para trocar de origem, os itens já adicionados serão removidos.</Text>
              ) : null}
            </View>
          ) : null}

          {isTransfer ? (
            <View style={styles.block}>
              <Text style={styles.blockLabel}>Depósito destino (opcional)</Text>
              <View style={styles.wrapRow}>
                <Chip
                  label="Sem depósito destino"
                  selected={!op.destinationWarehouse.trim()}
                  onPress={() => {
                    const current = opRef.current;
                    if (!current) return;
                    const next: Operation = { ...current, destinationWarehouse: '' };
                    setOp(next);
                    void saveOp(next);
                  }}
                />
                {destinationWarehouses
                  .filter((w) => !op.originWarehouse.trim() || normalizeText(w.name) !== normalizeText(op.originWarehouse))
                  .map((w) => (
                    <Chip
                      key={w.id}
                      label={w.name}
                      selected={normalizeText(op.destinationWarehouse) === normalizeText(w.name)}
                      onPress={() => chooseDestinationChip(w)}
                    />
                  ))}
              </View>
              <Field
                label="Ou digite outro destino (opcional)"
                value={op.destinationWarehouse}
                onChangeText={(t) => patchLocal({ destinationWarehouse: t })}
                onBlur={persistCurrent}
                placeholder="Ex.: OFICINA, FORA DA EMPRESA… (ou deixe vazio)"
                hint="Depósito sob sua responsabilidade recebe o saldo. Outro nome é destino fora do controle e só baixa na origem. Para salvar, informe centro de custo/obra ou depósito destino."
                autoCapitalize="characters"
              />
            </View>
          ) : null}

          {isManifest ? (
            <>
              <Field
                label="Depósito emissor *"
                value={op.originWarehouse}
                onChangeText={(t) => patchLocal({ originWarehouse: t })}
                onBlur={persistCurrent}
                placeholder="Ex.: ALMOX CENTRAL"
                autoCapitalize="characters"
              />
              {activeWarehouses.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRow}>
                  {activeWarehouses.map((w) => (
                    <Chip
                      key={w.id}
                      label={w.name}
                      selected={normalizeText(op.originWarehouse) === normalizeText(w.name)}
                      onPress={() => {
                        const current = opRef.current;
                        if (!current) return;
                        const next: Operation = { ...current, originWarehouse: w.name };
                        setOp(next);
                        void saveOp(next);
                      }}
                    />
                  ))}
                </ScrollView>
              ) : null}
              <Field
                label="Depósito destino *"
                value={op.destinationWarehouse}
                onChangeText={(t) => patchLocal({ destinationWarehouse: t })}
                onBlur={persistCurrent}
                placeholder="Ex.: OBRA NORTE"
                autoCapitalize="characters"
              />
              {destinationWarehouses.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRow}>
                  {destinationWarehouses
                    .filter((w) => normalizeText(w.name) !== normalizeText(op.originWarehouse))
                    .map((w) => (
                      <Chip
                        key={w.id}
                        label={w.name}
                        selected={normalizeText(op.destinationWarehouse) === normalizeText(w.name)}
                        onPress={() => {
                          const current = opRef.current;
                          if (!current) return;
                          const next: Operation = { ...current, destinationWarehouse: w.name };
                          setOp(next);
                          void saveOp(next);
                        }}
                      />
                    ))}
                </ScrollView>
              ) : null}
            </>
          ) : null}
        </Card>

        <SectionLabel>Adicionar itens</SectionLabel>
        <Card style={styles.sectionCard}>
          {isManifest ? (
            <View style={styles.sourceRow}>
              <Chip
                label="Estoque local"
                icon="box"
                selected={source === 'stock'}
                onPress={() => setSource('stock')}
                accessibilityLabel="Buscar no estoque local"
              />
              <Chip
                label="Base SAP"
                icon="doc"
                selected={source === 'sap'}
                onPress={() => setSource('sap')}
                accessibilityLabel="Buscar também na Base SAP"
              />
            </View>
          ) : (
            <Text style={styles.hint}>
              {originAll
                ? 'Buscando em todos os depósitos sob responsabilidade. O depósito usado fica salvo em cada linha.'
                : searchOriginName
                  ? `Buscando somente no estoque de ${searchOriginName}.`
                  : 'Escolha o depósito de origem para buscar.'}
            </Text>
          )}

          <Field
            label="Buscar por código ou descrição"
            value={query}
            onChangeText={setQuery}
            placeholder={effectiveSource === 'sap' ? 'Ex.: 000042 ou parafuso' : 'Ex.: 000042 ou parafuso'}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Buscar item por código ou descrição"
            style={styles.searchInput}
            accessory={
              query.length > 0 ? (
                <Pressable
                  onPress={() => setQuery('')}
                  accessibilityRole="button"
                  accessibilityLabel="Limpar busca"
                  style={styles.clearBtn}
                >
                  <Icon name="close" size={22} color={colors.ink} />
                </Pressable>
              ) : null
            }
          />

          {typedQuery.length > 0 ? (
            <View style={styles.results}>
              {searchBusy ? (
                <View style={styles.searchBusyRow}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.hint}>Buscando…</Text>
                </View>
              ) : results.length === 0 ? (
                <Text style={styles.noResults}>
                  {effectiveSource === 'sap'
                    ? 'Nenhum item encontrado na Base SAP.'
                    : isManifest
                      ? 'Nenhum item encontrado no estoque local. Tente a Base SAP ou digite o item à mão.'
                      : 'Nenhum item encontrado no estoque local.'}
                </Text>
              ) : (
                results.map((r) => (
                  <Pressable
                    key={`${r.source}-${r.code}-${r.warehouseId ?? 'sap'}`}
                    onPress={() => void selectResult(r)}
                    accessibilityRole="button"
                    accessibilityLabel={`Adicionar ${r.description}, código ${r.code}`}
                    style={({ pressed }) => [styles.resultRow, pressed && styles.resultPressed]}
                  >
                    <View style={styles.resultMain}>
                      <Text style={styles.resultDesc} numberOfLines={2}>
                        {r.description}
                      </Text>
                      <Text style={styles.resultMeta} numberOfLines={1}>
                        <Text style={styles.resultCode}>{r.code}</Text>
                        {r.source === 'stock'
                          ? ` · ${formatNumberBr(r.quantity, 3)} ${r.unit || ''} · ${r.warehouseName}`.trimEnd()
                          : ` · Base SAP${r.unit ? ` · ${r.unit}` : ''}${
                              r.unitPrice !== null ? ` · ${formatMoneyBr(r.unitPrice)}` : ' · sem preço'
                            }`}
                      </Text>
                    </View>
                    <View style={styles.resultAdd}>
                      <Icon name="plus" size={22} color={colors.white} />
                    </View>
                  </Pressable>
                ))
              )}
            </View>
          ) : null}

          {isManifest ? (
            <BigButton
              label="Adicionar item digitado à mão"
              variant="secondary"
              icon="edit"
              rightIcon={null}
              onPress={openManual}
              style={styles.manualBtn}
            />
          ) : null}
        </Card>

        <SectionLabel right={<Text style={styles.countBadge}>{op.items.length} item(ns)</Text>}>Itens da operação</SectionLabel>
        {op.items.length === 0 ? (
          <Card tone="flat">
            <Text style={styles.emptyItems}>
              {isManifest
                ? 'Nenhum item ainda. Busque no estoque, na Base SAP ou digite o item à mão.'
                : 'Nenhum item ainda. Escolha o depósito e busque o item pelo código ou descrição.'}
            </Text>
          </Card>
        ) : (
          op.items.map((it, idx) => {
            const whName = warehouses.find((w) => w.id === it.warehouseId)?.name ?? '';
            const lineTotal = (it.unitPrice ?? 0) * it.quantity;
            return (
              <Card key={`${it.code}-${it.warehouseId ?? 'x'}-${idx}`} style={styles.itemCard}>
                <View style={styles.itemHead}>
                  <Text style={styles.itemDesc}>{it.description}</Text>
                  <Text style={styles.itemBadge}>{sourceLabel(it, type, whName)}</Text>
                </View>
                <Text style={styles.itemMeta}>
                  <Text style={styles.itemCode}>{it.code || 'sem código'}</Text>
                  {' · '}
                  {formatNumberBr(it.quantity, 3)} {it.unit}
                </Text>
                {isManifest ? (
                  <Text style={styles.itemMeta}>
                    {formatNumberBr(it.quantity, 3)} × {formatMoneyBr(it.unitPrice ?? 0)} ={' '}
                    <Text style={styles.itemTotal}>{formatMoneyBr(lineTotal)}</Text>
                  </Text>
                ) : null}
                {it.costCenter || it.application ? (
                  <Text style={styles.itemMeta}>
                    {[it.costCenter ? `Centro de custo: ${it.costCenter}` : '', it.application ? `Aplicação: ${it.application}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                ) : null}
                <View style={styles.itemActions}>
                  <BigButton
                    label="Editar"
                    icon="edit"
                    rightIcon={null}
                    variant="secondary"
                    onPress={() => void openEditItem(idx)}
                    style={styles.itemAction}
                  />
                  <BigButton
                    label="Excluir"
                    icon="trash"
                    rightIcon={null}
                    variant="secondary"
                    onPress={() => setDeleteIndex(idx)}
                    style={styles.itemAction}
                  />
                </View>
              </Card>
            );
          })
        )}
      </Screen>

      {editor ? (
        <ItemEditorModal
          key={editorKey}
          type={type}
          draft={editor.draft}
          balance={editor.balance}
          sapHint={editor.sapHint}
          isEdit={editor.index !== null}
          costCenterSuggestions={costCenterSuggestions}
          requesterEmpty={requesterEmpty}
          previousCostCenter={editor.index === null ? lastItem?.costCenter ?? '' : op.items[editor.index - 1]?.costCenter ?? ''}
          warehouseName={
            editor.draft.warehouseId !== null
              ? warehouses.find((w) => w.id === editor.draft.warehouseId)?.name ?? ''
              : ''
          }
          onCancel={() => setEditor(null)}
          onConfirm={submitEditor}
          onApplyAll={applyCenterToAll}
          onSetRequesterSite={setRequesterSite}
        />
      ) : null}

      <Dialog
        visible={deleteIndex !== null}
        title="Excluir item?"
        message={
          deleteIndex !== null && op.items[deleteIndex]
            ? `${op.items[deleteIndex].description}${op.items[deleteIndex].code ? ` (${op.items[deleteIndex].code})` : ''}`
            : ''
        }
        icon="trash"
        confirmLabel="Excluir item"
        confirmVariant="danger"
        cancelLabel="Manter"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteIndex(null)}
      />

      <Dialog
        visible={!!pendingOrigin}
        title="Trocar depósito de origem?"
        message={`Os ${op.items.length} item(ns) já adicionados foram escolhidos com a origem atual e serão removidos da lista.`}
        icon="alert"
        confirmLabel="Trocar e limpar itens"
        confirmVariant="danger"
        cancelLabel="Manter origem"
        onConfirm={confirmOriginChange}
        onCancel={() => setPendingOrigin(null)}
      />

      <Toast toast={toast} onHide={clear} />
    </>
  );
}

interface ItemEditorProps {
  type: OperationType;
  draft: OperationItem;
  balance: number | null;
  sapHint: boolean;
  isEdit: boolean;
  costCenterSuggestions: CostCenterSuggestion[];
  requesterEmpty: boolean;
  previousCostCenter: string;
  warehouseName: string;
  onCancel: () => void;
  onConfirm: (item: OperationItem) => void;
  onApplyAll: (center: string) => void;
  onSetRequesterSite: (siteName: string) => void;
}

function ItemEditorModal({
  type,
  draft,
  balance,
  sapHint,
  isEdit,
  costCenterSuggestions,
  requesterEmpty,
  previousCostCenter,
  warehouseName,
  onCancel,
  onConfirm,
  onApplyAll,
  onSetRequesterSite,
}: ItemEditorProps) {
  const isManifest = type === 'manifest';
  const isTransfer = type === 'transfer';
  const isWithdrawal = type === 'withdrawal';
  const isManual = draft.source === 'manual';

  const [qtyText, setQtyText] = useState(formatNumberBr(draft.quantity, 3));
  const [priceText, setPriceText] = useState(
    draft.unitPrice !== null && draft.unitPrice !== undefined ? formatNumberBr(draft.unitPrice, 2) : '',
  );
  const [unit, setUnit] = useState(draft.unit || 'UN');
  const [costCenter, setCostCenter] = useState(draft.costCenter ?? '');
  const [application, setApplication] = useState(draft.application ?? '');
  const [description, setDescription] = useState(draft.description ?? '');
  const [code, setCode] = useState(draft.code ?? '');
  const [tried, setTried] = useState(false);

  const qty = parseQuantity(qtyText);
  const price = isManifest ? (priceText.trim() ? parseMoney(priceText) : null) : null;
  const balanceError =
    (isWithdrawal || isTransfer) && balance !== null && qty !== null && qty > balance + 1e-9
      ? `Quantidade maior que o saldo disponível (${formatNumberBr(balance, 3)} ${draft.unit || unit}).`
      : null;
  const qtyError = qty === null || !(qty > 0) ? 'Informe uma quantidade maior que zero.' : null;
  const priceError = isManifest && price === null ? 'Informe o preço unitário.' : null;
  const descError = isManual && !description.trim() ? 'Informe a descrição do item.' : null;
  const errors = [balanceError, qtyError, priceError, descError].filter((e): e is string => !!e);
  const lineTotal = qty !== null && price !== null ? qty * price : null;

  const submit = () => {
    setTried(true);
    if (errors.length > 0) return;
    onConfirm({
      ...draft,
      code: (isManual ? code : draft.code).trim(),
      description: (isManual ? description : draft.description).trim(),
      quantity: qty as number,
      unit: (isManifest ? unit : draft.unit || unit).trim() || 'UN',
      unitPrice: isManifest ? price : null,
      costCenter: costCenter.trim(),
      application: application.trim(),
    });
  };

  const centers = useMemo(() => {
    const list = [...costCenterSuggestions];
    if (previousCostCenter && !list.some((c) => normalizeText(c.value) === normalizeText(previousCostCenter))) {
      list.unshift({ value: previousCostCenter, label: `Repetir: ${previousCostCenter}`, siteId: null, siteName: '' });
    }
    return list;
  }, [costCenterSuggestions, previousCostCenter]);
  const chosenCenter = centers.find((c) => normalizeText(c.value) === normalizeText(costCenter.trim()));

  const sourceText = isManifest
    ? draft.source === 'sap'
      ? 'Item da Base SAP'
      : draft.source === 'manual'
        ? 'Item digitado à mão'
        : `Item do estoque local${warehouseName ? ` · ${warehouseName}` : ''}`
    : isTransfer
      ? `Saldo disponível${warehouseName ? ` em ${warehouseName}` : ' no depósito de origem'}: ${formatNumberBr(balance ?? draft.quantity, 3)} ${draft.unit || unit}`
      : `Saldo disponível${warehouseName ? ` em ${warehouseName}` : ''}: ${balance !== null ? `${formatNumberBr(balance, 3)} ${draft.unit || unit}` : `não encontrado no depósito ${warehouseName || originNameFallback(draft)}`}`;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onCancel} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.modalRoot} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel="Fechar" accessibilityRole="button" />
        <View style={styles.sheet}>
          <View style={styles.sheetHandle} />
          <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
            <Text style={styles.sheetTitle}>{isEdit ? 'Editar item' : 'Adicionar item'}</Text>
            {isManual ? (
              <>
                <Field
                  label="Descrição *"
                  value={description}
                  onChangeText={setDescription}
                  error={tried ? descError : null}
                  placeholder="Descrição do material"
                  autoCapitalize="sentences"
                />
                <Field
                  label="Código (opcional)"
                  value={code}
                  onChangeText={setCode}
                  placeholder="Ex.: 000042"
                  autoCapitalize="none"
                />
              </>
            ) : (
              <View style={styles.itemInfo}>
                <Text style={styles.itemInfoDesc}>{draft.description}</Text>
                <Text style={styles.itemInfoCode}>{draft.code}</Text>
                <Text style={styles.itemInfoSource}>{sourceText}</Text>
              </View>
            )}

            {!isManifest ? (
              <Field
                label="Quantidade *"
                value={qtyText}
                onChangeText={setQtyText}
                keyboardType="decimal-pad"
                error={tried && !balanceError ? qtyError : null}
                hint={
                  (isWithdrawal || isTransfer) && balance !== null
                    ? `Saldo disponível: ${formatNumberBr(balance, 3)} ${draft.unit || unit}. Use até 3 casas decimais.`
                    : 'Use até 3 casas decimais (ex.: 1,5).'
                }
                style={styles.qtyInput}
                accessibilityLabel="Quantidade"
              />
            ) : null}

            {balanceError ? (
              <View style={styles.bigWarning} accessibilityLiveRegion="polite">
                <Icon name="alert" size={30} color={colors.onDanger} />
                <Text style={styles.bigWarningText}>{balanceError}</Text>
              </View>
            ) : null}

            {isManifest ? (
              <>
                <Field
                  label="Preço unitário (R$) *"
                  value={priceText}
                  onChangeText={setPriceText}
                  keyboardType="decimal-pad"
                  placeholder="0,00"
                  error={tried ? priceError : null}
                  hint={
                    sapHint
                      ? 'Preço vindo da Base SAP. Você pode corrigir se precisar.'
                      : draft.source === 'sap'
                        ? 'A Base SAP não tem preço para este item: digite o preço.'
                        : 'Código sem preço na Base SAP: digite o preço unitário.'
                  }
                  accessibilityLabel="Preço unitário"
                />
                <Field
                  label="Unidade"
                  value={unit}
                  onChangeText={setUnit}
                  placeholder="UN"
                  autoCapitalize="characters"
                  maxLength={8}
                />
                <View style={styles.lineTotalRow}>
                  <Text style={styles.lineTotalLabel}>Total da linha</Text>
                  <Text style={styles.lineTotalValue}>
                    {lineTotal !== null ? formatMoneyBr(lineTotal) : '—'}
                  </Text>
                </View>
              </>
            ) : null}

            <Field
              label={isManifest ? 'Centro de custo' : 'Centro de custo / obra'}
              value={costCenter}
              onChangeText={setCostCenter}
              placeholder={isManifest ? 'Opcional' : 'Ex.: Obra Norte ou 29.10.38'}
              hint={
                isTransfer
                  ? 'Obrigatório se não houver depósito destino. Toque em uma sugestão ou digite um nome livre.'
                  : isWithdrawal
                    ? 'Toque em uma obra/centro de custo cadastrado ou digite um nome livre.'
                    : 'Opcional. Aparece na coluna Centro de custo do formulário.'
              }
            />
            {centers.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRow}>
                {centers.map((c, i) => (
                  <Chip
                    key={`${c.value}-${i}`}
                    label={c.label}
                    selected={normalizeText(costCenter.trim()) === normalizeText(c.value)}
                    onPress={() =>
                      setCostCenter(
                        normalizeText(costCenter.trim()) === normalizeText(c.value) &&
                          normalizeText(c.value) !== normalizeText(previousCostCenter)
                          ? ''
                          : c.value,
                      )
                    }
                    accessibilityLabel={`Usar centro de custo ${c.label}`}
                  />
                ))}
              </ScrollView>
            ) : null}
            {!isManifest && requesterEmpty && chosenCenter && chosenCenter.siteId !== null && chosenCenter.siteName ? (
              <BigButton
                label={`Definir solicitante como ${chosenCenter.siteName}`}
                sublabel="Um toque: preenche o solicitante com a obra deste centro de custo"
                icon="check"
                rightIcon={null}
                variant="secondary"
                onPress={() => onSetRequesterSite(chosenCenter.siteName)}
                style={{ marginBottom: space.md }}
              />
            ) : null}
            {!isManifest && isEdit && costCenter.trim() && costCenter.trim() !== draft.costCenter ? (
              <BigButton
                label="Aplicar a todas as linhas"
                sublabel={`Usar "${costCenter.trim()}" em todos os itens da operação`}
                icon="check"
                rightIcon={null}
                variant="secondary"
                onPress={() => onApplyAll(costCenter.trim())}
                style={{ marginBottom: space.md }}
              />
            ) : null}

            <Field
              label="Aplicação"
              value={application}
              onChangeText={setApplication}
              placeholder={isTransfer ? 'Opcional (padrão: Dep. destino: <destino>)' : 'Opcional'}
              hint={
                isTransfer
                  ? 'Se ficar vazia e houver depósito destino, o formulário escreve “Dep. destino: <destino>”.'
                  : 'Opcional. Aparece na coluna Aplicação do formulário.'
              }
            />
          </ScrollView>

          <View style={styles.sheetFooter}>
            {tried && errors.length > 0 ? (
              <View style={styles.sheetError} accessibilityLiveRegion="polite">
                <Text style={styles.sheetErrorText}>Corrija antes de continuar: {errors[0]}</Text>
              </View>
            ) : null}
            <BigButton
              label={isEdit ? 'Salvar alterações' : 'Adicionar à lista'}
              icon="check"
              rightIcon={null}
              variant="primary"
              size="large"
              disabled={!!balanceError}
              onPress={submit}
              testID="confirm-item"
            />
            <BigButton
              label="Cancelar"
              variant="secondary"
              rightIcon={null}
              onPress={onCancel}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function originNameFallback(draft: OperationItem): string {
  return draft.warehouseId !== null ? `depósito ${draft.warehouseId}` : 'origem';
}

const styles = StyleSheet.create({
  sectionCard: { marginBottom: space.sm },
  block: { marginTop: space.md },
  blockLabel: { fontSize: 20, fontWeight: '800', color: colors.ink, marginBottom: space.xs },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  quickRow: { gap: space.sm, paddingVertical: space.xs, paddingRight: space.sm },
  hint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: space.xs },
  errorBox: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'flex-start',
    borderWidth: 2,
    borderColor: colors.danger,
    backgroundColor: '#FBE9E7',
    borderRadius: radius.md,
    padding: space.md,
  },
  errorBoxText: { flex: 1, fontSize: 18, color: colors.danger, fontWeight: '700', lineHeight: 25 },
  sourceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm },
  searchInput: { fontSize: 22 },
  clearBtn: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  results: { marginTop: space.sm, gap: space.sm },
  searchBusyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  noResults: { fontSize: 19, color: colors.muted, lineHeight: 27, paddingVertical: space.sm },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 56,
    borderWidth: 2,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: space.md,
    backgroundColor: colors.surface,
  },
  resultPressed: { backgroundColor: colors.surfaceAlt },
  resultMain: { flex: 1 },
  resultDesc: { fontSize: 20, fontWeight: '700', color: colors.ink, lineHeight: 26 },
  resultMeta: { fontSize: 18, color: colors.muted, marginTop: 3 },
  resultCode: { fontFamily: mono, fontWeight: '800', color: colors.ink },
  resultAdd: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualBtn: { marginTop: space.md },
  countBadge: { fontSize: 18, fontWeight: '800', color: colors.ink },
  emptyItems: { fontSize: 19, color: colors.muted, lineHeight: 27 },
  itemCard: { marginBottom: space.md },
  itemHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  itemDesc: { flex: 1, fontSize: 21, fontWeight: '800', color: colors.ink, lineHeight: 27 },
  itemBadge: {
    fontSize: 16,
    fontWeight: '800',
    color: colors.ink,
    backgroundColor: colors.surfaceAlt,
    borderRadius: 8,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  itemMeta: { fontSize: 18, color: colors.inkSoft, marginTop: 3, lineHeight: 25 },
  itemCode: { fontFamily: mono, fontWeight: '800', color: colors.ink },
  itemTotal: { fontWeight: '800', color: colors.ink },
  itemActions: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
  itemAction: { flex: 1 },
  footerTotal: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginBottom: space.sm,
  },
  footerTotalLabel: { fontSize: 19, color: colors.muted, fontWeight: '700' },
  footerTotalValue: { fontSize: 26, fontWeight: '900', color: colors.ink, fontFamily: mono },
  readonlyCard: { marginBottom: space.lg, gap: space.md },
  readonlyText: { fontSize: 20, color: colors.inkSoft, lineHeight: 28 },
  mb: { marginBottom: space.md },

  // modal editor
  modalRoot: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 2,
    borderColor: colors.ink,
    borderBottomWidth: 0,
    maxHeight: '93%',
    paddingTop: space.sm,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 56,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.line,
    marginBottom: space.xs,
  },
  sheetBody: { paddingHorizontal: space.xl - 4, paddingBottom: space.lg },
  sheetTitle: { fontSize: 28, fontWeight: '900', color: colors.ink, marginBottom: space.md },
  sheetFooter: {
    paddingHorizontal: space.xl - 4,
    paddingTop: space.md,
    paddingBottom: space.xl,
    borderTopWidth: 2,
    borderTopColor: colors.line,
    gap: space.sm,
  },
  sheetError: {
    borderWidth: 2,
    borderColor: colors.danger,
    backgroundColor: '#FBE9E7',
    borderRadius: radius.md,
    padding: space.sm,
  },
  sheetErrorText: { fontSize: 18, color: colors.danger, fontWeight: '700', lineHeight: 25 },
  itemInfo: {
    borderWidth: 2,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    padding: space.md,
    marginBottom: space.md,
  },
  itemInfoDesc: { fontSize: 22, fontWeight: '800', color: colors.ink, lineHeight: 28 },
  itemInfoCode: { fontSize: 19, fontFamily: mono, fontWeight: '700', color: colors.ink, marginTop: 2 },
  itemInfoSource: { fontSize: 18, color: colors.muted, marginTop: space.xs, lineHeight: 25 },
  qtyInput: { fontSize: 26, fontWeight: '800', fontFamily: mono },
  fixedQty: {
    minHeight: 56,
    borderWidth: 2,
    borderColor: colors.line,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    justifyContent: 'center',
    paddingHorizontal: space.md,
  },
  fixedQtyText: { fontSize: 26, fontWeight: '800', fontFamily: mono, color: colors.ink },
  bigWarning: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.danger,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.md,
    padding: space.md,
    marginBottom: space.md,
  },
  bigWarningText: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.onDanger, lineHeight: 27 },
  lineTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginVertical: space.md,
    paddingTop: space.sm,
    borderTopWidth: 2,
    borderTopColor: colors.line,
  },
  lineTotalLabel: { fontSize: 20, fontWeight: '700', color: colors.inkSoft },
  lineTotalValue: { fontSize: 26, fontWeight: '900', color: colors.ink, fontFamily: mono },
});
