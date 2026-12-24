import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  DEFAULT_SIGNATURE_BOX,
  analyzeTemplate,
  normalizeSignatureBox,
  parseSignatureBoxes,
} from '../core/xlsx/labels';
import { BigButton, Card, Dialog, Field, Header, LoadingView, Screen, SectionLabel } from '../ui/components';
import { colors, mono, radius, space } from '../theme';
import type { SignatureBox, SignatureBoxes, SignatureSlot, SignatureTag, TemplateKind } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'SignatureLayout'>;

const TAG_ORDER: SignatureTag[] = ['solicitante', 'autorizador', 'almoxarife', 'entregue_por', 'retirador'];
const TAG_TITLE: Record<SignatureTag, string> = {
  solicitante: 'Solicitante',
  autorizador: 'Autorizada por',
  almoxarife: 'Almoxarife',
  entregue_por: 'Entregue por',
  retirador: 'Retirador',
};

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function PercentField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(round1(value)));
  useEffect(() => {
    const parsed = Number(text.replace(',', '.'));
    if (!Number.isFinite(parsed) || Math.abs(parsed - value) > 0.05) setText(String(round1(value)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <View style={styles.percentField}>
      <Field
        label={label}
        value={text}
        keyboardType="decimal-pad"
        onChangeText={(t) => {
          setText(t);
          const parsed = Number(t.replace(',', '.'));
          if (Number.isFinite(parsed)) onChange(Math.min(max, Math.max(min, parsed)));
        }}
        onBlur={() => setText(String(round1(value)))}
        returnKeyType="done"
      />
    </View>
  );
}

function SignaturePreview({
  slot,
  box,
  onChange,
}: {
  slot: SignatureSlot;
  box: SignatureBox;
  onChange: (b: SignatureBox) => void;
}) {
  const [layout, setLayout] = useState({ w: 0, h: 0 });
  const boxRef = useRef(box);
  boxRef.current = box;
  const sizeRef = useRef({ w: 0, h: 0 });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const startRef = useRef(box);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        startRef.current = boxRef.current;
      },
      onPanResponderMove: (_, g) => {
        const { w, h } = sizeRef.current;
        if (!w || !h) return;
        const start = startRef.current;
        onChangeRef.current(
          normalizeSignatureBox({
            ...start,
            xPct: start.xPct + (g.dx / w) * 100,
            yPct: start.yPct + (g.dy / h) * 100,
          }),
        );
      },
    }),
  ).current;

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    sizeRef.current = { w: width, h: height };
    setLayout({ w: width, h: height });
  };

  const aspect = slot.nativeWidth / Math.max(1, slot.nativeHeight);
  const previewHeight = Math.max(72, Math.min(190, (layout.w || 300) / Math.max(0.2, aspect)));

  return (
    <View style={styles.previewWrap}>
      <View
        style={[styles.preview, { height: previewHeight }]}
        onLayout={onLayout}
        accessibilityLabel={`Prévia do campo de assinatura ${slot.cell}`}
      >
        <View style={styles.previewLine} />
        <View
          {...pan.panHandlers}
          style={[
            styles.dragBox,
            {
              left: `${box.xPct}%`,
              top: `${box.yPct}%`,
              width: `${box.wPct}%`,
              height: `${box.hPct}%`,
            },
          ]}
        >
          <Text style={styles.dragLabel} numberOfLines={1}>
            arraste
          </Text>
        </View>
      </View>
      <Text style={styles.slotInfo}>
        Aba {slot.sheet} · célula {slot.cell} · {slot.cols} coluna(s) × {slot.rows} linha(s) ·{' '}
        {Math.round(aspect * 10) / 10}:1
      </Text>
    </View>
  );
}

