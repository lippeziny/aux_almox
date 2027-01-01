import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { colors, mono, motion, radius, shadow, shadowSoft, space, touch, type as typo } from '../theme';
import { Icon, type IconName } from './icons';
import { brToIso, isoToBr, shiftIsoDate, todayIso } from '../core/format';
import type { OperationStatus, OperationType } from '../core/types';

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => {
        if (mounted) setReduce(v);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => setReduce(v));
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

export function Reveal({
  children,
  delay = 0,
  distance = 14,
  style,
}: {
  children: React.ReactNode;
  delay?: number;
  distance?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const reduce = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) {
      progress.setValue(1);
      return;
    }
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: motion.base + delay,
      easing: motion.easeOut,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [progress, reduce, delay]);
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] });
  return (
    <Animated.View style={[{ opacity: progress, transform: [{ translateY }] }, style]}>
      {children}
    </Animated.View>
  );
}

interface ScreenProps {
  children: React.ReactNode;
  scroll?: boolean;
  footer?: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
  keyboard?: boolean;
}

export function Screen({ children, scroll = true, footer, contentStyle, testID, keyboard = false }: ScreenProps) {
  const insets = useSafeAreaInsets();
  const body = scroll ? (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[styles.screenContent, contentStyle]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      testID={testID}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.flex, styles.screenContent, contentStyle]} testID={testID}>
      {children}
    </View>
  );
  const wrapped = keyboard ? (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      {body}
    </KeyboardAvoidingView>
  ) : (
    body
  );
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
      {wrapped}
      {footer ? (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>{footer}</View>
      ) : null}
    </SafeAreaView>
  );
}

export function Header({
  eyebrow,
  title,
  subtitle,
  onBack,
  right,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: React.ReactNode;
}) {
  return (
    <View style={styles.headerWrap}>
      {onBack ? (
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Voltar"
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressedSoft]}
          hitSlop={8}
        >
          <Icon name="arrow-left" size={24} color={colors.ink} />
          <Text style={styles.backText}>Voltar</Text>
        </Pressable>
      ) : null}
      <View style={styles.headerRow}>
        <View style={styles.flex}>
          {eyebrow ? (
            <View style={styles.eyebrow}>
              <View style={styles.eyebrowDot} />
              <Text style={styles.eyebrowText}>{eyebrow}</Text>
            </View>
          ) : null}
          <Text style={styles.headerTitle} accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}
        </View>
        {right ? <View style={styles.headerRight}>{right}</View> : null}
      </View>
    </View>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'accent' | 'danger' | 'dark' | 'ghost';

interface BigButtonProps {
  label: string;
  sublabel?: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  icon?: IconName;
  rightIcon?: IconName | null;
  disabled?: boolean;
  loading?: boolean;
  size?: 'normal' | 'large';
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
}

const variantStyles: Record<ButtonVariant, { bg: string; fg: string; border: string; shadow: boolean }> = {
  primary: { bg: colors.primary, fg: colors.onPrimary, border: colors.ink, shadow: true },
  secondary: { bg: colors.surface, fg: colors.ink, border: colors.ink, shadow: true },
  accent: { bg: colors.accent, fg: colors.accentInk, border: colors.ink, shadow: true },
  danger: { bg: colors.danger, fg: colors.onDanger, border: colors.ink, shadow: true },
  dark: { bg: colors.ink, fg: colors.white, border: colors.ink, shadow: true },
  ghost: { bg: 'transparent', fg: colors.primary, border: 'transparent', shadow: false },
};

