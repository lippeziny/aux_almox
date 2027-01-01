import React, { useCallback, useMemo, useState } from 'react';
import { Image, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  BigButton,
  Card,
  Chip,
  Dialog,
  Field,
  Header,
  LoadingView,
  ProgressBar,
  Screen,
  SectionLabel,
} from '../ui/components';
import { colors, mono, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import {
  DEFAULT_CLERK_SIGNATURE_KEY,
  DEFAULT_CLERK_SIGNATURE_PATH,
  TEMPLATE_FILES,
} from '../services/fileStore';
import { clearDefaultClerkSignature } from '../services/operations';
import {
  SETUP_DONE_KEY,
  SETUP_STEPS,
  checkSetupWarehouses,
  validateSetupName,
  warehouseLabel,
} from '../core/setup';
import type { ImportLog, Site, TemplateKind, Warehouse } from '../core/types';
import { formatDateTimeBr } from '../core/format';

type Props = NativeStackScreenProps<RootStackParamList, 'Setup'>;

const TEMPLATE_KINDS: { kind: TemplateKind; label: string }[] = [
  { kind: 'manifest', label: 'Romaneio fora de estoque' },
  { kind: 'requisition', label: 'Requisição interna' },
];

export function SetupScreen({ navigation, route }: Props) {
  const fromSettings = route.params?.fromSettings === true;
  const { repo, fs } = useRuntime();

  const [stepIndex, setStepIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const [userName, setUserName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);

  const [sigExists, setSigExists] = useState(false);

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [nickDrafts, setNickDrafts] = useState<Record<number, string>>({});
  const [stockCount, setStockCount] = useState(0);
  const [stockError, setStockError] = useState<string | null>(null);
  const [newWarehouse, setNewWarehouse] = useState('');
  const [warehouseError, setWarehouseError] = useState<string | null>(null);

  const [sites, setSites] = useState<Site[]>([]);
  const [costCenters, setCostCenters] = useState<{ id: number; siteId: number | null; code: string; description: string }[]>([]);
  const [newSite, setNewSite] = useState('');
  const [newSiteCc, setNewSiteCc] = useState('');
  const [newSiteCcDesc, setNewSiteCcDesc] = useState('');
  const [siteError, setSiteError] = useState<string | null>(null);

  const [sapLog, setSapLog] = useState<ImportLog | null>(null);

  const [templatesReady, setTemplatesReady] = useState<{ manifest: boolean; requisition: boolean }>({
    manifest: false,
    requisition: false,
  });

  const [defaultOrigin, setDefaultOrigin] = useState('all');
  const [defaultUnit, setDefaultUnit] = useState('');
  const [defaultCostCenter, setDefaultCostCenter] = useState('');

  const [askSkip, setAskSkip] = useState(false);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    const [
      settingName,
      settingOrigin,
      settingUnit,
      settingCostCenter,
      list,
      stockTotal,
      sap,
      siteList,
      ccList,
      sigPath,
      hasSig,
      hasManifest,
      hasRequisition,
    ] = await Promise.all([
      repo.getSetting('user_name'),
      repo.getSetting('default_origin_scope'),
      repo.getSetting('default_unit'),
      repo.getSetting('default_cost_center'),
      repo.listWarehouses(false),
      repo.countStockItems(),
      repo.lastImport('sap'),
      repo.listSites(),
      repo.listCostCenters(),
      repo.getSetting(DEFAULT_CLERK_SIGNATURE_KEY),
      fs.exists(DEFAULT_CLERK_SIGNATURE_PATH),
      fs.exists(TEMPLATE_FILES.manifest),
      fs.exists(TEMPLATE_FILES.requisition),
    ]);
    setUserName(settingName ?? '');
    setDefaultOrigin(settingOrigin && settingOrigin.trim() ? settingOrigin : 'all');
    setDefaultUnit(settingUnit ?? '');
    setDefaultCostCenter(settingCostCenter ?? '');
    setWarehouses(list);
    const drafts: Record<number, string> = {};
    for (const w of list) drafts[w.id] = w.nickname ?? '';
    setNickDrafts(drafts);
    setStockCount(stockTotal);
    setSapLog(sap);
    setSites(siteList);
    setCostCenters(ccList);
    setSigExists(hasSig && (sigPath ?? '') === DEFAULT_CLERK_SIGNATURE_PATH);
    setTemplatesReady({ manifest: hasManifest, requisition: hasRequisition });
    setLoaded(true);
  }, [repo, fs]);
  useReloadOnFocus(load);

  const current = SETUP_STEPS[stepIndex];
  const activeWarehouses = useMemo(() => warehouses.filter((w) => w.active), [warehouses]);

  const stockIssues = useMemo(() => {
    const merged = warehouses.map((w) => ({
      ...w,
      nickname: nickDrafts[w.id] ?? w.nickname ?? '',
    }));
    return checkSetupWarehouses(merged);
  }, [warehouses, nickDrafts]);

  const originLabel = useMemo(() => {
    if (defaultOrigin === 'all') return 'Todos';
    const match = activeWarehouses.find((w) => String(w.id) === defaultOrigin);
    return match ? warehouseLabel(match) : 'Todos';
  }, [defaultOrigin, activeWarehouses]);

  const managedLabeled = useMemo(
    () =>
      warehouses
        .filter((w) => w.managed && w.active)
        .map((w) => {
          const nick = (w.nickname ?? '').trim();
          return nick && nick !== w.name ? `${nick} (${w.name})` : w.name;
        }),
    [warehouses],
  );

  const commitNickDraft = async (w: Warehouse) => {
    const value = (nickDrafts[w.id] ?? '').trim();
    if (value === (w.nickname ?? '')) return;
    try {
      await repo.setWarehouseNickname(w.id, value);
      setWarehouses((prev) => prev.map((row) => (row.id === w.id ? { ...row, nickname: value } : row)));
      setStockError(null);
    } catch (err) {
      setStockError(err instanceof Error ? err.message : String(err));
    }
  };

  const commitAllNicknames = async (): Promise<Warehouse[]> => {
    for (const w of warehouses) {
      const value = (nickDrafts[w.id] ?? '').trim();
      if (value !== (w.nickname ?? '')) {
        await repo.setWarehouseNickname(w.id, value);
      }
    }
    const fresh = await repo.listWarehouses(false);
    setWarehouses(fresh);
    const drafts: Record<number, string> = {};
    for (const w of fresh) drafts[w.id] = w.nickname ?? '';
    setNickDrafts(drafts);
    return fresh;
  };

  const toggleManaged = async (w: Warehouse, value: boolean) => {
    try {
      await repo.setWarehouseManaged(w.id, value);
      setWarehouses((prev) => prev.map((row) => (row.id === w.id ? { ...row, managed: value } : row)));
      setStockError(null);
    } catch (err) {
      setStockError(err instanceof Error ? err.message : String(err));
    }
  };

  const addWarehouse = async () => {
    const name = newWarehouse.trim();
    if (!name) {
      setWarehouseError('Informe o nome do depósito.');
      return;
    }
    try {
      await repo.addWarehouse(name, { managed: true });
      setNewWarehouse('');
      setWarehouseError(null);
      await load();
    } catch (err) {
      setWarehouseError(err instanceof Error ? err.message : String(err));
    }
  };

  const addSite = async () => {
    const name = newSite.trim();
    const cc = newSiteCc.trim();
    const ccDesc = newSiteCcDesc.trim();
    if (!name) {
      setSiteError('Informe o nome da obra.');
      return;
    }
    if (!cc) {
      setSiteError('Toda obra tem um centro de custo. Informe o código do centro de custo.');
      return;
    }
    try {
      const site = await repo.addSite(name);
      await repo.addCostCenterFull({ siteId: site.id, code: cc, description: ccDesc });
      setNewSite('');
      setNewSiteCc('');
      setNewSiteCcDesc('');
      setSiteError(null);
      const [siteList, ccList] = await Promise.all([repo.listSites(), repo.listCostCenters()]);
      setSites(siteList);
      setCostCenters(ccList);
    } catch (err) {
      setSiteError(err instanceof Error ? err.message : String(err));
    }
  };

  const persistSetting = async (key: string, value: string) => {
    try {
      await repo.setSetting(key, value);
    } catch (err) {
      setNotice({ title: 'Não foi possível salvar', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const pickOrigin = async (value: string) => {
    setDefaultOrigin(value);
    await persistSetting('default_origin_scope', value);
  };

  const removeSignature = async () => {
    try {
      await clearDefaultClerkSignature(repo, fs);
      setSigExists(false);
    } catch (err) {
      setNotice({ title: 'Não foi possível remover', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const flushDrafts = async () => {
    if (!validateSetupName(userName)) await persistSetting('user_name', userName.trim());
    try {
      await commitAllNicknames();
    } catch {
      // o erro aparece ao tocar em Continuar
    }
  };

  const leaveTo = (action: () => void) => {
    void flushDrafts().finally(action);
  };

  const goHome = () => {
    navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
  };

  const goBack = () => {
    if (stepIndex === 0) {
      if (fromSettings) navigation.goBack();
      else setAskSkip(true);
      return;
    }
    setStepIndex((i) => Math.max(0, i - 1));
  };

  const goNext = async () => {
    if (busy) return;
    if (current.id === 'welcome') {
      setStepIndex(1);
      return;
    }
    if (current.id === 'name') {
      const err = validateSetupName(userName);
      if (err) {
        setNameError(err);
        return;
      }
      setNameError(null);
      await persistSetting('user_name', userName.trim());
    }
    if (current.id === 'stock') {
      setBusy(true);
      try {
        const fresh = await commitAllNicknames();
        const issues = checkSetupWarehouses(fresh);
        if (issues.length > 0) {
          setStockError(issues.map((i) => i.message).join('\n'));
          return;
        }
        setStockError(null);
      } catch (err) {
        setStockError(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setBusy(false);
      }
    }
    if (current.id === 'defaults') {
      await persistSetting('default_unit', defaultUnit.trim());
      await persistSetting('default_cost_center', defaultCostCenter.trim());
    }
    if (current.id === 'review') {
      setBusy(true);
      try {
        const err = validateSetupName(userName);
        if (err) {
          setNameError(err);
          setStepIndex(1);
          return;
        }
        await persistSetting('user_name', userName.trim());
        await persistSetting('default_unit', defaultUnit.trim());
        await persistSetting('default_cost_center', defaultCostCenter.trim());
        await commitAllNicknames();
        await repo.setSetting(SETUP_DONE_KEY, '1');
        goHome();
      } catch (e) {
        setNotice({ title: 'Não foi possível concluir', message: e instanceof Error ? e.message : String(e) });
      } finally {
        setBusy(false);
      }
      return;
    }
    setStepIndex((i) => Math.min(SETUP_STEPS.length - 1, i + 1));
  };

  const renderStep = () => {
    switch (current.id) {
      case 'welcome':
        return (
          <>
            <Card style={styles.card} tone="accent">
              <Text style={styles.welcomeTitle}>Vamos preparar o Almoxarife neste aparelho</Text>
              <Text style={styles.bodyText}>
                Em poucos passos você informa seu nome, sua assinatura (opcional), o estoque e os depósitos sob sua
                responsabilidade, as obras, a Base SAP, os modelos e os valores padrão.
              </Text>
              <Text style={styles.bodyText}>
                O nome e os depósitos sob sua responsabilidade com apelido são obrigatórios. O resto é opcional e pode
                ser ajustado depois em Configurações.
              </Text>
            </Card>
          </>
        );
      case 'name':
        return (
          <Card style={styles.card}>
            <Field
              label="Seu nome"
              value={userName}
              onChangeText={(t) => {
                setUserName(t);
                setNameError(null);
              }}
              onBlur={() => {
                if (!validateSetupName(userName)) void persistSetting('user_name', userName.trim());
              }}
              error={nameError}
              required
              placeholder="Nome legível"
              hint="Usado para preencher o almoxarife nas operações. Pode ajustar em cada operação."
              autoCapitalize="words"
              autoFocus
              returnKeyType="done"
              testID="setup-user-name"
            />
          </Card>
        );
      case 'signature':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.cardTitle}>Assinatura padrão do almoxarife</Text>
              <Text style={styles.bodyText}>
                Opcional. Se você assinar agora, o traço entra automaticamente nas próximas operações como assinatura
                do almoxarife. Cada operação continua podendo trocar ou remover a assinatura.
              </Text>
              {sigExists ? (
                <View style={styles.sigWrap}>
                  <Image
                    source={{ uri: fs.uri(DEFAULT_CLERK_SIGNATURE_PATH) }}
                    style={styles.sigImage}
                    resizeMode="contain"
                    accessibilityLabel="Assinatura padrão salva"
                  />
                </View>
              ) : (
                <Text style={styles.mutedText}>Nenhuma assinatura padrão por enquanto.</Text>
              )}
              <BigButton
                label={sigExists ? 'Trocar assinatura' : 'Assinar agora'}
                variant={sigExists ? 'secondary' : 'primary'}
                icon="signature"
                rightIcon={null}
                onPress={() =>
                  leaveTo(() =>
                    navigation.navigate('Signature', {
                      title: 'Assinatura padrão',
                      subtitle: 'Almoxarife',
                      defaultSignature: true,
                    }),
                  )
                }
                style={styles.cardBtn}
                testID="setup-signature-open"
              />
              {sigExists ? (
                <BigButton
                  label="Remover assinatura padrão"
                  variant="secondary"
                  icon="trash"
                  rightIcon={null}
                  onPress={() => void removeSignature()}
                  style={styles.cardBtn}
                  testID="setup-signature-remove"
                />
              ) : null}
            </Card>
          </>
        );
      case 'stock':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.cardTitle}>Estoque</Text>
              <Text style={styles.bodyText}>
                Importe a planilha de estoque do aparelho ou cadastre depósitos manualmente abaixo. Com a planilha, os
                saldos e depósitos vêm juntos.
              </Text>
              <Text style={styles.mutedText}>
                {stockCount > 0
                  ? `${stockCount} itens no estoque importado.`
                  : 'Nenhum estoque importado ainda.'}
              </Text>
              <BigButton
                label="Importar planilha de estoque"
                variant="primary"
                icon="upload"
                rightIcon="chevron-right"
                onPress={() => leaveTo(() => navigation.navigate('Import', { kind: 'stock' }))}
                style={styles.cardBtn}
                testID="setup-import-stock"
              />
            </Card>

            <SectionLabel right={<Text style={styles.tagText}>{managedLabeled.length} sob sua responsabilidade</Text>}>
              Depósitos
            </SectionLabel>
            <Card style={styles.card}>
              <Text style={styles.bodyText}>
                Marque os depósitos pelos quais você responde e dê um apelido curto a cada um. O apelido aparece nas
                buscas e seleções para você encontrar mais rápido.
              </Text>
              {warehouses.length === 0 ? (
                <Text style={styles.mutedText}>
                  Nenhum depósito ainda. Importe a planilha ou cadastre um abaixo.
                </Text>
              ) : (
                warehouses.map((w) => {
                  const draft = nickDrafts[w.id] ?? '';
                  const issue = stockIssues.find((i) => i.warehouseId === w.id);
                  return (
                    <View key={w.id} style={styles.whCard}>
                      <View style={styles.whHead}>
                        <View style={styles.flex}>
                          <Text style={styles.whName}>{w.name}</Text>
                          <Text style={styles.whMeta}>
                            {w.source === 'manual' ? 'Cadastrado no aparelho' : 'Vindo da planilha'}
                            {w.active ? '' : ' · Inativo'}
                          </Text>
                        </View>
                        <Switch
                          value={w.managed}
                          onValueChange={(v) => void toggleManaged(w, v)}
                          disabled={!w.active}
                          trackColor={{ false: colors.line, true: colors.primary }}
                          thumbColor={w.managed ? colors.accent : colors.surface}
                          accessibilityLabel={`${w.name} sob minha responsabilidade`}
                        />
                      </View>
                      <Text style={styles.whSwitchLabel}>
                        {w.managed ? 'Sob minha responsabilidade' : 'Não é minha responsabilidade'}
                      </Text>
                      {w.managed ? (
                        <Field
                          label="Apelido"
                          value={draft}
                          onChangeText={(t) => {
                            setNickDrafts((prev) => ({ ...prev, [w.id]: t }));
                            setStockError(null);
                          }}
                          onBlur={() => void commitNickDraft(w)}
                          placeholder="Ex.: Depósito A, Almox 2, Ferramentas"
                          error={issue ? issue.message : null}
                          autoCapitalize="characters"
                          returnKeyType="done"
                        />
                      ) : (
                        <Text style={styles.mutedText}>
                          {draft.trim() ? `Apelido atual: ${draft.trim()}` : 'Sem apelido.'}
                        </Text>
                      )}
                    </View>
                  );
                })
              )}
              {stockIssues.length > 0 ? (
                <View style={styles.issueBox}>
                  {stockIssues.map((i, idx) => (
                    <Text key={`${i.kind}-${i.warehouseId ?? idx}`} style={styles.issueText}>
                      {i.message}
                    </Text>
                  ))}
                </View>
              ) : null}
              {stockError ? (
                <View style={styles.issueBox}>
                  <Text style={styles.issueText}>{stockError}</Text>
                </View>
              ) : null}
            </Card>

            <Card style={styles.card}>
              <Text style={styles.cardTitle}>Cadastrar depósito manual</Text>
              <Field
                label="Nome do depósito"
                value={newWarehouse}
                onChangeText={(t) => {
                  setNewWarehouse(t);
                  setWarehouseError(null);
                }}
                error={warehouseError}
                placeholder="Ex.: ALMOX FERRAMENTAS"
                autoCapitalize="characters"
                returnKeyType="done"
                onSubmitEditing={() => void addWarehouse()}
              />
              <BigButton
                label="Adicionar depósito"
                variant="secondary"
                icon="plus"
                rightIcon={null}
                onPress={() => void addWarehouse()}
                style={styles.cardBtn}
                testID="setup-add-warehouse"
              />
            </Card>

            <SectionLabel>Depósito de origem padrão</SectionLabel>
            <Card style={styles.card}>
              <Text style={styles.bodyText}>
                Aplicado a novos documentos de baixa e transferência. Também pode ser trocado em cada documento.
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                <Chip
                  label="Todos"
                  selected={defaultOrigin === 'all'}
                  onPress={() => void pickOrigin('all')}
                  accessibilityLabel="Depósito de origem: todos"
                />
                {activeWarehouses.map((w) => (
                  <Chip
                    key={w.id}
                    label={warehouseLabel(w)}
                    selected={defaultOrigin === String(w.id)}
                    onPress={() => void pickOrigin(String(w.id))}
                    accessibilityLabel={`Depósito de origem padrão: ${warehouseLabel(w)}`}
                  />
                ))}
              </ScrollView>
            </Card>
          </>
        );
      case 'sites':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.bodyText}>
                Opcional. Toda obra tem um centro de custo. Cadastre a obra junto com o código do centro de custo (o
                centro de custo também pode servir para outras coisas). Você pode completar depois em Obras, centros de
                custo e depósitos.
              </Text>
              <Field
                label="Nome da obra"
                value={newSite}
                onChangeText={(t) => {
                  setNewSite(t);
                  setSiteError(null);
                }}
                placeholder="Ex.: Obra Norte, Planta 2"
                autoCapitalize="words"
                returnKeyType="next"
                testID="setup-new-site"
              />
              <Field
                label="Código do centro de custo da obra"
                value={newSiteCc}
                onChangeText={(t) => {
                  setNewSiteCc(t);
                  setSiteError(null);
                }}
                placeholder="Ex.: CC-001"
                autoCapitalize="characters"
                returnKeyType="next"
                testID="setup-new-site-cc"
              />
              <Field
                label="Descrição do centro de custo (opcional)"
                value={newSiteCcDesc}
                onChangeText={(t) => {
                  setNewSiteCcDesc(t);
                  setSiteError(null);
                }}
                error={siteError}
                placeholder="Ex.: Manutenção, Obra Norte"
                returnKeyType="done"
                onSubmitEditing={() => void addSite()}
                testID="setup-new-site-cc-desc"
              />
              <BigButton
                label="Adicionar obra com centro de custo"
                variant="secondary"
                icon="plus"
                rightIcon={null}
                onPress={() => void addSite()}
                style={styles.cardBtn}
                testID="setup-add-site"
              />
            </Card>
            {sites.length > 0 ? (
              <Card style={styles.card}>
                <Text style={styles.cardTitle}>Obras cadastradas</Text>
                {sites.map((s) => {
                  const ccs = costCenters.filter((c) => c.siteId === s.id);
                  return (
                    <View key={s.id} style={styles.siteRow}>
                      <Text style={styles.listLine}>• {s.name}</Text>
                      {ccs.length > 0 ? (
                        <Text style={styles.siteCc}>{ccs.map((c) => c.code + (c.description ? ` — ${c.description}` : '')).join(', ')}</Text>
                      ) : (
                        <Text style={styles.siteCcWarn}>Sem centro de custo. Abra Obras e centros de custo para cadastrar.</Text>
                      )}
                    </View>
                  );
                })}
              </Card>
            ) : null}
            <BigButton
              label="Abrir Obras e centros de custo"
              sublabel="Cadastrar mais centros de custo e ligar depósitos"
              variant="secondary"
              icon="doc"
              onPress={() => leaveTo(() => navigation.navigate('Sites'))}
              style={styles.rowBtn}
              testID="setup-open-sites"
            />
          </>
        );
      case 'sap':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.bodyText}>
                Opcional. A Base SAP traz itens e preços de referência para os romaneios fora de estoque. Você pode
                importar depois em Configurações.
              </Text>
              {sapLog ? (
                <Text style={styles.mutedText}>
                  {sapLog.rowCount} itens · {formatDateTimeBr(sapLog.importedAt)}
                  {'\n'}
                  {sapLog.fileName}
                </Text>
              ) : (
                <Text style={styles.mutedText}>Nenhuma Base SAP importada ainda.</Text>
              )}
              <BigButton
                label="Importar Base SAP"
                variant="primary"
                icon="upload"
                onPress={() => leaveTo(() => navigation.navigate('Import', { kind: 'sap' }))}
                style={styles.cardBtn}
                testID="setup-import-sap"
              />
            </Card>
          </>
        );
      case 'templates':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.cardTitle}>Modelos Excel</Text>
              <Text style={styles.bodyText}>
                Os modelos de romaneio e requisição são usados para gerar os arquivos .xlsx de cada documento. Eles
                podem ser conferidos ou substituídos depois em Modelos Excel.
              </Text>
              {TEMPLATE_KINDS.map(({ kind, label }) => (
                <View key={kind} style={styles.tplRow}>
                  <Text style={styles.tplLabel}>{label}</Text>
                  <Text style={[styles.tplStatus, templatesReady[kind] ? styles.tplOk : styles.tplMissing]}>
                    {templatesReady[kind] ? 'Pronto' : 'Ausente'}
                  </Text>
                </View>
              ))}
            </Card>
            <BigButton
              label="Abrir Modelos Excel"
              sublabel="Conferir etiquetas e restaurar padrão"
              variant="secondary"
              icon="doc"
              onPress={() => leaveTo(() => navigation.navigate('Templates'))}
              style={styles.rowBtn}
              testID="setup-open-templates"
            />
          </>
        );
      case 'defaults':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.cardTitle}>Origem padrão</Text>
              <Text style={styles.bodyText}>
                Novo documento de baixa ou transferência começa com: {originLabel}. Troque no passo Depósitos.
              </Text>
            </Card>
            <Card style={styles.card}>
              <Field
                label="Unidade padrão"
                value={defaultUnit}
                onChangeText={setDefaultUnit}
                onBlur={() => void persistSetting('default_unit', defaultUnit.trim())}
                placeholder="Ex.: UN"
                hint="Preenche a unidade de linhas novas. Pode ajustar em cada linha."
                autoCapitalize="characters"
                returnKeyType="done"
                testID="setup-default-unit"
              />
            </Card>
            <Card style={styles.card}>
              <Field
                label="Centro de custo / obra padrão"
                value={defaultCostCenter}
                onChangeText={setDefaultCostCenter}
                onBlur={() => void persistSetting('default_cost_center', defaultCostCenter.trim())}
                placeholder="Ex.: CC-100 ou Obra Norte"
                hint="Preenche o centro de custo de linhas novas. Pode ajustar em cada linha."
                returnKeyType="done"
                testID="setup-default-cc"
              />
            </Card>
          </>
        );
      case 'review':
        return (
          <>
            <Card style={styles.card}>
              <Text style={styles.cardTitle}>Confira antes de concluir</Text>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Seu nome</Text>
                <Text style={styles.reviewValue}>{userName.trim() || '—'}</Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Assinatura padrão</Text>
                <Text style={styles.reviewValue}>{sigExists ? 'Definida' : 'Sem assinatura (opcional)'}</Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Estoque</Text>
                <Text style={styles.reviewValue}>{stockCount} itens</Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Depósitos sob sua responsabilidade</Text>
                <Text style={styles.reviewValue}>
                  {managedLabeled.length > 0 ? managedLabeled.join(', ') : '—'}
                </Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Obras</Text>
                <Text style={styles.reviewValue}>
                  {sites.length > 0 ? sites.map((s) => s.name).join(', ') : 'Nenhuma (opcional)'}
                </Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Base SAP</Text>
                <Text style={styles.reviewValue}>{sapLog ? `${sapLog.rowCount} itens` : 'Não importada (opcional)'}</Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Modelos Excel</Text>
                <Text style={styles.reviewValue}>
                  {templatesReady.manifest && templatesReady.requisition ? 'Prontos' : 'Pendentes'}
                </Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Origem padrão</Text>
                <Text style={styles.reviewValue}>{originLabel}</Text>
              </View>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewKey}>Unidade / centro de custo padrão</Text>
                <Text style={styles.reviewValue}>
                  {[defaultUnit.trim(), defaultCostCenter.trim()].filter(Boolean).join(' · ') || '—'}
                </Text>
              </View>
            </Card>
            <Text style={styles.bodyText}>
              Ao concluir, o app abre o início. Tudo isso continua ajustável em Configurações.
            </Text>
          </>
        );
    }
  };

  const isWelcome = current.id === 'welcome';
  const isReview = current.id === 'review';
  const typingStep = current.id === 'name' || current.id === 'stock' || current.id === 'sites' || current.id === 'defaults';

  return (
    <>
      <Screen
        testID="setup-screen"
        keyboard={typingStep}
        footer={
          <View style={styles.footerRow}>
            {stepIndex > 0 ? (
              <BigButton
                label="Voltar"
                variant="secondary"
                icon="arrow-left"
                rightIcon={null}
                onPress={goBack}
                style={styles.footerBtn}
                testID="setup-back"
              />
            ) : null}
            {isReview ? (
              <BigButton
                label={busy ? 'Concluindo…' : 'Concluir configuração'}
                variant="primary"
                icon="check"
                rightIcon={null}
                loading={busy}
                disabled={busy}
                onPress={() => void goNext()}
                style={styles.footerBtn}
                testID="setup-finish"
              />
            ) : (
              <BigButton
                label={isWelcome ? 'Começar' : busy ? 'Salvando…' : 'Continuar'}
                variant="primary"
                rightIcon="arrow-right"
                loading={busy}
                disabled={busy}
                onPress={() => void goNext()}
                style={styles.footerBtn}
                testID={isWelcome ? 'setup-start' : 'setup-next'}
              />
            )}
          </View>
        }
      >
        <Header
          eyebrow="CONFIGURAÇÃO INICIAL"
          title={isWelcome ? 'Configuração inicial' : current.title}
          subtitle={isWelcome ? 'Primeiros passos neste aparelho' : `Passo ${stepIndex + 1} de ${SETUP_STEPS.length}`}
          onBack={fromSettings ? () => navigation.goBack() : undefined}
        />
        {loaded ? (
          <>
            <View style={styles.progressWrap}>
              <ProgressBar
                value={stepIndex / (SETUP_STEPS.length - 1)}
                label={`${current.stepLabel} · ${stepIndex + 1} de ${SETUP_STEPS.length}`}
              />
            </View>
            {renderStep()}
            {isWelcome && !fromSettings ? (
              <BigButton
                label="Configurar depois"
                variant="ghost"
                rightIcon={null}
                onPress={() => setAskSkip(true)}
                style={styles.laterBtn}
                testID="setup-later"
              />
            ) : null}
          </>
        ) : (
          <LoadingView label="Carregando configuração…" />
        )}
      </Screen>

      <Dialog
        visible={askSkip}
        title="Configurar depois?"
        message="Você vai direto para o início. A configuração inicial continua pendente e pode ser refeita depois em Configurações."
        icon="clock"
        confirmLabel="Ir para o início"
        cancelLabel="Continuar aqui"
        onConfirm={() => {
          setAskSkip(false);
          goHome();
        }}
        onCancel={() => setAskSkip(false)}
      />
      <Dialog
        visible={!!notice}
        title={notice?.title ?? ''}
        message={notice?.message ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setNotice(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { marginBottom: space.md },
  cardTitle: { fontSize: 22, fontWeight: '800', color: colors.ink, marginBottom: space.xs },
  welcomeTitle: { fontSize: 26, fontWeight: '900', color: colors.accentInk, marginBottom: space.sm },
  bodyText: { fontSize: 19, color: colors.inkSoft, lineHeight: 27, marginTop: space.xs },
  mutedText: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: space.sm },
  cardBtn: { marginTop: space.md },
  rowBtn: { marginBottom: space.md },
  progressWrap: { marginBottom: space.md },
  tagText: { fontSize: 18, color: colors.muted, fontWeight: '700' },
  footerRow: { flexDirection: 'row', gap: space.sm },
  footerBtn: { flex: 1 },
  laterBtn: { marginTop: space.xs, marginBottom: space.xl },
  sigWrap: {
    marginTop: space.md,
    borderWidth: 2,
    borderColor: colors.line,
    borderRadius: 12,
    backgroundColor: colors.surfaceAlt,
    padding: space.sm,
  },
  sigImage: { width: '100%', height: 120 },
  whCard: {
    marginTop: space.md,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  whHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  whName: { fontSize: 20, fontWeight: '800', color: colors.ink },
  whMeta: { fontSize: 17, color: colors.muted, marginTop: 2 },
  whSwitchLabel: { fontSize: 17, color: colors.muted, marginBottom: space.xs },
  issueBox: {
    marginTop: space.md,
    padding: space.sm,
    borderRadius: 12,
    backgroundColor: '#F7DED9',
    borderWidth: 1,
    borderColor: colors.danger,
  },
  issueText: { fontSize: 18, color: colors.dangerDark, lineHeight: 25, fontWeight: '700' },
  chipRow: { gap: space.sm, paddingVertical: space.xs, paddingRight: space.sm, marginTop: space.sm },
  listLine: { fontSize: 19, color: colors.ink, lineHeight: 28, marginTop: 4 },
  siteRow: { marginTop: 4 },
  siteCc: { fontSize: 17, color: colors.primary, lineHeight: 24, marginLeft: 14, marginTop: 2, fontWeight: '700' },
  siteCcWarn: { fontSize: 17, color: colors.danger, lineHeight: 24, marginLeft: 14, marginTop: 2, fontWeight: '700' },
  tplRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    marginTop: space.sm,
  },
  tplLabel: { fontSize: 19, fontWeight: '700', color: colors.ink, flex: 1 },
  tplStatus: { fontSize: 18, fontWeight: '800', fontFamily: mono },
  tplOk: { color: colors.primary },
  tplMissing: { color: colors.danger },
  reviewRow: {
    paddingVertical: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  reviewKey: { fontSize: 17, color: colors.muted, fontWeight: '700' },
  reviewValue: { fontSize: 20, color: colors.ink, fontWeight: '700', marginTop: 2 },
});
