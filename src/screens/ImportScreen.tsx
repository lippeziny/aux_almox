import React, { useCallback, useMemo, useRef, useState } from 'react';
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
import { openWorkbook, type SheetRow, type WorkbookReader } from '../core/xlsx/reader';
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

const KIND_TITLE: Record<ImportKind, string> = { stock: 'Estoque', sap: 'Base SAP' };

function mappingCol(mapping: Partial<ImportMapping>, key: FieldKey): number | null {
  const v = (mapping as Record<string, number | null | undefined>)[key];
  return typeof v === 'number' && v >= 0 ? v : null;
}

function rowPreviewText(row: SheetRow): string {
  const keys = Object.keys(row.cells)
    .map(Number)
    .sort((a, b) => a - b)
    .slice(0, 8);
  const parts: string[] = [];
  for (const k of keys) {
    const v = (row.cells[k] ?? '').trim();
    if (v) parts.push(v.length > 22 ? `${v.slice(0, 22)}…` : v);
  }
  return parts.join('  ·  ') || '(linha vazia)';
}

interface KindConfig {
  sheetName: string;
  headerRow: number;
  mapping: Partial<ImportMapping>;
}

interface LoadedFile {
  fileName: string;
  reader: WorkbookReader;
  sheets: string[];
  bytes: Uint8Array;
}

interface BusyState {
  title: string;
  label: string;
  progress: number;
}

type PreviewResult = { rows: StockRow[]; skipped: number } | { rows: SapRow[]; skipped: number };

interface EvalResult {
  full: ImportMapping;
  blocking: string[];
  priceWarning: boolean;
  preview: PreviewResult | null;
  canImport: boolean;
}

const EMPTY_CONFIG: KindConfig = { sheetName: '', headerRow: 1, mapping: {} };

function normName(s: string): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function guessSheet(kind: ImportKind, sheets: string[], taken: Set<string>): string {
  const free = sheets.filter((s) => !taken.has(s));
  const pool = free.length > 0 ? free : sheets;
  const isSap = (s: string) => /sap|base/.test(normName(s));
  const isStock = (s: string) => /estoque|stock/.test(normName(s)) && !isSap(s);
  if (kind === 'sap') {
    return pool.find(isSap) ?? pool.find((s) => !isStock(s)) ?? pool[0];
  }
  return pool.find(isStock) ?? pool.find((s) => !isSap(s)) ?? pool[0];
}

function parseSaved(raw: string | null): Partial<ImportMapping> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ImportMapping>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function initConfig(
  rows: SheetRow[],
  sheetName: string,
  kind: ImportKind,
  saved: Partial<ImportMapping> | null,
): KindConfig {
  const savedForSheet = !!saved && saved.sheetName === sheetName;
  const maxRow = rows.reduce((m, r) => Math.max(m, r.rowNumber), 0);
  let headerRow = 1;
  if (savedForSheet && saved!.headerRow && saved!.headerRow >= 1 && saved!.headerRow <= Math.max(maxRow, 1)) {
    headerRow = saved!.headerRow;
  }
  const headers = headerLabels(rows, headerRow);
  if (savedForSheet && saved) {
    return {
      sheetName,
      headerRow,
      mapping: {
        code: saved.code,
        description: saved.description,
        quantity: saved.quantity ?? undefined,
        warehouse: saved.warehouse ?? undefined,
        unit: saved.unit,
        price: saved.price,
      },
    };
  }
  return { sheetName, headerRow, mapping: suggestMapping(headers, kind).mapping };
}