export function SignatureLayoutScreen({ navigation, route }: Props) {
  const { kind, customId } = route.params;
  const { repo, fs } = useRuntime();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modelName, setModelName] = useState('');
  const [filePath, setFilePath] = useState('');
  const [activePath, setActivePath] = useState('');
  const [targetCustomId, setTargetCustomId] = useState<number | null>(null);
  const [slots, setSlots] = useState<SignatureSlot[]>([]);
  const [boxes, setBoxes] = useState<SignatureBoxes>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const [active, customs] = await Promise.all([
        repo.getTemplate(kind),
        repo.listCustomTemplates(kind),
      ]);
      let path = '';
      let boxesJson = '';
      let name = kind === 'manifest' ? 'Romaneio (fora de estoque)' : 'Baixa / Transferência (Requisição)';
      let targetCustom: number | null = null;
      if (customId !== undefined && customId !== null) {
        const c = customs.find((x) => x.id === customId);
        if (!c) throw new Error('Modelo personalizado não encontrado.');
        path = c.filePath;
        boxesJson = c.signatureBoxesJson || '';
        name = c.name;
        targetCustom = c.id;
      } else if (active) {
        path = active.filePath;
        boxesJson = active.signatureBoxesJson || '';
        const activeCustom = customs.find((x) => x.filePath === path);
        if (activeCustom) {
          name = activeCustom.name;
          targetCustom = activeCustom.id;
          if (!boxesJson) boxesJson = activeCustom.signatureBoxesJson || '';
        }
      }
      if (!path) throw new Error('Modelo Excel não configurado.');
      if (!(await fs.exists(path))) throw new Error('Arquivo do modelo Excel não encontrado.');
      const bytes = await fs.read(path);
      const labels = analyzeTemplate(bytes);
      const parsed = parseSignatureBoxes(boxesJson);
      const next: SignatureBoxes = {};
      for (const tag of TAG_ORDER) {
        if (!labels.signatureSlots.some((s) => s.tag === tag)) continue;
        next[tag] = normalizeSignatureBox(parsed[tag] ?? DEFAULT_SIGNATURE_BOX);
      }
      setModelName(name);
      setFilePath(path);
      setActivePath(active?.filePath ?? '');
      setTargetCustomId(targetCustom);
      setSlots(labels.signatureSlots);
      setBoxes(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [repo, fs, kind, customId]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateBox = (tag: SignatureTag, patch: Partial<SignatureBox>) => {
    setBoxes((prev) => ({
      ...prev,
      [tag]: normalizeSignatureBox({ ...(prev[tag] ?? DEFAULT_SIGNATURE_BOX), ...patch }),
    }));
  };

  const resetDefaults = () => {
    const next: SignatureBoxes = {};
    for (const tag of TAG_ORDER) {
      if (boxes[tag]) next[tag] = { ...DEFAULT_SIGNATURE_BOX };
    }
    setBoxes(next);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const clean: SignatureBoxes = {};
      for (const tag of TAG_ORDER) {
        if (boxes[tag]) clean[tag] = normalizeSignatureBox(boxes[tag]);
      }
      const json = JSON.stringify(clean);
      if (targetCustomId !== null) await repo.updateCustomTemplate(targetCustomId, { signatureBoxesJson: json });
      if (activePath && activePath === filePath) await repo.updateTemplateSignatureBoxes(kind, json);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const groups = TAG_ORDER.map((tag) => ({
    tag,
    occurrences: slots.filter((s) => s.tag === tag),
  })).filter((g) => g.occurrences.length > 0);

  if (loading) {
    return (
      <Screen>
        <Header title="Posição das assinaturas" onBack={() => navigation.goBack()} />
        <LoadingView label="Analisando modelo…" />
      </Screen>
    );
  }

  const kindTitle = kind === 'manifest' ? 'Romaneio' : 'Requisição';

  return (
    <>
      <Screen
        testID="signature-layout-screen"
        keyboard
        footer={
          groups.length > 0 ? (
            <BigButton
              label="Salvar posição das assinaturas"
              sublabel="As próximas assinaturas usarão esta posição"
              icon="check"
              rightIcon={null}
              variant="primary"
              size="large"
              loading={saving}
              disabled={saving}
              onPress={() => void save()}
              testID="save-signature-layout"
            />
          ) : undefined
        }
      >
        <Header
          eyebrow={`MODELO · ${kindTitle.toUpperCase()}`}
          title="Posição das assinaturas"
          subtitle={modelName}
          onBack={() => navigation.goBack()}
        />

        <Card tone="flat" style={styles.info}>
          <Text style={styles.infoText}>
            Arraste a caixa dentro de cada campo ou informe os percentuais para posicionar a imagem da
            assinatura com precisão. A imagem é ajustada sem distorcer; o ajuste vale para todas as
            ocorrências da mesma etiqueta (por exemplo, todas as páginas).
          </Text>
        </Card>

        {error ? (
          <Card style={styles.errorCard}>
            <Text style={styles.errorText}>{error}</Text>
          </Card>
        ) : null}

        {groups.length === 0 ? (
          <Card>
            <Text style={styles.emptyText}>
              Nenhum campo de assinatura com etiqueta foi encontrado neste modelo. Use etiquetas como{' '}
              {'{solicitante}'}, {'{autorizador}'}, {'{almoxarife}'}, {'{entregue_por}'} ou {'{retirador}'}{' '}
              em uma célula mesclada.
            </Text>
          </Card>
        ) : (
          groups.map(({ tag, occurrences }) => {
            const slot = occurrences[0];
            const box = boxes[tag] ?? DEFAULT_SIGNATURE_BOX;
            return (
              <View key={tag}>
                <SectionLabel>{`${TAG_TITLE[tag]} · {${tag}}`}</SectionLabel>
                <Card style={styles.card}>
                  {occurrences.length > 1 ? (
                    <Text style={styles.multiHint}>
                      {occurrences.length} ocorrências neste modelo (abas/células:{' '}
                      {occurrences.map((s) => `${s.sheet}!${s.cell}`).join(', ')}). O mesmo ajuste é aplicado a
                      todas.
                    </Text>
                  ) : null}
                  <SignaturePreview slot={slot} box={box} onChange={(b) => updateBox(tag, b)} />
                  <View style={styles.percentRow}>
                    <PercentField
                      label="X (%)"
                      value={box.xPct}
                      min={0}
                      max={100 - box.wPct}
                      onChange={(v) => updateBox(tag, { xPct: v })}
                    />
                    <PercentField
                      label="Y (%)"
                      value={box.yPct}
                      min={0}
                      max={100 - box.hPct}
                      onChange={(v) => updateBox(tag, { yPct: v })}
                    />
                    <PercentField
                      label="Largura (%)"
                      value={box.wPct}
                      min={1}
                      max={100}
                      onChange={(v) => updateBox(tag, { wPct: v })}
                    />
                    <PercentField
                      label="Altura (%)"
                      value={box.hPct}
                      min={1}
                      max={100}
                      onChange={(v) => updateBox(tag, { hPct: v })}
                    />
                  </View>
                </Card>
              </View>
            );
          })
        )}

        {groups.length > 0 ? (
          <BigButton
            label="Centralizar nas posições padrão"
            sublabel="Volta para 90% do campo, centralizado"
            icon="undo"
            rightIcon={null}
            variant="secondary"
            disabled={saving}
            onPress={resetDefaults}
            style={styles.resetBtn}
          />
        ) : null}
      </Screen>

      <Dialog
        visible={saved}
        title="Posição salva"
        message={
          groups.length > 0
            ? 'As próximas assinaturas geradas neste modelo usarão a posição ajustada.'
            : 'Nenhum campo de assinatura foi encontrado; nada foi alterado.'
        }
        icon="check"
        confirmLabel="Voltar"
        hideCancel
        onConfirm={() => {
          setSaved(false);
          navigation.goBack();
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  info: { marginBottom: space.md },
  infoText: { fontSize: 18, color: colors.muted, lineHeight: 26 },
  errorCard: { marginBottom: space.md },
  errorText: { fontSize: 19, color: colors.danger, lineHeight: 27, fontWeight: '700' },
  emptyText: { fontSize: 19, color: colors.inkSoft, lineHeight: 28 },
  card: { marginBottom: space.md },
  previewWrap: { marginBottom: space.sm },
  preview: {
    width: '100%',
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    overflow: 'hidden',
  },
  previewLine: {
    position: 'absolute',
    left: '5%',
    right: '5%',
    bottom: '20%',
    height: 2,
    backgroundColor: colors.muted,
  },
  dragBox: {
    position: 'absolute',
    borderWidth: 3,
    borderColor: colors.primary,
    backgroundColor: 'rgba(0,0,0,0.10)',
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dragLabel: { fontSize: 18, fontWeight: '800', color: colors.primary },
  slotInfo: { fontSize: 17, color: colors.muted, lineHeight: 24, marginTop: space.xs, fontFamily: mono },
  multiHint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginBottom: space.sm },
  percentRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  percentField: { flexGrow: 1, flexBasis: '45%', minWidth: 120 },
  resetBtn: { marginBottom: space.xl },
});
