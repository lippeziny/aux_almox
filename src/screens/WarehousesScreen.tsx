import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { BigButton, Card, Dialog, EmptyState, Field, Header, LoadingView, Screen } from '../ui/components';
import { colors, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import type { Warehouse } from '../core/types';
import { normalizeText } from '../core/text';

type Props = NativeStackScreenProps<RootStackParamList, 'Warehouses'>;

export function WarehousesScreen({ navigation }: Props) {
  const { repo } = useRuntime();
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [renaming, setRenaming] = useState<Warehouse | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<Warehouse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nickDrafts, setNickDrafts] = useState<Record<number, string>>({});
  const [nickErrors, setNickErrors] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    const list = await repo.listWarehouses(false);
    setWarehouses(list);
    const drafts: Record<number, string> = {};
    for (const w of list) drafts[w.id] = w.nickname ?? '';
    setNickDrafts(drafts);
    setLoaded(true);
  }, [repo]);

  const commitNickname = async (w: Warehouse) => {
    const value = (nickDrafts[w.id] ?? '').trim();
    if (value === (w.nickname ?? '')) return;
    if (value) {
      const key = normalizeText(value);
      const dup = warehouses.some((o) => o.id !== w.id && normalizeText(o.nickname ?? '') === key);
      if (dup) {
        setNickErrors((prev) => ({ ...prev, [w.id]: 'Este apelido já está em uso em outro depósito.' }));
        return;
      }
    }
    try {
      await repo.setWarehouseNickname(w.id, value);
      setNickErrors((prev) => {
        const next = { ...prev };
        delete next[w.id];
        return next;
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  useReloadOnFocus(load);

  const openRename = (w: Warehouse) => {
    setRenaming(w);
    setNameInput(w.name);
    setRenameError(null);
  };

  const confirmRename = async () => {
    if (!renaming || busy) return;
    const value = nameInput.trim();
    if (!value) {
      setRenameError('Informe o nome do depósito.');
      return;
    }
    setBusy(true);
    try {
      await repo.renameWarehouse(renaming.id, value);
      setRenaming(null);
      await load();
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmToggle = async () => {
    if (!toggling || busy) return;
    setBusy(true);
    try {
      await repo.setWarehouseActive(toggling.id, !toggling.active);
      setToggling(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Screen testID="warehouses-screen">
        <Header
          eyebrow="CONFIGURAÇÕES"
          title="Depósitos"
          subtitle="Renomear, apelido, ativar e desativar"
          onBack={() => navigation.goBack()}
        />
        {!loaded ? (
          <LoadingView label="Carregando depósitos…" />
        ) : warehouses.length === 0 ? (
          <EmptyState
            icon="warehouse"
            title="Nenhum depósito ainda"
            message="Os depósitos aparecem aqui depois de importar a planilha de estoque."
          />
        ) : (
          warehouses.map((w) => (
            <Card key={w.id} style={styles.card}>
              <View style={styles.head}>
                <Text style={styles.name}>{w.name}</Text>
                <View style={[styles.badge, w.active ? styles.badgeActive : styles.badgeOff]}>
                  <Text style={[styles.badgeText, !w.active && { color: colors.ink }]}>
                    {w.active ? 'Ativo' : 'Inativo'}
                  </Text>
                </View>
              </View>
              {!w.active ? (
                <Text style={styles.hint}>
                  Não aparece nas buscas de novos itens. O estoque existente é mantido.
                </Text>
              ) : null}
              <Field
                label="Apelido"
                value={nickDrafts[w.id] ?? ''}
                onChangeText={(t) => {
                  setNickDrafts((prev) => ({ ...prev, [w.id]: t }));
                  setNickErrors((prev) => {
                    if (!prev[w.id]) return prev;
                    const next = { ...prev };
                    delete next[w.id];
                    return next;
                  });
                }}
                onBlur={() => void commitNickname(w)}
                placeholder="Ex.: Depósito A, Almox 2"
                hint="Nome curto nas buscas e seleções. Vazio usa o nome oficial."
                error={nickErrors[w.id] ?? null}
                autoCapitalize="characters"
                returnKeyType="done"
                testID={`warehouse-nickname-${w.id}`}
              />
              <View style={styles.actions}>
                <BigButton
                  label="Renomear"
                  variant="secondary"
                  icon="edit"
                  rightIcon={null}
                  onPress={() => openRename(w)}
                  style={styles.action}
                />
                <BigButton
                  label={w.active ? 'Desativar' : 'Reativar'}
                  variant={w.active ? 'secondary' : 'primary'}
                  icon={w.active ? 'close' : 'check'}
                  rightIcon={null}
                  onPress={() => setToggling(w)}
                  style={styles.action}
                />
              </View>
            </Card>
          ))
        )}
      </Screen>

      <Dialog
        visible={!!renaming}
        title="Renomear depósito"
        message="O novo nome aparece nas buscas, nos rascunhos em andamento e nos próximos documentos. Operações já finalizadas mantêm o nome da época."
        icon="edit"
        confirmLabel={busy ? 'Salvando…' : 'Salvar nome'}
        cancelLabel="Cancelar"
        onConfirm={confirmRename}
        onCancel={() => {
          if (!busy) setRenaming(null);
        }}
      >
        <Field
          label="Nome do depósito"
          value={nameInput}
          onChangeText={(t) => {
            setNameInput(t);
            setRenameError(null);
          }}
          error={renameError}
          autoFocus
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={confirmRename}
        />
      </Dialog>

      <Dialog
        visible={!!toggling}
        title={toggling?.active ? 'Desativar depósito?' : 'Reativar depósito?'}
        message={
          toggling?.active
            ? `“${toggling?.name}” deixa de aparecer nas buscas e seleções. O estoque dele não é apagado.`
            : `“${toggling?.name}” volta a aparecer nas buscas e seleções.`
        }
        icon={toggling?.active ? 'alert' : 'check'}
        confirmLabel={busy ? 'Salvando…' : toggling?.active ? 'Desativar' : 'Reativar'}
        confirmVariant={toggling?.active ? 'danger' : 'primary'}
        cancelLabel="Cancelar"
        onConfirm={confirmToggle}
        onCancel={() => {
          if (!busy) setToggling(null);
        }}
      />

      <Dialog
        visible={!!error}
        title="Não foi possível salvar"
        message={error ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setError(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: space.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs },
  name: { flex: 1, fontSize: 22, fontWeight: '800', color: colors.ink },
  badge: { borderRadius: 999, borderWidth: 2, borderColor: colors.ink, paddingHorizontal: space.md, paddingVertical: 3 },
  badgeActive: { backgroundColor: colors.success },
  badgeOff: { backgroundColor: colors.surfaceAlt },
  badgeText: { fontSize: 18, fontWeight: '800', color: colors.white },
  hint: { fontSize: 18, color: colors.muted, lineHeight: 25, marginBottom: space.xs },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  action: { flex: 1 },
});
