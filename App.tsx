import React, { useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DefaultTheme, NavigationContainer, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { getRuntime, type Runtime } from './src/services/runtime';
import { RuntimeProvider } from './src/services/RuntimeContext';
import { checkAndInstallUpdate, type UpdateState } from './src/services/updater';
import type { RootStackParamList } from './src/navigation';
import { colors, radius, space } from './src/theme';
import { BigButton, LoadingView } from './src/ui/components';
import { SetupScreen } from './src/screens/SetupScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { WarehousesScreen } from './src/screens/WarehousesScreen';
import { SitesScreen } from './src/screens/SitesScreen';
import { LabelsListScreen } from './src/screens/LabelsListScreen';
import { TemplatesScreen } from './src/screens/TemplatesScreen';
import { ImportScreen } from './src/screens/ImportScreen';
import { DocumentScreen } from './src/screens/DocumentScreen';
import { SignatureScreen } from './src/screens/SignatureScreen';
import { SignatureLayoutScreen } from './src/screens/SignatureLayoutScreen';
import { ResultScreen } from './src/screens/ResultScreen';
import { HistoryScreen } from './src/screens/HistoryScreen';

const Stack = createNativeStackNavigator<RootStackParamList>();

const navTheme: Theme = {
  ...DefaultTheme,
  dark: false,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.primary,
    background: colors.bg,
    card: colors.bg,
    text: colors.ink,
    border: colors.line,
    notification: colors.accent,
  },
};

export default function App() {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [startRoute, setStartRoute] = useState<'Home' | 'Setup' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [update, setUpdate] = useState<UpdateState | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    getRuntime()
      .then(async (rt) => {
        let done: string | null = '';
        try {
          done = await rt.repo.getSetting('initial_setup_done');
        } catch {
          done = '';
        }
        if (!alive) return;
        setStartRoute(done === '1' ? 'Home' : 'Setup');
        setRuntime(rt);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  useEffect(() => {
    let alive = true;
    const listener = (state: UpdateState) => {
      if (!alive) return;
      if (state.status === 'error') {
        setUpdate(null);
        Alert.alert('Atualização', state.message);
        return;
      }
      if (state.status === 'idle') {
        setUpdate(null);
        return;
      }
      setUpdate(state);
    };
    void checkAndInstallUpdate(listener).finally(() => {
      if (alive) setUpdate(null);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!runtime || !startRoute) {
    return (
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <SafeAreaView style={styles.root}>
          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorTitle}>Não foi possível abrir o banco local</Text>
              <Text style={styles.errorMsg}>{error}</Text>
              <BigButton
                label="Tentar novamente"
                icon="undo"
                rightIcon={null}
                variant="primary"
                onPress={() => setAttempt((a) => a + 1)}
              />
            </View>
          ) : (
            <LoadingView label="Preparando o app…" />
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <RuntimeProvider runtime={runtime}>
        <NavigationContainer theme={navTheme}>
          <Stack.Navigator
            initialRouteName={startRoute}
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: colors.bg },
              animation: 'slide_from_right',
            }}
          >
            <Stack.Screen name="Setup" component={SetupScreen} />
            <Stack.Screen name="Home" component={HomeScreen} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
            <Stack.Screen name="Warehouses" component={WarehousesScreen} />
            <Stack.Screen name="Sites" component={SitesScreen} />
            <Stack.Screen name="LabelsList" component={LabelsListScreen} />
            <Stack.Screen name="Templates" component={TemplatesScreen} />
            <Stack.Screen name="Import" component={ImportScreen} />
            <Stack.Screen name="Operation" component={DocumentScreen} />
            <Stack.Screen
              name="Signature"
              component={SignatureScreen}
              options={{ animation: 'slide_from_bottom', presentation: 'fullScreenModal', gestureEnabled: false }}
            />
            <Stack.Screen name="SignatureLayout" component={SignatureLayoutScreen} />
            <Stack.Screen name="Result" component={ResultScreen} />
            <Stack.Screen name="History" component={HistoryScreen} />
          </Stack.Navigator>
        </NavigationContainer>
      </RuntimeProvider>
      {update && update.status !== 'idle' && update.status !== 'error' ? (
        <View style={styles.updateOverlay} accessibilityViewIsModal>
          <View style={styles.updateCard}>
            <Text style={styles.updateTitle}>
              {update.status === 'available' ? 'Atualização encontrada' : update.status === 'downloading' ? 'Baixando atualização' : 'Abrindo instalador'}
            </Text>
            <Text style={styles.updateMsg}>
              {update.status === 'available'
                ? `Preparando a versão ${update.version}${update.build ? ` (build ${update.build})` : ''}…`
                : update.status === 'downloading'
                  ? `Versão ${update.version}${update.build ? ` (build ${update.build})` : ''}${update.progress !== null ? ` · ${Math.round(update.progress * 100)}%` : ''}`
                  : 'Confirme a instalação do APK e permita instalar apps desconhecidos para o Almoxarife.'}
            </Text>
            {update.status === 'downloading' && update.progress !== null ? (
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { flex: Math.max(0.001, update.progress) }]} />
                <View style={{ flex: Math.max(0.001, 1 - update.progress) }} />
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg, justifyContent: 'center', padding: space.xl },
  errorBox: { gap: space.md },
  errorTitle: { fontSize: 26, fontWeight: '900', color: colors.ink },
  errorMsg: { fontSize: 19, color: colors.inkSoft, lineHeight: 27 },
  updateOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.scrim,
    justifyContent: 'center',
    padding: space.xl,
    zIndex: 1000,
    elevation: 20,
  },
  updateCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.xl,
    gap: space.md,
  },
  updateTitle: { fontSize: 24, fontWeight: '900', color: colors.ink },
  updateMsg: { fontSize: 19, color: colors.inkSoft, lineHeight: 27 },
  progressTrack: {
    height: 12,
    borderRadius: radius.pill,
    overflow: 'hidden',
    flexDirection: 'row',
    backgroundColor: colors.surfaceAlt,
  },
  progressFill: { backgroundColor: colors.primary, minWidth: 2 },
});
