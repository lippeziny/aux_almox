import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import * as Sharing from 'expo-sharing';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Chip, Dialog, EmptyState, Field, Header, LoadingView, Screen, SectionLabel } from '../ui/components';
import { colors, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import type { CostCenter, Site, Warehouse } from '../core/types';
import { buildSitesTableXlsx, sitesTableFileName } from '../core/exportSites';

type Props = NativeStackScreenProps<RootStackParamList, 'Sites'>;

export function SitesScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const [sites, setSites] = useState<Site[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareMsg, setShareMsg] = useState<string | null>(null);

  const [siteDialog, setSiteDialog] = useState<{
    site: Site | 'new' | null;
    name: string;
    ccCode: string;
    ccDescription: string;
    error: string | null;
  }>({ site: null, name: '', ccCode: '', ccDescription: '', error: null });
  const [removeSite, setRemoveSite] = useState<Site | null>(null);

  const [ccDialog, setCcDialog] = useState<{ siteId: number; cc: CostCenter | null; code: string; description: string; error: string | null } | null>(null);
  const [removeCc, setRemoveCc] = useState<CostCenter | null>(null);

  const [whDialog, setWhDialog] = useState<{ site: Site; name: string; selectedId: number | null; managed: boolean; error: string | null } | null>(null);

  const load = useCallback(async () => {
    const [s, c, w] = await Promise.all([repo.listSites(), repo.listCostCenters(), repo.listWarehouses(false, false)]);
    setSites(s);
    setCostCenters(c);
    setWarehouses(w);
    setLoaded(true);
  }, [repo]);
  useReloadOnFocus(load);

  const saveSite = async () => {
    const d = siteDialog;
    if (!d || !d.site || busy) return;
    const name = d.name.trim();
    if (!name) {
      setSiteDialog({ ...d, error: 'Informe o nome da obra.' });
      return;
    }
    setBusy(true);
    try {
      if (d.site === 'new') await repo.addSite(name);
      else await repo.renameSite(d.site.id, name);
      setSiteDialog({ site: null, name: '', ccCode: '', ccDescription: '', error: null });
      await load();
    } catch (err) {
      setSiteDialog({ ...d, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const deleteSite = async () => {
    if (!removeSite || busy) return;
    setBusy(true);
    try {
      await repo.deleteSite(removeSite.id);
      setRemoveSite(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveCc = async () => {
    const d = ccDialog;
    if (!d || busy) return;
    const code = d.code.trim();
    if (!code) {
      setCcDialog({ ...d, error: 'Informe o código do centro de custo.' });
      return;
    }
    setBusy(true);
    try {
      if (d.cc) await repo.updateCostCenter(d.cc.id, { code, description: d.description, siteId: d.siteId });
      else await repo.addCostCenterFull({ siteId: d.siteId, code, description: d.description });
      setCcDialog(null);
      await load();
    } catch (err) {
      setCcDialog({ ...d, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const deleteCc = async () => {
    if (!removeCc || busy) return;
    setBusy(true);
    try {
      await repo.deleteCostCenter(removeCc.id);
      setRemoveCc(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveWarehouse = async () => {
    const d = whDialog;
    if (!d || busy) return;
    setBusy(true);
    try {
      if (d.selectedId !== null) {
        await repo.setWarehouseSite(d.selectedId, d.site.id);
        await repo.setWarehouseManaged(d.selectedId, d.managed);
      } else {
        const name = d.name.trim();
        if (!name) throw new Error('Escolha um depósito existente ou digite o nome de um novo depósito.');
        await repo.addWarehouse(name, { siteId: d.site.id, managed: d.managed });
      }
      setWhDialog(null);
      await load();
    } catch (err) {
      setWhDialog({ ...d, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const unlinkWarehouse = async (w: Warehouse) => {
    if (busy) return;
    setBusy(true);
    try {
      await repo.setWarehouseSite(w.id, null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const downloadTable = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const bytes = buildSitesTableXlsx(sites, costCenters, warehouses);
      const fileName = sitesTableFileName();
      const filePath = `generated/${fileName}`;
      await fs.write(filePath, bytes);
      if (!(await Sharing.isAvailableAsync())) {
        setShareMsg(`Tabela salva em ${filePath}, mas o compartilhamento não está disponível neste aparelho.`);
        return;
      }
      await Sharing.shareAsync(fs.uri(filePath), {
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        dialogTitle: 'Compartilhar tabela de obras, centros de custo e depósitos',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const unlinked = warehouses.filter((w) => w.siteId === null);

  return (
    <>
      <Screen testID="sites-screen">
        <Header
          eyebrow="CONFIGURAÇÕES"
          title="Obras, centros de custo e depósitos"
          subtitle="Organize as obras, os centros de custo e os depósitos ligados a cada obra"
          onBack={() => navigation.goBack()}
        />
        <BigButton
          label="Baixar tabela"
          sublabel="Gera uma planilha com obras, centros de custo e depósitos"
          icon="save"
          rightIcon={null}
          variant="secondary"
          disabled={busy || !loaded}
          onPress={() => void downloadTable()}
          style={styles.topBtn}
          testID="download-sites-table"
        />
        <BigButton
          label="Nova obra"
          icon="plus"
          rightIcon={null}
          variant="primary"
          onPress={() => setSiteDialog({ site: 'new', name: '', ccCode: '', ccDescription: '', error: null })}
          style={styles.topBtn}
          testID="add-site"
        />
        {!loaded ? (
          <LoadingView label="Carregando cadastros…" />
        ) : sites.length === 0 ? (
          <EmptyState
            icon="doc"
            title="Nenhuma obra cadastrada"
            message="Cadastre uma obra para organizar centros de custo, depósitos e o modo de solicitante por obra."
          />
        ) : (
          sites.map((site) => {
            const ccs = costCenters.filter((c) => c.siteId === site.id);
            const whs = warehouses.filter((w) => w.siteId === site.id);
            return (
              <Card key={site.id} style={styles.card}>
                <Text style={styles.siteName}>{site.name}</Text>
                <View style={styles.actions}>
                  <BigButton
                    label="Renomear"
                    icon="edit"
                    rightIcon={null}
                    variant="secondary"
                    onPress={() => setSiteDialog({ site, name: site.name, ccCode: '', ccDescription: '', error: null })}
                    style={styles.action}
                  />
                  <BigButton
                    label="Excluir"
                    icon="trash"
                    rightIcon={null}
                    variant="secondary"
                    onPress={() => setRemoveSite(site)}
                    style={styles.action}
                  />
                </View>

                <SectionLabel>Centros de custo</SectionLabel>
                {ccs.length === 0 ? (
                  <Text style={styles.emptyText}>Nenhum centro de custo ligado a esta obra.</Text>
                ) : (
                  ccs.map((cc) => (
                    <View key={cc.id} style={styles.rowItem}>
                      <View style={styles.rowText}>
                        <Text style={styles.itemTitle}>{cc.code}</Text>
                        {cc.description ? <Text style={styles.itemSub}>{cc.description}</Text> : null}
                      </View>
                      <BigButton
                        label="Editar"
                        icon="edit"
                        rightIcon={null}
                        variant="secondary"
                        onPress={() => setCcDialog({ siteId: site.id, cc, code: cc.code, description: cc.description, error: null })}
                        style={styles.miniBtn}
                      />
                      <BigButton
                        label="Excluir"
                        icon="trash"
                        rightIcon={null}
                        variant="secondary"
                        onPress={() => setRemoveCc(cc)}
                        style={styles.miniBtn}
                      />
                    </View>
                  ))
                )}
                <BigButton
                  label="Adicionar centro de custo"
                  icon="plus"
                  rightIcon={null}
                  variant="secondary"
                  onPress={() => setCcDialog({ siteId: site.id, cc: null, code: '', description: '', error: null })}
                  style={styles.innerBtn}
                />

                <SectionLabel>Depósitos da obra</SectionLabel>
                {whs.length === 0 ? (
                  <Text style={styles.emptyText}>Nenhum depósito ligado a esta obra.</Text>
                ) : (
                  whs.map((w) => (
                    <View key={w.id} style={styles.rowItem}>
                      <View style={styles.rowText}>
                        <Text style={styles.itemTitle}>{w.name}</Text>
                        <Text style={styles.itemSub}>
                          {w.source === 'manual' ? 'Cadastrado manualmente' : 'Importado da planilha'} ·{' '}
                          {w.managed ? 'Sob responsabilidade (controla estoque)' : 'Fora da responsabilidade'}
                        </Text>
                      </View>
                      <BigButton
                        label="Desligar"
                        icon="close"
                        rightIcon={null}
                        variant="secondary"
                        onPress={() => void unlinkWarehouse(w)}
                        style={styles.miniBtn}
                      />
                    </View>
                  ))
                )}
                <BigButton
                  label="Ligar ou cadastrar depósito"
                  icon="plus"
                  rightIcon={null}
                  variant="secondary"
                  onPress={() => setWhDialog({ site, name: '', selectedId: null, managed: true, error: null })}
                  style={styles.innerBtn}
                />
              </Card>
            );
          })
        )}
        {loaded && unlinked.length > 0 ? (
          <>
            <SectionLabel>Depósitos sem obra</SectionLabel>
            <Card tone="flat">
              {unlinked.map((w) => (
                <Text key={w.id} style={styles.unlinkedText}>
                  {w.name} · {w.source === 'manual' ? 'Manual' : 'Importado'} ·{' '}
                  {w.managed ? 'Sob responsabilidade' : 'Fora da responsabilidade'}
                </Text>
              ))}
              <Text style={styles.emptyText}>
                Use “Ligar ou cadastrar depósito” em uma obra para vincular um destes depósitos.
              </Text>
            </Card>
          </>
        ) : null}
      </Screen>

      <Dialog
        visible={!!siteDialog.site}
        title={siteDialog.site === 'new' ? 'Nova obra' : 'Renomear obra'}
        message="A obra agrupa centros de custo e depósitos e aparece como opção de solicitante."
        icon={siteDialog.site === 'new' ? 'plus' : 'edit'}
        confirmLabel={busy ? 'Salvando…' : 'Salvar'}
        cancelLabel="Cancelar"
        onConfirm={() => void saveSite()}
        onCancel={() => { if (!busy) setSiteDialog({ site: null, name: '', ccCode: '', ccDescription: '', error: null }); }}
      >
        <Field
          label="Nome da obra"
          value={siteDialog.name}
          onChangeText={(t) => setSiteDialog((d) => ({ ...d, name: t, error: null }))}
          placeholder="Ex.: Obra Norte"
          error={siteDialog.error ?? undefined}
          autoFocus
        />
      </Dialog>

      <Dialog
        visible={!!ccDialog}
        title={ccDialog?.cc ? 'Editar centro de custo' : 'Novo centro de custo'}
        message="Cada centro de custo pertence a uma obra. O código é o que aparece no Excel."
        icon={ccDialog?.cc ? 'edit' : 'plus'}
        confirmLabel={busy ? 'Salvando…' : 'Salvar'}
        cancelLabel="Cancelar"
        onConfirm={() => void saveCc()}
        onCancel={() => { if (!busy) setCcDialog(null); }}
      >
        <Field
          label="Código do centro de custo *"
          value={ccDialog?.code ?? ''}
          onChangeText={(t) => setCcDialog((d) => (d ? { ...d, code: t, error: null } : d))}
          placeholder="Ex.: 29.10.38"
          error={ccDialog?.error ?? undefined}
          autoFocus
        />
        <Field
          label="Descrição (opcional)"
          value={ccDialog?.description ?? ''}
          onChangeText={(t) => setCcDialog((d) => (d ? { ...d, description: t, error: null } : d))}
          placeholder="Ex.: Reforma do bloco A"
        />
      </Dialog>

      <Dialog
        visible={!!whDialog}
        title="Ligar ou cadastrar depósito"
        message={whDialog ? `Obra: ${whDialog.site.name}. Um depósito pode pertencer a no máximo uma obra.` : ''}
        icon="warehouse"
        confirmLabel={busy ? 'Salvando…' : 'Salvar'}
        cancelLabel="Cancelar"
        onConfirm={() => void saveWarehouse()}
        onCancel={() => { if (!busy) setWhDialog(null); }}
      >
        <Text style={styles.dialogLabel}>Escolher depósito existente</Text>
        <View style={styles.chips}>
          {warehouses.filter((w) => w.siteId === null).map((w) => (
            <Chip
              key={w.id}
              label={w.name}
              selected={whDialog?.selectedId === w.id}
              onPress={() => setWhDialog((d) => (d ? { ...d, selectedId: d.selectedId === w.id ? null : w.id, error: null } : d))}
            />
          ))}
        </View>
        <Field
          label="Ou cadastrar novo depósito manual"
          value={whDialog?.name ?? ''}
          onChangeText={(t) => setWhDialog((d) => (d ? { ...d, name: t, selectedId: null, error: null } : d))}
          placeholder="Ex.: Depósito da Obra Norte"
        />
        <View style={styles.chips}>
          <Chip
            label="Sob responsabilidade (controla estoque)"
            selected={!!whDialog?.managed}
            onPress={() => setWhDialog((d) => (d ? { ...d, managed: !d.managed } : d))}
          />
        </View>
        {whDialog?.error ? <Text style={styles.dialogError}>{whDialog.error}</Text> : null}
      </Dialog>

      <Dialog
        visible={!!removeSite}
        title="Excluir obra?"
        message={`Os centros de custo e depósitos ligados a "${removeSite?.name ?? ''}" serão desligados, sem apagar os cadastros. Operações salvas não mudam.`}
        icon="trash"
        confirmVariant="danger"
        confirmLabel={busy ? 'Excluindo…' : 'Excluir obra'}
        cancelLabel="Cancelar"
        onConfirm={() => void deleteSite()}
        onCancel={() => { if (!busy) setRemoveSite(null); }}
      />

      <Dialog
        visible={!!removeCc}
        title="Excluir centro de custo?"
        message={`Remover "${removeCc?.code ?? ''}" das sugestões? Operações já salvas não mudam.`}
        icon="trash"
        confirmVariant="danger"
        confirmLabel={busy ? 'Excluindo…' : 'Excluir'}
        cancelLabel="Cancelar"
        onConfirm={() => void deleteCc()}
        onCancel={() => { if (!busy) setRemoveCc(null); }}
      />

      <Dialog
        visible={!!error || !!shareMsg}
        title={error ? 'Não foi possível concluir' : 'Tabela gerada'}
        message={error ?? shareMsg ?? ''}
        icon={error ? 'alert' : 'check'}
        confirmLabel="Entendi"
        onConfirm={() => { setError(null); setShareMsg(null); }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  topBtn: { marginBottom: space.sm },
  card: { marginBottom: space.md },
  siteName: { fontSize: 24, fontWeight: '900', color: colors.ink, marginBottom: space.sm },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
  rowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingVertical: space.xs,
  },
  rowText: { flex: 1 },
  itemTitle: { fontSize: 19, fontWeight: '800', color: colors.ink },
  itemSub: { fontSize: 18, color: colors.muted, lineHeight: 24 },
  miniBtn: { paddingHorizontal: space.xs },
  innerBtn: { marginTop: space.sm },
  emptyText: { fontSize: 18, color: colors.muted, lineHeight: 25 },
  unlinkedText: { fontSize: 18, color: colors.inkSoft, lineHeight: 26 },
  dialogLabel: { fontSize: 18, fontWeight: '700', color: colors.ink, marginBottom: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginBottom: space.sm },
  dialogError: { fontSize: 18, color: colors.danger, fontWeight: '700', marginTop: space.xs },
});
