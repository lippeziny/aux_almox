import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Dialog, Header, Reveal, Screen, SectionLabel, StatusBadge, TypeBadge } from '../ui/components';
import { colors, mono, space } from '../theme';
import { todayIso, formatDateTimeBr } from '../core/format';
import { SETUP_DONE_KEY } from '../core/setup';
import { deleteDraftOperation, describeOperation, createOperationWithDefaults } from '../services/operations';
import type { Operation, OperationType } from '../core/types';
import { displayName } from '../core/validation';
import { useReloadOnFocus } from '../ui/hooks';
import { Icon } from '../ui/icons';
import { StockConsultModal } from './StockConsult';

type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;

export function HomeScreen({ navigation }: Props) {
  const { repo, fs } = useRuntime();
  const [drafts, setDrafts] = useState<Operation[]>([]);
  const [stockCount, setStockCount] = useState(0);
  const [sapCount, setSapCount] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [creating, setCreating] = useState<OperationType | null>(null);
  const [deleting, setDeleting] = useState<Operation | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [consultOpen, setConsultOpen] = useState(false);
  const [setupDone, setSetupDone] = useState(true);

  const load = useCallback(async () => {
    const [d, sc, sap, done] = await Promise.all([
      repo.listDrafts(),
      repo.countStockItems(),
      repo.countSapItems(),
      repo.getSetting(SETUP_DONE_KEY),
    ]);
    setDrafts(d);
    setStockCount(sc);
    setSapCount(sap);
    setSetupDone(done === '1');
    setLoaded(true);
  }, [repo]);
  useReloadOnFocus(load);

  const confirmDelete = async () => {
    if (!deleting || busyDelete) return;
    setBusyDelete(true);
    try {
      await deleteDraftOperation(repo, fs, deleting.id);
      setDeleting(null);
      await load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyDelete(false);
    }
  };

  const searchStockForConsult = useCallback(
    (q: string) => repo.searchStock(q, { limit: 60 }),
    [repo],
  );
  const getSapItemForConsult = useCallback((code: string) => repo.getSapItem(code), [repo]);

  const start = async (type: OperationType) => {
    if (creating) return;
    setCreating(type);
    try {
      const id = await createOperationWithDefaults(repo, type, todayIso(), fs);
      navigation.navigate('Operation', { opId: id });
    } finally {
      setCreating(null);
    }
  };

  return (
    <Screen testID="home-screen">
      <Header
        eyebrow="ALMOXARIFE"
        title="Almoxarife"
        subtitle="Baixa, transferência e romaneio fora de estoque"
      />

      {loaded && !setupDone ? (
        <Reveal>
          <Card tone="accent" style={styles.banner}>
            <View style={styles.bannerHead}>
              <Icon name="settings" size={24} color={colors.accentInk} />
              <Text style={styles.bannerTitle}>Configuração inicial pendente</Text>
            </View>
            <Text style={styles.bannerText}>
              Informe seu nome, a assinatura padrão, os depósitos sob sua responsabilidade e os valores padrão em
              poucos passos.
            </Text>
            <BigButton
              label="Continuar configuração"
              variant="dark"
              icon="arrow-right"
              onPress={() => navigation.navigate('Setup')}
              style={styles.bannerBtn}
              testID="home-open-setup"
            />
          </Card>
        </Reveal>
      ) : null}

      {loaded && stockCount === 0 ? (
        <Reveal>
          <Card tone="accent" style={styles.banner}>
            <View style={styles.bannerHead}>
              <Icon name="upload" size={24} color={colors.accentInk} />
              <Text style={styles.bannerTitle}>Estoque ainda não importado</Text>
            </View>
            <Text style={styles.bannerText}>
              Importe a planilha de estoque para começar a dar baixa e transferir itens.
            </Text>
            <BigButton
              label="Importar estoque"
              variant="dark"
              icon="upload"
              onPress={() => navigation.navigate('Import', { kind: 'stock' })}
              style={styles.bannerBtn}
            />
          </Card>
        </Reveal>
      ) : null}

      {loaded ? (
        <Reveal delay={40}>
          <View style={styles.counters}>
            <View style={styles.counter}>
              <Text style={styles.counterNum}>{stockCount}</Text>
              <Text style={styles.counterLabel}>itens no estoque</Text>
            </View>
            <View style={styles.counter}>
              <Text style={styles.counterNum}>{sapCount}</Text>
              <Text style={styles.counterLabel}>itens na Base SAP</Text>
            </View>
          </View>
        </Reveal>
      ) : null}

      {drafts.length > 0 ? (
        <>
          <SectionLabel right={<Text style={styles.countTag}>{drafts.length} em andamento</Text>}>
            Rascunhos em andamento
          </SectionLabel>
          {drafts.map((op, index) => (
            <Reveal key={op.id} delay={index * 45}>
              <Card style={styles.draftCard}>
                <View style={styles.draftTop}>
                  <TypeBadge type={op.type} />
                  <StatusBadge status={op.status} />
                </View>
                <Text style={styles.draftRoute}>{describeOperation(op)}</Text>
                <Text style={styles.draftMeta}>
                  {op.itemCount ?? op.items.length} item(ns)
                  {displayName(op) ? ` · ${displayName(op)}` : ''}
                </Text>
                <Text style={styles.draftTime}>Salvo em {formatDateTimeBr(op.updatedAt)}</Text>
                <BigButton
                  label="Continuar rascunho"
                  icon="edit"
                  rightIcon="arrow-right"
                  variant="primary"
                  onPress={() => navigation.navigate('Operation', { opId: op.id })}
                  style={{ marginTop: space.sm }}
                  accessibilityLabel={`Continuar rascunho de ${describeOperation(op)}`}
                />
                <BigButton
                  label="Excluir rascunho"
                  icon="trash"
                  rightIcon={null}
                  variant="secondary"
                  onPress={() => setDeleting(op)}
                  style={{ marginTop: space.sm }}
                  accessibilityLabel={`Excluir rascunho de ${describeOperation(op)}`}
                />
              </Card>
            </Reveal>
          ))}
        </>
      ) : null}

      <SectionLabel>Nova operação</SectionLabel>
      <Reveal delay={60}>
        <BigButton
          label="Nova baixa"
          sublabel="Retirar item do estoque"
          icon="box"
          variant="primary"
          loading={creating === 'withdrawal'}
          onPress={() => start('withdrawal')}
          style={styles.actionBtn}
          testID="new-withdrawal"
        />
      </Reveal>
      <Reveal delay={110}>
        <BigButton
          label="Nova transferência"
          sublabel="Mover quantidade para depósito, obra ou centro de custo"
          icon="transfer"
          variant="dark"
          loading={creating === 'transfer'}
          onPress={() => start('transfer')}
          style={styles.actionBtn}
          testID="new-transfer"
        />
      </Reveal>
      <Reveal delay={160}>
        <BigButton
          label="Novo romaneio"
          sublabel="Material fora de estoque (Base SAP ou manual)"
          icon="doc"
          variant="accent"
          loading={creating === 'manifest'}
          onPress={() => start('manifest')}
          style={styles.actionBtn}
          testID="new-manifest"
        />
      </Reveal>

      <SectionLabel>Consultar</SectionLabel>
      <Reveal delay={180}>
        <BigButton
          label="Consulta de estoque"
          sublabel="Saldo por depósito e dados da Base SAP"
          icon="search"
          variant="secondary"
          onPress={() => setConsultOpen(true)}
          style={styles.actionBtn}
          testID="open-stock-consult"
        />
      </Reveal>
      <Reveal delay={200}>
        <BigButton
          label="Histórico"
          sublabel="Operações, pendências e cancelamentos"
          icon="list"
          variant="secondary"
          onPress={() => navigation.navigate('History')}
          style={styles.actionBtn}
          testID="open-history"
        />
      </Reveal>
      <Reveal delay={240}>
        <BigButton
          label="Configurações"
          sublabel="Importar planilhas, depósitos e modelos Excel"
          icon="settings"
          variant="secondary"
          onPress={() => navigation.navigate('Settings')}
          style={styles.actionBtn}
          testID="open-settings"
        />
      </Reveal>
      <StockConsultModal
        visible={consultOpen}
        onClose={() => setConsultOpen(false)}
        searchStock={searchStockForConsult}
        getSapItem={getSapItemForConsult}
      />
      <Dialog
        visible={!!deleting}
        title="Excluir rascunho"
        message={`Apagar definitivamente o rascunho de ${deleting ? describeOperation(deleting) : ''}? Itens e assinaturas do rascunho serão removidos. O estoque não muda.`}
        icon="trash"
        confirmLabel={busyDelete ? 'Excluindo…' : 'Excluir rascunho'}
        confirmVariant="danger"
        cancelLabel="Manter"
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!busyDelete) setDeleting(null);
        }}
      />
      <Dialog
        visible={!!deleteError}
        title="Não foi possível excluir"
        message={deleteError ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setDeleteError(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  banner: { marginBottom: space.lg },
  bannerHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs },
  bannerTitle: { fontSize: 22, fontWeight: '800', color: colors.accentInk, flex: 1 },
  bannerText: { fontSize: 18, color: colors.accentInk, lineHeight: 26 },
  bannerBtn: { marginTop: space.md },
  counters: { flexDirection: 'row', gap: space.md, marginBottom: space.sm },
  counter: {
    flex: 1,
    backgroundColor: colors.surfaceAlt,
    borderRadius: 14,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    borderWidth: 2,
    borderColor: colors.line,
  },
  counterNum: { fontSize: 34, fontWeight: '900', color: colors.ink, fontFamily: mono },
  counterLabel: { fontSize: 18, color: colors.muted },
  countTag: { fontSize: 18, color: colors.muted, fontWeight: '700' },
  draftCard: { marginBottom: space.md },
  draftTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.sm },
  draftRoute: { fontSize: 22, fontWeight: '800', color: colors.ink },
  draftMeta: { fontSize: 19, color: colors.inkSoft, marginTop: space.xs },
  draftTime: { fontSize: 18, color: colors.muted, marginTop: 2 },
  draftGo: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.sm },
  draftGoText: { fontSize: 20, fontWeight: '800', color: colors.primary },
  actionBtn: { marginBottom: space.md },
});
