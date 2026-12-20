import React, { useCallback, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { restoreDefaultTemplate, templateMapping } from '../services/runtime';
import { TEMPLATE_FILES } from '../services/fileStore';
import { parseWorkbook } from '../core/xlsx/reader';
import { BigButton, Card, Dialog, Header, LoadingView, Screen } from '../ui/components';
import { useToast } from '../ui/hooks';
import { Toast } from '../ui/components';
import { colors, mono, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import type { DocTemplate, TemplateKind } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Templates'>;

const KIND_INFO: Record<TemplateKind, { title: string; description: string }> = {
  requisition: {
    title: 'Requisição interna',
    description: 'Usada pela baixa e pela transferência (aba “Requisição interna”, 20 linhas por página).',
  },
  manifest: {
    title: 'Romaneio fora de estoque',
    description: 'Usado pelo romaneio FOR-ALM-012 (aba “Romaneio”, 30 linhas por página).',
  },
};

export function TemplatesScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const { toast, notify, clear } = useToast();
  const [templates, setTemplates] = useState<Partial<Record<TemplateKind, DocTemplate | null>>>({});
  const [pathOk, setPathOk] = useState<Partial<Record<TemplateKind, boolean>>>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<TemplateKind | 'restore' | null>(null);
  const [restoring, setRestoring] = useState<TemplateKind | null>(null);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    const [req, man] = await Promise.all([repo.getTemplate('requisition'), repo.getTemplate('manifest')]);
    const okReq = req ? await fs.exists(req.filePath) : false;
    const okMan = man ? await fs.exists(man.filePath) : false;
    setTemplates({ requisition: req, manifest: man });
    setPathOk({ requisition: okReq, manifest: okMan });
    setLoaded(true);
  }, [repo, fs]);
  useReloadOnFocus(load);

  const confirmRestore = async () => {
    const kind = restoring;
    if (!kind || busy) return;
    setBusy('restore');
    try {
      await restoreDefaultTemplate(repo, fs, kind);
      setRestoring(null);
      await load();
      notify('Modelo padrão restaurado.', 'success');
    } catch (err) {
      setRestoring(null);
      setError({ title: 'Não foi possível restaurar', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const replaceTemplate = async (kind: TemplateKind) => {
    if (busy) return;
    setBusy(kind);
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
      let sheets: string[];
      try {
        sheets = parseWorkbook(bytes).sheetNames;
      } catch {
        throw new Error('O arquivo escolhido não é uma planilha .xlsx válida.');
      }
      const mapping = templateMapping(kind);
      if (!sheets.includes(mapping.sheetName)) {
        throw new Error(
          `O arquivo escolhido não tem a aba “${mapping.sheetName}”. Use uma cópia do modelo original desta operação.`,
        );
      }
      const path = TEMPLATE_FILES[kind];
      await fs.write(path, bytes);
      await repo.upsertTemplate(kind, path, JSON.stringify(mapping));
      await load();
      notify('Modelo substituído.', 'success');
    } catch (err) {
      setError({ title: 'Não foi possível usar o arquivo', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Screen testID="templates-screen">
        <Header
          eyebrow="CONFIGURAÇÕES"
          title="Modelos Excel"
          subtitle="Os arquivos usados para gerar os formulários"
          onBack={() => navigation.goBack()}
        />
        {!loaded ? (
          <LoadingView label="Carregando modelos…" />
        ) : (
          <>
            <Card tone="flat" style={styles.info}>
              <Text style={styles.infoText}>
                O app preenche uma cópia do modelo, sem alterar títulos, bordas nem mesclagens. O modelo
                precisa manter a mesma estrutura de abas e células do original.
              </Text>
            </Card>
            {(Object.keys(KIND_INFO) as TemplateKind[]).map((kind) => {
              const tpl = templates[kind];
              const ok = !!tpl && !!pathOk[kind];
              const info = KIND_INFO[kind];
              return (
                <Card key={kind} style={styles.card}>
                  <Text style={styles.title}>{info.title}</Text>
                  <Text style={styles.desc}>{info.description}</Text>
                  <Text style={[styles.status, !ok && { color: colors.danger }]}>
                    {!tpl
                      ? 'Nenhum modelo configurado'
                      : ok
                        ? `Modelo pronto · ${tpl.filePath}`
                        : 'Arquivo do modelo não encontrado'}
                  </Text>
                  <BigButton
                    label="Substituir modelo…"
                    sublabel="Escolher outro arquivo .xlsx"
                    variant="secondary"
                    icon="upload"
                    rightIcon={null}
                    loading={busy === kind}
                    onPress={() => replaceTemplate(kind)}
                    style={styles.btn}
                  />
                  <BigButton
                    label="Restaurar padrão"
                    sublabel="Voltar ao modelo que veio com o app"
                    variant="secondary"
                    icon="undo"
                    rightIcon={null}
                    disabled={busy !== null}
                    onPress={() => setRestoring(kind)}
                    style={styles.btn}
                  />
                </Card>
              );
            })}
          </>
        )}
      </Screen>

      <Dialog
        visible={!!restoring}
        title="Restaurar modelo padrão?"
        message="O arquivo atual será substituído pelo modelo que veio com o app. Os documentos já gerados não mudam."
        icon="undo"
        confirmLabel={busy === 'restore' ? 'Restaurando…' : 'Restaurar'}
        cancelLabel="Cancelar"
        onConfirm={confirmRestore}
        onCancel={() => {
          if (busy !== 'restore') setRestoring(null);
        }}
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
  info: { marginBottom: space.lg },
  infoText: { fontSize: 18, color: colors.muted, lineHeight: 26 },
  card: { marginBottom: space.md },
  title: { fontSize: 22, fontWeight: '800', color: colors.ink },
  desc: { fontSize: 18, color: colors.inkSoft, lineHeight: 25, marginTop: space.xs },
  status: { fontSize: 18, color: colors.success, fontWeight: '700', marginTop: space.sm, lineHeight: 25 },
  btn: { marginTop: space.sm },
});
