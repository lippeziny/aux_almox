import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Dialog, EmptyState, Field, Header, LoadingView, Screen } from '../ui/components';
import { colors, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import type { CostCenter } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'CostCenters'>;

export function CostCentersScreen({ navigation }: Props) {
  const { repo } = useRuntime();
  const [items, setItems] = useState<CostCenter[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<CostCenter | 'new' | null>(null);
  const [input, setInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<CostCenter | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setItems(await repo.listCostCenters());
    setLoaded(true);
  }, [repo]);
  useReloadOnFocus(load);

  const openNew = () => {
    setEditing('new');
    setInput('');
    setFormError(null);
  };

  const openRename = (c: CostCenter) => {
    setEditing(c);
    setInput(c.name);
    setFormError(null);
  };

  const save = async () => {
    if (!editing || busy) return;
    const value = input.trim();
    if (!value) {
      setFormError('Informe o nome da obra ou centro de custo.');
      return;
    }
    setBusy(true);
    try {
      if (editing === 'new') await repo.addCostCenter(value);
      else await repo.renameCostCenter(editing.id, value);
      setEditing(null);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true);
    try {
      await repo.deleteCostCenter(removing.id);
      setRemoving(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Screen testID="cost-centers-screen">
        <Header
          eyebrow="CONFIGURAÇÕES"
          title="Obras e centros de custo"
          subtitle="Sugestões para as linhas das operações"
          onBack={() => navigation.goBack()}
        />
        <BigButton
          label="Nova obra ou centro de custo"
          variant="primary"
          icon="plus"
          rightIcon={null}
          onPress={openNew}
          style={styles.addBtn}
          testID="add-cost-center"
        />
        {!loaded ? (
          <LoadingView label="Carregando cadastros…" />
        ) : items.length === 0 ? (
          <EmptyState
            icon="doc"
            title="Nenhuma obra ou centro de custo ainda"
            message="Cadastre os nomes usados com frequência. Nas linhas das operações ainda é possível digitar um nome livre."
          />
        ) : (
          items.map((c) => (
            <Card key={c.id} style={styles.card}>
              <Text style={styles.name}>{c.name}</Text>
              <View style={styles.actions}>
                <BigButton
                  label="Renomear"
                  variant="secondary"
                  icon="edit"
                  rightIcon={null}
                  onPress={() => openRename(c)}
                  style={styles.action}
                />
                <BigButton
                  label="Excluir"
                  variant="secondary"
                  icon="trash"
                  rightIcon={null}
                  onPress={() => setRemoving(c)}
                  style={styles.action}
                />
              </View>
            </Card>
          ))
        )}
      </Screen>

      <Dialog
        visible={!!editing}
        title={editing === 'new' ? 'Nova obra ou centro de custo' : 'Renomear'}
        message="Esse nome aparece como sugestão nas linhas das operações."
        icon={editing === 'new' ? 'plus' : 'edit'}
        confirmLabel={busy ? 'Salvando…' : 'Salvar'}
        cancelLabel="Cancelar"
        onConfirm={save}
        onCancel={() => {
          if (!busy) setEditing(null);
        }}
      >
        <Field
          label="Nome"
          value={input}
          onChangeText={setInput}
          placeholder="Ex.: Obra Norte ou 29.10.38"
          error={formError ?? undefined}
          autoFocus
        />
      </Dialog>

      <Dialog
        visible={!!removing}
        title="Excluir obra ou centro de custo"
        message={`Remover "${removing?.name ?? ''}" das sugestões? Operações já salvas não mudam.`}
        icon="trash"
        confirmVariant="danger"
        confirmLabel={busy ? 'Excluindo…' : 'Excluir'}
        cancelLabel="Cancelar"
        onConfirm={remove}
        onCancel={() => {
          if (!busy) setRemoving(null);
        }}
      />

      <Dialog
        visible={!!error}
        title="Não foi possível concluir"
        message={error ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        onConfirm={() => setError(null)}
        onCancel={() => setError(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  addBtn: { marginBottom: space.md },
  card: { marginBottom: space.md },
  name: { fontSize: 22, fontWeight: '800', color: colors.ink, marginBottom: space.sm },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
});
