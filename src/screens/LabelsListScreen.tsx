import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Header, Screen, SectionLabel, useReduceMotion } from '../ui/components';
import { colors, mono, radius, space, touch } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'LabelsList'>;

type Phase = 'idle' | 'highlight' | 'scan' | 'done';

type TagInfo = {
  tag: string;
  description: string;
  example: string;
};

type Group = {
  title: string;
  tags: string[];
};

const TAG_INFO: Record<string, TagInfo> = {
  codigo_formulario: {
    tag: 'codigo_formulario',
    description: 'Código do formulário no cabeçalho do modelo',
    example: 'FOR ALM 012',
  },
  revisao: {
    tag: 'revisao',
    description: 'Revisão do formulário no cabeçalho do modelo',
    example: '001',
  },
  data_emissao: {
    tag: 'data_emissao',
    description: 'Data de emissão do formulário (também aceita {data_revisao})',
    example: '12/07/2025',
  },
  data: {
    tag: 'data',
    description: 'Data da operação (dd/mm/aaaa)',
    example: '23/12/2026',
  },
  numero_documento: {
    tag: 'numero_documento',
    description: 'Número do documento, atribuído ao finalizar (vazio no rascunho)',
    example: 'BX-2026-000123',
  },
  deposito_origem: {
    tag: 'deposito_origem',
    description: 'Depósito(s) de origem usados nos itens, separados por " / "',
    example: 'ALMOX CENTRAL / FARMÁCIA',
  },
  deposito_destino: {
    tag: 'deposito_destino',
    description: 'Depósito destino da transferência ou romaneio',
    example: 'OBRA NORTE',
  },
  solicitante: {
    tag: 'solicitante',
    description: 'Assinatura do solicitante; no modo Obra, recebe o nome da obra centralizado',
    example: 'Assinatura',
  },
  solicitante_nome: {
    tag: 'solicitante_nome',
    description: 'Nome legível digitado do solicitante (vazio no modo Obra)',
    example: 'Maria Souza',
  },
  autorizador: {
    tag: 'autorizador',
    description: 'Assinatura de quem autoriza (opcional)',
    example: 'Assinatura',
  },
  autorizador_nome: {
    tag: 'autorizador_nome',
    description: 'Nome legível digitado de quem autoriza (opcional)',
    example: 'João Pereira',
  },
  almoxarife: {
    tag: 'almoxarife',
    description: 'Assinatura do almoxarife',
    example: 'Assinatura',
  },
  almoxarife_nome: {
    tag: 'almoxarife_nome',
    description: 'Nome legível digitado do almoxarife',
    example: 'Carlos Lima',
  },
  entregue_por: {
    tag: 'entregue_por',
    description: 'Assinatura de quem entrega no romaneio',
    example: 'Assinatura',
  },
  entregue_por_nome: {
    tag: 'entregue_por_nome',
    description: 'Nome legível de quem entrega no romaneio',
    example: 'Carlos Lima',
  },
  retirador: {
    tag: 'retirador',
    description: 'Assinatura de quem retira no romaneio',
    example: 'Assinatura',
  },
  retirador_nome: {
    tag: 'retirador_nome',
    description: 'Nome legível de quem retira no romaneio',
    example: 'Maria Souza',
  },
  data_retirada: {
    tag: 'data_retirada',
    description: 'Data de retirada (dd/mm/aaaa)',
    example: '23/12/2026',
  },
  item: {
    tag: 'item',
    description: 'Número sequencial do item (1, 2, 3…)',
    example: '1',
  },
  codigo: {
    tag: 'codigo',
    description: 'Código do item',
    example: '76170400010',
  },
  descricao: {
    tag: 'descricao',
    description: 'Descrição do item',
    example: 'CAMISA AZUL GOLA POLO MASC. TAM. 42',
  },
  qtd: {
    tag: 'qtd',
    description: 'Quantidade do item (como número)',
    example: '234',
  },
  und: {
    tag: 'und',
    description: 'Unidade do item',
    example: 'UN',
  },
  centro_custo: {
    tag: 'centro_custo',
    description: 'Código do centro de custo do item',
    example: '29.10.38',
  },
  aplicacao: {
    tag: 'aplicacao',
    description: 'Aplicação do item',
    example: 'REPOSIÇÃO',
  },
  preco_unit: {
    tag: 'preco_unit',
    description: 'Preço unitário do item (como número)',
    example: '89,90',
  },
  preco_total: {
    tag: 'preco_total',
    description: 'Preço total do item (quantidade × preço unitário)',
    example: '21.036,60',
  },
  total: {
    tag: 'total',
    description: 'Valor total da operação',
    example: '21.036,60',
  },
};

