import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { File } from 'expo-file-system';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { downloadExampleTemplate, restoreDefaultTemplate } from '../services/runtime';
import { parseWorkbook } from '../core/xlsx/reader';
import {
  analyzeTemplate,
  defaultHeaderValues,
  fillTemplate,
  sampleContext,
  type HeaderValues,
} from '../core/xlsx/labels';
import { BigButton, Card, Chip, Dialog, Field, Header, LoadingView, Screen, Toast } from '../ui/components';
import { useReloadOnFocus, useToast } from '../ui/hooks';
import { colors, mono, space } from '../theme';
import type { CustomTemplate, DocTemplate, TemplateKind, TemplateLabels } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Templates'>;

const KIND_INFO: Record<TemplateKind, { title: string; description: string }> = {
  requisition: {
    title: 'Baixa / Transferência (Requisição interna)',
    description: 'Usado pela baixa e pela transferência de estoque.',
  },
  manifest: {
    title: 'Romaneio (Transferência fora de estoque)',
    description: 'Usado pelo romaneio de entrega fora de estoque.',
  },
};

interface ImportDraft {
  kind: TemplateKind;
  name: string;
  filePath: string;
  bytes: Uint8Array;
  labels: TemplateLabels;
  headers: HeaderValues;
}

export function TemplatesScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const { toast, notify, clear } = useToast();
  const [templates, setTemplates] = useState<Partial<Record<TemplateKind, DocTemplate | null>>>({});
  const [pathOk, setPathOk] = useState<Partial<Record<TemplateKind, boolean>>>({});
  const [customs, setCustoms] = useState<CustomTemplate[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<TemplateKind | null>(null);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [importDraft, setImportDraft] = useState<ImportDraft | null>(null);
  const [headerDialog, setHeaderDialog] = useState<{
    kind: TemplateKind;
    customId: number | null;
    name: string;
    headers: HeaderValues;
    error: string | null;
  } | null>(null);
  const [removeCustom, setRemoveCustom] = useState<CustomTemplate | null>(null);
  const [addKind, setAddKind] = useState<TemplateKind | null>(null);
  const [addDialogOpen, setAddDialogOpen] = useState(false);

  const load = useCallback(async () => {
    const [req, man, cus] = await Promise.all([
      repo.getTemplate('requisition'),
      repo.getTemplate('manifest'),
      repo.listCustomTemplates(),
    ]);
    const okReq = req ? await fs.exists(req.filePath) : false;
    const okMan = man ? await fs.exists(man.filePath) : false;
    setTemplates({ requisition: req, manifest: man });
    setPathOk({ requisition: okReq, manifest: okMan });
    setCustoms(cus);
    setLoaded(true);
  }, [repo, fs]);
  useReloadOnFocus(load);

  const activeHeaders = (tpl: DocTemplate | null | undefined, kind: TemplateKind): HeaderValues => {
    const def = defaultHeaderValues(kind);
    try {
      const parsed = JSON.parse(tpl?.headerValuesJson || '{}') as HeaderValues;
      return {
        codigo_formulario: parsed.codigo_formulario || def.codigo_formulario,
        revisao: parsed.revisao || def.revisao,
        data_emissao: parsed.data_emissao || def.data_emissao,
      };
    } catch {
      return def;
    }
  };

  const confirmRestore = async () => {
    const kind = restoring;
    if (!kind || busy) return;
    setBusy('restore');
    try {
      await restoreDefaultTemplate(repo, fs, kind);
      setRestoring(null);
      await load();
      notify('Modelo padrão com etiquetas restaurado.', 'success');
    } catch (err) {
      setRestoring(null);
      setError({ title: 'Não foi possível restaurar', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const importTemplate = async (kind: TemplateKind) => {
    if (busy) return;
    setBusy('import');
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || !result.assets || result.assets.length === 0) return;
      const asset = result.assets[0];
      let bytes: Uint8Array;
      try {
        bytes = await new File(asset.uri).bytes();
      } catch {
        throw new Error('Não foi possível ler o arquivo escolhido.');
      }
      try {
        parseWorkbook(bytes);
      } catch {
        throw new Error('O arquivo escolhido não é uma planilha .xlsx válida.');
      }
      const labels = analyzeTemplate(bytes);
      const headers = defaultHeaderValues(kind);
      setImportDraft({
        kind,
        name: asset.name?.replace(/\.xlsx$/i, '') || 'Modelo personalizado',
        filePath: asset.uri,
        bytes,
        labels,
        headers,
      });
    } catch (err) {
      setError({ title: 'Não foi possível usar o arquivo', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const testDraft = async (draft: ImportDraft) => {
    if (busy) return;
    setBusy('test');
    try {
      const ctx = sampleContext();
      ctx.headerValues = { ...defaultHeaderValues(draft.kind), ...draft.headers };
      ctx.requesterMode = 'text';
      ctx.requesterText = 'Maria Souza';
      ctx.requesterSignature = null;
      ctx.clerkSignature = null;
      ctx.authorizerSignature = null;
      const bytes = fillTemplate(draft.bytes, ctx);
      const path = `generated/exemplos/teste_modelo_${draft.kind}.xlsx`;
      await fs.write(path, bytes);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fs.uri(path), {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dialogTitle: 'Testar modelo com dados de exemplo',
        });
      } else {
        notify('Arquivo de teste gerado, mas o compartilhamento não está disponível.', 'info');
      }
    } catch (err) {
      setError({ title: 'Falha no teste do modelo', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const saveDraft = async () => {
    const draft = importDraft;
    if (!draft || busy) return;
    setBusy('save');
    try {
      const now = new Date();
      const stamp = now.toISOString().replace(/[:.]/g, '-');
      const customPath = `templates/custom_${draft.kind}_${stamp}.xlsx`;
      await fs.write(customPath, draft.bytes);
      const headerJson = JSON.stringify({
        codigo_formulario: draft.headers.codigo_formulario ?? '',
        revisao: draft.headers.revisao ?? '',
        data_emissao: draft.headers.data_emissao ?? '',
      });
      const created = await repo.addCustomTemplate({
        kind: draft.kind,
        name: draft.name.trim() || 'Modelo personalizado',
        filePath: customPath,
        tagsJson: JSON.stringify(draft.labels),
        headerValuesJson: headerJson,
        signatureBoxesJson: '',
      });
      await repo.upsertTemplate(draft.kind, customPath, JSON.stringify({ custom: true, customTemplateId: created.id }), headerJson, '');
      setImportDraft(null);
      await load();
      notify('Modelo com etiquetas salvo e ativado.', 'success');
    } catch (err) {
      setImportDraft({ ...draft, labels: draft.labels });
      setError({ title: 'Não foi possível salvar o modelo', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const useCustom = async (t: CustomTemplate) => {
    if (busy) return;
    setBusy(`use-${t.id}`);
    try {
      if (!(await fs.exists(t.filePath))) throw new Error('O arquivo deste modelo não foi encontrado no aparelho.');
      await repo.upsertTemplate(t.kind, t.filePath, JSON.stringify({ custom: true, customTemplateId: t.id }), t.headerValuesJson || '{}', t.signatureBoxesJson || '');
      await load();
      notify(`Modelo "${t.name}" ativado.`, 'success');
    } catch (err) {
      setError({ title: 'Não foi possível usar o modelo', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const saveHeaders = async () => {
    const d = headerDialog;
    if (!d || busy) return;
    setBusy('headers');
    try {
      const json = JSON.stringify({
        codigo_formulario: d.headers.codigo_formulario ?? '',
        revisao: d.headers.revisao ?? '',
        data_emissao: d.headers.data_emissao ?? '',
      });
      await repo.updateTemplateHeaders(d.kind, json);
      if (d.customId !== null) await repo.updateCustomTemplate(d.customId, { headerValuesJson: json });
      setHeaderDialog(null);
      await load();
      notify('Valores de cabeçalho atualizados. Os próximos arquivos usarão os novos valores.', 'success');
    } catch (err) {
      setHeaderDialog({ ...d, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const deleteCustom = async () => {
    const t = removeCustom;
    if (!t || busy) return;
    setBusy('delete');
    try {
      const active = templates[t.kind];
      await repo.deleteCustomTemplate(t.id);
      if (active?.filePath === t.filePath) await restoreDefaultTemplate(repo, fs, t.kind);
      try {
        await fs.remove(t.filePath);
      } catch {
        // arquivo já ausente
      }
      setRemoveCustom(null);
      await load();
      notify('Modelo personalizado excluído.', 'info');
    } catch (err) {
      setRemoveCustom(null);
      setError({ title: 'Não foi possível excluir', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const downloadExample = async (kind: TemplateKind) => {
    if (busy) return;
    setBusy(`example-${kind}`);
    try {
      const res = await downloadExampleTemplate(kind, fs);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fs.uri(res.filePath), {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dialogTitle: 'Baixar modelo de exemplo com etiquetas',
        });
      } else {
        notify(`Exemplo salvo em ${res.filePath}.`, 'info');
      }
    } catch (err) {
      setError({ title: 'Não foi possível gerar o exemplo', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const downloadAllExamples = async () => {
    if (busy) return;
    setBusy('examples');
    try {
      for (const kind of ['requisition', 'manifest'] as TemplateKind[]) {
        const res = await downloadExampleTemplate(kind, fs);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(fs.uri(res.filePath), {
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            dialogTitle: res.fileName,
          });
        }
      }
    } catch (err) {
      setError({ title: 'Não foi possível gerar os exemplos', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const draft = importDraft;

  return (
    <>
      <Screen testID="templates-screen">
        <Header
          eyebrow="CONFIGURAÇÕES"
          title="Modelos Excel"
          subtitle="Modelos com etiquetas para gerar os formulários"
          onBack={() => navigation.goBack()}
        />
        {!loaded ? (
          <LoadingView label="Carregando modelos…" />
        ) : (
          <>
            <Card tone="flat" style={styles.info}>
              <Text style={styles.infoText}>
                Os modelos usam etiquetas como {'{descricao}'} e {'{qtd}'} em qualquer célula ou aba. O app substitui
                apenas as etiquetas e preserva o restante do layout. Os modelos que já vêm com o app também usam etiquetas.
              </Text>
            </Card>
            <BigButton
              label="Etiquetas disponíveis"
              sublabel="Veja, copie e teste exemplos das etiquetas aceitas"
              icon="list"
              rightIcon={null}
              variant="primary"
              onPress={() => navigation.navigate('LabelsList')}
              style={styles.topBtn}
              testID="open-labels-list"
            />
            <BigButton
              label="Adicionar modelo personalizado"
              sublabel="Escolha o tipo e um arquivo .xlsx com etiquetas"
              icon="upload"
              rightIcon={null}
              variant="primary"
              disabled={busy !== null}
              onPress={() => { setAddKind(null); setAddDialogOpen(true); }}
              style={styles.topBtn}
              testID="add-custom-template"
            />
            <BigButton
              label="Baixar modelos de exemplo com etiquetas"
              sublabel="Baixa os dois exemplos (Requisição e Romaneio)"
              icon="save"
              rightIcon={null}
              variant="secondary"
              loading={busy === 'examples'}
              disabled={busy !== null}
              onPress={() => void downloadAllExamples()}
              style={styles.topBtn}
              testID="download-examples"
            />

            {(Object.keys(KIND_INFO) as TemplateKind[]).map((kind) => {
              const tpl = templates[kind];
              const ok = !!tpl && !!pathOk[kind];
              const info = KIND_INFO[kind];
              const kindCustoms = customs.filter((c) => c.kind === kind);
              const headers = activeHeaders(tpl, kind);
              return (
                <Card key={kind} style={styles.card}>
                  <Text style={styles.title}>{info.title}</Text>
                  <Text style={styles.desc}>{info.description}</Text>
                  <Text style={[styles.status, !ok && { color: colors.danger }]}>
                    {!tpl
                      ? 'Nenhum modelo configurado'
                      : ok
                        ? `Modelo ativo pronto${tpl.cellMappingJson.includes('"custom":true') ? ' (personalizado)' : ' (embutido com etiquetas)'}`
                        : 'Arquivo do modelo não encontrado'}
                  </Text>
                  <Text style={styles.headerPreview}>
                    Cabeçalho atual: {headers.codigo_formulario || '—'} · Revisão {headers.revisao || '—'} · Emissão{' '}
                    {headers.data_emissao || '—'}
                  </Text>
                  <BigButton
                    label="Editar valores de cabeçalho"
                    sublabel="Código do formulário, revisão e data de emissão"
                    variant="secondary"
                    icon="edit"
                    rightIcon={null}
                    disabled={busy !== null}
                    onPress={() =>
                      setHeaderDialog({ kind, customId: null, name: info.title, headers: { ...headers }, error: null })
                    }
                    style={styles.btn}
                  />
                  <BigButton
                    label="Ajustar posição das assinaturas"
                    sublabel="Defina onde cada assinatura aparece no campo"
                    variant="secondary"
                    icon="signature"
                    rightIcon={null}
                    disabled={busy !== null || !ok}
                    onPress={() => navigation.navigate('SignatureLayout', { kind })}
                    style={styles.btn}
                    testID={`signature-layout-${kind}`}
                  />
                  <BigButton
                    label="Importar modelo com etiquetas…"
                    sublabel="Escolher um arquivo .xlsx com etiquetas"
                    variant="secondary"
                    icon="upload"
                    rightIcon={null}
                    loading={busy === 'import'}
                    disabled={busy !== null}
                    onPress={() => void importTemplate(kind)}
                    style={styles.btn}
                  />
                  <BigButton
                    label="Baixar exemplo com etiquetas"
                    sublabel={`Exemplo de ${kind === 'manifest' ? 'romaneio' : 'requisição'}`}
                    variant="secondary"
                    icon="save"
                    rightIcon={null}
                    loading={busy === `example-${kind}`}
                    disabled={busy !== null}
                    onPress={() => void downloadExample(kind)}
                    style={styles.btn}
                  />
                  <BigButton
                    label="Restaurar padrão"
                    sublabel="Voltar ao modelo com etiquetas que veio com o app"
                    variant="secondary"
                    icon="undo"
                    rightIcon={null}
                    disabled={busy !== null}
                    onPress={() => setRestoring(kind)}
                    style={styles.btn}
                  />
                  {kindCustoms.length > 0 ? (
                    <View style={styles.customList}>
                      <Text style={styles.customTitle}>Modelos personalizados</Text>
                      {kindCustoms.map((c) => {
                        const active = tpl?.filePath === c.filePath;
                        return (
                          <View key={c.id} style={styles.customRow}>
                            <Text style={styles.customName}>{c.name}{active ? ' · ativo' : ''}</Text>
                            <View style={styles.customActions}>
                              <BigButton
                                label={active ? 'Ativo' : 'Usar'}
                                icon="check"
                                rightIcon={null}
                                variant="secondary"
                                disabled={active || busy !== null}
                                onPress={() => void useCustom(c)}
                                style={styles.customBtn}
                              />
                              <BigButton
                                label="Cabeçalho"
                                icon="edit"
                                rightIcon={null}
                                variant="secondary"
                                disabled={busy !== null}
                                onPress={() => {
                                  let h = defaultHeaderValues(kind);
                                  try {
                                    h = { ...h, ...(JSON.parse(c.headerValuesJson || '{}') as HeaderValues) };
                                  } catch {
                                    // usa padrão
                                  }
                                  setHeaderDialog({ kind, customId: c.id, name: c.name, headers: h, error: null });
                                }}
                                style={styles.customBtn}
                              />
                              <BigButton
                                label="Posição"
                                icon="signature"
                                rightIcon={null}
                                variant="secondary"
                                disabled={busy !== null}
                                onPress={() => navigation.navigate('SignatureLayout', { kind, customId: c.id })}
                                style={styles.customBtn}
                              />
                              <BigButton
                                label="Excluir"
                                icon="trash"
                                rightIcon={null}
                                variant="secondary"
                                disabled={busy !== null}
                                onPress={() => setRemoveCustom(c)}
                                style={styles.customBtn}
                              />
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </Card>
              );
            })}
          </>
        )}
      </Screen>

      {draft ? (
        <Dialog
          visible
          title="Modelo com etiquetas"
          message={`Tipo: ${draft.kind === 'manifest' ? 'Romaneio' : 'Baixa / Transferência'}. Confira as etiquetas e os valores de cabeçalho antes de salvar.`}
          icon="doc"
          confirmLabel={busy === 'save' ? 'Salvando…' : 'Salvar e usar'}
          cancelLabel="Cancelar"
          onConfirm={() => void saveDraft()}
          onCancel={() => { if (!busy) setImportDraft(null); }}
        >
          <ScrollView style={styles.dialogScroll} keyboardShouldPersistTaps="handled">
            <Field
              label="Nome do modelo"
              value={draft.name}
              onChangeText={(t) => setImportDraft((d) => (d ? { ...d, name: t } : d))}
              placeholder="Ex.: Requisição Obra Norte"
            />
            <Text style={styles.dialogLabel}>Etiquetas reconhecidas</Text>
            <Text style={styles.tagList}>
              {draft.labels.recognized.length > 0
                ? draft.labels.recognized.map((t) => `{${t}}`).join('  ')
                : 'Nenhuma etiqueta reconhecida encontrada.'}
            </Text>
            {!draft.labels.hasItemTags ? (
              <Text style={styles.warning}>Atenção: o modelo não tem etiquetas de linha de item (como {'{descricao}'} ou {'{qtd}'}). As linhas de itens não serão preenchidas.</Text>
            ) : null}
            {draft.labels.unknown.length > 0 ? (
              <View style={styles.warningBox}>
                <Text style={styles.warningTitle}>Etiquetas desconhecidas (ficarão vazias):</Text>
                {draft.labels.unknown.map((u) => (
                  <Text key={u.tag} style={styles.warning}>
                    {`{${u.tag}}`}{u.suggestion ? ` — você quis dizer {${u.suggestion}}?` : ' — sem sugestão'}
                  </Text>
                ))}
              </View>
            ) : null}
            {draft.labels.signatureWarnings.length > 0 ? (
              <View style={styles.warningBox}>
                <Text style={styles.warningTitle}>Avisos de assinatura:</Text>
                {draft.labels.signatureWarnings.map((w) => (
                  <Text key={w} style={styles.warning}>{w}</Text>
                ))}
              </View>
            ) : null}
            <BigButton
              label="Etiquetas disponíveis"
              sublabel="Lista completa com exemplos animados"
              icon="list"
              rightIcon={null}
              variant="secondary"
              disabled={busy !== null}
              onPress={() => navigation.navigate('LabelsList')}
              style={styles.btn}
            />
            <BigButton
              label="Testar com dados de exemplo"
              sublabel="Gera um arquivo de teste para abrir"
              icon="eye"
              rightIcon={null}
              variant="secondary"
              loading={busy === 'test'}
              disabled={busy !== null}
              onPress={() => void testDraft(draft)}
              style={styles.btn}
            />
            <Text style={styles.dialogLabel}>Valores de cabeçalho</Text>
            <Field
              label="Código do formulário"
              value={draft.headers.codigo_formulario ?? ''}
              onChangeText={(t) => setImportDraft((d) => (d ? { ...d, headers: { ...d.headers, codigo_formulario: t } } : d))}
              placeholder="Ex.: FOR-ALM-012"
            />
            <Field
              label="Revisão"
              value={draft.headers.revisao ?? ''}
              onChangeText={(t) => setImportDraft((d) => (d ? { ...d, headers: { ...d.headers, revisao: t } } : d))}
              placeholder="Ex.: 001"
            />
            <Field
              label="Data de emissão"
              value={draft.headers.data_emissao ?? ''}
              onChangeText={(t) => setImportDraft((d) => (d ? { ...d, headers: { ...d.headers, data_emissao: t } } : d))}
              placeholder="dd/mm/aaaa"
            />
          </ScrollView>
        </Dialog>
      ) : null}

      <Dialog
        visible={addDialogOpen}
        title="Adicionar modelo personalizado"
        message="Escolha o tipo do modelo. Você poderá conferir as etiquetas, testar e salvar antes de ativar."
        icon="upload"
        confirmLabel={busy === 'import' ? 'Abrindo arquivo…' : 'Escolher arquivo .xlsx'}
        cancelLabel="Cancelar"
        onConfirm={() => {
          if (busy || !addKind) return;
          const kind = addKind;
          setAddDialogOpen(false);
          void importTemplate(kind);
        }}
        onCancel={() => { if (!busy) setAddDialogOpen(false); }}
      >
        <Text style={styles.dialogLabel}>Tipo do modelo</Text>
        <View style={styles.kindChips}>
          <Chip
            label="Baixa / Transferência (Requisição)"
            selected={addKind === 'requisition'}
            onPress={() => setAddKind('requisition')}
          />
          <Chip
            label="Romaneio (fora de estoque)"
            selected={addKind === 'manifest'}
            onPress={() => setAddKind('manifest')}
          />
        </View>
        {!addKind ? <Text style={styles.warning}>Escolha o tipo do modelo para continuar.</Text> : null}
      </Dialog>

      <Dialog
        visible={!!headerDialog}
        title="Valores de cabeçalho"
        message={headerDialog ? `Modelo: ${headerDialog.name}. As mudanças valem para os próximos arquivos gerados; operações antigas mantêm o cabeçalho salvo.` : ''}
        icon="edit"
        confirmLabel={busy === 'headers' ? 'Salvando…' : 'Salvar'}
        cancelLabel="Cancelar"
        onConfirm={() => void saveHeaders()}
        onCancel={() => { if (!busy) setHeaderDialog(null); }}
      >
        <Field
          label="Código do formulário"
          value={headerDialog?.headers.codigo_formulario ?? ''}
          onChangeText={(t) => setHeaderDialog((d) => (d ? { ...d, headers: { ...d.headers, codigo_formulario: t }, error: null } : d))}
          placeholder="Ex.: FOR-ALM-012"
        />
        <Field
          label="Revisão"
          value={headerDialog?.headers.revisao ?? ''}
          onChangeText={(t) => setHeaderDialog((d) => (d ? { ...d, headers: { ...d.headers, revisao: t }, error: null } : d))}
          placeholder="Ex.: 001"
        />
        <Field
          label="Data de emissão"
          value={headerDialog?.headers.data_emissao ?? ''}
          onChangeText={(t) => setHeaderDialog((d) => (d ? { ...d, headers: { ...d.headers, data_emissao: t }, error: null } : d))}
          placeholder="dd/mm/aaaa"
        />
        {headerDialog?.error ? <Text style={styles.warning}>{headerDialog.error}</Text> : null}
      </Dialog>

      <Dialog
        visible={!!restoring}
        title="Restaurar modelo padrão?"
        message="O modelo ativo será substituído pelo modelo com etiquetas que veio com o app. Os documentos já gerados não mudam."
        icon="undo"
        confirmLabel={busy === 'restore' ? 'Restaurando…' : 'Restaurar'}
        cancelLabel="Cancelar"
        onConfirm={() => void confirmRestore()}
        onCancel={() => { if (busy !== 'restore') setRestoring(null); }}
      />

      <Dialog
        visible={!!removeCustom}
        title="Excluir modelo personalizado?"
        message={`Remover "${removeCustom?.name ?? ''}"? Se ele estiver ativo, o modelo padrão será restaurado. Documentos já gerados não mudam.`}
        icon="trash"
        confirmVariant="danger"
        confirmLabel={busy === 'delete' ? 'Excluindo…' : 'Excluir'}
        cancelLabel="Cancelar"
        onConfirm={() => void deleteCustom()}
        onCancel={() => { if (busy !== 'delete') setRemoveCustom(null); }}
      />

      <Dialog
        visible={!!error}
        title={error?.title ?? ''}
        message={error?.message ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setError(null)}
      />
      <Toast toast={toast} onHide={clear} />
    </>
  );
}

const styles = StyleSheet.create({
  info: { marginBottom: space.md },
  infoText: { fontSize: 18, color: colors.muted, lineHeight: 26 },
  topBtn: { marginBottom: space.sm },
  card: { marginBottom: space.md },
  title: { fontSize: 22, fontWeight: '800', color: colors.ink },
  desc: { fontSize: 18, color: colors.inkSoft, lineHeight: 25, marginTop: space.xs },
  status: { fontSize: 18, color: colors.success, fontWeight: '700', marginTop: space.sm, lineHeight: 25 },
  headerPreview: { fontSize: 17, color: colors.muted, lineHeight: 24, marginTop: space.xs, fontFamily: mono },
  btn: { marginTop: space.sm },
  customList: { marginTop: space.md, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space.sm },
  customTitle: { fontSize: 19, fontWeight: '800', color: colors.ink, marginBottom: space.xs },
  customRow: { marginBottom: space.sm },
  customName: { fontSize: 18, fontWeight: '700', color: colors.inkSoft, marginBottom: space.xs },
  customActions: { flexDirection: 'row', gap: space.xs, flexWrap: 'wrap' },
  customBtn: { flexGrow: 1, minWidth: 100 },
  dialogScroll: { maxHeight: 360 },
  dialogLabel: { fontSize: 18, fontWeight: '800', color: colors.ink, marginTop: space.sm, marginBottom: space.xs },
  kindChips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  tagList: { fontSize: 17, color: colors.inkSoft, lineHeight: 25, fontFamily: mono },
  warningBox: { borderWidth: 2, borderColor: colors.danger, borderRadius: 10, padding: space.sm, marginTop: space.sm },
  warningTitle: { fontSize: 18, fontWeight: '800', color: colors.danger, marginBottom: space.xs },
  warning: { fontSize: 18, color: colors.danger, lineHeight: 25, marginTop: space.xs },
});