export function BigButton({
  label,
  sublabel,
  onPress,
  variant = 'primary',
  icon,
  rightIcon = 'chevron-right',
  disabled = false,
  loading = false,
  size = 'normal',
  style,
  accessibilityLabel,
  accessibilityHint,
  testID,
}: BigButtonProps) {
  const v = variantStyles[variant];
  const scale = useRef(new Animated.Value(1)).current;
  const reduce = useReduceMotion();
  const interactive = !disabled && !loading && !!onPress;
  const pressIn = () => {
    if (reduce) return;
    Animated.spring(scale, { toValue: 0.97, useNativeDriver: true, speed: 40, bounciness: 0 }).start();
  };
  const pressOut = () => {
    Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 30, bounciness: 5 }).start();
  };
  const handlePress = () => {
    if (!interactive) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onPress?.();
  };
  return (
    <Animated.View
      style={[
        styles.btnShadowWrap,
        v.shadow && shadow,
        { transform: [{ scale }] },
        style,
      ]}
    >
      <Pressable
        onPress={handlePress}
        onPressIn={pressIn}
        onPressOut={pressOut}
        disabled={!interactive}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: !interactive, busy: loading }}
        testID={testID}
        style={[
          styles.btn,
          size === 'large' && styles.btnLarge,
          { backgroundColor: v.bg, borderColor: v.border },
          v.shadow && styles.btnHardEdge,
          interactive && variant === 'ghost' && styles.btnGhostInteractive,
          disabled && styles.btnDisabled,
        ]}
      >
        {loading ? (
          <ActivityIndicator color={v.fg} size="small" />
        ) : icon ? (
          <View style={styles.btnIcon}>
            <Icon name={icon} size={26} color={v.fg} strokeWidth={2.4} />
          </View>
        ) : null}
        <View style={styles.btnTextWrap}>
          <Text style={[styles.btnLabel, size === 'large' && styles.btnLabelLarge, { color: v.fg }]} numberOfLines={2}>
            {label}
          </Text>
          {sublabel ? (
            <Text style={[styles.btnSublabel, { color: v.fg }]} numberOfLines={3}>
              {sublabel}
            </Text>
          ) : null}
        </View>
        {rightIcon && !loading ? (
          <Icon name={rightIcon} size={24} color={v.fg} strokeWidth={2.4} />
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

export function Card({
  children,
  style,
  onPress,
  accessibilityLabel,
  tone = 'surface',
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  accessibilityLabel?: string;
  tone?: 'surface' | 'ink' | 'accent' | 'flat';
}) {
  const toneStyle =
    tone === 'ink'
      ? { backgroundColor: colors.ink, borderColor: colors.ink }
      : tone === 'accent'
        ? { backgroundColor: colors.accent, borderColor: colors.ink }
        : tone === 'flat'
          ? { backgroundColor: colors.surfaceAlt, borderColor: 'transparent' }
          : { backgroundColor: colors.surface, borderColor: colors.ink };
  const base = [styles.card, toneStyle, tone === 'surface' && shadowSoft, style];
  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={({ pressed }) => [base, pressed && styles.cardPressed]}
      >
        {children}
      </Pressable>
    );
  }
  return <View style={base}>{children}</View>;
}

export function SectionLabel({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <View style={styles.sectionLabelRow}>
      <View style={styles.sectionLabelLeft}>
        <View style={styles.sectionTick} />
        <Text style={styles.sectionLabelText}>{children}</Text>
      </View>
      {right}
    </View>
  );
}

interface FieldProps extends TextInputProps {
  label: string;
  hint?: string;
  error?: string | null;
  accessory?: React.ReactNode;
  required?: boolean;
}

export function Field({ label, hint, error, accessory, required, style, multiline, ...rest }: FieldProps) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.fieldLabel}>
        {label}
        {required ? <Text style={{ color: colors.danger }}> *</Text> : null}
      </Text>
      <View
        style={[
          styles.inputRow,
          focused && styles.inputRowFocused,
          !!error && styles.inputRowError,
          rest.editable === false && styles.inputRowDisabled,
        ]}
      >
        <TextInput
          {...rest}
          multiline={multiline}
          placeholderTextColor={colors.muted}
          selectionColor={colors.primary}
          onFocus={(e) => {
            setFocused(true);
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            rest.onBlur?.(e);
          }}
          style={[styles.input, multiline && styles.inputMultiline, style]}
          accessibilityLabel={rest.accessibilityLabel ?? label}
        />
        {accessory ? <View style={styles.inputAccessory}>{accessory}</View> : null}
      </View>
      {error ? (
        <View style={styles.errorRow} accessibilityLiveRegion="polite">
          <Icon name="alert" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : hint ? (
        <Text style={styles.hintText}>{hint}</Text>
      ) : null}
    </View>
  );
}