const GROUPS: Group[] = [
  {
    title: 'Cabeçalho do formulário',
    tags: ['codigo_formulario', 'revisao', 'data_emissao'],
  },
  {
    title: 'Operação',
    tags: ['numero_documento', 'data', 'deposito_origem', 'deposito_destino'],
  },
  {
    title: 'Itens',
    tags: ['item', 'codigo', 'descricao', 'qtd', 'und', 'centro_custo', 'aplicacao', 'preco_unit', 'preco_total'],
  },
  {
    title: 'Assinaturas e nomes',
    tags: ['solicitante_nome', 'solicitante', 'autorizador_nome', 'autorizador', 'almoxarife_nome', 'almoxarife', 'entregue_por_nome', 'entregue_por', 'retirador_nome', 'retirador', 'data_retirada'],
  },
  {
    title: 'Totais',
    tags: ['total'],
  },
];

const ITEM_DEMO: { tag: string; width: number }[] = [
  { tag: 'item', width: 74 },
  { tag: 'codigo', width: 160 },
  { tag: 'descricao', width: 340 },
  { tag: 'qtd', width: 84 },
  { tag: 'und', width: 76 },
  { tag: 'centro_custo', width: 150 },
  { tag: 'aplicacao', width: 170 },
  { tag: 'preco_unit', width: 130 },
  { tag: 'preco_total', width: 140 },
];

const SIGN_DEMO: { tag: string; width: number }[] = [
  { tag: 'solicitante_nome', width: 230 },
  { tag: 'solicitante', width: 230 },
  { tag: 'autorizador_nome', width: 230 },
  { tag: 'autorizador', width: 230 },
  { tag: 'almoxarife_nome', width: 230 },
  { tag: 'almoxarife', width: 230 },
];

function displayValue(tag: string): string {
  if (tag === 'solicitante' || tag === 'autorizador' || tag === 'almoxarife' || tag === 'entregue_por' || tag === 'retirador') {
    return 'Assinatura';
  }
  return TAG_INFO[tag]?.example ?? '';
}

function MiniSheet({
  title,
  columns,
  phase,
  reduceMotion,
  progress,
}: {
  title: string;
  columns: { tag: string; width: number }[];
  phase: Phase;
  reduceMotion: boolean;
  progress: Animated.Value;
}) {
  const totalWidth = useMemo(() => columns.reduce((sum, column) => sum + column.width, 0), [columns]);
  const translateX = useMemo(
    () =>
      progress.interpolate({
        inputRange: [0, 1],
        outputRange: [0, Math.max(0, totalWidth - 72)],
      }),
    [progress, totalWidth],
  );
  const showScan = !reduceMotion && phase === 'scan';
  const highlight = !reduceMotion && (phase === 'highlight' || phase === 'scan');

  const renderRow = (values: string[], isAfter: boolean) => (
    <View style={[styles.sheetFrame, { width: totalWidth }]}>
      {columns.map((column, index) => {
        const isSignature = ['solicitante', 'autorizador', 'almoxarife', 'entregue_por', 'retirador'].includes(column.tag);
        return (
          <View
            key={`${column.tag}-${isAfter ? 'after' : 'before'}`}
            style={[
              styles.sheetCell,
              { width: column.width },
              highlight && !isAfter ? styles.sheetCellHighlight : null,
            ]}
          >
            <Text
              style={[
                styles.sheetText,
                !isAfter && styles.tagText,
                isAfter && isSignature ? styles.signatureValue : null,
              ]}
              numberOfLines={3}
            >
              {values[index]}
            </Text>
          </View>
        );
      })}
      {showScan && !isAfter ? (
        <Animated.View pointerEvents="none" style={[styles.scanBar, { transform: [{ translateX }] }]} />
      ) : null}
    </View>
  );

  const beforeValues = columns.map((column) => `{${column.tag}}`);
  const afterValues = columns.map((column) => displayValue(column.tag));

  return (
    <Card style={styles.exampleCard}>
      <Text style={styles.exampleTitle}>{title}</Text>
      {reduceMotion ? (
        <>
          <Text style={styles.subLabel}>Antes</Text>
          {renderRow(beforeValues, false)}
          <Text style={styles.subLabel}>Depois</Text>
          {renderRow(afterValues, true)}
        </>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sheetScroll}>
          {renderRow(phase === 'done' ? afterValues : beforeValues, phase === 'done')}
        </ScrollView>
      )}
    </Card>
  );
}

