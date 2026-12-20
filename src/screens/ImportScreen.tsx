import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import {
  extractSapRows,
  extractStockRows,
  headerLabels,
  mappingIssues,
  previewSapRows,
  previewStockRows,
  suggestMapping,
  type SapRow,
  type StockRow,
} from '../core/import';
import { parseWorkbook, type ParsedWorkbook, type SheetRow } from '../core/xlsx/reader';
import { indexToCol } from '../core/xlsx/xml';
import { backupStock } from '../services/operations';
import {
  BigButton,
  Card,
  Chip,
  Dialog,
  Header,
  LoadingView,
  ProgressBar,
  Screen,
  SectionLabel,
} from '../ui/components';
import { Icon } from '../ui/icons';
import { colors, mono, space } from '../theme';
import { useReloadOnFocus } from '../ui/hooks';
import type { ImportKind, ImportMapping } from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Import'>;

type FieldKey = 'code' | 'description' | 'quantity' | 'warehouse' | 'unit' | 'price';

const FIELD_DEFS: Record<ImportKind, { key: FieldKey; label: string; required: boolean }[]> = {
  stock: [
    { key: 'code', label: 'Código', required: true },
    { key: 'description', label: 'Descrição', required: true },
    { key: 'quantity', label: 'Quantidade', required: true },
    { key: 'warehouse', label: 'Depósito', required: true },
    { key: 'unit', label: 'Unidade (opcional)', required: false },
  ],
  sap: [
    { key: 'code', label: 'Código', required: true },
    { key: 'description', label: 'Descrição', required: true },
    { key: 'price', label: 'Preço unitário (opcional)', required: false },
    { key: 'unit', label: 'Unidade (opcional)', required: false },
  ],
};

interface LoadedFile {
  fileName: string;
  workbook: ParsedWorkbook;
  sheets: string[];
}

function mappingCol(mapping: Partial<ImportMapping>, key: FieldKey): number | null {
  const v = (mapping as Record<string, number | null | undefined>)[key];
  return typeof v === 'number' && v >= 0 ? v : null;
}

function rowPreviewText(row: SheetRow): string {
  const keys = Object.keys(row.cells)
    .map(Number)
    .sort((a, b) => a - b);
  const parts: string[] = [];
  for (const k of keys) {
    const v = (row.cells[k] ?? '').trim();
    if (v) parts.push(v);
    if (parts.length >= 5) break;
  }
  return parts.join(' · ') || '(linha vazia)';
}

