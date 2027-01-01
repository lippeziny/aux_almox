import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Sharing from 'expo-sharing';
import * as Haptics from 'expo-haptics';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRuntime } from '../services/RuntimeContext';
import type { RootStackParamList } from '../navigation';
import { analyzeTemplate } from '../core/xlsx/labels';
import {
  deriveDocumentLayout,
  templateKindForType,
  type DocumentColumnDef,
  type DocumentColumnKey,
  type DocumentFooterArea,
  type DocumentFooterKey,
  type DocumentHeaderKey,
  type DocumentLayout,
} from '../core/documentLayout';
import {
  checkDocument,
  footerKeyForIssueField,
  isBlankItem,
  type DocumentCheck,
  type DocumentIssue,
  type IssueField,
  type RowSignal,
} from '../core/documentChecks';
import { duplicateKey, requesterDisplay, totalValue } from '../core/validation';
import { formatMoneyBr, formatNumberBr, isoToBr, parseMoney, parseQuantity } from '../core/format';
import { normalizeText } from '../core/text';
import { matchCostCenters, resolveCostCenterValue } from '../core/costCenter';
import { saveDraftArchive } from '../services/docArchive';
import {
  ValidationError,
  cancelOperation,
  deleteDraftOperation,
  finalizeOperation,
  removeOperationSignature,
} from '../services/operations';
import {
  Dialog,
  EmptyState,
  LoadingView,
  StatusBadge,
  Toast,
} from '../ui/components';
import { useReloadOnFocus, useToast } from '../ui/hooks';
import { Icon, type IconName } from '../ui/icons';
import { colors, mono, radius, space } from '../theme';
import {
  DateSheet,
  EditBar,
  NameSheet,
  PickerSheet,
  RowActionBar,
  SignatureSheet,
  StockConsultSheet,
  VerifySheet,
  type EditBarSuggestion,
  type PickerOption,
} from './document/parts';
import type {
  CostCenter,
  Operation,
  OperationItem,
  OperationType,
  SearchResult,
  SignatureKey,
  Site,
  StockEntry,
  Warehouse,
} from '../core/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Operation'>;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const TYPE_TITLE: Record<OperationType, string> = {
  withdrawal: 'Baixa de estoque',
  transfer: 'Transferência',
  manifest: 'Romaneio fora de estoque',
};

const COL_WIDTH: Record<DocumentColumnKey, number> = {
  item: 64,
  code: 112,
  description: 200,
  quantity: 76,
  unit: 64,
  costCenter: 132,
  application: 144,
  unitPrice: 100,
  lineTotal: 108,
};

const ROW_HEIGHT = 46;

const BLANK_ROW: OperationItem = {
  position: 0,
  code: '',
  description: '',
  quantity: 0,
  unit: '',
  costCenter: '',
  application: '',
  unitPrice: null,
  source: 'stock',
  warehouseId: null,
};

interface Sel {
  row: number;
  col: DocumentColumnKey;
}

type SheetState =
  | { kind: 'date' }
  | { kind: 'origin' }
  | { kind: 'destination' }
  | { kind: 'name'; area: DocumentFooterKey }
  | { kind: 'signature'; area: DocumentFooterKey }
  | { kind: 'verify' }
  | { kind: 'stock'; initialQuery: string }
  | { kind: 'menu' }
  | null;

interface DialogState {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void;
}

interface UndoState {
  items: OperationItem[];
  message: string;
}

/* ---------------------------------------------------------------- helpers */

function sigKeyForArea(key: DocumentFooterKey): SignatureKey {
  switch (key) {
    case 'requester':
    case 'receivedBy':
      return 'requester';
    case 'authorizer':
      return 'authorizer';
    default:
      return 'clerk';
  }
}

function footerName(op: Operation, key: DocumentFooterKey): string {
  switch (key) {
    case 'requester':
      return op.type === 'manifest' ? (op.requesterName ?? '').trim() : requesterDisplay(op);
    case 'authorizer':
      return (op.authorizerName ?? '').trim();
    case 'clerk':
    case 'deliveredBy':
      return (op.clerkName ?? '').trim();
    case 'receivedBy':
      return (op.requesterName ?? '').trim();
  }
}

function footerSigPath(op: Operation, key: DocumentFooterKey): string | null {
  switch (key) {
    case 'requester':
      return op.type === 'manifest'
        ? op.signatures?.requester ?? null
        : op.requesterSignature || op.signatures?.requester || null;
    case 'authorizer':
      return op.signatures?.authorizer ?? null;
    case 'clerk':
    case 'deliveredBy':
      return op.signatures?.clerk ?? null;
    case 'receivedBy':
      return op.signatures?.requester ?? null;
  }
}

function footerIssueField(key: DocumentFooterKey): IssueField {
  switch (key) {
    case 'requester':
      return 'requester';
    case 'authorizer':
      return 'authorizer';
    case 'clerk':
      return 'clerk';
    case 'deliveredBy':
      return 'deliveredBy';
    case 'receivedBy':
      return 'receivedBy';
  }
}

function rawValueOf(it: OperationItem | null, col: DocumentColumnKey): string {
  if (!it) return '';
  switch (col) {
    case 'code':
      return it.code;
    case 'description':
      return it.description;
    case 'quantity':
      return it.quantity > 0 ? formatNumberBr(it.quantity, 3) : '';
    case 'unit':
      return it.unit;
    case 'costCenter':
      return it.costCenter;
    case 'application':
      return it.application;
    case 'unitPrice':
      return it.unitPrice === null || it.unitPrice === undefined ? '' : formatNumberBr(it.unitPrice, 2);
    default:
      return '';
  }
}

function cellTextOf(it: OperationItem | null, col: DocumentColumnDef): string {
  if (!it) return '';
  if (col.key === 'lineTotal') {
    const q = it.quantity || 0;
    const p = it.unitPrice ?? 0;
    if (!(p > 0)) return '';
    return formatMoneyBr(q * p);
  }
  return rawValueOf(it, col.key);
}

function numberPositions(items: OperationItem[]): OperationItem[] {
  return items.map((it, i) => ({ ...it, position: i + 1 }));
}

function rowNumber(row: number): string {
  return String(row + 1);
}

/* ---------------------------------------------------------------- screen */