export function Chip({
  label,
  selected = false,
  onPress,
  icon,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: IconName;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled: !!disabled }}
      style={({ pressed }) => [
        styles.chip,
        selected && styles.chipSelected,
        disabled && styles.btnDisabled,
        pressed && styles.pressedSoft,
      ]}
    >
      {icon ? <Icon name={icon} size={20} color={selected ? colors.white : colors.ink} /> : null}
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

const STATUS_LABEL: Record<OperationStatus, string> = {
  draft: 'Rascunho',
  finalized: 'Finalizada',
  sent_printed: 'Enviada/Impressa',
  cancelled: 'Estornado',
};

const STATUS_STYLE: Record<OperationStatus, { bg: string; fg: string; border: string }> = {
  draft: { bg: colors.accent, fg: colors.accentInk, border: colors.ink },
  finalized: { bg: colors.info, fg: colors.white, border: colors.ink },
  sent_printed: { bg: colors.success, fg: colors.white, border: colors.ink },
  cancelled: { bg: colors.surfaceAlt, fg: colors.ink, border: colors.ink },
};

export function statusLabel(status: OperationStatus): string {
  return STATUS_LABEL[status];
}

export function StatusBadge({ status }: { status: OperationStatus }) {
  const s = STATUS_STYLE[status];
  return (
    <View style={[styles.badge, { backgroundColor: s.bg, borderColor: s.border }]}>
      <Text style={[styles.badgeText, { color: s.fg }]}>{STATUS_LABEL[status]}</Text>
    </View>
  );
}

export const TYPE_LABEL: Record<OperationType, string> = {
  withdrawal: 'Baixa',
  transfer: 'Transferência',
  manifest: 'Romaneio',
};

export const TYPE_ICON: Record<OperationType, IconName> = {
  withdrawal: 'box',
  transfer: 'transfer',
  manifest: 'doc',
};

export function TypeBadge({ type, tone = 'surface' }: { type: OperationType; tone?: 'surface' | 'ink' }) {
  const dark = tone === 'ink';
  return (
    <View style={[styles.typeBadge, dark && { backgroundColor: colors.ink, borderColor: colors.ink }]}>
      <Icon name={TYPE_ICON[type]} size={18} color={dark ? colors.white : colors.ink} />
      <Text style={[styles.typeBadgeText, dark && { color: colors.white }]}>{TYPE_LABEL[type]}</Text>
    </View>
  );
}

