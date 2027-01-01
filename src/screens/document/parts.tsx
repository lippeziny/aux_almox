import React, { useEffect, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
} from 'react-native';
import { BigButton, Chip, DateField, Field } from '../../ui/components';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../ui/icons';
import { colors, mono, radius, space } from '../../theme';
import { formatMoneyBr, formatNumberBr } from '../../core/format';
import type { DocumentIssue } from '../../core/documentChecks';
import type { SearchResult, Site } from '../../core/types';

/* ---------------------------------------------------------------- Sheet */

export function SheetModal({
  visible,
  title,
  onClose,
  children,
  footer,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Fechar" accessibilityRole="button" />
        <View style={styles.sheet} accessibilityViewIsModal>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle} accessibilityRole="header">
              {title}
            </Text>
            <Pressable
              onPress={onClose}
              style={styles.sheetClose}
              accessibilityRole="button"
              accessibilityLabel="Fechar"
              hitSlop={8}
            >
              <Icon name="close" size={24} color={colors.ink} />
            </Pressable>
          </View>
          <ScrollView
            style={styles.sheetBody}
            contentContainerStyle={[
              styles.sheetBodyContent,
              !footer && { paddingBottom: Math.max(space.lg, insets.bottom + space.sm) },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
          {footer ? (
            <View style={[styles.sheetFooter, { paddingBottom: Math.max(space.xxl, insets.bottom + space.md) }]}>
              {footer}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

/* ---------------------------------------------------------------- Picker */

export interface PickerOption {
  key: string;
  label: string;
  sub?: string;
  selected?: boolean;
}

export function PickerSheet({
  visible,
  title,
  options,
  onPick,
  onClose,
}: {
  visible: boolean;
  title: string;
  options: PickerOption[];
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  return (
    <SheetModal visible={visible} title={title} onClose={onClose}>
      <View style={styles.pickList}>
        {options.map((o) => (
          <Pressable
            key={o.key}
            onPress={() => onPick(o.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: !!o.selected }}
            style={({ pressed }) => [styles.pickRow, o.selected && styles.pickRowSel, pressed && styles.pressed]}
          >
            <View style={styles.flex}>
              <Text style={styles.pickLabel}>{o.label}</Text>
              {o.sub ? <Text style={styles.pickSub}>{o.sub}</Text> : null}
            </View>
            {o.selected ? <Icon name="check" size={22} color={colors.primary} /> : null}
          </Pressable>
        ))}
      </View>
    </SheetModal>
  );
}

/* ---------------------------------------------------------------- Date */

export function DateSheet({
  visible,
  value,
  onPick,
  onClose,
}: {
  visible: boolean;
  value: string;
  onPick: (iso: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (visible) setDraft(value);
  }, [visible, value]);
  return (
    <SheetModal
      visible={visible}
      title="Data do documento"
      onClose={onClose}
      footer={
        <BigButton label="OK" icon="check" rightIcon={null} variant="primary" onPress={() => onPick(draft)} />
      }
    >
      <DateField label="Data" value={draft} onChange={setDraft} />
    </SheetModal>
  );
}

/* ---------------------------------------------------------------- Name / Solicitação */

export function NameSheet({
  visible,
  title,
  subtitle,
  initialValue,
  requesterMode,
  sites,
  onSaveName,
  onSaveSite,
  onClose,
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  initialValue: string;
  requesterMode?: boolean;
  sites: Site[];
  onSaveName: (name: string) => void;
  onSaveSite?: (siteName: string) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'menu' | 'person' | 'site'>(requesterMode ? 'menu' : 'person');
  const [text, setText] = useState(initialValue);
  const [newSite, setNewSite] = useState('');

  useEffect(() => {
    if (!visible) return;
    setMode(requesterMode ? 'menu' : 'person');
    setText(initialValue);
    setNewSite('');
  }, [visible, requesterMode, initialValue]);

  const body =
    mode === 'menu' ? (
      <>
        {subtitle ? <Text style={styles.sheetHint}>{subtitle}</Text> : null}
        <BigButton
          label="Pessoa"
          sublabel="Digitar o nome de quem solicita"
          icon="signature"
          variant="primary"
          onPress={() => {
            setText('');
            setMode('person');
          }}
          style={styles.mb}
        />
        <BigButton
          label="Obra"
          sublabel="Escolher ou digitar o nome da obra"
          icon="warehouse"
          variant="secondary"
          onPress={() => setMode('site')}
        />
      </>
    ) : mode === 'person' ? (
      <>
        {requesterMode && subtitle ? <Text style={styles.sheetHint}>{subtitle}</Text> : null}
        <Field
          label="Nome"
          value={text}
          onChangeText={setText}
          autoCapitalize="words"
          autoFocus
          placeholder="Nome"
        />
        <View style={styles.sheetBtn}>
          <BigButton
            label="Salvar"
            icon="check"
            rightIcon={null}
            variant="primary"
            disabled={!text.trim()}
            onPress={() => onSaveName(text.trim())}
          />
        </View>
      </>
    ) : (
      <>
        <Text style={styles.sheetHint}>Obras cadastradas</Text>
        {sites.length === 0 ? (
          <Text style={styles.muted}>Nenhuma obra cadastrada. Digite o nome abaixo.</Text>
        ) : (
          <View style={styles.chipWrap}>
            {sites.map((s) => (
              <Chip key={s.id} label={s.name} onPress={() => onSaveSite?.(s.name)} />
            ))}
          </View>
        )}
        <View style={styles.gap} />
        <Field
          label="Nova obra"
          value={newSite}
          onChangeText={setNewSite}
          autoCapitalize="words"
          placeholder="Nome da obra"
        />
        <View style={styles.sheetBtn}>
          <BigButton
            label="Usar esta obra"
            icon="check"
            rightIcon={null}
            variant="primary"
            disabled={!newSite.trim() || !onSaveSite}
            onPress={() => onSaveSite?.(newSite.trim())}
          />
        </View>
      </>
    );

  return (
    <SheetModal visible={visible} title={title} onClose={onClose}>
      {body}
    </SheetModal>
  );
}

/* ---------------------------------------------------------------- Signature */

export function SignatureSheet({
  visible,
  title,
  hasSignature,
  imageUri,
  onSign,
  onRemove,
  onClose,
}: {
  visible: boolean;
  title: string;
  hasSignature: boolean;
  imageUri: string | null;
  onSign: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <SheetModal visible={visible} title={title} onClose={onClose}>
      <View style={styles.sigPreview}>
        {hasSignature && imageUri ? (
          <Image source={{ uri: imageUri }} style={styles.sigImage} resizeMode="contain" />
        ) : (
          <Text style={styles.muted}>{hasSignature ? 'Assinatura salva.' : 'Sem assinatura.'}</Text>
        )}
      </View>
      <BigButton
        label={hasSignature ? 'Assinar de novo' : 'Assinar'}
        icon="signature"
        variant="primary"
        onPress={onSign}
        style={styles.mb}
      />
      {hasSignature ? (
        <BigButton label="Apagar" icon="trash" rightIcon={null} variant="secondary" onPress={onRemove} />
      ) : null}
    </SheetModal>
  );
}

/* ---------------------------------------------------------------- Verify */

export function VerifySheet({
  visible,
  issues,
  errors,
  warns,
  canFinalize,
  onPick,
  onFinalize,
  onClose,
}: {
  visible: boolean;
  issues: DocumentIssue[];
  errors: number;
  warns: number;
  canFinalize: boolean;
  onPick: (issue: DocumentIssue) => void;
  onFinalize: () => void;
  onClose: () => void;
}) {
  return (
    <SheetModal
      visible={visible}
      title="Verificar documento"
      onClose={onClose}
      footer={
        canFinalize ? (
          <BigButton label="Finalizar documento" icon="check" rightIcon={null} variant="primary" onPress={onFinalize} />
        ) : undefined
      }
    >
      {errors === 0 && warns === 0 ? (
        <View style={styles.okBox}>
          <Icon name="check" size={26} color={colors.success} />
          <Text style={styles.okText}>Tudo certo. Nada pendente para finalizar.</Text>
        </View>
      ) : (
        <>
          {errors > 0 ? (
            <Text style={styles.verifyErrors}>
              {errors} pendência{errors === 1 ? '' : 's'} para finalizar
            </Text>
          ) : null}
          {warns > 0 ? (
            <Text style={styles.verifyWarns}>
              {warns} aviso{warns === 1 ? '' : 's'} — não impede finalizar
            </Text>
          ) : null}
          <View style={styles.issueList}>
            {issues.map((issue, i) => (
              <Pressable
                key={`${i}-${issue.message}`}
                onPress={() => onPick(issue)}
                style={({ pressed }) => [styles.issueRow, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={issue.message}
              >
                <View style={[styles.issueDot, issue.severity === 'error' ? styles.dotError : styles.dotWarn]} />
                <Text style={styles.issueText}>{issue.message}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </SheetModal>
  );
}

/* ---------------------------------------------------------------- Stock consult */

export function StockConsultSheet({
  visible,
  initialQuery,
  search,
  onPick,
  onClose,
}: {
  visible: boolean;
  initialQuery: string;
  search: (query: string) => Promise<SearchResult[]>;
  onPick: (r: SearchResult) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setQuery(initialQuery);
    setResults([]);
    setSearched(false);
  }, [visible, initialQuery]);

  useEffect(() => {
    if (!visible) return;
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      search(q)
        .then((list) => {
          if (!alive) return;
          setResults(list);
          setSearched(true);
          setLoading(false);
        })
        .catch(() => {
          if (!alive) return;
          setResults([]);
          setSearched(true);
          setLoading(false);
        });
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [visible, query, search]);

  return (
    <SheetModal visible={visible} title="Consulta de estoque" onClose={onClose}>
      <Field
        label="Buscar"
        value={query}
        onChangeText={setQuery}
        autoCapitalize="characters"
        autoCorrect={false}
        placeholder="Código ou descrição"
        autoFocus
      />
      {loading ? <Text style={styles.muted}>Buscando…</Text> : null}
      {!loading && searched && results.length === 0 ? (
        <Text style={styles.muted}>Nenhum item encontrado.</Text>
      ) : null}
      <View style={styles.pickList}>
        {results.map((r) => (
          <Pressable
            key={`${r.source}-${r.code}-${r.warehouseId ?? 'sap'}`}
            onPress={() => onPick(r)}
            style={({ pressed }) => [styles.pickRow, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <View style={styles.flex}>
              <Text style={styles.pickLabel}>
                {r.code} · {r.description}
              </Text>
              <Text style={styles.pickSub}>
                {r.source === 'sap'
                  ? `Só na Base SAP · ${r.unit || '—'}${r.unitPrice !== null ? ` · ${formatMoneyBr(r.unitPrice)}` : ''}`
                  : `Saldo ${formatNumberBr(r.quantity ?? 0, 3)} ${r.unit} · ${r.warehouseName}`}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>
    </SheetModal>
  );
}

/* ---------------------------------------------------------------- Edit bar */

export interface EditBarSuggestion {
  key: string;
  title: string;
  subtitle?: string;
  onPress: () => void;
}

export function EditBar({
  label,
  value,
  onChangeText,
  keyboardType,
  onPrev,
  onNext,
  onOk,
  onSubmit,
  onConsult,
  suggestions,
  inputKey,
  canPrev,
  canNext,
  bottomOffset,
}: {
  label: string;
  value: string;
  onChangeText: (t: string) => void;
  keyboardType?: KeyboardTypeOptions;
  onPrev: () => void;
  onNext: () => void;
  onOk: () => void;
  onSubmit?: () => void;
  onConsult: () => void;
  suggestions: EditBarSuggestion[];
  inputKey: string;
  canPrev: boolean;
  canNext: boolean;
  bottomOffset: number;
}) {
  return (
    <View style={[styles.editBar, { paddingBottom: Math.max(space.sm, bottomOffset) }]}>
      {suggestions.length > 0 ? (
        <View style={styles.sugBox}>
          <ScrollView keyboardShouldPersistTaps="always" style={styles.sugScroll}>
            {suggestions.map((s) => (
              <Pressable
                key={s.key}
                onPress={s.onPress}
                style={({ pressed }) => [styles.sugRow, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text style={styles.sugTitle} numberOfLines={1}>
                  {s.title}
                </Text>
                {s.subtitle ? (
                  <Text style={styles.sugSub} numberOfLines={1}>
                    {s.subtitle}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
      <View style={styles.editHead}>
        <Text style={styles.editLabel} numberOfLines={1}>
          {label}
        </Text>
        <Pressable
          onPress={onConsult}
          style={styles.consultBtn}
          accessibilityRole="button"
          accessibilityLabel="Consultar estoque"
        >
          <Icon name="search" size={20} color={colors.ink} />
          <Text style={styles.consultText}>Consultar</Text>
        </Pressable>
      </View>
      <TextInput
        key={inputKey}
        value={value}
        onChangeText={onChangeText}
        style={styles.editInput}
        autoFocus
        autoCorrect={false}
        autoCapitalize="characters"
        keyboardType={keyboardType ?? 'default'}
        returnKeyType="next"
        blurOnSubmit={false}
        onSubmitEditing={onSubmit ?? onNext}
        placeholder="Digite…"
        placeholderTextColor={colors.muted}
        selectTextOnFocus
      />
      <View style={styles.editBtns}>
        <Pressable
          onPress={onPrev}
          disabled={!canPrev}
          style={({ pressed }) => [styles.editBtn, !canPrev && styles.editBtnOff, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Anterior"
          accessibilityState={{ disabled: !canPrev }}
        >
          <Text style={styles.editBtnText}>◀ Anterior</Text>
        </Pressable>
        <Pressable
          onPress={onOk}
          style={({ pressed }) => [styles.editBtn, styles.editBtnOk, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="OK"
        >
          <Text style={[styles.editBtnText, styles.editBtnOkText]}>OK</Text>
        </Pressable>
        <Pressable
          onPress={onNext}
          disabled={!canNext}
          style={({ pressed }) => [styles.editBtn, !canNext && styles.editBtnOff, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Próximo"
          accessibilityState={{ disabled: !canNext }}
        >
          <Text style={styles.editBtnText}>Próximo ▶</Text>
        </Pressable>
      </View>
    </View>
  );
}

/* ---------------------------------------------------------------- Row actions */

export function RowActionBar({
  label,
  multi,
  canUp,
  canDown,
  onDuplicate,
  onInsertAbove,
  onInsertBelow,
  onUp,
  onDown,
  onDelete,
  onCancel,
  bottomOffset,
}: {
  label: string;
  multi: boolean;
  canUp: boolean;
  canDown: boolean;
  onDuplicate?: () => void;
  onInsertAbove?: () => void;
  onInsertBelow?: () => void;
  onUp?: () => void;
  onDown?: () => void;
  onDelete: () => void;
  onCancel: () => void;
  bottomOffset: number;
}) {
  return (
    <View style={[styles.rowBar, { paddingBottom: Math.max(space.sm, bottomOffset) }]}>
      <View style={styles.rowBarHead}>
        <Text style={styles.rowBarLabel}>{label}</Text>
        <Pressable
          onPress={onCancel}
          style={styles.rowBarClose}
          accessibilityRole="button"
          accessibilityLabel="Fechar ações"
          hitSlop={8}
        >
          <Icon name="close" size={22} color={colors.ink} />
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowBarScroll}>
        {!multi && onDuplicate ? <RowBarBtn label="Duplicar" icon="doc" onPress={onDuplicate} /> : null}
        {!multi && onInsertAbove ? <RowBarBtn label="Inserir acima" icon="plus" onPress={onInsertAbove} /> : null}
        {!multi && onInsertBelow ? <RowBarBtn label="Inserir abaixo" icon="plus" onPress={onInsertBelow} /> : null}
        {!multi && onUp ? <RowBarBtn label="Mover ↑" icon="arrow-left" onPress={onUp} disabled={!canUp} /> : null}
        {!multi && onDown ? <RowBarBtn label="Mover ↓" icon="arrow-right" onPress={onDown} disabled={!canDown} /> : null}
        <RowBarBtn label={multi ? 'Excluir selecionadas' : 'Excluir'} icon="trash" onPress={onDelete} danger />
      </ScrollView>
    </View>
  );
}

function RowBarBtn({
  label,
  icon,
  onPress,
  danger,
  disabled,
}: {
  label: string;
  icon: React.ComponentProps<typeof Icon>['name'];
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.rowBarBtn,
        danger && styles.rowBarBtnDanger,
        disabled && styles.editBtnOff,
        pressed && styles.pressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
    >
      <Icon name={icon} size={18} color={danger ? colors.onDanger : colors.ink} />
      <Text style={[styles.rowBarBtnText, danger && styles.rowBarBtnTextDanger]}>{label}</Text>
    </Pressable>
  );
}

/* ---------------------------------------------------------------- Styles */

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { height: space.md },
  mb: { marginBottom: space.sm },
  muted: { color: colors.muted, fontSize: 16, marginTop: space.sm },
  pressed: { opacity: 0.7 },
  overlay: {
    flex: 1,
    backgroundColor: colors.scrim,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '86%',
    paddingTop: space.md,
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  sheetTitle: { fontSize: 22, fontWeight: '700', color: colors.ink, flex: 1 },
  sheetClose: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetBody: { paddingHorizontal: space.lg },
  sheetBodyContent: { paddingBottom: space.lg },
  sheetFooter: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.xxl,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  sheetHint: { fontSize: 16, color: colors.muted, marginBottom: space.md },
  sheetBtn: { marginTop: space.md },
  pickList: { marginTop: space.sm },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    marginBottom: space.sm,
  },
  pickRowSel: { borderColor: colors.primary, backgroundColor: '#EAF3EE' },
  pickLabel: { fontSize: 18, color: colors.ink, fontWeight: '600' },
  pickSub: { fontSize: 15, color: colors.muted, marginTop: 2 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  sigPreview: {
    minHeight: 120,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    backgroundColor: colors.white,
    marginBottom: space.md,
    padding: space.sm,
  },
  sigImage: { width: '100%', height: 120 },
  okBox: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.md },
  okText: { fontSize: 18, color: colors.ink, flex: 1 },
  verifyErrors: { fontSize: 18, fontWeight: '700', color: colors.danger, marginTop: space.sm },
  verifyWarns: { fontSize: 17, fontWeight: '600', color: '#7A5A00', marginTop: space.sm },
  issueList: { marginTop: space.sm },
  issueRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  issueDot: { width: 12, height: 12, borderRadius: 6, marginTop: 6 },
  dotError: { backgroundColor: colors.danger },
  dotWarn: { backgroundColor: colors.accent },
  issueText: { fontSize: 17, color: colors.ink, flex: 1, lineHeight: 23 },
  editBar: {
    backgroundColor: colors.surface,
    borderTopWidth: 2,
    borderTopColor: colors.ink,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
  },
  sugBox: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    marginBottom: space.sm,
  },
  sugScroll: { maxHeight: 160 },
  sugRow: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceAlt,
    minHeight: 48,
    justifyContent: 'center',
  },
  sugTitle: { fontSize: 17, fontWeight: '600', color: colors.ink },
  sugSub: { fontSize: 14, color: colors.muted, marginTop: 2 },
  editHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  editLabel: { fontSize: 17, fontWeight: '700', color: colors.ink, flex: 1 },
  consultBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
  },
  consultText: { fontSize: 15, fontWeight: '600', color: colors.ink },
  editInput: {
    height: 56,
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    fontSize: 22,
    color: colors.ink,
    backgroundColor: colors.white,
    marginTop: space.xs,
  },
  editBtns: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  editBtn: {
    flex: 1,
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceAlt,
    paddingHorizontal: space.xs,
  },
  editBtnOk: { backgroundColor: colors.primary, borderColor: colors.primary, flex: 0.7 },
  editBtnOff: { opacity: 0.4 },
  editBtnText: { fontSize: 17, fontWeight: '700', color: colors.ink },
  editBtnOkText: { color: colors.onPrimary },
  rowBar: {
    backgroundColor: colors.surface,
    borderTopWidth: 2,
    borderTopColor: colors.ink,
    paddingTop: space.sm,
  },
  rowBarHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.md,
    marginBottom: space.xs,
  },
  rowBarLabel: { fontSize: 18, fontWeight: '700', color: colors.ink },
  rowBarClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  rowBarScroll: { paddingHorizontal: space.md, gap: space.sm, paddingBottom: space.xs },
  rowBarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceAlt,
  },
  rowBarBtnDanger: { backgroundColor: colors.danger, borderColor: colors.danger },
  rowBarBtnText: { fontSize: 16, fontWeight: '700', color: colors.ink, fontFamily: mono },
  rowBarBtnTextDanger: { color: colors.onDanger },
});