export function LabelsListScreen({ navigation }: Props) {
  const reduceMotion = useReduceMotion();
  const [phase, setPhase] = useState<Phase>('idle');
  const progress = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      progress.stopAnimation();
    };
  }, [progress]);

  useEffect(() => {
    if (!reduceMotion) return;
    if (timer.current) clearTimeout(timer.current);
    progress.stopAnimation();
    setPhase('done');
  }, [progress, reduceMotion]);

  const runExample = () => {
    if (phase === 'highlight' || phase === 'scan') return;
    if (timer.current) clearTimeout(timer.current);
    progress.setValue(0);
    setPhase('highlight');
    timer.current = setTimeout(() => {
      setPhase('scan');
      Animated.timing(progress, {
        toValue: 1,
        duration: 900,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setPhase('done');
      });
    }, 700);
  };

  const copy = async (tag: string) => {
    try {
      await Share.share({ message: `{${tag}}` });
    } catch {
      // compartilhamento cancelado
    }
  };

  const caption =
    phase === 'highlight'
      ? '1. Etiqueta destacada na célula'
      : phase === 'scan'
        ? '2. Reconhecendo etiquetas…'
        : phase === 'done'
          ? '3. Exemplo preenchido'
          : 'Toque em Ver exemplo para ver a transformação.';

  return (
    <Screen testID="labels-list-screen">
      <Header
        eyebrow="MODELOS EXCEL"
        title="Etiquetas disponíveis"
        subtitle="Use estas etiquetas em qualquer célula ou texto do seu modelo .xlsx"
        onBack={() => navigation.goBack()}
      />

      <Card tone="flat" style={styles.info}>
        <Text style={styles.infoText}>
          As etiquetas não diferenciam maiúsculas/minúsculas, acentos, espaços nem hífens. Exemplos: {'{qtd}'},{' '}
          {'{Descrição}'}, {'{centro-custo}'}. Aliases aceitos: qtd/quantidade, und/unidade, cod/código, desc/descrição,
          cc/centro_custo, preco_total/valor_total_item, total/valor_total, nome_solicitante/solicitante_nome.
        </Text>
      </Card>

      <SectionLabel>Exemplo passo a passo</SectionLabel>
      <Text style={styles.stepCaption}>{caption}</Text>
      {reduceMotion ? (
        <Text style={styles.reduceHint}>Antes e depois exibidos sem animação (redução de movimento ativada).</Text>
      ) : (
        <View style={styles.actionsRow}>
          <BigButton
            label={phase === 'done' ? 'Repetir' : 'Ver exemplo'}
            icon={phase === 'done' ? 'undo' : 'eye'}
            rightIcon={null}
            variant="primary"
            disabled={phase === 'highlight' || phase === 'scan'}
            onPress={runExample}
            testID="labels-example-toggle"
            style={styles.exampleBtn}
          />
        </View>
      )}
      <MiniSheet title="Linha de item" columns={ITEM_DEMO} phase={phase} reduceMotion={reduceMotion} progress={progress} />
      <MiniSheet title="Assinaturas e nomes" columns={SIGN_DEMO} phase={phase} reduceMotion={reduceMotion} progress={progress} />

      {GROUPS.map((group) => (
        <View key={group.title}>
          <SectionLabel>{group.title}</SectionLabel>
          {group.tags.map((tag) => {
            const info = TAG_INFO[tag];
            return (
              <Card key={tag} style={styles.card}>
                <View style={styles.row}>
                  <View style={styles.textCol}>
                    <Text style={styles.tag} selectable>{`{${tag}}`}</Text>
                    <Text style={styles.desc}>{info.description}</Text>
                    <Text style={styles.example}>Ex.: {info.example}</Text>
                  </View>
                  <BigButton
                    label="Copiar"
                    icon="save"
                    rightIcon={null}
                    variant="secondary"
                    onPress={() => void copy(tag)}
                    style={styles.copyBtn}
                    accessibilityLabel={`Copiar etiqueta ${tag}`}
                  />
                </View>
              </Card>
            );
          })}
        </View>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  info: { marginBottom: space.md },
  infoText: { fontSize: 18, color: colors.inkSoft, lineHeight: 26 },
  stepCaption: { fontSize: 18, color: colors.inkSoft, lineHeight: 25, marginBottom: space.xs },
  reduceHint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginBottom: space.sm },
  actionsRow: { flexDirection: 'row', marginBottom: space.sm },
  exampleBtn: { flex: 1 },
  exampleCard: { marginBottom: space.sm },
  exampleTitle: { fontSize: 20, fontWeight: '900', color: colors.ink, marginBottom: space.xs },
  subLabel: { fontSize: 18, fontWeight: '800', color: colors.muted, marginTop: space.xs, marginBottom: 2 },
  sheetScroll: { paddingRight: space.sm },
  sheetFrame: {
    flexDirection: 'row',
    borderWidth: 2,
    borderColor: colors.line,
    borderRadius: radius.sm,
    backgroundColor: colors.white,
    overflow: 'hidden',
  },
  sheetCell: {
    minHeight: 64,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRightWidth: 1,
    borderRightColor: colors.line,
    justifyContent: 'center',
  },
  sheetCellHighlight: { backgroundColor: '#FCE7AE' },
  sheetText: { fontSize: 18, lineHeight: 22, color: colors.ink },
  tagText: { fontFamily: mono, fontWeight: '800' },
  signatureValue: { fontStyle: 'italic', color: colors.primaryDark },
  scanBar: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 72,
    backgroundColor: 'rgba(11, 93, 68, 0.20)',
    borderLeftWidth: 2,
    borderRightWidth: 2,
    borderColor: colors.primary,
  },
  card: { marginBottom: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  textCol: { flex: 1 },
  tag: { fontSize: 21, fontWeight: '900', color: colors.ink, fontFamily: mono },
  desc: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: 2 },
  example: { fontSize: 18, color: colors.primaryDark, lineHeight: 25, marginTop: 2, fontWeight: '700' },
  copyBtn: { minWidth: touch.min + 48 },
});
