import React from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Header, Screen, SectionLabel } from '../ui/components';
import { colors, mono, space } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'LabelsList'>;

const DESCRIPTIONS: Record<string, string> = {
  data: 'Data da operação (dd/mm/aaaa)',
  deposito_origem: 'Depósito(s) de origem usados nos itens, separados por " / "',
  deposito_destino: 'Depósito destino da transferência ou romaneio',
  solicitante: 'Nome do solicitante ou assinatura quando o modo é assinatura',
  autorizador: 'Nome ou assinatura de quem autoriza',
  almoxarife: 'Nome ou assinatura do almoxarife',
  entregue_por: 'Nome ou assinatura de quem entrega',
  retirador: 'Nome ou assinatura de quem retira',
  data_retirada: 'Data de retirada (dd/mm/aaaa)',
  item: 'Número sequencial do item (1, 2, 3…)',
  codigo: 'Código do item',
  descricao: 'Descrição do item',
  qtd: 'Quantidade do item (como número)',
  und: 'Unidade do item',
  centro_custo: 'Código do centro de custo do item',
  aplicacao: 'Aplicação do item',
  preco_unit: 'Preço unitário do item (como número)',
  preco_total: 'Preço total do item (quantidade × preço unitário)',
  total: 'Valor total da operação',
  codigo_formulario: 'Código do formulário no cabeçalho do modelo',
  revisao: 'Revisão do formulário no cabeçalho do modelo',
  data_emissao: 'Data de emissão do formulário (também aceita {data_revisao})',
};

const GROUPS: { title: string; tags: string[] }[] = [
  { title: 'Cabeçalho do formulário', tags: ['codigo_formulario', 'revisao', 'data_emissao'] },
  { title: 'Operação', tags: ['data', 'deposito_origem', 'deposito_destino', 'total'] },
  {
    title: 'Nomes e assinaturas',
    tags: ['solicitante', 'autorizador', 'almoxarife', 'entregue_por', 'retirador', 'data_retirada'],
  },
  {
    title: 'Linhas de item',
    tags: ['item', 'codigo', 'descricao', 'qtd', 'und', 'centro_custo', 'aplicacao', 'preco_unit', 'preco_total'],
  },
];

export function LabelsListScreen({ navigation }: Props) {
  const copy = async (tag: string) => {
    try {
      await Share.share({ message: `{${tag}}` });
    } catch {
      // compartilhamento cancelado
    }
  };

  return (
    <Screen testID="labels-list-screen">
      <Header
        eyebrow="MODELOS EXCEL"
        title="Lista de etiquetas"
        subtitle="Use estas etiquetas em qualquer célula ou texto do seu modelo .xlsx"
        onBack={() => navigation.goBack()}
      />
      <Card tone="flat" style={styles.info}>
        <Text style={styles.infoText}>
          As etiquetas não diferenciam maiúsculas/minúsculas, acentos, espaços nem hífens. Exemplos: {'{qtd}'},{' '}
          {'{Descrição}'}, {'{centro-custo}'}. Aliases aceitos: qtd/quantidade, und/unidade, cod/código, desc/descrição,
          cc/centro_custo, preco_total/valor_total_item, total/valor_total.
        </Text>
      </Card>
      {GROUPS.map((group) => (
        <View key={group.title}>
          <SectionLabel>{group.title}</SectionLabel>
          {group.tags.map((tag) => (
            <Card key={tag} style={styles.card}>
              <View style={styles.row}>
                <View style={styles.textCol}>
                  <Text style={styles.tag} selectable>{`{${tag}}`}</Text>
                  <Text style={styles.desc}>{DESCRIPTIONS[tag] ?? ''}</Text>
                </View>
                <BigButton
                  label="Copiar"
                  icon="save"
                  rightIcon={null}
                  variant="secondary"
                  onPress={() => void copy(tag)}
                  style={styles.copyBtn}
                />
              </View>
            </Card>
          ))}
        </View>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  info: { marginBottom: space.md },
  infoText: { fontSize: 18, color: colors.inkSoft, lineHeight: 26 },
  card: { marginBottom: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  textCol: { flex: 1 },
  tag: { fontSize: 21, fontWeight: '900', color: colors.ink, fontFamily: mono },
  desc: { fontSize: 18, color: colors.muted, lineHeight: 25, marginTop: 2 },
  copyBtn: { minWidth: 110 },
});