export function Dialog({
  visible,
  title,
  message,
  children,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  confirmVariant = 'primary',
  onConfirm,
  onCancel,
  hideCancel = false,
  icon,
}: {
  visible: boolean;
  title: string;
  message?: string;
  children?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: ButtonVariant;
  onConfirm: () => void;
  onCancel?: () => void;
  hideCancel?: boolean;
  icon?: IconName;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => onCancel?.()} statusBarTranslucent>
      <View
        style={[
          styles.modalRoot,
          { paddingTop: Math.max(insets.top, space.lg), paddingBottom: Math.max(insets.bottom, space.lg) },
        ]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => (onCancel ? onCancel() : undefined)}
          accessibilityLabel="Fechar diálogo"
          accessibilityRole="button"
        />
        <View style={styles.modalCard} accessibilityViewIsModal>
          {icon ? (
            <View style={styles.modalIcon}>
              <Icon name={icon} size={32} color={colors.ink} />
            </View>
          ) : null}
          <Text style={styles.modalTitle} accessibilityRole="header">
            {title}
          </Text>
          {message ? <Text style={styles.modalMessage}>{message}</Text> : null}
          {children}
          <View style={styles.modalActions}>
            <BigButton
              label={confirmLabel}
              variant={confirmVariant}
              onPress={onConfirm}
              rightIcon={null}
              style={styles.modalBtn}
            />
            {!hideCancel ? (
              <BigButton
                label={cancelLabel}
                variant="secondary"
                onPress={() => onCancel?.()}
                rightIcon={null}
                style={styles.modalBtn}
              />
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

export type ToastTone = 'info' | 'success' | 'warn' | 'error';

export interface ToastMessage {
  id: number;
  text: string;
  tone: ToastTone;
}

export function Toast({ toast, onHide, bottomOffset = 0 }: { toast: ToastMessage | null; onHide: () => void; bottomOffset?: number }) {
  const insets = useSafeAreaInsets();
  const progress = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState<ToastMessage | null>(toast);
  const reduce = useReduceMotion();
  const hideRef = useRef(onHide);
  hideRef.current = onHide;

  useEffect(() => {
    if (!toast) return;
    setShown(toast);
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: reduce ? 120 : motion.quick,
      easing: motion.easeOut,
      useNativeDriver: true,
    }).start();
    const timer = setTimeout(() => {
      Animated.timing(progress, {
        toValue: 0,
        duration: reduce ? 100 : motion.quick,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(() => {
        setShown(null);
        hideRef.current();
      });
    }, toast.tone === 'error' ? 2600 : 1900);
    return () => clearTimeout(timer);
  }, [toast, progress, reduce]);

  if (!shown) return null;
  const toneColor = shown.tone === 'error' ? '#FF9B8F' : shown.tone === 'warn' ? colors.accent : shown.tone === 'success' ? '#8FE3B8' : colors.accent;
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [18, 0] });
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={[
        styles.toast,
        { bottom: Math.max(insets.bottom, 12) + bottomOffset + 12, opacity: progress, transform: [{ translateY }] },
      ]}
    >
      <View style={[styles.toastBar, { backgroundColor: toneColor }]} />
      <Text style={styles.toastText}>{shown.text}</Text>
    </Animated.View>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const pct = Math.max(0, Math.min(1, value));
  return (
    <View>
      <View
        style={styles.progressTrack}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}
        accessibilityLabel={label ?? 'Progresso'}
      >
        <View style={[styles.progressFill, { width: `${Math.round(pct * 100)}%` }]} />
      </View>
      {label ? <Text style={styles.progressLabel}>{label}</Text> : null}
    </View>
  );
}

export function EmptyState({ icon = 'box', title, message }: { icon?: IconName; title: string; message?: string }) {
  return (
    <View style={styles.emptyWrap}>
      <View style={styles.emptyIcon}>
        <Icon name={icon} size={40} color={colors.ink} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {message ? <Text style={styles.emptyMessage}>{message}</Text> : null}
    </View>
  );
}

export function LoadingView({ label = 'Carregando…' }: { label?: string }) {
  return (
    <View style={styles.loadingWrap} accessibilityLiveRegion="polite">
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={styles.loadingText}>{label}</Text>
    </View>
  );
}

export function Divider() {
  return <View style={styles.divider} />;
}

export function Mono({ children, style }: { children: React.ReactNode; style?: StyleProp<import('react-native').TextStyle> }) {
  return <Text style={[styles.mono, style]}>{children}</Text>;
}