export function DocumentScreen({ navigation, route }: Props) {
  const { opId } = route.params;
  const { repo, fs } = useRuntime();
  const insets = useSafeAreaInsets();
  const { toast, notify, clear } = useToast();

  const [op, setOpState] = useState<Operation | null>(null);
  const opRef = useRef<Operation | null>(null);
  const applyOp = useCallback((next: Operation) => {
    opRef.current = next;
    setOpState(next);
  }, []);

  const [layout, setLayout] = useState<DocumentLayout | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [stock, setStock] = useState<StockEntry[] | null>(null);
  const [defaults, setDefaults] = useState({ unit: '', costCenter: '' });
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [sel, setSelState] = useState<Sel | null>(null);
  const selRef = useRef<Sel | null>(null);
  const setSel = useCallback((v: Sel | null) => {
    selRef.current = v;
    setSelState(v);
  }, []);
  const [editText, setEditText] = useState('');
  const [rowSel, setRowSel] = useState<number | null>(null);
  const [multiSel, setMultiSel] = useState<number[] | null>(null);
  const [suggestions, setSuggestions] = useState<EditBarSuggestion[]>([]);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editKeyRef = useRef(0);
  const [finalizing, setFinalizing] = useState(false);
  const [zoom, setZoomState] = useState(1);
  const zoomRef = useRef(1);
  const setZoom = useCallback((z: number) => {
    const clamped = Math.min(1.6, Math.max(0.75, Math.round(z * 100) / 100));
    zoomRef.current = clamped;
    setZoomState(clamped);
  }, []);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: (e) => e.nativeEvent.touches.length >= 2,
        onMoveShouldSetPanResponderCapture: (e) => e.nativeEvent.touches.length >= 2,
        onPanResponderGrant: (e) => {
          const t = e.nativeEvent.touches;
          if (t.length >= 2) {
            const d = Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
            pinchRef.current = { dist: Math.max(1, d), zoom: zoomRef.current };
          }
        },
        onPanResponderMove: (e) => {
          const t = e.nativeEvent.touches;
          if (t.length >= 2 && pinchRef.current) {
            const d = Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
            setZoom(pinchRef.current.zoom * (d / pinchRef.current.dist));
          }
        },
        onPanResponderRelease: () => {
          pinchRef.current = null;
        },
        onPanResponderTerminate: () => {
          pinchRef.current = null;
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [setZoom],
  );


  /* ------------------------------ refs / scroll ------------------------------ */

  const vScrollRef = useRef<ScrollViewInstance>(null);
  const hScrollRef = useRef<ScrollViewInstance>(null);
  const rowYRef = useRef<Record<number, number>>({});
  const tableYRef = useRef(0);
  const viewRef = useRef({ viewportH: 0, scrollY: 0 });

  /* ------------------------------ persistence ------------------------------ */

  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);

  const persist = useCallback(
    (next: Operation) => {
      applyOp(next);
      pendingRef.current++;
      setSaving(true);
      queueRef.current = queueRef.current
        .then(async () => {
          try {
            await repo.saveDraft(next);
            await saveDraftArchive(fs, next, new Date().toISOString());
          } catch {
            notify('Não foi possível salvar. Tente de novo.', 'error');
          }
        })
        .finally(() => {
          pendingRef.current = Math.max(0, pendingRef.current - 1);
          if (pendingRef.current === 0) setSaving(false);
        });
    },
    [applyOp, fs, notify, repo],
  );

  /* ------------------------------ stock ------------------------------ */

  const refreshStockFor = useCallback(
    async (o: Operation) => {
      if (o.type === 'manifest') {
        setStock([]);
        return;
      }
      const codes = Array.from(
        new Set(
          o.items
            .map((i) => i.code.trim().toLowerCase())
            .filter(Boolean),
        ),
      );
      if (codes.length === 0) {
        setStock([]);
        return;
      }
      try {
        const map = new Map<string, StockEntry>();
        for (const c of codes) {
          const res = await repo.searchStock(c, { limit: 20 });
          for (const r of res) {
            if (r.source !== 'stock') continue;
            if (r.code.trim().toLowerCase() !== c) continue;
            if (r.warehouseId === null) continue;
            const key = `${r.code.trim().toLowerCase()}|${r.warehouseId}`;
            if (!map.has(key)) {
              map.set(key, {
                code: r.code,
                description: r.description,
                quantity: r.quantity ?? 0,
                unit: r.unit,
                warehouseId: r.warehouseId,
              });
            }
          }
        }
        setStock(Array.from(map.values()));
      } catch {
        // mantém o último estoque conhecido
      }
    },
    [repo],
  );

  /* ------------------------------ load ------------------------------ */

  const loadInitial = useCallback(async () => {
    const o = await repo.getOperation(opId);
    if (!o) {
      setMissing(true);
      setLoaded(true);
      return;
    }
    let wh: Warehouse[] = [];
    let st: Site[] = [];
    let cc: CostCenter[] = [];
    let lay = deriveDocumentLayout(null, o.type);
    let du: string | null = '';
    let dc: string | null = '';
    try {
      [wh, st, cc, du, dc] = await Promise.all([
        repo.listWarehouses(true, false),
        repo.listSites(),
        repo.listCostCenters(),
        repo.getSetting('default_unit'),
        repo.getSetting('default_cost_center'),
      ]);
    } catch {
      // segue com listas vazias
    }
    try {
      const tpl = await repo.getTemplate(templateKindForType(o.type));
      if (tpl && (await fs.exists(tpl.filePath))) {
        lay = deriveDocumentLayout(analyzeTemplate(await fs.read(tpl.filePath)), o.type);
      }
    } catch {
      // fallback para o layout padrão
    }
    setWarehouses(wh ?? []);
    setSites(st ?? []);
    setCostCenters(cc ?? []);
    setDefaults({ unit: du ?? '', costCenter: dc ?? '' });
    setLayout(lay);
    applyOp(o);
    await refreshStockFor(o);
    setLoaded(true);
  }, [applyOp, fs, opId, refreshStockFor, repo]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const run = loadInitial();
      await run;
      if (!alive) return;
    })();
    return () => {
      alive = false;
      if (undoTimer.current) clearTimeout(undoTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useReloadOnFocus(async () => {
    if (!opRef.current) return;
    try {
      await queueRef.current;
    } catch {
      // ignore
    }
    const o = await repo.getOperation(opId);
    if (o) {
      applyOp(o);
      await refreshStockFor(o);
    }
  });

  /* ------------------------------ derived ------------------------------ */

  const items = op?.items ?? [];

  const originIdFor = useCallback(
    (o: Operation): number | null => {
      const scope = (o.originScope ?? 'all').trim();
      if (scope && scope !== 'all') {
        const byId = warehouses.find((w) => String(w.id) === scope);
        if (byId) return byId.id;
      }
      const name = (o.originWarehouse ?? '').trim();
      if (name) {
        const byName = warehouses.find((w) => normalizeText(w.name) === normalizeText(name));
        if (byName) return byName.id;
      }
      return null;
    },
    [warehouses],
  );

  const originAll = (op?.originScope ?? 'all') === 'all';

  const isDraft = op?.status === 'draft';

  const check: DocumentCheck = useMemo(() => {
    if (!op) {
      return { rows: [], issues: [], errors: 0, warns: 0, total: 0 };
    }
    return checkDocument(op, stock, warehouses);
  }, [op, stock, warehouses]);

  const fieldErrors = useMemo(() => {
    const s = new Set<IssueField>();
    for (const i of check.issues) {
      if (i.severity === 'error' && i.target.kind === 'field') s.add(i.target.field);
    }
    return s;
  }, [check]);

  const cellMarks = useMemo(() => {
    const m = new Map<string, 'error' | 'warn'>();
    for (const i of check.issues) {
      if (i.target.kind !== 'cell') continue;
      const k = `${i.target.row}:${i.target.column}`;
      if (i.severity === 'error') m.set(k, 'error');
      else if (!m.has(k)) m.set(k, 'warn');
    }
    return m;
  }, [check]);

  const navCols = useMemo<DocumentColumnKey[]>(() => {
    if (!layout) return [];
    const hasCode = layout.columns.some((c) => c.key === 'code');
    return layout.columns
      .map((c) => c.key)
      .filter((k) => k !== 'item' && k !== 'lineTotal' && !(k === 'description' && hasCode));
  }, [layout]);

  const colOrder = useMemo<DocumentColumnKey[]>(() => (layout ? layout.columns.map((c) => c.key) : []), [layout]);

  const hasCodeColumn = useMemo(() => !!layout?.columns.some((c) => c.key === 'code'), [layout]);

  const colWidth = useCallback(
    (key: DocumentColumnKey) => Math.max(40, Math.round(COL_WIDTH[key] * zoom)),
    [zoom],
  );
  const fixedCols = useMemo(
    () => (layout ? layout.columns.filter((c) => c.key === 'item' || c.key === 'description') : []),
    [layout],
  );
  const scrollCols = useMemo(
    () => (layout ? layout.columns.filter((c) => c.key !== 'item' && c.key !== 'description') : []),
    [layout],
  );
  const rowH = Math.round(ROW_HEIGHT * zoom);
  const headH = Math.round(38 * zoom);
  const fontCell = Math.max(10, 15 * zoom);
  const fontTh = Math.max(9, 13 * zoom);

  /* ------------------------------ scroll follow ------------------------------ */

  const scrollToCell = useCallback(
    (s: Sel | null) => {
      if (!s || !layout) return;
      const idx = scrollCols.findIndex((c) => c.key === s.col);
      if (idx >= 0) {
        let x = 0;
        for (const c of scrollCols.slice(0, idx)) x += colWidth(c.key);
        hScrollRef.current?.scrollTo({ x: Math.max(0, x - 60), animated: true });
      }
      const ry = rowYRef.current[s.row];
      if (ry === undefined) return;
      const total = tableYRef.current + ry;
      const { viewportH, scrollY } = viewRef.current;
      if (viewportH <= 0) return;
      const topMargin = 96;
      const bottomBar = 250;
      if (total - 40 < scrollY + topMargin) {
        vScrollRef.current?.scrollTo({ y: Math.max(0, total - topMargin), animated: true });
      } else if (total + rowH + 16 > scrollY + viewportH - bottomBar) {
        vScrollRef.current?.scrollTo({
          y: Math.max(0, total + rowH + 16 - viewportH + bottomBar),
          animated: true,
        });
      }
    },
    [colWidth, layout, rowH, scrollCols],
  );

  useEffect(() => {
    if (sel) scrollToCell(sel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel?.row, sel?.col]);

  useEffect(() => {
    const sub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => {
        setTimeout(() => {
          if (selRef.current) scrollToCell(selRef.current);
        }, 150);
      },
    );
    return () => sub.remove();
  }, [scrollToCell]);

  /* ------------------------------ editing flow ------------------------------ */

  const autofillByCode = useCallback(
    async (op0: Operation, item: OperationItem) => {
      const code = item.code.trim();
      if (!code) return;
      const originId = originIdFor(op0);
      let hit: StockEntry | null = null;
      let price: number | null = null;
      try {
        const res = await repo.searchStock(code, { limit: 20 });
        const exact = res.filter(
          (r) => r.source === 'stock' && r.code.trim().toLowerCase() === code.toLowerCase() && r.warehouseId !== null,
        );
        if (exact.length > 0) {
          const pref = originId !== null ? exact.find((r) => r.warehouseId === originId) : undefined;
          const chosen = pref ?? exact.find((r) => (r.quantity ?? 0) > 0) ?? exact[0];
          hit = {
            code: chosen.code,
            description: chosen.description,
            quantity: chosen.quantity ?? 0,
            unit: chosen.unit,
            warehouseId: chosen.warehouseId as number,
          };
        }
        if (op0.type === 'manifest') {
          const sap = await repo.getSapItem(code);
          if (sap) {
            price = sap.unitPrice;
            if (!hit) {
              item.description = sap.description;
              item.unit = sap.unit || item.unit;
              item.source = 'sap';
            }
          }
        } else if (!hit) {
          const sap = await repo.getSapItem(code);
          if (sap) {
            item.description = sap.description;
            item.unit = sap.unit || item.unit;
            item.source = 'sap';
          }
        }
      } catch {
        // sem rede de banco: mantém o que o usuário digitou
      }
      if (hit) {
        item.description = hit.description;
        item.unit = hit.unit || item.unit;
        item.warehouseId = hit.warehouseId;
        item.source = 'stock';
      }
      if (price !== null && price !== undefined) {
        item.unitPrice = price;
      }
    },
    [originIdFor, repo],
  );

  const afterMove = useCallback(
    (editItems: OperationItem[], row: number, col: DocumentColumnKey, move: 'next' | 'prev' | 'stay' | 'close') => {
      if (move === 'close') {
        setSel(null);
        return;
      }
      if (move === 'stay') {
        const it = row < editItems.length ? editItems[row] : null;
        setSel({ row, col });
        setEditText(rawValueOf(it, col));
        return;
      }
      if (navCols.length === 0) {
        setSel(null);
        return;
      }
      const pos = colOrder.indexOf(col);
      let nr = row;
      let ncol: DocumentColumnKey | null = null;
      if (move === 'next') {
        const candidate = navCols.find((k) => colOrder.indexOf(k) > pos);
        if (candidate) ncol = candidate;
        else {
          nr = row + 1;
          ncol = navCols[0];
        }
      } else {
        const before = navCols.filter((k) => colOrder.indexOf(k) < pos);
        if (before.length > 0) ncol = before[before.length - 1];
        else {
          nr = row - 1;
          ncol = navCols[navCols.length - 1];
        }
      }
      const maxRow = editItems.length;
      if (nr > maxRow || nr < 0) {
        setSel(null);
        return;
      }
      const it = nr < editItems.length ? editItems[nr] : null;
      setSel({ row: nr, col: ncol });
      setEditText(rawValueOf(it, ncol));
      editKeyRef.current++;
    },
    [colOrder, navCols, setSel],
  );

  const newItemBase = useCallback(
    (op0: Operation, firstCol: DocumentColumnKey): OperationItem => ({
      position: (op0.items?.length ?? 0) + 1,
      code: '',
      description: '',
      quantity: firstCol === 'quantity' ? 0 : 1,
      unit: defaults.unit,
      costCenter: defaults.costCenter,
      application: '',
      unitPrice: null,
      source: 'stock',
      warehouseId: originIdFor(op0),
    }),
    [defaults, originIdFor],
  );

  const findDuplicate = (list: OperationItem[], index: number, type: OperationType): number => {
    const it = list[index];
    if (!it || isBlankItem(it)) return -1;
    const identity = type === 'manifest' ? !!(it.description.trim() || it.code.trim()) : !!it.code.trim();
    if (!identity) return -1;
    const key = duplicateKey(it, type);
    return list.findIndex((other, i) => i !== index && !isBlankItem(other) && duplicateKey(other, type) === key);
  };

  const commitEdit = useCallback(
    async (text: string, move: 'next' | 'prev' | 'stay' | 'close') => {
      const op0 = opRef.current;
      const s0 = selRef.current;
      if (!op0 || !s0 || op0.status !== 'draft') return;
      const col = s0.col;
      const raw = text.trim();
      let list = op0.items.map((it) => ({ ...it }));
      let idx = s0.row;
      let created = false;

      if (idx >= list.length) {
        if (!raw) {
          afterMove(list, s0.row, col, move);
          return;
        }
        list.push(newItemBase(op0, col));
        idx = list.length - 1;
        created = true;
      }

      const item = list[idx];
      const wasBlank = isBlankItem(item);

      if (col === 'quantity') {
        if (raw === '') {
          item.quantity = 0;
        } else {
          const q = parseQuantity(raw);
          if (q === null) {
            notify('Quantidade inválida.', 'warn');
            return;
          }
          item.quantity = q;
        }
      } else if (col === 'unitPrice') {
        if (raw === '') {
          item.unitPrice = null;
        } else {
          const p = parseMoney(raw);
          if (p === null) {
            notify('Preço inválido.', 'warn');
            return;
          }
          item.unitPrice = p;
        }
      } else if (col === 'code') {
        item.code = raw;
        if (raw) await autofillByCode(op0, item);
      } else if (col === 'description') {
        item.description = raw;
      } else if (col === 'unit') {
        item.unit = raw;
      } else if (col === 'costCenter') {
        item.costCenter = resolveCostCenterValue(costCenters, raw);
      } else if (col === 'application') {
        item.application = raw;
      }

      if (wasBlank && col !== 'quantity' && !(item.quantity > 0) && (item.code.trim() || item.description.trim())) {
        item.quantity = 1;
      }

      const dupIdx = findDuplicate(list, idx, op0.type);
      if (dupIdx >= 0) {
        if (created) {
          notify(`Item repetido: já está na linha ${dupIdx + 1}.`, 'warn');
          setSel({ row: dupIdx, col });
          setEditText(rawValueOf(list[dupIdx], col));
          return;
        }
        persist({ ...op0, items: numberPositions(list) });
        if (col === 'code') void refreshStockFor({ ...op0, items: list });
        notify(`Item repetido: já está na linha ${dupIdx + 1}.`, 'warn');
        setSel({ row: dupIdx, col });
        setEditText(rawValueOf(list[dupIdx], col));
        return;
      }

      const nextItems = numberPositions(list);
      persist({ ...op0, items: nextItems });
      if (col === 'code' || col === 'description') {
        void refreshStockFor({ ...op0, items: nextItems });
      }
      afterMove(nextItems, idx, col, move);
    },
    [afterMove, autofillByCode, costCenters, newItemBase, notify, persist, refreshStockFor, setSel],
  );

  const pickStockResult = useCallback(
    async (col: DocumentColumnKey, r: SearchResult) => {
      const op0 = opRef.current;
      const s0 = selRef.current;
      if (!op0 || !s0 || op0.status !== 'draft') return;
      const list = op0.items.map((it) => ({ ...it }));
      let idx = s0.row;
      let created = false;
      if (idx >= list.length) {
        list.push(newItemBase(op0, col));
        idx = list.length - 1;
        created = true;
      }
      const item = list[idx];
      item.code = r.code;
      item.description = r.description;
      if (r.unit) item.unit = r.unit;
      if (r.source === 'stock' && r.warehouseId !== null) {
        item.warehouseId = r.warehouseId;
        item.source = 'stock';
      } else {
        item.source = 'sap';
        if (r.warehouseId !== null) item.warehouseId = r.warehouseId;
      }
      if (!(item.quantity > 0)) item.quantity = 1;
      if (op0.type === 'manifest') {
        if (r.unitPrice !== null && r.unitPrice !== undefined) {
          item.unitPrice = r.unitPrice;
        } else {
          try {
            const sap = await repo.getSapItem(r.code);
            if (sap && sap.unitPrice !== null) item.unitPrice = sap.unitPrice;
          } catch {
            // sem preço
          }
        }
      }
      const dupIdx = findDuplicate(list, idx, op0.type);
      if (dupIdx >= 0) {
        if (created) {
          notify(`Item repetido: já está na linha ${dupIdx + 1}.`, 'warn');
          setSel({ row: dupIdx, col });
          setEditText(rawValueOf(list[dupIdx], col));
          return;
        }
        persist({ ...op0, items: numberPositions(list) });
        notify(`Item repetido: já está na linha ${dupIdx + 1}.`, 'warn');
        setSel({ row: dupIdx, col });
        setEditText(rawValueOf(list[dupIdx], col));
        return;
      }
      const nextItems = numberPositions(list);
      persist({ ...op0, items: nextItems });
      void refreshStockFor({ ...op0, items: nextItems });
      setSuggestions([]);
      editKeyRef.current++;
      const qtyCol: DocumentColumnKey | null = layout?.columns.some((c) => c.key === 'quantity')
        ? 'quantity'
        : null;
      if (qtyCol) {
        setSel({ row: idx, col: qtyCol });
        setEditText(rawValueOf(nextItems[idx] ?? null, qtyCol));
      } else {
        afterMove(nextItems, idx, col, 'next');
      }
    },
    [afterMove, layout, newItemBase, notify, persist, refreshStockFor, repo, setSel],
  );

  const applyCostCenterAll = () => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    const value = resolveCostCenterValue(costCenters, editText);
    let count = 0;
    const list = op0.items.map((it) => {
      if (isBlankItem(it)) return it;
      count++;
      return { ...it, costCenter: value };
    });
    persist({ ...op0, items: list });
    if (value) notify(`Centro de custo aplicado a ${count} linha${count === 1 ? '' : 's'}.`, 'success');
    else notify(`Centro de custo limpo em ${count} linha${count === 1 ? '' : 's'}.`, 'info');
    const s = selRef.current;
    if (s && s.col === 'costCenter') setEditText(value);
  };

  /* ------------------------------ selection ------------------------------ */

  const selectCell = (row: number, col: DocumentColumnKey) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    if (col === 'item') {
      selectRow(row);
      return;
    }
    setRowSel(null);
    setMultiSel(null);
    editKeyRef.current++;
    setSel({ row, col });
    const it = row < op0.items.length ? op0.items[row] : null;
    setEditText(rawValueOf(it, col));
  };

  const selectRow = (row: number) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    setSel(null);
    setMultiSel(null);
    setRowSel((prev) => (prev === row ? null : row));
  };

  const toggleMulti = (row: number) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    setSel(null);
    let base = multiSel ? [...multiSel] : rowSel !== null ? [rowSel] : [];
    const maxReal = op0.items.length - 1;
    base = base.filter((r) => r >= 0 && r <= maxReal);
    if (base.includes(row)) base = base.filter((r) => r !== row);
    else if (row <= maxReal) base.push(row);
    if (base.length === 0) {
      setMultiSel(null);
      setRowSel(null);
    } else if (base.length === 1) {
      setMultiSel(null);
      setRowSel(base[0]);
    } else {
      setMultiSel(base.sort((a, b) => a - b));
      setRowSel(null);
    }
  };

  /* ------------------------------ row actions ------------------------------ */

  const duplicateRow = (row: number) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    const src = op0.items[row];
    if (!src) return;
    const list = op0.items.map((it) => ({ ...it }));
    list.splice(row + 1, 0, { ...src });
    const nextItems = numberPositions(list);
    persist({ ...op0, items: nextItems });
    setRowSel(row + 1);
    notify('Linha duplicada.', 'info');
  };

  const insertBlank = (at: number) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    const blank: OperationItem = {
      ...BLANK_ROW,
      position: at + 1,
      unit: defaults.unit,
      costCenter: defaults.costCenter,
      warehouseId: originIdFor(op0),
    };
    const list = op0.items.map((it) => ({ ...it }));
    list.splice(at, 0, blank);
    const nextItems = numberPositions(list);
    persist({ ...op0, items: nextItems });
    setRowSel(null);
    setMultiSel(null);
    const firstCol = navCols[0] ?? (hasCodeColumn ? 'code' : 'description');
    editKeyRef.current++;
    setSel({ row: at, col: firstCol });
    setEditText('');
  };

  const moveRow = (row: number, dir: -1 | 1) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    const target = row + dir;
    if (target < 0 || target >= op0.items.length) return;
    const list = op0.items.map((it) => ({ ...it }));
    const [it] = list.splice(row, 1);
    list.splice(target, 0, it);
    const nextItems = numberPositions(list);
    persist({ ...op0, items: nextItems });
    setRowSel(target);
  };

  const deleteRows = (rows: number[]) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    const valid = Array.from(new Set(rows)).filter((r) => r >= 0 && r < op0.items.length);
    if (valid.length === 0) {
      setRowSel(null);
      setMultiSel(null);
      return;
    }
    const snapshot = op0.items.map((it) => ({ ...it }));
    const remaining = numberPositions(op0.items.filter((_, i) => !valid.includes(i)).map((it) => ({ ...it })));
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({
      items: snapshot,
      message: valid.length === 1 ? `Linha ${valid[0] + 1} excluída.` : `${valid.length} linhas excluídas.`,
    });
    undoTimer.current = setTimeout(() => setUndo(null), 6000);
    setSel(null);
    setRowSel(null);
    setMultiSel(null);
    persist({ ...op0, items: remaining });
    void refreshStockFor({ ...op0, items: remaining });
  };

  const doUndo = () => {
    const op0 = opRef.current;
    if (!op0 || !undo) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    const restored = numberPositions(undo.items.map((it) => ({ ...it })));
    setUndo(null);
    persist({ ...op0, items: restored });
    void refreshStockFor({ ...op0, items: restored });
    notify('Exclusão desfeita.', 'info');
  };

  /* ------------------------------ footer actions ------------------------------ */

  const openSignature = (area: DocumentFooterArea) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    const path = footerSigPath(op0, area.key);
    if (path) {
      setSheet({ kind: 'signature', area: area.key });
      return;
    }
    goSign(area.key);
  };

  const goSign = (areaKey: DocumentFooterKey) => {
    const area = layout?.footer.find((f) => f.key === areaKey);
    setSheet(null);
    navigation.navigate('Signature', {
      opId,
      sigKey: sigKeyForArea(areaKey),
      title: `${area?.label ?? 'Assinatura'} — assinatura`,
      subtitle: 'Assine com o dedo na área abaixo',
    });
  };

  const removeSignature = async (areaKey: DocumentFooterKey) => {
    const op0 = opRef.current;
    if (!op0) return;
    const area = layout?.footer.find((f) => f.key === areaKey);
    const path = footerSigPath(op0, areaKey);
    if (!path) {
      setSheet(null);
      return;
    }
    try {
      await queueRef.current;
      await removeOperationSignature(repo, fs, opId, sigKeyForArea(areaKey));
      setSheet(null);
      const fresh = await repo.getOperation(opId);
      if (fresh) {
        applyOp(fresh);
        await refreshStockFor(fresh);
      }
      notify(`Assinatura de ${area?.label ?? 'campo'} apagada.`, 'info');
    } catch {
      setSheet(null);
      notify('Não foi possível apagar a assinatura.', 'error');
    }
  };

  const saveFooterName = (areaKey: DocumentFooterKey, name: string) => {
    const op0 = opRef.current;
    if (!op0) return;
    setSheet(null);
    if (areaKey === 'requester') {
      if (op0.type === 'manifest') {
        persist({ ...op0, requesterName: name });
      } else {
        persist({
          ...op0,
          requesterName: name,
          requesterMode: 'signature',
          requesterText: '',
        });
      }
      return;
    }
    if (areaKey === 'authorizer') {
      persist({ ...op0, authorizerName: name });
      return;
    }
    if (areaKey === 'clerk' || areaKey === 'deliveredBy') {
      persist({ ...op0, clerkName: name });
      return;
    }
    if (areaKey === 'receivedBy') {
      persist({ ...op0, requesterName: name });
    }
  };

  const saveRequesterSite = (siteName: string) => {
    const op0 = opRef.current;
    if (!op0) return;
    setSheet(null);
    const oldPath = op0.requesterSignature || op0.signatures?.requester || null;
    const sigs = { ...(op0.signatures ?? {}) };
    delete sigs.requester;
    persist({
      ...op0,
      requesterMode: 'site',
      requesterText: siteName,
      requesterName: siteName,
      requesterSignature: null,
      signatures: sigs,
    });
    if (oldPath) {
      queueRef.current = queueRef.current.then(async () => {
        try {
          await fs.remove(oldPath);
        } catch {
          // arquivo já sumiu: ok
        }
      });
    }
  };

  /* ------------------------------ header actions ------------------------------ */

  const openHeader = (k: DocumentHeaderKey) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') return;
    setSheet(k === 'date' ? { kind: 'date' } : k === 'origin' ? { kind: 'origin' } : { kind: 'destination' });
  };

  const pickDate = (iso: string) => {
    const op0 = opRef.current;
    if (!op0 || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    setSheet(null);
    persist({ ...op0, operationDate: iso });
  };

  const pickOrigin = (key: string) => {
    const op0 = opRef.current;
    if (!op0) return;
    setSheet(null);
    if (key === 'all') {
      persist({ ...op0, originScope: 'all', originWarehouse: '' });
      return;
    }
    const id = Number(key.slice(2));
    const w = warehouses.find((x) => x.id === id);
    if (!w) return;
    persist({ ...op0, originScope: String(w.id), originWarehouse: w.name });
  };

  const pickDestination = (key: string) => {
    const op0 = opRef.current;
    if (!op0) return;
    setSheet(null);
    if (key === 'none') {
      persist({ ...op0, destinationWarehouse: '' });
      return;
    }
    const id = Number(key.slice(2));
    const w = warehouses.find((x) => x.id === id);
    if (!w) return;
    persist({ ...op0, destinationWarehouse: w.name });
  };

  /* ------------------------------ verify / finalize / estorno / delete ------------------------------ */

  const gotoIssue = (issue: DocumentIssue) => {
    const t = issue.target;
    setSheet(null);
    if (t.kind === 'field') {
      if (t.field === 'date') setSheet({ kind: 'date' });
      else if (t.field === 'origin') setSheet({ kind: 'origin' });
      else if (t.field === 'destination') setSheet({ kind: 'destination' });
      else {
        const fk = footerKeyForIssueField(t.field);
        if (fk) setSheet({ kind: 'name', area: fk });
      }
      return;
    }
    const op0 = opRef.current;
    if (!op0) return;
    if (t.column === 'item') {
      const r = Math.max(0, Math.min(t.row, op0.items.length - 1));
      selectRow(r);
      return;
    }
    const row = Math.min(t.row, op0.items.length);
    selectCell(row, t.column);
  };

  const finalizeNow = useCallback(async () => {
    const op0 = opRef.current;
    if (!op0 || finalizing) return;
    setFinalizing(true);
    try {
      await queueRef.current;
      const res = await finalizeOperation(repo, fs, op0.id);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setSheet(null);
      navigation.replace('Result', { opId: res.operation.id });
    } catch (err) {
      if (err instanceof ValidationError) {
        setSheet({ kind: 'verify' });
        setDialog({
          title: 'Ainda faltam pendências',
          message: err.errors.slice(0, 8).join('\n'),
        });
        const fresh = await repo.getOperation(op0.id);
        if (fresh) applyOp(fresh);
      } else {
        setDialog({
          title: 'Não foi possível finalizar',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      setFinalizing(false);
    }
  }, [applyOp, finalizing, fs, navigation, repo]);

  const onFinalizePress = () => {
    if (finalizing) return;
    if (check.errors > 0) {
      setSheet({ kind: 'verify' });
      return;
    }
    void finalizeNow();
  };

  const askEstorno = () => {
    const op0 = opRef.current;
    if (!op0) return;
    const revert = op0.type !== 'manifest' && op0.stockApplied;
    setDialog({
      title: 'Estornar documento?',
      message: revert
        ? 'O documento volta para cancelado e o estoque aplicado é devolvido.'
        : 'O documento volta para cancelado. Nenhum estoque será alterado.',
      confirmLabel: 'Estornar',
      cancelLabel: 'Voltar',
      onConfirm: () => {
        void (async () => {
          setDialog(null);
          try {
            await queueRef.current;
            const res = await cancelOperation(repo, fs, opId, revert);
            applyOp(res.operation);
            await refreshStockFor(res.operation);
            if (res.warnings.length > 0) notify(res.warnings[0], 'warn');
            else notify('Documento estornado.', 'success');
          } catch (err) {
            setDialog({
              title: 'Não foi possível estornar',
              message: err instanceof ValidationError ? err.errors.join('\n') : err instanceof Error ? err.message : String(err),
            });
          }
        })();
      },
    });
  };

  const askDeleteDraft = () => {
    setDialog({
      title: 'Excluir rascunho?',
      message: 'O rascunho e os itens digitados serão apagados.',
      confirmLabel: 'Excluir',
      cancelLabel: 'Cancelar',
      onConfirm: () => {
        void (async () => {
          setDialog(null);
          try {
            await queueRef.current;
            await deleteDraftOperation(repo, fs, opId);
            navigation.goBack();
          } catch (err) {
            setDialog({
              title: 'Não foi possível excluir',
              message: err instanceof Error ? err.message : String(err),
            });
          }
        })();
      },
    });
  };

  const shareFile = async () => {
    const op0 = opRef.current;
    if (!op0 || !op0.generatedFilePath) {
      notify('Arquivo ainda não foi gerado.', 'warn');
      return;
    }
    try {
      if (!(await fs.exists(op0.generatedFilePath))) throw new Error('Arquivo não encontrado no aparelho.');
      await Sharing.shareAsync(fs.uri(op0.generatedFilePath), {
        mimeType: XLSX_MIME,
        dialogTitle: 'Compartilhar, abrir ou imprimir a planilha',
        UTI: 'org.openxmlformats.spreadsheetml.sheet',
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível compartilhar.', 'error');
    }
  };

  /* ------------------------------ suggestions ------------------------------ */

  useEffect(() => {
    if (!op || !sel || op.status !== 'draft') {
      setSuggestions([]);
      return;
    }
    const col = sel.col;
    const q = editText.trim();
    if (col === 'costCenter') {
      const matches = matchCostCenters(costCenters, editText, 12);
      const list = matches.map<EditBarSuggestion>((c) => ({
        key: `cc-${c.id}`,
        title: c.description ? `${c.code} · ${c.description}` : c.code,
        subtitle: c.siteName,
        onPress: () => {
          setSuggestions([]);
          void commitEdit(c.code || c.name, 'next');
        },
      }));
      setSuggestions(list);
      return;
    }
    if (col !== 'code' && col !== 'description') {
      setSuggestions([]);
      return;
    }
    if (!q) {
      setSuggestions([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const originId = originIdFor(op);
        const [stockRes, sapRes] = await Promise.all([
          repo.searchStock(q, { warehouseId: originId ?? undefined, limit: 10 }),
          repo.searchSap(q, 8),
        ]);
        if (!alive) return;
        const stockFiltered =
          op.type === 'manifest' ? stockRes : stockRes.filter((r) => (r.quantity ?? 0) > 0);
        const seen = new Set<string>();
        const merged: SearchResult[] = [];
        for (const r of stockFiltered) {
          const k = col === 'description' ? r.code.trim().toLowerCase() : `${r.code.trim().toLowerCase()}|${r.warehouseId ?? ''}`;
          if (seen.has(k)) continue;
          seen.add(k);
          merged.push(r);
        }
        const codes = new Set(stockFiltered.map((r) => r.code.trim().toLowerCase()));
        for (const r of sapRes) {
          const c = r.code.trim().toLowerCase();
          if (codes.has(c)) continue;
          if (col === 'description' && seen.has(c)) continue;
          merged.push(r);
        }
        const list = merged.slice(0, 6).map<EditBarSuggestion>((r) => {
          const isSap = r.source === 'sap';
          const title = col === 'code' ? `${r.code} · ${r.description}` : `${r.description} · ${r.code}`;
          const subtitle = isSap
            ? `Base SAP${r.unitPrice !== null && r.unitPrice !== undefined ? ` · ${formatMoneyBr(r.unitPrice)}` : ''}`
            : `Saldo ${formatNumberBr(r.quantity ?? 0, 3)} ${r.unit} · ${r.warehouseName}`;
          return {
            key: `${r.source}|${r.code}|${r.warehouseId ?? 'sap'}`,
            title,
            subtitle,
            onPress: () => {
              void pickStockResult(col, r);
            },
          };
        });
        setSuggestions(list);
      } catch {
        if (alive) setSuggestions([]);
      }
    }, 130);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editText, sel?.col, sel?.row, op?.type, op?.originScope, op?.originWarehouse, costCenters]);

  const consultSearch = useCallback(
    async (q: string): Promise<SearchResult[]> => {
      const originId = opRef.current ? originIdFor(opRef.current) : null;
      try {
        const [stockRes, sapRes] = await Promise.all([
          repo.searchStock(q, { warehouseId: originId ?? undefined, limit: 20 }),
          repo.searchSap(q, 10),
        ]);
        const codes = new Set(stockRes.map((r) => r.code.trim().toLowerCase()));
        return [...stockRes, ...sapRes.filter((r) => !codes.has(r.code.trim().toLowerCase()))];
      } catch {
        return [];
      }
    },
    [originIdFor, repo],
  );

  const consultPick = (r: SearchResult) => {
    const op0 = opRef.current;
    if (!op0 || op0.status !== 'draft') {
      setSheet(null);
      return;
    }
    setSheet(null);
    const s = selRef.current;
    const editable = s && (s.col === 'code' || s.col === 'description');
    let col: DocumentColumnKey = hasCodeColumn ? 'code' : 'description';
    let row = op0.items.length;
    if (editable && s) {
      col = s.col;
      row = s.row;
    } else {
      setRowSel(null);
      setMultiSel(null);
      editKeyRef.current++;
      setSel({ row, col });
      setEditText('');
    }
    void pickStockResult(col, r);
  };

  /* ------------------------------ loading / missing ------------------------------ */

  if (!loaded) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topBar}>
          <Pressable onPress={() => navigation.goBack()} style={styles.topIcon} accessibilityRole="button" accessibilityLabel="Voltar">
            <Icon name="arrow-left" size={26} color={colors.ink} />
          </Pressable>
        </View>
        <LoadingView label="Carregando documento…" />
      </View>
    );
  }

  if (missing || !op || !layout) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topBar}>
          <Pressable onPress={() => navigation.goBack()} style={styles.topIcon} accessibilityRole="button" accessibilityLabel="Voltar">
            <Icon name="arrow-left" size={26} color={colors.ink} />
          </Pressable>
        </View>
        <EmptyState icon="alert" title="Documento não encontrado" message="Ele pode ter sido removido do banco local." />
      </View>
    );
  }

  /* ------------------------------ render ------------------------------ */

  const displayRows: OperationItem[] = [...op.items, BLANK_ROW];
  const blankRow = op.items.length;
  const realCount = op.items.filter((it) => !isBlankItem(it)).length;
  const total = totalValue(op.items);
  const originText = (op.originWarehouse ?? '').trim() || 'Todos';
  const destinationText = (op.destinationWarehouse ?? '').trim() || '—';
  const dateText = isoToBr(op.operationDate) || '—';
  const shortTitle: Record<OperationType, string> = {
    withdrawal: 'Baixa',
    transfer: 'Transferência',
    manifest: 'Romaneio',
  };
  const title = `${shortTitle[op.type]} · ${
    isDraft ? 'Rascunho' : op.documentNumber || (op.status === 'cancelled' ? 'Estornado' : 'Documento')
  }`;
  const eyebrow = isDraft ? (saving ? 'Salvando…' : 'Salvo') : `${TYPE_TITLE[op.type]} · ${isoToBr(op.operationDate)}`;

  const headerValue = (k: DocumentHeaderKey): string => {
    if (k === 'date') return dateText;
    if (k === 'origin') return originText;
    return destinationText;
  };

  const headerFieldFor = (k: DocumentHeaderKey): IssueField => (k === 'date' ? 'date' : k === 'origin' ? 'origin' : 'destination');

  const originOptions: PickerOption[] = [
    ...(op.type !== 'manifest'
      ? [{ key: 'all', label: 'Todos', sub: 'Qualquer depósito', selected: originAll }]
      : []),
    ...warehouses.map<PickerOption>((w) => ({
      key: `w:${w.id}`,
      label: w.name,
      selected: !originAll && originIdFor(op) === w.id,
    })),
  ];

  const destinationOptions: PickerOption[] = [
    ...(op.type === 'transfer'
      ? [{ key: 'none', label: 'Sem destino', selected: !(op.destinationWarehouse ?? '').trim() }]
      : []),
    ...warehouses.map<PickerOption>((w) => ({
      key: `w:${w.id}`,
      label: w.name,
      selected: normalizeText(op.destinationWarehouse ?? '') === normalizeText(w.name),
    })),
  ];

  const menuOptions: PickerOption[] = [
    ...(op.type === 'manifest'
      ? [{ key: 'manual', label: 'Item manual', sub: 'Inserir uma linha digitada à mão' }]
      : []),
    { key: 'consult', label: 'Consulta de estoque', sub: 'Buscar por código ou descrição' },
    { key: 'delete', label: 'Excluir rascunho', sub: 'Apaga este rascunho e os itens' },
  ];

  const selCol = sel ? layout.columns.find((c) => c.key === sel.col) : undefined;
  const editLabel = sel
    ? `${selCol?.label ?? sel.col} · linha ${sel.row + 1}${sel.row >= op.items.length ? ' · nova' : ''}`
    : '';

  const activeMulti = multiSel && multiSel.length > 1 ? multiSel : null;
  const rowBarVisible = !sel && (activeMulti !== null || (rowSel !== null && rowSel < op.items.length));
  const footerRows = op.status;

  const onCellPress = (row: number, c: DocumentColumnDef) => {
    if (!isDraft) return;
    if (c.key === 'item') {
      selectRow(row);
      return;
    }
    selectCell(row, c.key);
  };

  const renderItemCell = (row: number) => {
    const signal: RowSignal = row < op.items.length ? check.rows[row]?.signal ?? 'none' : 'none';
    const isMulti = !!activeMulti?.includes(row);
    return (
      <View style={styles.itemCell}>
        <Text
          style={[styles.rowNum, row === blankRow && styles.rowNumBlank, { fontSize: Math.max(9, 14 * zoom) }]}
        >
          {rowNumber(row)}
        </Text>
        {signal !== 'none' ? (
          <View
            style={[
              styles.sigDot,
              signal === 'ok' ? styles.sigOk : signal === 'warn' ? styles.sigWarn : styles.sigErr,
            ]}
          >
            <Icon name={signal === 'ok' ? 'check' : signal === 'warn' ? 'alert' : 'close'} size={12} color={colors.white} />
          </View>
        ) : null}
        {isMulti ? <Icon name="check" size={14} color={colors.primary} /> : null}
      </View>
    );
  };

  const renderCell = (c: DocumentColumnDef, row: number, it: OperationItem, isBlank: boolean, isRowSel: boolean) => {
    const mark = cellMarks.get(`${row}:${c.key}`);
    const editing = isDraft && sel?.row === row && sel?.col === c.key;
    const cw = colWidth(c.key);
    if (c.key === 'item') {
      return (
        <Pressable
          key={c.key}
          onPress={() => onCellPress(row, c)}
          onLongPress={() => {
            if (isDraft) toggleMulti(row);
          }}
          delayLongPress={320}
          disabled={!isDraft}
          style={[styles.td, { width: cw, height: rowH }, isRowSel && styles.tdRowSel]}
          accessibilityRole={isDraft ? 'button' : undefined}
          accessibilityLabel={`Linha ${row + 1}`}
          accessibilityHint={isDraft ? 'Toque para ações da linha; toque longo para selecionar várias' : undefined}
        >
          {renderItemCell(row)}
        </Pressable>
      );
    }
    const text = cellTextOf(isBlank ? null : it, c);
    return (
      <Pressable
        key={c.key}
        onPress={() => onCellPress(row, c)}
        disabled={!isDraft}
        style={({ pressed }) => [
          styles.td,
          { width: cw, height: rowH },
          c.numeric && styles.tdRight,
          mark === 'error' && styles.tdError,
          mark === 'warn' && styles.tdWarn,
          editing && styles.tdEditing,
          pressed && isDraft && styles.pressed,
        ]}
        accessibilityRole={isDraft ? 'button' : undefined}
        accessibilityLabel={`Linha ${row + 1}, ${c.label}: ${text || 'vazio'}`}
      >
        {editing ? (
          <TextInput
            value={editText}
            onChangeText={setEditText}
            style={[styles.inlineInput, { fontSize: fontCell }]}
            editable={false}
            pointerEvents="none"
            showSoftInputOnFocus={false}
            caretHidden
          />
        ) : (
          <Text
            style={[styles.tdText, { fontSize: fontCell }, c.numeric && styles.textRight, isBlank && styles.tdTextBlank]}
            numberOfLines={1}
          >
            {text}
          </Text>
        )}
      </Pressable>
    );
  };

  const submitEdit = () => {
    if (suggestions.length > 0) {
      suggestions[0].onPress();
      return;
    }
    void commitEdit(editText, 'next');
  };

  const okEdit = () => {
    if (suggestions.length > 0) {
      suggestions[0].onPress();
      return;
    }
    void commitEdit(editText, 'close');
  };

  const keyboardTypeFor = (
    col: DocumentColumnKey,
  ): 'number-pad' | 'decimal-pad' | 'default' =>
    col === 'code' ? 'number-pad' : col === 'quantity' || col === 'unitPrice' ? 'decimal-pad' : 'default';

  const statusInfo: { tone: 'error' | 'warn' | 'ok' | 'info'; text: string; icon: IconName } = (() => {
    const whName = (id: number | null) =>
      id === null ? '' : warehouses.find((w) => w.id === id)?.name ?? '';
    const entryFor = (it: OperationItem | null | undefined): StockEntry | null => {
      if (!it || !stock) return null;
      const key = it.code.trim().toLowerCase();
      return (
        stock.find(
          (e) =>
            e.code.trim().toLowerCase() === key &&
            (it.warehouseId === null || e.warehouseId === it.warehouseId),
        ) ?? null
      );
    };
    if (activeMulti) {
      const issues = activeMulti.flatMap((r) => check.rows[r]?.issues ?? []);
      const err = issues.find((i) => i.severity === 'error');
      if (err) return { tone: 'error', text: err.message, icon: 'alert' };
      const warn = issues.find((i) => i.severity === 'warn');
      if (warn) return { tone: 'warn', text: warn.message, icon: 'alert' };
      return { tone: 'info', text: `${activeMulti.length} linhas selecionadas.`, icon: 'list' };
    }
    const focusRow = sel ? sel.row : rowSel;
    if (focusRow !== null && focusRow !== undefined) {
      const rs = check.rows[focusRow];
      const it = focusRow < op.items.length ? op.items[focusRow] : null;
      let issue: DocumentIssue | undefined;
      if (sel && sel.row === focusRow) {
        issue = check.issues.find(
          (i) => i.target.kind === 'cell' && i.target.row === focusRow && i.target.column === sel.col,
        );
      }
      if (!issue) {
        issue =
          rs?.issues.find((i) => i.severity === 'error') ??
          rs?.issues.find((i) => i.severity === 'warn') ??
          (sel && sel.col === 'application' ? rs?.issues[0] : undefined);
      }
      if (issue) {
        return { tone: issue.severity === 'error' ? 'error' : 'warn', text: issue.message, icon: 'alert' };
      }
      if (!it || isBlankItem(it)) {
        return { tone: 'info', text: 'Linha nova. Digite para incluir o item.', icon: 'plus' };
      }
      if (op.type === 'manifest') {
        const price = it.unitPrice;
        return {
          tone: 'ok',
          text:
            price !== null && price !== undefined
              ? `${it.description || it.code} · ${formatMoneyBr(price)} por ${it.unit || 'UN'}`
              : it.description || it.code,
          icon: 'check',
        };
      }
      const e = entryFor(it);
      if (e) {
        return {
          tone: 'ok',
          text: `Saldo ${formatNumberBr(e.quantity, 3)} ${e.unit} em ${whName(e.warehouseId)}`,
          icon: 'check',
        };
      }
      return {
        tone: 'info',
        text: it.code ? `Sem saldo para ${it.code} no depósito escolhido.` : 'Digite o código do item.',
        icon: 'search',
      };
    }
    if (check.errors > 0) {
      return {
        tone: 'error',
        text: `${check.errors} pendência${check.errors === 1 ? '' : 's'} para finalizar.`,
        icon: 'alert',
      };
    }
    if (check.warns > 0) {
      return {
        tone: 'warn',
        text: `${check.warns} aviso${check.warns === 1 ? '' : 's'}.`,
        icon: 'alert',
      };
    }
    if (isDraft) return { tone: 'ok', text: 'Tudo certo para finalizar.', icon: 'check' };
    if (op.status === 'cancelled') return { tone: 'info', text: 'Documento estornado.', icon: 'undo' };
    return {
      tone: 'ok',
      text:
        op.status === 'finalized'
          ? 'Documento finalizado. Aguardando envio ou impressão.'
          : 'Documento enviado ou impresso.',
      icon: 'check',
    };
  })();
  const statusColors =
    statusInfo.tone === 'error'
      ? { bg: '#F7DED9', fg: colors.dangerDark }
      : statusInfo.tone === 'warn'
        ? { bg: '#FBEEC8', fg: '#6B4E00' }
        : statusInfo.tone === 'ok'
          ? { bg: '#DEEFE4', fg: colors.primaryDark }
          : { bg: colors.surfaceAlt, fg: colors.ink };

  return (
    <View style={styles.root} testID="document-screen">
      {/* topo */}
      <View style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={styles.topIcon}
          accessibilityRole="button"
          accessibilityLabel="Voltar"
        >
          <Icon name="arrow-left" size={26} color={colors.ink} />
        </Pressable>
        <View style={styles.topTitles}>
          <Text style={styles.topTitle} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.topEyebrowRow}>
            {!isDraft ? <StatusBadge status={op.status} /> : null}
            <Text style={[styles.topEyebrow, isDraft && saving && styles.topEyebrowSaving]} numberOfLines={1}>
              {eyebrow}
            </Text>
          </View>
        </View>
        {isDraft ? (
          <Pressable
            onPress={() => setSheet({ kind: 'menu' })}
            style={styles.topIcon}
            accessibilityRole="button"
            accessibilityLabel="Menu do documento"
          >
            <Icon name="list" size={24} color={colors.ink} />
          </Pressable>
        ) : (
          <View style={styles.topIcon} />
        )}
      </View>

      {/* barra de ações */}
      <View style={styles.actionBar}>
        {isDraft ? (
          <>
            <Pressable
              onPress={() => setSheet({ kind: 'verify' })}
              style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Verificar pendências"
            >
              <Icon
                name={check.errors > 0 ? 'alert' : check.warns > 0 ? 'alert' : 'check'}
                size={20}
                color={check.errors > 0 ? colors.danger : check.warns > 0 ? '#8A6400' : colors.success}
              />
              <Text style={styles.actionText}>Verificar</Text>
              {check.errors > 0 ? (
                <View style={[styles.countBubble, styles.countError]}>
                  <Text style={styles.countText}>{check.errors}</Text>
                </View>
              ) : check.warns > 0 ? (
                <View style={[styles.countBubble, styles.countWarn]}>
                  <Text style={[styles.countText, { color: colors.accentInk }]}>{check.warns}</Text>
                </View>
              ) : null}
            </Pressable>
            <Pressable
              onPress={onFinalizePress}
              disabled={finalizing}
              style={({ pressed }) => [styles.actionBtn, styles.actionBtnPrimary, pressed && styles.pressed, finalizing && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel="Finalizar documento"
            >
              <Icon name="check" size={20} color={colors.onPrimary} />
              <Text style={[styles.actionText, { color: colors.onPrimary }]}>
                {finalizing ? 'Finalizando…' : 'Finalizar'}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <ToolButton icon="share" label="Compartilhar" onPress={() => void shareFile()} />
            <ToolButton
              icon="eye"
              label="Ver arquivo"
              onPress={() => navigation.navigate('Result', { opId })}
            />
            {footerRows !== 'cancelled' ? (
              <ToolButton icon="undo" label="Estornar" onPress={askEstorno} danger />
            ) : null}
          </>
        )}
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior="padding"
        {...panResponder.panHandlers}
      >
        <ScrollView
          ref={vScrollRef}
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={(e) => {
            viewRef.current.scrollY = e.nativeEvent.contentOffset.y;
          }}
          onLayout={(e) => {
            viewRef.current.viewportH = e.nativeEvent.layout.height;
          }}
        >
          {/* campos do topo */}
          <View style={styles.headerFields}>
            {layout.header.map((f) => {
              const bad = fieldErrors.has(headerFieldFor(f.key));
              return (
                <Pressable
                  key={f.key}
                  onPress={() => openHeader(f.key)}
                  disabled={!isDraft}
                  style={({ pressed }) => [
                    styles.hField,
                    bad && styles.fieldError,
                    pressed && isDraft && styles.pressed,
                  ]}
                  accessibilityRole={isDraft ? 'button' : undefined}
                  accessibilityLabel={`${f.label}: ${headerValue(f.key)}`}
                >
                  <Text style={styles.hLabel}>{f.label}</Text>
                  <Text style={styles.hValue} numberOfLines={1}>
                    {headerValue(f.key)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* tabela: # e Descrição fixas, demais colunas rolam na horizontal */}
          <View
            style={styles.tableWrap}
            onLayout={(e) => {
              tableYRef.current = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.tableRowWrap}>
              <View style={styles.fixedPane}>
                <View style={[styles.tHead, styles.tHeadLeft]}>
                  {fixedCols.map((c) => (
                    <View key={c.key} style={[styles.th, { width: colWidth(c.key), height: headH }]}>
                      <Text style={[styles.thText, { fontSize: fontTh }]} numberOfLines={1}>
                        {c.label}
                      </Text>
                    </View>
                  ))}
                </View>
                {displayRows.map((it, row) => {
                  const isBlank = row === blankRow;
                  const isRowSel = rowSel === row && !activeMulti;
                  const isMulti = !!activeMulti?.includes(row);
                  return (
                    <View
                      key={row}
                      onLayout={(e) => {
                        rowYRef.current[row] = e.nativeEvent.layout.y;
                      }}
                      style={[
                        styles.tRow,
                        { height: rowH },
                        isRowSel && styles.tRowSel,
                        isMulti && styles.tRowMulti,
                        isBlank && styles.tRowBlank,
                      ]}
                    >
                      {fixedCols.map((c) => renderCell(c, row, it, isBlank, isRowSel))}
                    </View>
                  );
                })}
              </View>
              <ScrollView
                horizontal
                ref={hScrollRef}
                showsHorizontalScrollIndicator
                keyboardShouldPersistTaps="handled"
                style={styles.flex}
              >
                <View>
                  <View style={[styles.tHead, styles.tHeadRight]}>
                    {scrollCols.map((c) => (
                      <View key={c.key} style={[styles.th, { width: colWidth(c.key), height: headH }]}>
                        <Text
                          style={[styles.thText, { fontSize: fontTh }, c.numeric && styles.textRight]}
                          numberOfLines={1}
                        >
                          {c.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                  {displayRows.map((it, row) => {
                    const isBlank = row === blankRow;
                    const isRowSel = rowSel === row && !activeMulti;
                    const isMulti = !!activeMulti?.includes(row);
                    return (
                      <View
                        key={row}
                        style={[
                          styles.tRow,
                          { height: rowH },
                          isRowSel && styles.tRowSel,
                          isMulti && styles.tRowMulti,
                          isBlank && styles.tRowBlank,
                        ]}
                      >
                        {scrollCols.map((c) => renderCell(c, row, it, isBlank, isRowSel))}
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
            </View>
          </View>

          {/* totais */}
          <View style={styles.totals}>
            <Text style={styles.totalsText}>
              {realCount} {realCount === 1 ? 'item' : 'itens'}
            </Text>
            {op.type === 'manifest' || layout.hasTotal ? (
              <Text style={styles.totalsValue}>Valor total {formatMoneyBr(total)}</Text>
            ) : null}
            {isDraft ? (
              <Pressable
                onPress={() => {
                  const row = op.items.length;
                  const firstCol = navCols[0] ?? (hasCodeColumn ? 'code' : 'description');
                  setRowSel(null);
                  setMultiSel(null);
                  editKeyRef.current++;
                  setSel({ row, col: firstCol });
                  setEditText('');
                  scrollToCell({ row, col: firstCol });
                }}
                style={({ pressed }) => [styles.addLine, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Adicionar linha"
              >
                <Icon name="plus" size={18} color={colors.primary} />
                <Text style={styles.addLineText}>Linha</Text>
              </Pressable>
            ) : null}
          </View>

          {/* assinaturas / nomes */}
          <View style={styles.footerWrap}>
            {layout.footer.map((area) => {
              const name = footerName(op, area.key);
              const sigPath = footerSigPath(op, area.key);
              const badName = fieldErrors.has(footerIssueField(area.key));
              const badSig =
                (area.key === 'requester' && fieldErrors.has('requester')) ||
                (area.key === 'authorizer' && fieldErrors.has('authorizer')) ||
                ((area.key === 'clerk' || area.key === 'deliveredBy') && fieldErrors.has('clerk')) ||
                (area.key === 'receivedBy' && fieldErrors.has('receivedBy'));
              return (
                <View key={area.key} style={[styles.signBlock, badSig && !sigPath && isDraft && styles.fieldError]}>
                  <Text style={styles.signLabel}>{area.label}</Text>
                  <Pressable
                    onPress={() => {
                      if (!isDraft) return;
                      if (area.key === 'requester' && op.type !== 'manifest') {
                        setSheet({ kind: 'name', area: area.key });
                      } else {
                        setSheet({ kind: 'name', area: area.key });
                      }
                    }}
                    disabled={!isDraft}
                    style={({ pressed }) => [
                      styles.nameArea,
                      badName && styles.nameAreaError,
                      pressed && isDraft && styles.pressed,
                    ]}
                    accessibilityRole={isDraft ? 'button' : undefined}
                    accessibilityLabel={`${area.label}: ${name || 'sem nome'}. Toque para informar o nome`}
                  >
                    <Text style={[styles.nameText, !name && styles.namePlaceholder]} numberOfLines={1}>
                      {name || (isDraft ? 'Toque para informar' : '—')}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => openSignature(area)}
                    disabled={!isDraft}
                    style={({ pressed }) => [styles.sigArea, pressed && isDraft && styles.pressed]}
                    accessibilityRole={isDraft ? 'button' : undefined}
                    accessibilityLabel={`Assinatura de ${area.label}: ${sigPath ? 'assinada' : 'em branco'}`}
                    accessibilityHint={isDraft ? (sigPath ? 'Abre a assinatura salva' : 'Abre a tela para assinar') : undefined}
                  >
                    {sigPath ? (
                      <View style={styles.sigSigned}>
                        <Icon name="signature" size={20} color={colors.success} />
                        <Text style={styles.sigSignedText}>Assinado · toque para ver</Text>
                      </View>
                    ) : (
                      <Text style={styles.sigPlaceholder}>{isDraft ? 'Toque para assinar' : 'Sem assinatura'}</Text>
                    )}
                    <View style={styles.sigLine} />
                  </Pressable>
                </View>
              );
            })}
          </View>
        </ScrollView>

        <View
          style={[
            styles.statusBar,
            { backgroundColor: statusColors.bg },
            !(isDraft && (sel || rowBarVisible)) && { paddingBottom: Math.max(space.sm, insets.bottom) },
          ]}
          accessibilityLiveRegion="polite"
        >
          <Icon name={statusInfo.icon} size={18} color={statusColors.fg} />
          <Text style={[styles.statusText, { color: statusColors.fg }]} numberOfLines={2}>
            {statusInfo.text}
          </Text>
        </View>

        {isDraft && sel && sel.col === 'costCenter' && op.type === 'transfer' ? (
          <Pressable
            onPress={applyCostCenterAll}
            style={({ pressed }) => [styles.applyAll, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Aplicar centro de custo a todas as linhas"
          >
            <Icon name="check" size={18} color={colors.primary} />
            <Text style={styles.applyAllText}>Aplicar a todas as linhas</Text>
          </Pressable>
        ) : null}

        {isDraft && sel ? (
          <EditBar
            key={`eb-${sel.row}-${sel.col}-${editKeyRef.current}`}
            label={editLabel}
            value={editText}
            onChangeText={setEditText}
            keyboardType={keyboardTypeFor(sel.col)}
            onPrev={() => void commitEdit(editText, 'prev')}
            onNext={() => void commitEdit(editText, 'next')}
            onOk={okEdit}
            onSubmit={submitEdit}
            onConsult={() => setSheet({ kind: 'stock', initialQuery: editText.trim() })}
            suggestions={suggestions}
            inputKey={`in-${sel.row}-${sel.col}-${editKeyRef.current}`}
            canPrev={sel.row > 0 || (navCols.length > 0 && colOrder.indexOf(sel.col) > colOrder.indexOf(navCols[0]))}
            canNext={true}
            bottomOffset={insets.bottom}
          />
        ) : null}

        {isDraft && !sel && rowBarVisible ? (
          activeMulti ? (
            <RowActionBar
              label={`${activeMulti.length} linhas selecionadas`}
              multi
              canUp={false}
              canDown={false}
              onDelete={() => deleteRows(activeMulti)}
              onCancel={() => {
                setMultiSel(null);
                setRowSel(null);
              }}
              bottomOffset={insets.bottom}
            />
          ) : rowSel !== null ? (
            <RowActionBar
              label={`Linha ${rowSel + 1}`}
              multi={false}
              canUp={rowSel > 0}
              canDown={rowSel < op.items.length - 1}
              onDuplicate={() => duplicateRow(rowSel)}
              onInsertAbove={() => insertBlank(rowSel)}
              onInsertBelow={() => insertBlank(rowSel + 1)}
              onUp={() => moveRow(rowSel, -1)}
              onDown={() => moveRow(rowSel, 1)}
              onDelete={() => deleteRows([rowSel])}
              onCancel={() => setRowSel(null)}
              bottomOffset={insets.bottom}
            />
          ) : null
        ) : null}
      </KeyboardAvoidingView>

      {undo ? (
        <View style={[styles.undoBar, { bottom: insets.bottom + 76 }]}>
          <Text style={styles.undoText} numberOfLines={1}>
            {undo.message}
          </Text>
          <Pressable
            onPress={doUndo}
            style={({ pressed }) => [styles.undoBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Desfazer exclusão"
          >
            <Text style={styles.undoBtnText}>Desfazer</Text>
          </Pressable>
        </View>
      ) : null}

      {/* folhas */}
      <DateSheet
        visible={sheet?.kind === 'date'}
        value={op.operationDate}
        onPick={pickDate}
        onClose={() => setSheet(null)}
      />
      <PickerSheet
        visible={sheet?.kind === 'origin'}
        title="Depósito de origem"
        options={originOptions}
        onPick={pickOrigin}
        onClose={() => setSheet(null)}
      />
      <PickerSheet
        visible={sheet?.kind === 'destination'}
        title="Depósito destino"
        options={destinationOptions}
        onPick={pickDestination}
        onClose={() => setSheet(null)}
      />
      <PickerSheet
        visible={sheet?.kind === 'menu'}
        title="Menu"
        options={menuOptions}
        onPick={(key) => {
          if (key === 'consult') {
            setSheet({ kind: 'stock', initialQuery: '' });
          } else if (key === 'delete') {
            setSheet(null);
            askDeleteDraft();
          } else if (key === 'manual') {
            setSheet(null);
            insertBlank(opRef.current?.items.length ?? 0);
          }
        }}
        onClose={() => setSheet(null)}
      />
      <NameSheet
        visible={sheet?.kind === 'name'}
        title={
          sheet?.kind === 'name'
            ? sheet.area === 'requester' && op.type !== 'manifest'
              ? 'Solicitante'
              : (layout.footer.find((f) => f.key === sheet.area)?.label ?? 'Nome')
            : 'Nome'
        }
        subtitle={
          sheet?.kind === 'name' && sheet.area === 'requester' && op.type !== 'manifest'
            ? 'Como o solicitante é informado nesta operação?'
            : undefined
        }
        initialValue={sheet?.kind === 'name' ? footerName(op, sheet.area) : ''}
        requesterMode={sheet?.kind === 'name' && sheet.area === 'requester' && op.type !== 'manifest'}
        sites={sites}
        onSaveName={(name) => {
          if (sheet?.kind === 'name') saveFooterName(sheet.area, name);
        }}
        onSaveSite={(siteName) => saveRequesterSite(siteName)}
        onClose={() => setSheet(null)}
      />
      <SignatureSheet
        visible={sheet?.kind === 'signature'}
        title={
          sheet?.kind === 'signature'
            ? `Assinatura — ${layout.footer.find((f) => f.key === sheet.area)?.label ?? ''}`
            : 'Assinatura'
        }
        hasSignature={!!(sheet?.kind === 'signature' && footerSigPath(op, sheet.area))}
        imageUri={
          sheet?.kind === 'signature'
            ? (() => {
                const p = footerSigPath(op, sheet.area);
                return p ? fs.uri(p) : null;
              })()
            : null
        }
        onSign={() => {
          if (sheet?.kind === 'signature') goSign(sheet.area);
        }}
        onRemove={() => {
          if (sheet?.kind === 'signature') void removeSignature(sheet.area);
        }}
        onClose={() => setSheet(null)}
      />
      <VerifySheet
        visible={sheet?.kind === 'verify'}
        issues={check.issues}
        errors={check.errors}
        warns={check.warns}
        canFinalize={isDraft && check.errors === 0 && !finalizing}
        onPick={gotoIssue}
        onFinalize={finalizeNow}
        onClose={() => setSheet(null)}
      />
      <StockConsultSheet
        visible={sheet?.kind === 'stock'}
        initialQuery={sheet?.kind === 'stock' ? sheet.initialQuery : ''}
        search={consultSearch}
        onPick={consultPick}
        onClose={() => setSheet(null)}
      />

      <Dialog
        visible={dialog !== null}
        title={dialog?.title ?? ''}
        message={dialog?.message}
        confirmLabel={dialog?.confirmLabel ?? 'Fechar'}
        cancelLabel={dialog?.cancelLabel ?? 'Cancelar'}
        hideCancel={!dialog?.onConfirm}
        confirmVariant={dialog?.onConfirm && dialog.confirmLabel ? 'danger' : 'primary'}
        onConfirm={() => {
          const d = dialog;
          if (d?.onConfirm) d.onConfirm();
          else setDialog(null);
        }}
        onCancel={() => setDialog(null)}
      />

      <Toast toast={toast} onHide={clear} bottomOffset={isDraft && sel ? 170 : 24} />
    </View>
  );
}

/* ---------------------------------------------------------------- small pieces */

function ToolButton({
  icon,
  label,
  onPress,
  danger,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.actionBtn, danger && styles.actionBtnDanger, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon name={icon} size={20} color={danger ? colors.onDanger : colors.ink} />
      <Text style={[styles.actionText, danger && { color: colors.onDanger }]}>{label}</Text>
    </Pressable>
  );
}

/* ---------------------------------------------------------------- styles */

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.5 },
  scrollContent: { paddingBottom: 32 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.sm,
    paddingBottom: space.sm,
    backgroundColor: colors.bg,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  topIcon: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  topTitles: { flex: 1, justifyContent: 'center' },
  topTitle: { fontSize: 21, fontWeight: '800', color: colors.ink, fontFamily: mono },
  topEyebrowRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 2 },
  topEyebrow: { fontSize: 14, color: colors.muted, flexShrink: 1 },
  topEyebrowSaving: { color: colors.info },
  actionBar: {
    flexDirection: 'row',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.bg,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 50,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  actionBtnPrimary: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionBtnDanger: { backgroundColor: colors.danger, borderColor: colors.danger },
  actionText: { fontSize: 16, fontWeight: '700', color: colors.ink },
  countBubble: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  countError: { backgroundColor: colors.danger },
  countWarn: { backgroundColor: colors.accent },
  countText: { fontSize: 13, fontWeight: '800', color: colors.onDanger },
  headerFields: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingTop: space.md,
    paddingBottom: space.sm,
  },
  hField: {
    minWidth: 120,
    flexGrow: 1,
    flexBasis: '30%',
    minHeight: 60,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  hLabel: { fontSize: 13, color: colors.muted, fontWeight: '600' },
  hValue: { fontSize: 18, color: colors.ink, fontWeight: '700', marginTop: 2 },
  fieldError: { borderColor: colors.danger, borderWidth: 2 },
  tableWrap: {
    marginHorizontal: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  tableRowWrap: { flexDirection: 'row' },
  fixedPane: { borderRightWidth: 2, borderRightColor: colors.ink },
  tHead: { flexDirection: 'row', backgroundColor: colors.ink },
  tHeadLeft: { borderTopLeftRadius: radius.sm },
  tHeadRight: { borderTopRightRadius: radius.sm },
  statusBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  statusText: { flex: 1, fontSize: 15, fontWeight: '600', lineHeight: 20 },
  applyAll: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 48,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  applyAllText: { fontSize: 16, fontWeight: '700', color: colors.primary },
  th: { height: 38, justifyContent: 'center', paddingHorizontal: space.sm },
  thText: { fontSize: 13, fontWeight: '800', color: colors.onPrimary, letterSpacing: 0.3 },
  textRight: { textAlign: 'right' },
  tRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.surface },
  tRowSel: { backgroundColor: '#EAF3EE' },
  tRowMulti: { backgroundColor: '#EAF3EE' },
  tRowBlank: { borderStyle: 'dashed', backgroundColor: '#FAF6EC' },
  td: {
    height: ROW_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: space.sm,
    borderRightWidth: 1,
    borderRightColor: colors.surfaceAlt,
  },
  tdRight: { alignItems: 'flex-end' },
  tdRowSel: { backgroundColor: '#DCEBE2' },
  tdEditing: { backgroundColor: '#FFF3D6' },
  tdError: { borderWidth: 2, borderColor: colors.danger },
  tdWarn: { borderWidth: 2, borderColor: colors.accent },
  tdText: { fontSize: 15, color: colors.ink },
  tdTextBlank: { color: colors.muted },
  inlineInput: { fontSize: 15, color: colors.ink, padding: 0, margin: 0 },
  itemCell: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  rowNum: { fontSize: 14, fontWeight: '700', color: colors.ink, fontFamily: mono, minWidth: 16 },
  rowNumBlank: { color: colors.muted },
  sigDot: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  sigOk: { backgroundColor: colors.success },
  sigWarn: { backgroundColor: '#B07A00' },
  sigErr: { backgroundColor: colors.danger },
  totals: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  totalsText: { fontSize: 16, fontWeight: '700', color: colors.ink },
  totalsValue: { fontSize: 16, fontWeight: '800', color: colors.ink, fontFamily: mono },
  addLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  addLineText: { fontSize: 16, fontWeight: '700', color: colors.primary },
  footerWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
  },
  signBlock: {
    flexGrow: 1,
    flexBasis: '44%',
    minWidth: 150,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    padding: space.md,
  },
  signLabel: { fontSize: 13, fontWeight: '800', color: colors.muted, letterSpacing: 0.4, textTransform: 'uppercase' },
  nameArea: {
    minHeight: 48,
    justifyContent: 'center',
    marginTop: space.xs,
    paddingHorizontal: space.xs,
    borderRadius: radius.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  nameAreaError: { borderWidth: 1.5, borderColor: colors.danger },
  nameText: { fontSize: 17, fontWeight: '600', color: colors.ink },
  namePlaceholder: { color: colors.muted, fontWeight: '400' },
  sigArea: {
    minHeight: 56,
    justifyContent: 'flex-end',
    marginTop: space.sm,
    paddingTop: space.sm,
  },
  sigSigned: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: space.xs },
  sigSignedText: { fontSize: 15, fontWeight: '700', color: colors.success },
  sigPlaceholder: { fontSize: 15, color: colors.muted, paddingBottom: space.xs },
  sigLine: { height: 2, backgroundColor: colors.ink, borderRadius: 1 },
  undoBar: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.ink,
  },
  undoText: { flex: 1, color: colors.onPrimary, fontSize: 15 },
  undoBtn: {
    minHeight: 44,
    paddingHorizontal: space.md,
    justifyContent: 'center',
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
  },
  undoBtnText: { fontSize: 15, fontWeight: '800', color: colors.accentInk },
});