export function ImportScreen({ navigation, route }: Props) {
  const { kind } = route.params;
  const { repo, fs } = useRuntime();
  const isStock = kind === 'stock';

  const [loadedFile, setLoadedFile] = useState<LoadedFile | null>(null);
  const [sheetName, setSheetName] = useState('');
  const [headerRow, setHeaderRow] = useState(1);
  const [mapping, setMapping] = useState<Partial<ImportMapping>>({});
  const [existingStock, setExistingStock] = useState(0);
  const [picking, setPicking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [result, setResult] = useState<{ title: string; message: string } | null>(null);
  const [errorDialog, setErrorDialog] = useState<{ title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setExistingStock(await repo.countStockItems());
  }, [repo]);
  useReloadOnFocus(load);

  const applySheet = useCallback(
    (file: LoadedFile, nextSheet: string, saved: Partial<ImportMapping> | null, savedForThisSheet: boolean) => {
      const rows = file.workbook.sheets[nextSheet]?.rows ?? [];
      const maxRow = rows.reduce((m, r) => Math.max(m, r.rowNumber), 0);
      let nextHeader = 1;
      if (savedForThisSheet && saved?.headerRow && saved.headerRow >= 1 && saved.headerRow <= Math.max(maxRow, 1)) {
        nextHeader = saved.headerRow;
      }
      const headers = headerLabels(rows, nextHeader);
      if (savedForThisSheet && saved) {
        setMapping({
          code: saved.code,
          description: saved.description,
          quantity: saved.quantity ?? undefined,
          warehouse: saved.warehouse ?? undefined,
          unit: saved.unit,
          price: saved.price,
        });
      } else {
        setMapping(suggestMapping(headers, kind).mapping);
      }
      setSheetName(nextSheet);
      setHeaderRow(nextHeader);
    },
    [kind],
  );

  const pickFile = async () => {
    if (picking || importing) return;
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets || res.assets.length === 0) return;
      const asset = res.assets[0];
      setPicking(true);
      await new Promise((r) => setTimeout(r, 40));
      let bytes: Uint8Array;
      try {
        bytes = await new File(asset.uri).bytes();
      } catch {
        throw new Error('Não foi possível ler o arquivo escolhido.');
      }
      let workbook: ParsedWorkbook;
      try {
        workbook = parseWorkbook(bytes);
      } catch {
        throw new Error('O arquivo escolhido não é uma planilha .xlsx válida.');
      }
      const sheets = workbook.sheetNames.filter((n) => workbook.sheets[n]);
      if (sheets.length === 0) throw new Error('A planilha não tem abas para ler.');
      let saved: Partial<ImportMapping> | null = null;
      const savedRaw = await repo.getSetting(`import_mapping_${kind}`);
      if (savedRaw) {
        try {
          saved = JSON.parse(savedRaw) as Partial<ImportMapping>;
        } catch {
          saved = null;
        }
      }
      const savedSheet = saved?.sheetName && sheets.includes(saved.sheetName) ? saved.sheetName : null;
      const nextSheet = savedSheet ?? sheets[0];
      const file: LoadedFile = { fileName: asset.name || 'planilha.xlsx', workbook, sheets };
      setLoadedFile(file);
      applySheet(file, nextSheet, saved, !!savedSheet);
    } catch (err) {
      setErrorDialog({
        title: 'Não foi possível ler a planilha',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPicking(false);
    }
  };

  const currentRows = useMemo(() => {
    if (!loadedFile) return [];
    return loadedFile.workbook.sheets[sheetName]?.rows ?? [];
  }, [loadedFile, sheetName]);

  const headers = useMemo(() => headerLabels(currentRows, headerRow), [currentRows, headerRow]);

  const headerCandidates = useMemo(() => {
    const first = currentRows.slice(0, 8);
    if (!first.some((r) => r.rowNumber === headerRow)) {
      const extra = currentRows.find((r) => r.rowNumber === headerRow);
      if (extra) return [extra, ...first].sort((a, b) => a.rowNumber - b.rowNumber);
    }
    return first;
  }, [currentRows, headerRow]);

  const fullMapping: ImportMapping = useMemo(
    () => ({
      sheetName,
      headerRow,
      code: mapping.code ?? -1,
      description: mapping.description ?? -1,
      quantity: mapping.quantity ?? null,
      warehouse: mapping.warehouse ?? null,
      unit: mapping.unit,
      price: mapping.price,
    }),
    [sheetName, headerRow, mapping],
  );

  const issues = useMemo(() => (loadedFile ? mappingIssues(fullMapping, kind) : []), [loadedFile, fullMapping, kind]);
  const blocking = useMemo(
    () => issues.filter((i) => !(kind === 'sap' && i.toLowerCase().includes('preço'))),
    [issues, kind],
  );
  const priceWarning = kind === 'sap' && issues.some((i) => i.toLowerCase().includes('preço'));

  const preview = useMemo(() => {
    if (!loadedFile || blocking.length > 0) return null;
    try {
      return isStock ? previewStockRows(loadedFile.workbook, fullMapping, 5) : previewSapRows(loadedFile.workbook, fullMapping, 5);
    } catch {
      return null;
    }
  }, [loadedFile, blocking.length, isStock, fullMapping]);

  const canImport = !!loadedFile && blocking.length === 0 && !!preview && preview.rows.length > 0;

  const changeSheet = (next: string) => {
    if (!loadedFile || next === sheetName) return;
    applySheet(loadedFile, next, null, false);
  };

  const changeHeaderRow = (rowNumber: number) => {
    if (!loadedFile || rowNumber === headerRow) return;
    const rows = loadedFile.workbook.sheets[sheetName]?.rows ?? [];
    const nextHeaders = headerLabels(rows, rowNumber);
    setHeaderRow(rowNumber);
    setMapping(suggestMapping(nextHeaders, kind).mapping);
  };

  const setColumn = (key: FieldKey, col: number | null) => {
    setMapping((m) => ({ ...m, [key]: col === null ? undefined : col }));
  };

  const doImport = async () => {
    if (!loadedFile || importing) return;
    setConfirmReplace(false);
    setImporting(true);
    setProgress(0.1);
    setProgressLabel('Preparando importação…');
    try {
      await new Promise((r) => setTimeout(r, 50));
      const mappingJson = JSON.stringify(fullMapping);
      setProgress(0.3);
      setProgressLabel(isStock ? 'Lendo linhas do estoque…' : 'Lendo linhas da Base SAP…');
      await new Promise((r) => setTimeout(r, 30));
      if (isStock) {
        const { rows: all, skipped } = extractStockRows(loadedFile.workbook, fullMapping);
        if (all.length === 0) throw new Error('Nenhuma linha válida encontrada com este mapeamento.');
        setProgress(0.55);
        if (existingStock > 0) {
          setProgressLabel('Criando backup do estoque atual…');
          await backupStock(repo, fs, 'reimport_stock', null);
        }
        setProgress(0.7);
        setProgressLabel(`Importando ${all.length} itens…`);
        const saved = await repo.replaceStock(all, { fileName: loadedFile.fileName, mappingJson });
        await repo.setSetting(`import_mapping_${kind}`, mappingJson);
        setProgress(1);
        setResult({
          title: 'Estoque importado',
          message:
            `${saved.imported} itens em ${saved.warehouses} depósito(s) foram importados.` +
            (skipped ? ` ${skipped} linha(s) ignorada(s) por falta de dados.` : ''),
        });
      } else {
        const { rows: all, skipped } = extractSapRows(loadedFile.workbook, fullMapping);
        if (all.length === 0) throw new Error('Nenhuma linha válida encontrada com este mapeamento.');
        setProgress(0.7);
        setProgressLabel(`Importando ${all.length} itens…`);
        const saved = await repo.replaceSap(all, { fileName: loadedFile.fileName, mappingJson });
        await repo.setSetting(`import_mapping_${kind}`, mappingJson);
        setProgress(1);
        setResult({
          title: 'Base SAP importada',
          message:
            `${saved.imported} itens foram importados para a Base SAP.` +
            (skipped ? ` ${skipped} linha(s) ignorada(s) por falta de dados.` : ''),
        });
      }
    } catch (err) {
      setErrorDialog({
        title: 'Não foi possível importar',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImporting(false);
      setProgressLabel('');
    }
  };

  const requestImport = () => {
    if (!canImport) return;
    if (isStock && existingStock > 0) {
      setConfirmReplace(true);
      return;
    }
    void doImport();
  };

  if (importing) {
    return (
      <Screen scroll={false} contentStyle={styles.loadingWrap} testID="import-progress">
        <LoadingView label="Importando planilha…" />
        <Text style={styles.progressText}>{progressLabel}</Text>
        <View style={styles.progressBar}>
          <ProgressBar value={progress} label="Não feche o app" />
        </View>
      </Screen>
    );
  }

  return (
    <>
      <Screen
        testID="import-screen"
        footer={
          loadedFile ? (
            <BigButton
              label={isStock ? 'Importar estoque' : 'Importar Base SAP'}
              icon="check"
              rightIcon={null}
              size="large"
              variant="primary"
              disabled={!canImport}
              onPress={requestImport}
              testID="confirm-import"
            />
          ) : undefined
        }
      >
        <Header
          eyebrow="IMPORTAÇÃO"
          title={isStock ? 'Importar estoque' : 'Importar Base SAP'}
          subtitle={
            isStock
              ? 'Planilha do estoque local por depósito'
              : 'Planilha com código, descrição e preço dos materiais'
          }
          onBack={() => navigation.goBack()}
        />

        <Card style={styles.card}>
          <Text style={styles.stepTitle}>1. Arquivo</Text>
          {loadedFile ? (
            <>
              <Text style={styles.fileName}>{loadedFile.fileName}</Text>
              <BigButton
                label="Trocar arquivo"
                variant="secondary"
                icon="upload"
                rightIcon={null}
                loading={picking}
                onPress={pickFile}
                style={styles.mt}
              />
            </>
          ) : (
            <>
              <Text style={styles.help}>
                Escolha a planilha .xlsx. Nada é enviado para a internet: tudo fica somente neste aparelho.
              </Text>
              <BigButton
                label="Escolher planilha"
                sublabel="Arquivo .xlsx"
                variant="primary"
                icon="upload"
                rightIcon={null}
                loading={picking}
                onPress={pickFile}
                style={styles.mt}
                testID="pick-file"
              />
            </>
          )}
        </Card>

        {loadedFile ? (
          <>
            <Card style={styles.card}>
              <Text style={styles.stepTitle}>2. Aba da planilha</Text>
              {loadedFile.sheets.length > 1 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.chipRow}
                >
                  {loadedFile.sheets.map((s) => (
                    <Chip key={s} label={s} selected={s === sheetName} onPress={() => changeSheet(s)} />
                  ))}
                </ScrollView>
              ) : (
                <Text style={styles.selectedText}>{sheetName}</Text>
              )}
            </Card>

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>3. Linha de cabeçalho</Text>
              <Text style={styles.help}>Toque na linha que tem os títulos das colunas.</Text>
              <View style={styles.headerList}>
                {headerCandidates.map((r) => {
                  const selected = r.rowNumber === headerRow;
                  return (
                    <Pressable
                      key={r.rowNumber}
                      onPress={() => changeHeaderRow(r.rowNumber)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`Linha ${r.rowNumber} como cabeçalho`}
                      style={({ pressed }) => [styles.headerRow, selected && styles.headerRowSelected, pressed && { opacity: 0.8 }]}
                    >
                      <View style={[styles.rowNum, selected && styles.rowNumSelected]}>
                        <Text style={[styles.rowNumText, selected && { color: colors.white }]}>{r.rowNumber}</Text>
                      </View>
                      <Text style={[styles.headerRowText, selected && styles.headerRowTextSelected]} numberOfLines={2}>
                        {rowPreviewText(r)}
                      </Text>
                      {selected ? <Icon name="check" size={22} color={colors.white} /> : null}
                    </Pressable>
                  );
                })}
              </View>
            </Card>

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>4. Mapear colunas</Text>
              <Text style={styles.help}>
                O app sugere pelo nome do cabeçalho. Confira e toque na coluna certa de cada campo.
              </Text>
              {FIELD_DEFS[kind].map((f) => {
                const col = mappingCol(mapping, f.key);
                return (
                  <View key={f.key} style={styles.fieldBlock}>
                    <View style={styles.fieldHead}>
                      <Text style={styles.fieldLabel}>
                        {f.label}
                        {f.required ? <Text style={{ color: colors.danger }}> *</Text> : null}
                      </Text>
                      <Text style={[styles.fieldValue, f.required && col === null && { color: colors.danger }]}>
                        {col === null ? 'Não mapeada' : `Coluna ${indexToCol(col)}${headers[col] ? ` — ${headers[col]}` : ''}`}
                      </Text>
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                      {!f.required ? (
                        <Chip label="Nenhuma" selected={col === null} onPress={() => setColumn(f.key, null)} />
                      ) : null}
                      {headers.length === 0 ? (
                        <Text style={styles.help}>A linha escolhida está vazia. Escolha outra linha de cabeçalho.</Text>
                      ) : (
                        headers.map((h, idx) => (
                          <Chip
                            key={`${f.key}-${idx}`}
                            label={`${indexToCol(idx)}${h ? `: ${h}` : ' (sem título)'}`}
                            selected={col === idx}
                            onPress={() => setColumn(f.key, idx)}
                            accessibilityLabel={`${f.label}: coluna ${indexToCol(idx)} ${h}`}
                          />
                        ))
                      )}
                    </ScrollView>
                  </View>
                );
              })}
            </Card>

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>5. Prévia</Text>
              {blocking.length > 0 ? (
                <View style={styles.issueBox} accessibilityLiveRegion="polite">
                  {blocking.map((msg) => (
                    <Text key={msg} style={styles.issueText}>
                      {msg}
                    </Text>
                  ))}
                </View>
              ) : priceWarning ? (
                <View style={[styles.issueBox, styles.warnBox]}>
                  <Text style={[styles.issueText, { color: colors.accentInk }]}>
                    Preço não mapeado: o romaneio vai pedir o preço unitário na mão para itens sem preço.
                  </Text>
                </View>
              ) : null}

              {preview && preview.rows.length > 0 ? (
                <>
                  <Text style={styles.help}>Primeiras {preview.rows.length} linha(s) que serão importadas:</Text>
                  {isStock
                    ? (preview.rows as StockRow[]).map((r, i) => (
                        <View key={`${r.code}-${r.warehouseName}-${i}`} style={styles.previewRow}>
                          <Text style={styles.previewCode}>{r.code}</Text>
                          <Text style={styles.previewDesc}>{r.description}</Text>
                          <Text style={styles.previewMeta}>
                            {r.quantity} {r.unit} · {r.warehouseName}
                          </Text>
                        </View>
                      ))
                    : (preview.rows as SapRow[]).map((r, i) => (
                        <View key={`${r.code}-${i}`} style={styles.previewRow}>
                          <Text style={styles.previewCode}>{r.code}</Text>
                          <Text style={styles.previewDesc}>{r.description}</Text>
                          <Text style={styles.previewMeta}>
                            {r.unitPrice === null ? 'sem preço' : `R$ ${r.unitPrice.toFixed(2).replace('.', ',')}`}
                            {r.unit ? ` · ${r.unit}` : ''}
                          </Text>
                        </View>
                      ))}
                  {preview.skipped > 0 ? (
                    <Text style={styles.skippedNote}>
                      Linhas sem código, descrição, quantidade ou depósito são ignoradas automaticamente.
                    </Text>
                  ) : null}
                  <Text style={styles.totalNote}>
                    Linhas vazias são ignoradas. O código é sempre lido como texto (zeros à esquerda preservados).
                  </Text>
                </>
              ) : blocking.length === 0 ? (
                <Text style={styles.help}>
                  Nenhuma linha válida encontrada com este mapeamento. Confira a linha de cabeçalho e as colunas.
                </Text>
              ) : null}
            </Card>
          </>
        ) : null}
      </Screen>

      <Dialog
        visible={confirmReplace}
        title="Substituir o estoque atual?"
        message={
          `A planilha vai substituir todo o estoque atual (${existingStock} itens). ` +
          'Um backup do estoque é criado antes. O histórico de operações não é alterado.'
        }
        icon="alert"
        confirmLabel="Substituir estoque"
        confirmVariant="danger"
        cancelLabel="Cancelar"
        onConfirm={() => {
          void doImport();
        }}
        onCancel={() => setConfirmReplace(false)}
      />
      <Dialog
        visible={!!result}
        title={result?.title ?? ''}
        message={result?.message ?? ''}
        icon="check"
        confirmLabel="Concluir"
        hideCancel
        onConfirm={() => {
          setResult(null);
          navigation.goBack();
        }}
      />
      <Dialog
        visible={!!errorDialog}
        title={errorDialog?.title ?? ''}
        message={errorDialog?.message ?? ''}
        icon="alert"
        confirmLabel="Entendi"
        hideCancel
        onConfirm={() => setErrorDialog(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  loadingWrap: { justifyContent: 'center', paddingHorizontal: space.xl },
  progressText: { fontSize: 20, color: colors.inkSoft, textAlign: 'center', marginTop: space.md, minHeight: 28 },
  progressBar: { marginTop: space.lg },
  card: { marginBottom: space.md },
  stepTitle: { fontSize: 22, fontWeight: '800', color: colors.ink, marginBottom: space.xs },
  help: { fontSize: 18, color: colors.muted, lineHeight: 26 },
  fileName: { fontSize: 20, color: colors.ink, fontFamily: mono, marginTop: space.xs },
  mt: { marginTop: space.md },
  selectedText: { fontSize: 20, color: colors.ink, fontWeight: '700', marginTop: space.xs },
  chipRow: { gap: space.sm, paddingVertical: space.xs, paddingRight: space.sm },
  headerList: { gap: space.sm, marginTop: space.sm },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 56,
    borderWidth: 2,
    borderColor: colors.line,
    borderRadius: 14,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.surface,
  },
  headerRowSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  rowNum: {
    minWidth: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowNumSelected: { backgroundColor: colors.primary, borderColor: colors.white },
  rowNumText: { fontSize: 18, fontWeight: '800', color: colors.ink },
  headerRowText: { flex: 1, fontSize: 18, color: colors.ink, lineHeight: 24 },
  headerRowTextSelected: { color: colors.white, fontWeight: '700' },
  fieldBlock: { marginTop: space.lg },
  fieldHead: { marginBottom: space.xs },
  fieldLabel: { fontSize: 20, fontWeight: '800', color: colors.ink },
  fieldValue: { fontSize: 18, color: colors.primary, fontWeight: '700', marginTop: 2 },
  issueBox: {
    borderWidth: 2,
    borderColor: colors.danger,
    backgroundColor: '#FBE9E7',
    borderRadius: 14,
    padding: space.md,
    marginBottom: space.sm,
    gap: 4,
  },
  warnBox: { borderColor: colors.accent, backgroundColor: '#FDF1D6' },
  issueText: { fontSize: 18, color: colors.danger, fontWeight: '700', lineHeight: 25 },
  previewRow: {
    borderTopWidth: 2,
    borderTopColor: colors.line,
    paddingVertical: space.sm,
  },
  previewCode: { fontSize: 19, fontWeight: '800', color: colors.ink, fontFamily: mono },
  previewDesc: { fontSize: 19, color: colors.ink, marginTop: 2 },
  previewMeta: { fontSize: 18, color: colors.muted, marginTop: 2 },
  skippedNote: { fontSize: 18, color: colors.muted, marginTop: space.sm, lineHeight: 25 },
  totalNote: { fontSize: 18, color: colors.muted, marginTop: space.sm, lineHeight: 25 },
});
