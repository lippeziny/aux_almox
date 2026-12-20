import React, { useCallback, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Header, LoadingView, Screen, SectionLabel } from '../ui/components';
import { colors, mono, space } from '../theme';
import { formatDateTimeBr } from '../core/format';
import { useReloadOnFocus } from '../ui/hooks';
import type { ImportLog } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

export function SettingsScreen({ navigation }: Props) {
  const { repo } = useRuntime();
  const [stockLog, setStockLog] = useState<ImportLog | null>(null);
  const [sapLog, setSapLog] = useState<ImportLog | null>(null);
  const [showOptional, setShowOptional] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const [stock, sap, pref] = await Promise.all([
      repo.lastImport('stock'),
      repo.lastImport('sap'),
      repo.getSetting('mostrar_status_opcionais'),
    ]);
    setStockLog(stock);
    setSapLog(sap);
    setShowOptional(pref === '1');
    setLoaded(true);
  }, [repo]);
  useReloadOnFocus(load);

  const toggleOptional = async (value: boolean) => {
    setShowOptional(value);
    await repo.setSetting('mostrar_status_opcionais', value ? '1' : '0');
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
            label="Modelos Excel"
            sublabel="Restaurar ou substituir os modelos dos formulários"
            icon="doc"
            variant="secondary"
            onPress={() => navigation.navigate('Templates')}
            style={styles.rowBtn}
            testID="open-templates"
          />

          <SectionLabel>Preferências</SectionLabel>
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
});
