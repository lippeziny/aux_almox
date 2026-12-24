import React, { useCallback, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import * as Sharing from 'expo-sharing';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Dialog, Field, Header, LoadingView, Screen, SectionLabel } from '../ui/components';
import { colors, mono, space } from '../theme';
import { formatDateTimeBr } from '../core/format';
import { useReloadOnFocus } from '../ui/hooks';
import type { ImportLog, Warehouse } from '../core/types';
import { generateStockExport } from '../services/operations';

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

export function SettingsScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const [stockLog, setStockLog] = useState<ImportLog | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<{ fileName: string; filePath: string } | null>(null);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);
  const [sapLog, setSapLog] = useState<ImportLog | null>(null);
  const [showOptional, setShowOptional] = useState(false);
  const [userName, setUserName] = useState('');
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const [stock, sap, pref, whs, savedUserName] = await Promise.all([
      repo.lastImport('stock'),
      repo.lastImport('sap'),
      repo.getSetting('mostrar_status_opcionais'),
      repo.listWarehouses(false),
      repo.getSetting('user_name'),
    ]);
    setStockLog(stock);
    setSapLog(sap);
    setShowOptional(pref === '1');
    setUserName(savedUserName ?? '');
    setWarehouses(whs);
    setLoaded(true);
  }, [repo]);
  useReloadOnFocus(load);

  const persistUserName = async () => {
    try {
      await repo.setSetting('user_name', userName.trim());
      setUserName((v) => v.trim());
    } catch {
      // será salvo novamente ao digitar
    }
  };

  const toggleOptional = async (value: boolean) => {
    setShowOptional(value);
    await repo.setSetting('mostrar_status_opcionais', value ? '1' : '0');
  };

  const toggleManaged = async (w: Warehouse, value: boolean) => {
    setWarehouses((prev) => prev.map((x) => (x.id === w.id ? { ...x, managed: value } : x)));
    try {
      await repo.setWarehouseManaged(w.id, value);
    } catch {
      setWarehouses((prev) => prev.map((x) => (x.id === w.id ? { ...x, managed: !value } : x)));
    }
  };

  const shareExport = async (filePath: string) => {
    try {
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(fs.uri(filePath));
    } catch {
      // compartilhamento cancelado ou indisponível
    }
  };

  const doExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await generateStockExport(repo, fs);
      setLastExport({ fileName: res.fileName, filePath: res.filePath });
      setNotice({
        title: 'Estoque atualizado gerado',
        message: `${res.fileName}

O arquivo fica guardado na pasta de backup do app (backups/estoque).`,
      });
      await shareExport(res.filePath);
    } catch (err) {
      setNotice({
        title: 'Não foi possível baixar o estoque',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Screen testID="settings-screen">
      <Header
        eyebrow="CONFIGURAÇÕES"
        title="Configurações"
        onBack={() => navigation.goBack()}
      />

      {!loaded ? (
        <LoadingView label="Carregando configurações…" />
      ) : (
        <>
          <SectionLabel>Planilhas</SectionLabel>
          <Card style={styles.card}>
            <Text style={styles.cardTitle}>Estoque + Base SAP no mesmo arquivo</Text>
            <Text style={styles.logEmpty}>
              Se as duas abas estão na mesma planilha, escolha o arquivo uma vez e confira cada aba.
            </Text>
            <BigButton
              label="Importar estoque + Base SAP"
              variant="primary"
              icon="upload"
              onPress={() => navigation.navigate('Import', { kind: 'both' })}
              style={styles.cardBtn}
              testID="import-both"
            />
          </Card>
          <Card style={styles.card}>
            <Text style={styles.cardTitle}>Estoque local</Text>
            {stockLog ? (
              <Text style={styles.logText}>
                {stockLog.rowCount} itens · {formatDateTimeBr(stockLog.importedAt)}
                {'\n'}
                <Text style={styles.logFile}>{stockLog.fileName}</Text>
              </Text>
            ) : (
              <Text style={styles.logEmpty}>Nenhuma importação feita ainda.</Text>
            )}
            <BigButton
              label="Importar estoque"
              variant="dark"
              icon="upload"
              onPress={() => navigation.navigate('Import', { kind: 'stock' })}
              style={styles.cardBtn}
              testID="import-stock"
            />
          </Card>
          <Card style={styles.card}>
            <Text style={styles.cardTitle}>Base SAP</Text>
            {sapLog ? (
              <Text style={styles.logText}>
                {sapLog.rowCount} itens · {formatDateTimeBr(sapLog.importedAt)}
                {'\n'}
                <Text style={styles.logFile}>{sapLog.fileName}</Text>
              </Text>
            ) : (
              <Text style={styles.logEmpty}>Nenhuma importação feita ainda.</Text>
            )}
            <BigButton
              label="Importar Base SAP"
              variant="secondary"
              icon="upload"
              onPress={() => navigation.navigate('Import', { kind: 'sap' })}
              style={styles.cardBtn}
              testID="import-sap"
            />
          </Card>
          <Card style={styles.card}>
            <Text style={styles.cardTitle}>Baixar estoque atualizado</Text>
            <Text style={styles.logEmpty}>
              Gera uma cópia do arquivo de estoque importado com as quantidades atuais dos depósitos sob sua
              responsabilidade, incluindo itens novos vindos de transferências.
            </Text>
            <BigButton
              label={exporting ? 'Gerando…' : 'Baixar estoque atualizado'}
              variant="primary"
              icon="save"
              rightIcon={null}
              loading={exporting}
              disabled={exporting || !stockLog}
              onPress={() => void doExport()}
              style={styles.cardBtn}
              testID="export-stock"
            />
            {lastExport ? (
              <BigButton
                label="Compartilhar último arquivo"
                sublabel={lastExport.fileName}
                variant="secondary"
                icon="share"
                rightIcon={null}
                onPress={() => void shareExport(lastExport.filePath)}
                style={styles.cardBtn}
                testID="share-export"
              />
            ) : null}
          </Card>

          <SectionLabel>Cadastros</SectionLabel>
          <BigButton
            label="Depósitos"
            sublabel="Renomear e desativar depósitos"
            icon="warehouse"
            variant="secondary"
            onPress={() => navigation.navigate('Warehouses')}
            style={styles.rowBtn}
            testID="open-warehouses"
          />
          <BigButton
            label="Obras, centros de custo e depósitos"
            sublabel="Organize obras, centros de custo e depósitos ligados"
            icon="doc"
            variant="secondary"
            onPress={() => navigation.navigate('Sites')}
            style={styles.rowBtn}
            testID="open-cost-centers"
          />
          <BigButton
            label="Modelos Excel"
            sublabel="Modelos com etiquetas, exemplos e restaurar padrão"
            icon="doc"
            variant="secondary"
            onPress={() => navigation.navigate('Templates')}
            style={styles.rowBtn}
            testID="open-templates"
          />

          <SectionLabel>Depósitos sob responsabilidade</SectionLabel>
          <Card style={styles.card}>
            <Text style={styles.logEmpty}>
              Só os depósitos marcados aparecem na busca e nas operações. Os demais continuam guardados para
              a exportação do estoque.
            </Text>
            {warehouses.length === 0 ? (
              <Text style={styles.logEmpty}>Os depósitos aparecem aqui depois de importar o estoque.</Text>
            ) : (
              warehouses.map((w) => (
                <View key={w.id} style={styles.whRow}>
                  <View style={styles.prefText}>
                    <Text style={styles.whName}>{w.name}</Text>
                    {!w.active ? <Text style={styles.logFile}>inativo</Text> : null}
                  </View>
                  <Switch
                    value={w.managed}
                    onValueChange={(v) => void toggleManaged(w, v)}
                    trackColor={{ false: colors.line, true: colors.primary }}
                    thumbColor={w.managed ? colors.accent : colors.surface}
                    accessibilityLabel={`${w.name} sob minha responsabilidade`}
                    accessibilityRole="switch"
                    style={styles.switch}
                  />
                </View>
              ))
            )}
          </Card>

          <SectionLabel>Preferências</SectionLabel>
          <Card style={styles.card}>
            <Field
              label="Seu nome (almoxarife)"
              value={userName}
              onChangeText={setUserName}
              onBlur={() => void persistUserName()}
              placeholder="Nome legível"
              hint="Usado para preencher o almoxarife nas operações. Pode ajustar em cada operação."
              autoCapitalize="words"
              returnKeyType="done"
              testID="settings-user-name"
            />
          </Card>
          <Card style={styles.prefCard}>
            <View style={styles.prefText}>
              <Text style={styles.cardTitle}>Mostrar status opcionais</Text>
              <Text style={styles.logEmpty}>
                Preferência guardada no aparelho para exibir informações opcionais nas consultas.
              </Text>
            </View>
            <Switch
              value={showOptional}
              onValueChange={toggleOptional}
              trackColor={{ false: colors.line, true: colors.primary }}
              thumbColor={showOptional ? colors.accent : colors.surface}
              accessibilityLabel="Mostrar status opcionais"
              accessibilityRole="switch"
              style={styles.switch}
            />
          </Card>
        </>
      )}
      <Dialog
        visible={!!notice}
        title={notice?.title ?? ''}
        message={notice?.message}
        icon="check"
        confirmLabel="Entendi"
        onConfirm={() => setNotice(null)}
        onCancel={() => setNotice(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: space.md },
  cardTitle: { fontSize: 22, fontWeight: '800', color: colors.ink },
  logText: { fontSize: 19, color: colors.inkSoft, marginTop: space.xs, lineHeight: 27 },
  logFile: { fontFamily: mono, fontSize: 18, color: colors.muted },
  logEmpty: { fontSize: 18, color: colors.muted, marginTop: space.xs, lineHeight: 25 },
  cardBtn: { marginTop: space.md },
  rowBtn: { marginBottom: space.md },
  prefCard: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  prefText: { flex: 1 },
  switch: { transform: [{ scaleX: 1.25 }, { scaleY: 1.25 }] },
  whRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.line },
  whName: { fontSize: 19, fontWeight: '700', color: colors.ink },
});
