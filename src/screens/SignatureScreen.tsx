import React, { useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { saveOperationSignature } from '../services/operations';
import { base64ToBytes } from '../services/fileStore';
import { BigButton, Dialog, Header } from '../ui/components';
import { colors, radius, space } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Signature'>;

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

export function SignatureScreen({ navigation, route }: Props) {
  const { opId, sigKey, title, subtitle } = route.params;
  const { repo, fs } = useRuntime();
  const insets = useSafeAreaInsets();

  const [strokes, setStrokes] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const strokesRef = useRef<string[]>([]);
  const currentRef = useRef<string | null>(null);
  const pointsRef = useRef<string>('');
  const svgRef = useRef<Svg>(null);
  const savingRef = useRef(false);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          const p = `M ${fmt(locationX)} ${fmt(locationY)}`;
          pointsRef.current = p;
          currentRef.current = p;
          setCurrent(p);
        },
        onPanResponderMove: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          const prev = pointsRef.current;
          const next = `${prev} L ${fmt(locationX)} ${fmt(locationY)}`;
          pointsRef.current = next;
          currentRef.current = next;
          setCurrent(next);
        },
        onPanResponderRelease: () => {
          finishStroke();
        },
        onPanResponderTerminate: () => {
          finishStroke();
        },
      }),
    [],
  );

  function finishStroke() {
    const p = currentRef.current;
    pointsRef.current = '';
    currentRef.current = null;
    setCurrent(null);
    if (!p) return;
    const finalPath = p.includes(' L ') ? p : `${p} l 0.1 0`;
    const next = [...strokesRef.current, finalPath];
    strokesRef.current = next;
    setStrokes(next);
  }

  const clear = () => {
    strokesRef.current = [];
    pointsRef.current = '';
    currentRef.current = null;
    setStrokes([]);
    setCurrent(null);
  };

  const save = () => {
    if (savingRef.current) return;
    if (strokesRef.current.length === 0) return;
    const svg = svgRef.current;
    if (!svg) {
      setError('Não foi possível preparar a área de assinatura.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      svg.toDataURL((b64: string) => {
        (async () => {
          try {
            const bytes = base64ToBytes(b64);
            if (bytes.length === 0) throw new Error('A assinatura saiu vazia. Tente novamente.');
            await saveOperationSignature(repo, fs, opId, sigKey, bytes);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            navigation.goBack();
          } catch (err) {
            savingRef.current = false;
            setSaving(false);
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      });
    } catch (err) {
      savingRef.current = false;
      setSaving(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const hasInk = strokes.length > 0 || current !== null;

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
        <View style={styles.headerPad}>
          <Header
            eyebrow="ASSINATURA"
            title={title}
            subtitle={subtitle || 'Assine com o dedo na área abaixo'}
            onBack={() => navigation.goBack()}
          />
        </View>
        <View style={styles.body}>
          <View
            style={styles.pad}
            onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
            {...panResponder.panHandlers}
            accessible
            accessibilityLabel="Área de assinatura. Desenhe sua assinatura com o dedo."
          >
            <View pointerEvents="none" style={styles.guide} />
            {size.width > 0 && size.height > 0 ? (
              <Svg
                ref={svgRef}
                width={size.width}
                height={size.height}
                viewBox={`0 0 ${size.width} ${size.height}`}
                pointerEvents="none"
                style={StyleSheet.absoluteFill}
              >
                {strokes.map((d, i) => (
                  <Path
                    key={`s-${i}`}
                    d={d}
                    stroke={colors.ink}
                    strokeWidth={4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                ))}
                {current ? (
                  <Path
                    d={current}
                    stroke={colors.ink}
                    strokeWidth={4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                ) : null}
              </Svg>
            ) : null}
            {!hasInk ? (
              <View pointerEvents="none" style={styles.placeholder}>
                <Text style={styles.placeholderText}>Assine aqui</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.tip}>
            A assinatura é opcional. Ela é gravada como imagem e entra no quadro de assinatura do formulário.
          </Text>
        </View>
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
          <BigButton
            label="Salvar assinatura"
            icon="check"
            rightIcon={null}
            variant="primary"
            size="large"
            disabled={!hasInk || saving}
            loading={saving}
            onPress={save}
            testID="save-signature"
          />
          <BigButton
            label="Limpar"
            icon="undo"
            rightIcon={null}
            variant="secondary"
            disabled={!hasInk || saving}
            onPress={clear}
            testID="clear-signature"
          />
        </View>
      </SafeAreaView>
      <Dialog
        visible={!!error}
        title="Não foi possível salvar a assinatura"
        message={error ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setError(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  safe: { flex: 1 },
  headerPad: { paddingHorizontal: space.xl - 4, paddingTop: space.lg },
  body: { flex: 1, paddingHorizontal: space.xl - 4, paddingBottom: space.md },
  pad: {
    flex: 1,
    minHeight: 200,
    backgroundColor: colors.white,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.lg,
    marginTop: space.md,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  guide: {
    position: 'absolute',
    left: space.xl,
    right: space.xl,
    bottom: 34,
    height: 2,
    backgroundColor: colors.line,
  },
  placeholder: { position: 'absolute' },
  placeholderText: { fontSize: 22, color: colors.line, fontWeight: '700' },
  tip: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: space.md },
  footer: {
    paddingHorizontal: space.xl - 4,
    paddingTop: space.md,
    borderTopWidth: 2,
    borderTopColor: colors.line,
    backgroundColor: colors.bg,
    gap: space.sm,
  },
});
