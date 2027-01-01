import React, { useCallback, useMemo, useRef, useState } from 'react';
import { PanResponder, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { saveDefaultClerkSignature, saveOperationSignature } from '../services/operations';
import { base64ToBytes } from '../services/fileStore';
import { BigButton, Dialog, Header } from '../ui/components';
import { Icon } from '../ui/icons';
import { colors, radius, space } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Signature'>;

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

function LandButton({
  label,
  icon,
  variant = 'secondary',
  disabled = false,
  onPress,
  style,
  testID,
}: {
  label: string;
  icon?: 'check' | 'undo';
  variant?: 'primary' | 'secondary' | 'ghost';
  disabled?: boolean;
  onPress?: () => void;
  style?: any;
  testID?: string;
}) {
  const bg =
    variant === 'primary' ? colors.primary : variant === 'secondary' ? colors.surface : 'transparent';
  const fg = variant === 'primary' ? colors.onPrimary : variant === 'ghost' ? colors.primary : colors.ink;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      testID={testID}
      style={({ pressed }) => [
        styles.landBtn,
        { backgroundColor: bg },
        variant !== 'ghost' && styles.landBtnBorder,
        disabled && styles.landBtnDisabled,
        pressed && !disabled && styles.landBtnPressed,
        style,
      ]}
    >
      {icon ? <Icon name={icon} size={18} color={fg} /> : null}
      <Text style={[styles.landBtnText, { color: fg }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function SignatureScreen({ navigation, route }: Props) {
  const { opId, sigKey, title, subtitle } = route.params;
  const isDefault = route.params.defaultSignature === true;
  const { repo, fs } = useRuntime();
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const landscape = winW > winH;

  const [strokes, setStrokes] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const strokesRef = useRef<string[]>([]);
  const currentRef = useRef<string | null>(null);
  const outsideRef = useRef(false);
  const sizeRef = useRef({ width: 0, height: 0 });
  const svgRef = useRef<Svg>(null);
  const savingRef = useRef(false);
  const padRef = useRef<any>(null);
  const padRect = useRef({ x: 0, y: 0, width: 0, height: 0 });

  const hasInk = strokes.length > 0 || current !== null;

  useFocusEffect(
    useCallback(() => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
      return () => {
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      };
    }, []),
  );

  const measurePad = useCallback(() => {
    padRef.current?.measureInWindow((x: number, y: number, width: number, height: number) => {
      if (width > 0 && height > 0) padRect.current = { x, y, width, height };
    });
  }, []);

  function clampPoint(x: number, y: number) {
    const { width, height } = sizeRef.current;
    return {
      x: Math.max(0, Math.min(Math.max(0, width - 1), x)),
      y: Math.max(0, Math.min(Math.max(0, height - 1), y)),
    };
  }

  function pointFromEvent(evt: { nativeEvent: { pageX?: number; pageY?: number; locationX: number; locationY: number } }) {
    const r = padRect.current;
    const { pageX, pageY, locationX, locationY } = evt.nativeEvent;
    if (r.width > 0 && r.height > 0 && typeof pageX === 'number' && typeof pageY === 'number') {
      return { x: pageX - r.x, y: pageY - r.y };
    }
    return { x: locationX, y: locationY };
  }

  function finishStroke() {
    const p = currentRef.current;
    currentRef.current = null;
    setCurrent(null);
    if (!p) return;
    const finalPath = p.includes(' L ') ? p : `${p} l 0.1 0`;
    const next = [...strokesRef.current, finalPath];
    strokesRef.current = next;
    setStrokes(next);
  }

  function handlePoint(x: number, y: number) {
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return;
    const inside = x >= 0 && x <= width && y >= 0 && y <= height;
    if (!inside) {
      if (currentRef.current) {
        const edge = clampPoint(x, y);
        const ended = `${currentRef.current} L ${fmt(edge.x)} ${fmt(edge.y)}`;
        currentRef.current = ended;
        finishStroke();
      }
      outsideRef.current = true;
      return;
    }
    const point = `M ${fmt(x)} ${fmt(y)}`;
    if (outsideRef.current || !currentRef.current) {
      outsideRef.current = false;
      currentRef.current = point;
      setCurrent(point);
      return;
    }
    const next = `${currentRef.current} L ${fmt(x)} ${fmt(y)}`;
    currentRef.current = next;
    setCurrent(next);
  }

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (evt) => {
          outsideRef.current = false;
          const pt = pointFromEvent(evt);
          handlePoint(pt.x, pt.y);
        },
        onPanResponderMove: (evt) => {
          const pt = pointFromEvent(evt);
          handlePoint(pt.x, pt.y);
        },
        onPanResponderRelease: () => {
          outsideRef.current = false;
          finishStroke();
        },
        onPanResponderTerminate: () => {
          outsideRef.current = false;
          finishStroke();
        },
      }),
    [],
  );

  const clear = () => {
    strokesRef.current = [];
    currentRef.current = null;
    outsideRef.current = false;
    setStrokes([]);
    setCurrent(null);
  };

  const undoLast = () => {
    if (currentRef.current || strokesRef.current.length === 0) return;
    const next = strokesRef.current.slice(0, -1);
    strokesRef.current = next;
    setStrokes(next);
  };

  const cancel = () => {
    if (savingRef.current) return;
    navigation.goBack();
  };

  const save = () => {
    if (savingRef.current) return;
    if (strokesRef.current.length === 0) {
      setError('Desenhe a assinatura antes de concluir.');
      return;
    }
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
            if (isDefault) {
              await saveDefaultClerkSignature(repo, fs, bytes);
            } else {
              if (opId === undefined || !sigKey) throw new Error('Assinatura sem operação de destino.');
              await saveOperationSignature(repo, fs, opId, sigKey, bytes);
            }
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

  const pad = (
    <View
      ref={padRef}
      style={[
        styles.pad,
        landscape && styles.padLandscape,
        Platform.OS === 'web' ? ({ touchAction: 'none', overscrollBehavior: 'none' } as any) : null,
      ]}
      onLayout={(e) => {
        const next = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height };
        sizeRef.current = next;
        setSize(next);
        requestAnimationFrame(measurePad);
      }}
      {...panResponder.panHandlers}
      collapsable={false}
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
  );

  if (landscape) {
    return (
      <View style={styles.root}>
        <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
          <View style={[styles.landBarTop, { paddingLeft: Math.max(insets.left, space.sm), paddingRight: Math.max(insets.right, space.sm) }]}>
            <Pressable
              onPress={cancel}
              accessibilityRole="button"
              accessibilityLabel="Voltar"
              style={({ pressed }) => [styles.landBack, pressed && styles.landBackPressed]}
              hitSlop={8}
            >
              <Icon name="arrow-left" size={22} color={colors.ink} />
              <Text style={styles.landBackText}>Voltar</Text>
            </Pressable>
            <Text style={styles.landTitle} numberOfLines={1} accessibilityRole="header">
              {title}
            </Text>
          </View>
          <View style={styles.landBody}>{pad}</View>
          <View style={[styles.landBarBottom, { paddingBottom: Math.max(insets.bottom, space.xs) }]}>
            <LandButton
              label="Concluir"
              icon="check"
              variant="primary"
              disabled={!hasInk || saving}
              onPress={save}
              style={styles.landActionMain}
              testID="save-signature"
            />
            <LandButton
              label="Limpar"
              icon="undo"
              variant="secondary"
              disabled={!hasInk || saving}
              onPress={clear}
              style={styles.landAction}
              testID="clear-signature"
            />
            <LandButton
              label="Desfazer"
              icon="undo"
              variant="secondary"
              disabled={strokes.length === 0 || saving}
              onPress={undoLast}
              style={styles.landAction}
              testID="undo-signature"
            />
            <LandButton
              label="Cancelar"
              variant="ghost"
              disabled={saving}
              onPress={cancel}
              style={styles.landAction}
              testID="cancel-signature"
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

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
        <View style={styles.headerPad}>
          <Header
            eyebrow="ASSINATURA"
            title={title}
            subtitle={subtitle || 'Assine com o dedo na área abaixo (modo paisagem)'}
            onBack={cancel}
          />
        </View>
        <View style={styles.content}>
          <View style={styles.body}>
            {pad}
            <Text style={styles.tip}>
              {isDefault
                ? 'A tela fica em modo paisagem para dar mais espaço. A assinatura vira padrão do almoxarife neste dispositivo.'
                : 'A tela fica em modo paisagem para dar mais espaço. O traço termina na borda. Toque em Concluir para gravar.'}
            </Text>
          </View>
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
            <BigButton
              label="Concluir"
              icon="check"
              rightIcon={null}
              variant="primary"
              size="large"
              disabled={!hasInk || saving}
              loading={saving}
              onPress={save}
              testID="save-signature"
            />
            <View style={styles.footerRow}>
              <BigButton
                label="Limpar"
                icon="undo"
                rightIcon={null}
                variant="secondary"
                disabled={!hasInk || saving}
                onPress={clear}
                style={styles.footerHalf}
                testID="clear-signature"
              />
              <BigButton
                label="Desfazer"
                icon="undo"
                rightIcon={null}
                variant="secondary"
                disabled={strokes.length === 0 || saving}
                onPress={undoLast}
                style={styles.footerHalf}
                testID="undo-signature"
              />
            </View>
            <BigButton
              label="Cancelar"
              rightIcon={null}
              variant="ghost"
              disabled={saving}
              onPress={cancel}
              testID="cancel-signature"
            />
          </View>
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
  content: { flex: 1 },
  body: { flex: 1, paddingHorizontal: space.xl - 4, paddingBottom: space.sm },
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
  padLandscape: { marginTop: 0, minHeight: 0, borderRadius: radius.md, marginHorizontal: space.xs },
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
  tip: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: space.sm },
  footer: {
    paddingHorizontal: space.xl - 4,
    paddingTop: space.sm,
    borderTopWidth: 2,
    borderTopColor: colors.line,
    backgroundColor: colors.bg,
    gap: space.sm,
  },
  footerRow: { flexDirection: 'row', gap: space.sm },
  footerHalf: { flex: 1 },
  landBarTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.xs,
    paddingRight: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  landBack: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  landBackPressed: { opacity: 0.6 },
  landBackText: { fontSize: 16, fontWeight: '700', color: colors.ink },
  landTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: colors.ink, textAlign: 'right' },
  landBody: { flex: 1, paddingVertical: space.xs },
  landBarBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.xs,
    paddingTop: space.xs,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.bg,
  },
  landActionMain: { flex: 1.5 },
  landAction: { flex: 1 },
  landBtn: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
  },
  landBtnBorder: { borderWidth: 2, borderColor: colors.ink },
  landBtnText: { fontSize: 15, fontWeight: '800' },
  landBtnDisabled: { opacity: 0.4 },
  landBtnPressed: { opacity: 0.78 },
});