export function DateField({
  label,
  value,
  onChange,
  error,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (iso: string) => void;
  error?: string | null;
  disabled?: boolean;
}) {
  const [text, setText] = useState(isoToBr(value));
  const [localError, setLocalError] = useState<string | null>(null);
  useEffect(() => {
    setText(isoToBr(value));
    setLocalError(null);
  }, [value]);
  const handleChange = useCallback(
    (t: string) => {
      setText(t);
      const iso = brToIso(t);
      if (iso) {
        setLocalError(null);
        if (iso !== value) onChange(iso);
      } else {
        setLocalError('Use o formato dd/mm/aaaa');
      }
    },
    [onChange, value],
  );
  const quick = [
    { label: 'Hoje', iso: todayIso(), onPress: () => { setText(isoToBr(todayIso())); setLocalError(null); onChange(todayIso()); } },
    { label: 'Ontem', iso: shiftIsoDate(todayIso(), -1), onPress: () => { const d = shiftIsoDate(todayIso(), -1); setText(isoToBr(d)); setLocalError(null); onChange(d); } },
  ];
  const today = todayIso();
  return (
    <View>
      <Field
        label={label}
        value={text}
        onChangeText={handleChange}
        placeholder="dd/mm/aaaa"
        keyboardType="number-pad"
        maxLength={10}
        error={localError ?? error}
        hint="Toque para editar no formato dia/mês/ano"
        editable={!disabled}
        style={{ fontFamily: mono }}
      />
      {!disabled ? (
        <View style={styles.quickDateRow}>
          {quick.map((q) => (
            <Chip key={q.label} label={q.label} selected={value === q.iso} onPress={q.onPress} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export const styles = StyleSheet.create({
  flex: { flex: 1 },
  safe: { flex: 1, backgroundColor: colors.bg },
  screenContent: { paddingHorizontal: space.xl - 4, paddingTop: space.lg, paddingBottom: space.xxl },
  footer: {
    paddingHorizontal: space.xl - 4,
    paddingTop: space.md,
    backgroundColor: colors.bg,
    borderTopWidth: 2,
    borderTopColor: colors.line,
  },
  pressedSoft: { opacity: 0.7 },
  headerWrap: { marginBottom: space.lg },
  backBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: touch.min,
    paddingRight: space.lg,
    marginBottom: space.xs,
  },
  backText: { fontSize: typo.body, fontWeight: '700', color: colors.ink },
  headerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.md },
  headerRight: { alignItems: 'flex-end' },
  eyebrow: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.ink,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.sm,
    gap: 8,
    marginBottom: space.sm,
  },
  eyebrowDot: { width: 10, height: 10, backgroundColor: colors.accent, borderRadius: 2 },
  eyebrowText: { color: colors.white, fontSize: typo.label, fontWeight: '700', letterSpacing: 1 },
  headerTitle: { fontSize: typo.title, lineHeight: 38, fontWeight: '800', color: colors.ink, letterSpacing: -0.5 },
  headerSubtitle: { fontSize: typo.label, lineHeight: 26, color: colors.muted, marginTop: 4 },
  btnShadowWrap: { borderRadius: radius.md },
  btn: {
    minHeight: 64,
    borderRadius: radius.md,
    borderWidth: 2,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  btnHardEdge: { borderBottomWidth: 4, borderRightWidth: 4 },
  btnLarge: { minHeight: 82, paddingVertical: space.lg },
  btnGhostInteractive: { paddingHorizontal: space.xs },
  btnDisabled: { opacity: 0.4 },
  btnIcon: { width: 32, alignItems: 'center' },
  btnTextWrap: { flex: 1 },
  btnLabel: { fontSize: typo.button, lineHeight: 28, fontWeight: '800' },
  btnLabelLarge: { fontSize: 24, lineHeight: 30 },
  btnSublabel: { fontSize: typo.label, lineHeight: 24, opacity: 0.92, marginTop: 2 },
  card: { borderWidth: 2, borderRadius: radius.lg, padding: space.lg },
  cardPressed: { opacity: 0.86 },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.xl,
    marginBottom: space.sm,
    gap: space.sm,
  },
  sectionLabelLeft: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 },
  sectionTick: { width: 12, height: 20, backgroundColor: colors.accent, borderRadius: 3 },
  sectionLabelText: { fontSize: typo.label, fontWeight: '800', letterSpacing: 1.2, color: colors.ink },
  fieldWrap: { gap: 6 },
  fieldLabel: { fontSize: typo.label, fontWeight: '700', color: colors.ink },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.white,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.sm + 2,
    minHeight: touch.min,
    paddingHorizontal: space.md,
  },
  inputRowFocused: { borderColor: colors.primary, borderWidth: 3, paddingHorizontal: space.md - 1 },
  inputRowError: { borderColor: colors.danger },
  inputRowDisabled: { backgroundColor: colors.surfaceAlt, borderColor: colors.line },
  input: {
    flex: 1,
    minHeight: touch.min,
    fontSize: typo.body,
    color: colors.ink,
    paddingVertical: space.sm,
  },
  inputMultiline: { minHeight: 96, textAlignVertical: 'top', paddingTop: space.md },
  inputAccessory: { marginLeft: space.sm },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  errorText: { fontSize: typo.label, color: colors.danger, fontWeight: '700', flex: 1 },
  hintText: { fontSize: typo.label, color: colors.muted, lineHeight: 24 },
  chip: {
    minHeight: touch.min,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.ink,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  chipSelected: { backgroundColor: colors.ink },
  chipText: { fontSize: typo.label, fontWeight: '700', color: colors.ink },
  chipTextSelected: { color: colors.white },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 2,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeText: { fontSize: typo.label, fontWeight: '800', letterSpacing: 0.4 },
  typeBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: colors.surface,
  },
  typeBadgeText: { fontSize: typo.label, fontWeight: '800', color: colors.ink },
  modalRoot: {
    flex: 1,
    backgroundColor: colors.scrim,
    justifyContent: 'center',
    alignItems: 'center',
    padding: space.lg,
  },
  modalCard: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderColor: colors.ink,
    padding: space.xl,
    gap: space.md,
    shadowColor: colors.shadow,
    shadowOffset: { width: 6, height: 8 },
    shadowOpacity: 0.35,
    shadowRadius: 0,
    elevation: 12,
  },
  modalIcon: {
    width: 60,
    height: 60,
    borderRadius: 16,
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: { fontSize: typo.h2 + 2, lineHeight: 34, fontWeight: '800', color: colors.ink },
  modalMessage: { fontSize: typo.body, lineHeight: 29, color: colors.inkSoft },
  modalActions: { gap: space.sm, marginTop: space.sm },
  modalBtn: { width: '100%' },
  toast: {
    position: 'absolute',
    left: space.lg,
    right: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.ink,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.ink,
    overflow: 'hidden',
    minHeight: touch.min,
    zIndex: 60,
    elevation: 14,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.28,
    shadowRadius: 10,
  },
  toastBar: { width: 8, alignSelf: 'stretch' },
  toastText: {
    flex: 1,
    color: colors.white,
    fontSize: typo.body,
    lineHeight: 27,
    fontWeight: '700',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  progressTrack: {
    height: 18,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.ink,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: colors.accent },
  progressLabel: { fontSize: typo.label, color: colors.inkSoft, marginTop: 6 },
  emptyWrap: { alignItems: 'center', paddingVertical: space.xxl, gap: space.md },
  emptyIcon: {
    width: 76,
    height: 76,
    borderRadius: 20,
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: { fontSize: typo.h2, fontWeight: '800', color: colors.ink, textAlign: 'center' },
  emptyMessage: { fontSize: typo.body, color: colors.muted, textAlign: 'center', lineHeight: 28 },
  loadingWrap: { alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  loadingText: { fontSize: typo.body, color: colors.inkSoft, fontWeight: '600' },
  divider: { height: 2, backgroundColor: colors.line, marginVertical: space.lg },
  mono: { fontFamily: mono, fontSize: typo.label },
  quickDateRow: { flexDirection: 'row', gap: space.sm, marginTop: space.sm, flexWrap: 'wrap' },
});