export function ImportScreen({ navigation, route }: Props) {
  const mode = route.params.kind;
  const kinds = useMemo<ImportKind[]>(() => (mode === 'both' ? ['stock', 'sap'] : [mode]), [mode]);
  const multi = kinds.length > 1;
  const { repo, fs } = useRuntime();

  const [loadedFile, setLoadedFile] = useState<LoadedFile | null>(null);
  const [configs, setConfigs] = useState<Record<ImportKind, KindConfig>>({
    stock: EMPTY_CONFIG,
    sap: EMPTY_CONFIG,
  });
  const [activeKind, setActiveKind] = useState<ImportKind>(kinds[0]);
  const [savedByKind, setSavedByKind] = useState<Partial<Record<ImportKind, Partial<ImportMapping>>>>({});
  const rowsCache = useRef(new Map<string, SheetRow[]>());
  const [rowsVersion, setRowsVersion] = useState(0);
  const [existingStock, setExistingStock] = useState(0);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [result, setResult] = useState<{ title: string; message: string } | null>(null);
  const [errorDialog, setErrorDialog] = useState<{ title: string; message: string } | null>(null);
  const [initialManaged, setInitialManaged] = useState<Record<string, boolean>>({});
  const [managedOverrides, setManagedOverrides] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setExistingStock(await repo.countStockItems());
  }, [repo]);
  useReloadOnFocus(load);

  const loadSheetIntoCache = async (
    reader: WorkbookReader,
    name: string,
    base: number,
    span: number,
  ): Promise<SheetRow[]> => {
    const cached = rowsCache.current.get(name);
    if (cached) return cached;
    const rows = await reader.loadSheet(name, (ratio) => {
      setBusy({
        title: 'Lendo planilha…',
        label: `Lendo aba ${name}… ${Math.round(ratio * 100)}%`,
        progress: base + span * ratio,
      });
    });
    rowsCache.current.set(name, rows);
    setRowsVersion((v) => v + 1);
    return rows;
  };

  const pickFile = async () => {
    if (picking || busy || importing) return;
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets || res.assets.length === 0) return;
      const asset = res.assets[0];
      setPicking(true);
      setBusy({ title: 'Lendo planilha…', label: 'Abrindo arquivo…', progress: 0.03 });
      await new Promise((r) => setTimeout(r, 30));
      let bytes: Uint8Array;
      try {
        bytes = await new File(asset.uri).bytes();
      } catch {
        throw new Error('Não foi possível ler o arquivo escolhido.');
      }
      let reader: WorkbookReader;
      try {
        reader = openWorkbook(bytes);
      } catch {
        throw new Error('O arquivo escolhido não é uma planilha .xlsx válida.');
      }
      const sheets = reader.sheetNames;
      if (sheets.length === 0) throw new Error('A planilha não tem abas para ler.');

      rowsCache.current = new Map();
      setLoadedFile(null);

      const savedMap: Partial<Record<ImportKind, Partial<ImportMapping>>> = {};
      for (const k of kinds) {
        savedMap[k] = parseSaved(await repo.getSetting(`import_mapping_${k}`)) ?? undefined;
      }
      const taken = new Set<string>();
      const chosen: Partial<Record<ImportKind, string>> = {};
      for (const k of kinds) {
        const savedSheet = savedMap[k]?.sheetName;
        const next =
          savedSheet && sheets.includes(savedSheet) && !taken.has(savedSheet)
            ? savedSheet
            : guessSheet(k, sheets, taken);
        chosen[k] = next;
        taken.add(next);
      }

      const nextConfigs: Record<ImportKind, KindConfig> = { stock: EMPTY_CONFIG, sap: EMPTY_CONFIG };
      let index = 0;
      for (const k of kinds) {
        const name = chosen[k]!;
        const base = 0.06 + (index / kinds.length) * 0.9;
        const span = 0.9 / kinds.length;
        setBusy({ title: 'Lendo planilha…', label: `Lendo aba ${name}… 0%`, progress: base });
        const rows = await loadSheetIntoCache(reader, name, base, span);
        nextConfigs[k] = initConfig(rows, name, k, savedMap[k] ?? null);
        index++;
      }

      setSavedByKind(savedMap);
      setConfigs(nextConfigs);
      setActiveKind(kinds[0]);
      setRowsVersion((v) => v + 1);
      const whs = await repo.listWarehouses(false);
      const initial: Record<string, boolean> = {};
      for (const w of whs) initial[w.name.trim().toLowerCase()] = w.managed;
      setInitialManaged(initial);
      setManagedOverrides({});
      setLoadedFile({ fileName: asset.name || 'planilha.xlsx', reader, sheets, bytes });
    } catch (err) {
      setErrorDialog({
        title: 'Não foi possível ler a planilha',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
      setPicking(false);
    }
  };

  const changeSheet = async (kind: ImportKind, next: string) => {
    if (!loadedFile || busy || next === configs[kind].sheetName) return;
    try {
      setBusy({ title: 'Lendo planilha…', label: `Lendo aba ${next}… 0%`, progress: 0.05 });
      await new Promise((r) => setTimeout(r, 20));
      const rows = await loadSheetIntoCache(loadedFile.reader, next, 0.05, 0.9);
      const saved = savedByKind[kind] ?? null;
      setConfigs((prev) => ({ ...prev, [kind]: initConfig(rows, next, kind, saved) }));
    } catch (err) {
      setErrorDialog({
        title: 'Não foi possível ler a aba',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const changeHeaderRow = (kind: ImportKind, rowNumber: number) => {
    const cfg = configs[kind];
    if (!loadedFile || busy || rowNumber === cfg.headerRow) return;
    const rows = rowsCache.current.get(cfg.sheetName) ?? [];
    const nextHeaders = headerLabels(rows, rowNumber);
    setConfigs((prev) => ({
      ...prev,
      [kind]: { ...prev[kind], headerRow: rowNumber, mapping: suggestMapping(nextHeaders, kind).mapping },
    }));
  };

  const setColumn = (kind: ImportKind, key: FieldKey, col: number | null) => {
    setConfigs((prev) => ({
      ...prev,
      [kind]: {
        ...prev[kind],
        mapping: { ...prev[kind].mapping, [key]: col === null ? undefined : col },
      },
    }));
  };

  const toFullMapping = (cfg: KindConfig): ImportMapping => ({
    sheetName: cfg.sheetName,
    headerRow: cfg.headerRow,
    code: cfg.mapping.code ?? -1,
    description: cfg.mapping.description ?? -1,
    quantity: cfg.mapping.quantity ?? null,
    warehouse: cfg.mapping.warehouse ?? null,
    unit: cfg.mapping.unit,
    price: cfg.mapping.price,
  });

  const evaluate = (kind: ImportKind): EvalResult => {
    const cfg = configs[kind];
    const rows = loadedFile ? rowsCache.current.get(cfg.sheetName) ?? [] : [];
    const full = toFullMapping(cfg);
    const issues = loadedFile && cfg.sheetName ? mappingIssues(full, kind) : [];
    const blocking = issues.filter((i) => !(kind === 'sap' && i.toLowerCase().includes('preço')));
    const priceWarning = kind === 'sap' && issues.some((i) => i.toLowerCase().includes('preço'));
    let preview: PreviewResult | null = null;
    if (loadedFile && cfg.sheetName && blocking.length === 0) {
      try {
        preview = kind === 'stock' ? previewStockRows(rows, full, 5) : previewSapRows(rows, full, 5);
      } catch {
        preview = null;
      }
    }
    const canImport = !!loadedFile && !!cfg.sheetName && blocking.length === 0 && !!preview && preview.rows.length > 0;
    return { full, blocking, priceWarning, preview, canImport };
  };

  const activeConfig = configs[activeKind];
  const activeRows = useMemo(() => {
    if (!loadedFile) return [];
    return rowsCache.current.get(configs[activeKind].sheetName) ?? [];
  }, [loadedFile, configs, activeKind, rowsVersion]);
  const activeHeaders = loadedFile ? headerLabels(activeRows, activeConfig.headerRow) : [];
  const activeEval = evaluate(activeKind);
  const isManagedName = (name: string): boolean => {
    const key = name.trim().toLowerCase();
    return managedOverrides[key] ?? initialManaged[key] ?? true;
  };

  const stockWarehouseCounts = useMemo(() => {
    if (!loadedFile || !configs.stock.sheetName) return [] as { name: string; count: number }[];
    const cfg = configs.stock;
    const full: ImportMapping = {
      sheetName: cfg.sheetName,
      headerRow: cfg.headerRow,
      code: cfg.mapping.code ?? -1,
      description: cfg.mapping.description ?? -1,
      quantity: cfg.mapping.quantity ?? null,
      warehouse: cfg.mapping.warehouse ?? null,
      unit: cfg.mapping.unit,
      price: cfg.mapping.price,
    };
    if (mappingIssues(full, 'stock').length > 0) return [] as { name: string; count: number }[];
    try {
      const rows = rowsCache.current.get(cfg.sheetName) ?? [];
      const res = extractStockRows(rows, full);
      const counts = new Map<string, number>();
      for (const r of res.rows) counts.set(r.warehouseName, (counts.get(r.warehouseName) ?? 0) + 1);
      return Array.from(counts.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    } catch {
      return [] as { name: string; count: number }[];
    }
  }, [loadedFile, configs.stock, rowsVersion]);

  const managedOk = !kinds.includes('stock') || stockWarehouseCounts.some((w) => isManagedName(w.name));
  const allReady = !!loadedFile && kinds.every((k) => evaluate(k).canImport) && managedOk;

  const headerCandidates = useMemo(() => {
    const first = activeRows.slice(0, 8);
    if (!first.some((r) => r.rowNumber === activeConfig.headerRow)) {
      const extra = activeRows.find((r) => r.rowNumber === activeConfig.headerRow);
      if (extra) return [extra, ...first].sort((a, b) => a.rowNumber - b.rowNumber);
    }
    return first;
  }, [activeRows, activeConfig.headerRow]);

  const doImport = async () => {
    if (!loadedFile || importing) return;
    setConfirmReplace(false);
    setImporting(true);
    setProgress(0.08);
    setProgressLabel('Preparando importação…');
    try {
      await new Promise((r) => setTimeout(r, 50));
      const evals: Partial<Record<ImportKind, EvalResult>> = {};
      for (const k of kinds) evals[k] = evaluate(k);

      let stockExtract: { rows: StockRow[]; skipped: number } | null = null;
      let sapExtract: { rows: SapRow[]; skipped: number } | null = null;

      if (kinds.includes('stock')) {
        setProgress(0.2);
        setProgressLabel('Lendo linhas do estoque…');
        await new Promise((r) => setTimeout(r, 30));
        const rows = rowsCache.current.get(configs.stock.sheetName) ?? [];
        stockExtract = extractStockRows(rows, evals.stock!.full);
        if (stockExtract.rows.length === 0) {
          throw new Error('Nenhuma linha válida de estoque encontrada com este mapeamento.');
        }
        const names = Array.from(new Set(stockExtract.rows.map((r) => r.warehouseName)));
        if (!names.some((n) => isManagedName(n))) {
          throw new Error('Marque ao menos um depósito sob sua responsabilidade.');
        }
      }
      if (kinds.includes('sap')) {
        setProgress(0.35);
        setProgressLabel('Lendo linhas da Base SAP…');
        await new Promise((r) => setTimeout(r, 30));
        const rows = rowsCache.current.get(configs.sap.sheetName) ?? [];
        sapExtract = extractSapRows(rows, evals.sap!.full);
        if (sapExtract.rows.length === 0) {
          throw new Error('Nenhuma linha válida da Base SAP encontrada com este mapeamento.');
        }
      }

      let stockMsg = '';
      let sapMsg = '';

      if (stockExtract) {
        const stockCount = await repo.countStockItems(false);
        if (stockCount > 0) {
          setProgress(0.5);
          setProgressLabel('Criando backup do estoque atual…');
          await new Promise((r) => setTimeout(r, 20));
          await backupStock(repo, fs, 'reimport_stock', null);
        }
        setProgress(0.65);
        setProgressLabel(`Importando ${stockExtract.rows.length} itens do estoque…`);
        await new Promise((r) => setTimeout(r, 20));
        const mappingJson = JSON.stringify(evals.stock!.full);
        const originalFilePath = `imports/stock_original_${Date.now()}.xlsx`;
        await fs.write(originalFilePath, loadedFile.bytes);
        const managedNames = Array.from(new Set(stockExtract.rows.map((r) => r.warehouseName))).filter((n) =>
          isManagedName(n),
        );
        const saved = await repo.replaceStock(stockExtract.rows, {
          fileName: loadedFile.fileName,
          mappingJson,
          originalFilePath,
          managedNames,
        });
        await repo.setSetting('import_mapping_stock', mappingJson);
        stockMsg =
          `${saved.imported} itens em ${saved.warehouses} depósito(s) foram importados.` +
          (stockExtract.skipped ? ` ${stockExtract.skipped} linha(s) ignorada(s) por falta de dados.` : '');
      }

      if (sapExtract) {
        setProgress(0.8);
        setProgressLabel(`Importando ${sapExtract.rows.length} itens da Base SAP…`);
        await new Promise((r) => setTimeout(r, 20));
        const mappingJson = JSON.stringify(evals.sap!.full);
        const saved = await repo.replaceSap(sapExtract.rows, { fileName: loadedFile.fileName, mappingJson });
        await repo.setSetting('import_mapping_sap', mappingJson);
        sapMsg =
          `${saved.imported} itens foram importados para a Base SAP.` +
          (sapExtract.skipped ? ` ${sapExtract.skipped} linha(s) ignorada(s) por falta de dados.` : '');
      }

      setProgress(1);
      if (stockExtract && sapExtract) {
        setResult({ title: 'Planilhas importadas', message: `Estoque: ${stockMsg}\n\nBase SAP: ${sapMsg}` });
      } else if (stockExtract) {
        setResult({ title: 'Estoque importado', message: stockMsg });
      } else {
        setResult({ title: 'Base SAP importada', message: sapMsg });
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

  const requestImport = async () => {
    if (!loadedFile || importing || busy || picking) return;
    if (!kinds.every((k) => evaluate(k).canImport)) return;
    if (kinds.includes('stock') && !managedOk) return;
    if (kinds.includes('stock')) {
      const count = await repo.countStockItems();
      setExistingStock(count);
      if (count > 0) {
        setConfirmReplace(true);
        return;
      }
    }
    void doImport();
  };

  if (busy) {
    return (
      <Screen scroll={false} contentStyle={styles.loadingWrap} testID="import-loading">
        <LoadingView label={busy.title} />
        <Text style={styles.progressText}>{busy.label}</Text>
        <View style={styles.progressBar}>
          <ProgressBar value={busy.progress} label="Não feche o app" />
        </View>
      </Screen>
    );
  }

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

  const isStock = activeKind === 'stock';
  const stepOffset = multi ? 1 : 0;
  const headerTitle = mode === 'both' ? 'Importar planilhas' : isStock ? 'Importar estoque' : 'Importar Base SAP';
  const headerSubtitle =
    mode === 'both'
      ? 'Estoque e Base SAP no mesmo arquivo'
      : isStock
        ? 'Planilha do estoque local por depósito'
        : 'Planilha com código, descrição e preço dos materiais';
  const confirmLabel =
    mode === 'both' ? 'Importar estoque e Base SAP' : isStock ? 'Importar estoque' : 'Importar Base SAP';

  return (
    <>
      <Screen
        testID="import-screen"
        footer={
          loadedFile ? (
            <BigButton
              label={confirmLabel}
              icon="check"
              rightIcon={null}
              size="large"
              variant="primary"
              disabled={!allReady}
              onPress={() => void requestImport()}
              testID="confirm-import"
            />
          ) : undefined
        }
      >
        <Header
          eyebrow="IMPORTAÇÃO"
          title={headerTitle}
          subtitle={headerSubtitle}
          onBack={() => navigation.goBack()}
        />

        <Card style={styles.card}>
          <Text style={styles.stepTitle}>1. Arquivo</Text>
          {loadedFile ? (
            <>
              <Text style={styles.fileName}>{loadedFile.fileName}</Text>
              <Text style={styles.help}>
                Aba(s): {loadedFile.sheets.join(', ')}
              </Text>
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
                {mode === 'both'
                  ? ' Se estoque e Base SAP estiverem em abas diferentes do mesmo arquivo, o app lê as duas.'
                  : ''}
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
            {multi ? (
              <Card style={styles.card}>
                <Text style={styles.stepTitle}>2. {KIND_TITLE.stock} e {KIND_TITLE.sap}</Text>
                <Text style={styles.help}>
                  Confira cada parte. As duas são importadas juntas ao confirmar.
                </Text>
                <View style={styles.kindTabs}>
                  {kinds.map((k) => {
                    const ev = evaluate(k);
                    const selected = activeKind === k;
                    return (
                      <Pressable
                        key={k}
                        onPress={() => setActiveKind(k)}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        accessibilityLabel={`Configurar ${KIND_TITLE[k]}: aba ${configs[k].sheetName}`}
                        style={({ pressed }) => [
                          styles.kindTab,
                          selected && styles.kindTabSelected,
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        <View style={styles.kindTabTop}>
                          <Text style={[styles.kindTabTitle, selected && styles.kindTabTitleSelected]}>
                            {KIND_TITLE[k]}
                          </Text>
                          <Icon
                            name={ev.canImport ? 'check' : 'alert'}
                            size={20}
                            color={selected ? colors.white : ev.canImport ? colors.primary : colors.danger}
                          />
                        </View>
                        <Text
                          style={[styles.kindTabSub, selected && styles.kindTabSubSelected]}
                          numberOfLines={1}
                        >
                          {configs[k].sheetName || 'Aba não escolhida'}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {kinds.map((k) => {
                  const ev = evaluate(k);
                  if (ev.blocking.length === 0) return null;
                  return (
                    <Text key={k} style={styles.kindIssue}>
                      {KIND_TITLE[k]}: {ev.blocking[0]}
                    </Text>
                  );
                })}
              </Card>
            ) : null}

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>
                {2 + stepOffset}. Aba{multi ? ` do ${KIND_TITLE[activeKind]}` : ' da planilha'}
              </Text>
              {loadedFile.sheets.length > 1 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                  {loadedFile.sheets.map((s) => (
                    <Chip
                      key={s}
                      label={s}
                      selected={s === activeConfig.sheetName}
                      onPress={() => void changeSheet(activeKind, s)}
                    />
                  ))}
                </ScrollView>
              ) : (
                <Text style={styles.selectedText}>{activeConfig.sheetName}</Text>
              )}
            </Card>

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>{3 + stepOffset}. Linha de cabeçalho</Text>
              <Text style={styles.help}>Toque na linha que tem os títulos das colunas.</Text>
              <View style={styles.headerList}>
                {headerCandidates.map((r) => {
                  const selected = r.rowNumber === activeConfig.headerRow;
                  return (
                    <Pressable
                      key={r.rowNumber}
                      onPress={() => changeHeaderRow(activeKind, r.rowNumber)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`Linha ${r.rowNumber} como cabeçalho`}
                      style={({ pressed }) => [
                        styles.headerRow,
                        selected && styles.headerRowSelected,
                        pressed && { opacity: 0.8 },
                      ]}
                    >
                      <View style={[styles.rowNum, selected && styles.rowNumSelected]}>
                        <Text style={[styles.rowNumText, selected && { color: colors.white }]}>{r.rowNumber}</Text>
                      </View>
                      <Text
                        style={[styles.headerRowText, selected && styles.headerRowTextSelected]}
                        numberOfLines={2}
                      >
                        {rowPreviewText(r)}
                      </Text>
                      {selected ? <Icon name="check" size={22} color={colors.white} /> : null}
                    </Pressable>
                  );
                })}
              </View>
            </Card>

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>{4 + stepOffset}. Mapear colunas</Text>
              <Text style={styles.help}>
                O app sugere pelo nome do cabeçalho. Confira e toque na coluna certa de cada campo.
              </Text>
              {FIELD_DEFS[activeKind].map((f) => {
                const col = mappingCol(activeConfig.mapping, f.key);
                return (
                  <View key={f.key} style={styles.fieldBlock}>
                    <View style={styles.fieldHead}>
                      <Text style={styles.fieldLabel}>
                        {f.label}
                        {f.required ? <Text style={{ color: colors.danger }}> *</Text> : null}
                      </Text>
                      <Text style={[styles.fieldValue, f.required && col === null && { color: colors.danger }]}>
                        {col === null ? 'Não mapeada' : `Coluna ${indexToCol(col)}${activeHeaders[col] ? ` — ${activeHeaders[col]}` : ''}`}
                      </Text>
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                      {!f.required ? (
                        <Chip
                          label="Nenhuma"
                          selected={col === null}
                          onPress={() => setColumn(activeKind, f.key, null)}
                        />
                      ) : null}
                      {activeHeaders.length === 0 ? (
                        <Text style={styles.help}>
                          A linha escolhida está vazia. Escolha outra linha de cabeçalho.
                        </Text>
                      ) : (
                        activeHeaders.map((h, idx) => (
                          <Chip
                            key={`${f.key}-${idx}`}
                            label={`${indexToCol(idx)}${h ? `: ${h}` : ' (sem título)'}`}
                            selected={col === idx}
                            onPress={() => setColumn(activeKind, f.key, idx)}
                            accessibilityLabel={`${f.label}: coluna ${indexToCol(idx)} ${h}`}
                          />
                        ))
                      )}
                    </ScrollView>
                  </View>
                );
              })}
            </Card>

            {isStock ? (
              <Card style={styles.card}>
                <Text style={styles.stepTitle}>{5 + stepOffset}. Depósitos sob responsabilidade</Text>
                <Text style={styles.help}>
                  Marque os depósitos que ficam sob sua responsabilidade. Só eles aparecem na busca e nas
                  operações. A seleção é lembrada na próxima importação e pode ser alterada em Configurações.
                </Text>
                {stockWarehouseCounts.length === 0 ? (
                  <Text style={styles.help}>Conclua o mapeamento das colunas para listar os depósitos.</Text>
                ) : (
                  <>
                    <View style={styles.kindTabs}>
                      <Chip
                        label="Marcar todos"
                        onPress={() => {
                          const next: Record<string, boolean> = {};
                          for (const w of stockWarehouseCounts) next[w.name.trim().toLowerCase()] = true;
                          setManagedOverrides(next);
                        }}
                      />
                      <Chip
                        label="Desmarcar todos"
                        onPress={() => {
                          const next: Record<string, boolean> = {};
                          for (const w of stockWarehouseCounts) next[w.name.trim().toLowerCase()] = false;
                          setManagedOverrides(next);
                        }}
                      />
                    </View>
                    <View style={styles.headerList}>
                      {stockWarehouseCounts.map((w) => {
                        const selected = isManagedName(w.name);
                        return (
                          <Pressable
                            key={w.name}
                            onPress={() =>
                              setManagedOverrides((prev) => ({
                                ...prev,
                                [w.name.trim().toLowerCase()]: !selected,
                              }))
                            }
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: selected }}
                            accessibilityLabel={`${w.name}, ${w.count} itens`}
                            style={({ pressed }) => [
                              styles.headerRow,
                              selected && styles.headerRowSelected,
                              pressed && { opacity: 0.85 },
                            ]}
                          >
                            <View style={[styles.rowNum, selected && styles.rowNumSelected]}>
                              <Icon
                                name={selected ? 'check' : 'box'}
                                size={20}
                                color={selected ? colors.white : colors.ink}
                              />
                            </View>
                            <Text style={[styles.headerRowText, selected && styles.headerRowTextSelected]}>
                              {w.name}
                            </Text>
                            <Text style={[styles.headerRowText, selected && styles.headerRowTextSelected, { flex: 0 }]}>
                              {w.count} {w.count === 1 ? 'item' : 'itens'}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    {!managedOk ? (
                      <Text style={styles.kindIssue}>Marque ao menos um depósito sob sua responsabilidade.</Text>
                    ) : null}
                  </>
                )}
              </Card>
            ) : null}

            <Card style={styles.card}>
              <Text style={styles.stepTitle}>{(isStock ? 6 : 5) + stepOffset}. Prévia</Text>
              {activeEval.blocking.length > 0 ? (
                <View style={styles.issueBox} accessibilityLiveRegion="polite">
                  {activeEval.blocking.map((msg) => (
                    <Text key={msg} style={styles.issueText}>
                      {msg}
                    </Text>
                  ))}
                </View>
              ) : activeEval.priceWarning ? (
                <View style={[styles.issueBox, styles.warnBox]}>
                  <Text style={[styles.issueText, { color: colors.accentInk }]}>
                    Preço não mapeado: o romaneio vai pedir o preço unitário na mão para itens sem preço.
                  </Text>
                </View>
              ) : null}

              {activeEval.preview && activeEval.preview.rows.length > 0 ? (
                <>
                  <Text style={styles.help}>
                    Primeiras {activeEval.preview.rows.length} linha(s) que serão importadas:
                  </Text>
                  {isStock
                    ? (activeEval.preview.rows as StockRow[]).map((r, i) => (
                        <View key={`${r.code}-${r.warehouseName}-${i}`} style={styles.previewRow}>
                          <Text style={styles.previewCode}>{r.code}</Text>
                          <Text style={styles.previewDesc}>{r.description}</Text>
                          <Text style={styles.previewMeta}>
                            {r.quantity} {r.unit} · {r.warehouseName}
                          </Text>
                        </View>
                      ))
                    : (activeEval.preview.rows as SapRow[]).map((r, i) => (
                        <View key={`${r.code}-${i}`} style={styles.previewRow}>
                          <Text style={styles.previewCode}>{r.code}</Text>
                          <Text style={styles.previewDesc}>{r.description}</Text>
                          <Text style={styles.previewMeta}>
                            {r.unitPrice === null ? 'sem preço' : `R$ ${r.unitPrice.toFixed(2).replace('.', ',')}`}
                            {r.unit ? ` · ${r.unit}` : ''}
                          </Text>
                        </View>
                      ))}
                  {activeEval.preview.skipped > 0 ? (
                    <Text style={styles.skippedNote}>
                      {isStock
                        ? 'Linhas sem código, descrição, quantidade ou depósito são ignoradas automaticamente.'
                        : 'Linhas sem código ou descrição são ignoradas automaticamente.'}
                    </Text>
                  ) : null}
                  <Text style={styles.totalNote}>
                    Linhas vazias são ignoradas. O código é sempre lido como texto (zeros à esquerda preservados).
                  </Text>
                </>
              ) : activeEval.blocking.length === 0 ? (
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
          multi
            ? `A planilha vai substituir todo o estoque atual (${existingStock} itens) e recarregar a Base SAP. Um backup do estoque é criado antes. O histórico de operações não é alterado.`
            : `A planilha vai substituir todo o estoque atual (${existingStock} itens). Um backup do estoque é criado antes. O histórico de operações não é alterado.`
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
  kindTabs: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  kindTab: {
    flex: 1,
    minHeight: 64,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: 14,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    justifyContent: 'center',
  },
  kindTabSelected: { backgroundColor: colors.ink },
  kindTabTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.xs },
  kindTabTitle: { fontSize: 20, fontWeight: '800', color: colors.ink },
  kindTabTitleSelected: { color: colors.white },
  kindTabSub: { fontSize: 18, color: colors.muted, marginTop: 2 },
  kindTabSubSelected: { color: colors.white },
  kindIssue: { fontSize: 18, color: colors.danger, fontWeight: '700', marginTop: space.sm, lineHeight: 25 },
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
