import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DefaultTheme, NavigationContainer, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { getRuntime, type Runtime } from './src/services/runtime';
import { RuntimeProvider } from './src/services/RuntimeContext';
import type { RootStackParamList } from './src/navigation';
import { colors, space } from './src/theme';
import { BigButton, LoadingView } from './src/ui/components';
import { HomeScreen } from './src/screens/HomeScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { WarehousesScreen } from './src/screens/WarehousesScreen';
import { SitesScreen } from './src/screens/SitesScreen';
import { LabelsListScreen } from './src/screens/LabelsListScreen';
import { TemplatesScreen } from './src/screens/TemplatesScreen';
import { ImportScreen } from './src/screens/ImportScreen';
import { OperationEditorScreen } from './src/screens/OperationEditorScreen';
import { ClosingScreen } from './src/screens/ClosingScreen';
import { SignatureScreen } from './src/screens/SignatureScreen';
import { SignatureLayoutScreen } from './src/screens/SignatureLayoutScreen';
import { ResultScreen } from './src/screens/ResultScreen';
import { HistoryScreen } from './src/screens/HistoryScreen';
import { OperationDetailScreen } from './src/screens/OperationDetailScreen';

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
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setError(null);
    getRuntime()
      .then((rt) => {
        if (alive) setRuntime(rt);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  if (!runtime) {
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
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: colors.bg },
              animation: 'slide_from_right',
            }}
          >
            <Stack.Screen name="Home" component={HomeScreen} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
            <Stack.Screen name="Warehouses" component={WarehousesScreen} />
            <Stack.Screen name="Sites" component={SitesScreen} />
            <Stack.Screen name="LabelsList" component={LabelsListScreen} />
            <Stack.Screen name="Templates" component={TemplatesScreen} />
            <Stack.Screen name="Import" component={ImportScreen} />
            <Stack.Screen name="Operation" component={OperationEditorScreen} />
            <Stack.Screen name="Closing" component={ClosingScreen} />
            <Stack.Screen
              name="Signature"
              component={SignatureScreen}
              options={{ animation: 'slide_from_bottom', presentation: 'fullScreenModal', gestureEnabled: false }}
            />
            <Stack.Screen name="SignatureLayout" component={SignatureLayoutScreen} />
            <Stack.Screen name="Result" component={ResultScreen} />
            <Stack.Screen name="History" component={HistoryScreen} />
            <Stack.Screen name="OperationDetail" component={OperationDetailScreen} />
          </Stack.Navigator>
        </NavigationContainer>
      </RuntimeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg, justifyContent: 'center', padding: space.xl },
  errorBox: { gap: space.md },
  errorTitle: { fontSize: 26, fontWeight: '900', color: colors.ink },
  errorMsg: { fontSize: 19, color: colors.inkSoft, lineHeight: 27 },
});
