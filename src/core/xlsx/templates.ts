import { isoToBr, roundTo } from '../format';
import { analyzeTemplate, defaultHeaderValues, fillTemplate } from './labels';
import type { TemplateKind } from '../types';
import {
  assembleWorkbook,
  expandItemRows,
  shiftRefByExtra,
  type Anchor,
  type SignaturePlacement,
} from './writer';
import {
  readCellStyle,
  setCellFormulaValue,
  setCellNumber,
  setCellString,
  setCellStringSized,
} from './xml';

export interface CellMapping {
  kind: TemplateKind;
  sheetName: string;
  rowsPerPage: number;
  firstItemRow: number;
  lastItemRow: number;
  header: Record<string, string>;
  items: Record<string, string>;
  footer: Record<string, string>;
  signatureAnchors: Record<string, Anchor>;
  signatureKeys: Record<string, 'requester' | 'authorizer' | 'clerk' | null>;
  printArea: string;
}

export const MANIFEST_MAPPING: CellMapping = {
  kind: 'manifest',
  sheetName: 'Romaneio',
  rowsPerPage: 30,
  firstItemRow: 6,
  lastItemRow: 35,
  header: { issueWarehouse: 'A4', destinationWarehouse: 'C4', date: 'F4', page: 'F3' },
  items: {
    number: 'A',
    description: 'B',
    quantity: 'C',
    unit: 'D',
    unitPrice: 'E',
    lineTotal: 'F',
  },
  footer: { total: 'F36', deliveredBy: 'A40', receivedBy: 'A42', pickupDate: 'E41' },
  signatureAnchors: {
    delivered: { fromCol: 0, fromRow: 38, toCol: 2, toRow: 39 },
    received: { fromCol: 0, fromRow: 40, toCol: 2, toRow: 41 },
  },
  signatureKeys: { delivered: 'clerk', received: 'requester' },
  printArea: '$A$1:$F$43',
};

export const REQUISITION_MAPPING: CellMapping = {
  kind: 'requisition',
  sheetName: 'Requisição Interna',
  rowsPerPage: 15,
  firstItemRow: 5,
  lastItemRow: 19,
  header: { date: 'T3', issueDate: 'Q3' },
  items: {
    quantity: 'A',
    unit: 'C',
    code: 'D',
    description: 'G',
    costCenter: 'Q',
    application: 'T',
  },
  footer: { requester: 'A22', authorizer: 'H22', clerk: 'P22', requesterLine: 'A21' },
  signatureAnchors: {
    requester: { fromCol: 0, fromRow: 20, toCol: 7, toRow: 21 },
    authorizer: { fromCol: 7, fromRow: 20, toCol: 15, toRow: 21 },
    clerk: { fromCol: 15, fromRow: 20, toCol: 23, toRow: 21 },
  },
  signatureKeys: { requester: 'requester', authorizer: 'authorizer', clerk: 'clerk' },
  printArea: '$A$1:$W$23',
};

export function mappingFor(kind: TemplateKind): CellMapping {
  return kind === 'manifest' ? MANIFEST_MAPPING : REQUISITION_MAPPING;
}

export interface ManifestItem {
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
}

export interface ManifestData {
  issueWarehouse: string;
  destinationWarehouse: string;
  date: string;
  pickupDate?: string;
  items: ManifestItem[];
  deliveredBy: string;
  receivedBy: string;
  deliveredBySignature?: Uint8Array | null;
  receivedBySignature?: Uint8Array | null;
}

export interface RequisitionItem {
  quantity: number;
  unit: string;
  code: string;
  description: string;
  costCenter: string;
  application: string;
}

export interface RequisitionData {
  date: string;
  issueDate?: Date;
  items: RequisitionItem[];
  requester: string;
  requesterMode?: 'signature' | 'cost_center' | 'site' | 'text' | '';
  authorizer: string;
  clerk: string;
  requesterSignature?: Uint8Array | null;
  authorizerSignature?: Uint8Array | null;
  clerkSignature?: Uint8Array | null;
}

export interface GeneratedDocument {
  bytes: Uint8Array;
  pages: number;
}

function colRef(col: string, row: number): string {
  return `${col}${row}`;
}

function shiftPrintArea(area: string, extra: number, lastItemRow: number): string {
  if (extra <= 0) return area;
  return area.replace(/([A-Z]+\$?)(\d+)$/, (m, col: string, row: string) => {
    const n = Number(row);
    return `${col}${n > lastItemRow ? n + extra : n}`;
  });
}

function shiftAnchor(anchor: Anchor, extra: number): Anchor {
  if (extra <= 0) return anchor;
  return {
    ...anchor,
    fromRow: anchor.fromRow + extra,
    toRow: anchor.toRow + extra,
  };
}

function dateToBr(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function fontSizeFor(text: string): number {
  const len = text.trim().length;
  if (len <= 14) return 13;
  if (len <= 22) return 12;
  if (len <= 32) return 11;
  if (len <= 44) return 10;
  if (len <= 58) return 9;
  return 8;
}

function addWrapToStyle(stylesXml: string, styleIndex: number): string {
  return stylesXml.replace(/(<cellXfs\b[^>]*>)([\s\S]*?)(<\/cellXfs>)/, (m, a: string, inner: string, b: string) => {
    const xfs = inner.match(/<xf\b[^>]*(?:\/>|>[\s\S]*?<\/xf>)/g);
    if (!xfs || !xfs[styleIndex]) return m;
    let x = xfs[styleIndex];
    if (/<alignment\b/.test(x)) {
      x = x.replace(/<alignment\b([^>]*?)(\/?)>/, (mm, attrs: string, slash: string) => {
        const cleaned = attrs.replace(/\s*wrapText="[^"]*"/g, '');
        return `<alignment${cleaned} wrapText="1"${slash}>`;
      });
    } else if (x.endsWith('/>')) {
      x = x.replace(/\/>$/, '><alignment wrapText="1"/></xf>');
    } else {
      x = x.replace('</xf>', '<alignment wrapText="1"/></xf>');
    }
    xfs[styleIndex] = x;
    return a + xfs.join('') + b;
  });
}

export function generateManifest(template: Uint8Array, data: ManifestData): GeneratedDocument {
  if (!data.items || data.items.length === 0) throw new Error('Nenhum item para gerar o romaneio');
  if (analyzeTemplate(template).recognized.length > 0) {
    const bytes = fillTemplate(template, {
      date: data.date,
      originWarehouse: data.issueWarehouse,
      destinationWarehouse: data.destinationWarehouse,
      requesterName: data.receivedBy,
      requesterMode: 'text',
      requesterText: data.receivedBy,
      requesterSignature: data.receivedBySignature ?? null,
      authorizerName: '',
      clerkName: data.deliveredBy,
      clerkSignature: data.deliveredBySignature ?? null,
      items: data.items.map((it) => ({
        code: '',
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        costCenter: '',
        application: '',
        unitPrice: it.unitPrice,
      })),
      headerValues: defaultHeaderValues('manifest'),
    });
    return { bytes, pages: 1 };
  }
  const m = MANIFEST_MAPPING;
  let extraForPrint = 0;

  const result = assembleWorkbook(template, {
    sheetName: m.sheetName,
    pageCount: 1,
    printArea: shiftPrintArea(m.printArea, Math.max(0, data.items.length - m.rowsPerPage), m.lastItemRow),
    buildPage: (baseXml) => {
      const styles = {
        number: readCellStyle(baseXml, 'A6'),
        description: readCellStyle(baseXml, 'B6'),
        quantity: readCellStyle(baseXml, 'C6'),
        unit: readCellStyle(baseXml, 'D6'),
        unitPrice: readCellStyle(baseXml, 'E6'),
        lineTotal: readCellStyle(baseXml, 'F6'),
        pickupDate: readCellStyle(baseXml, 'E41'),
      };
      const expanded = expandItemRows(baseXml, m.firstItemRow, m.lastItemRow, data.items.length);
      extraForPrint = expanded.extra;
      const extra = expanded.extra;
      let xml = expanded.xml;
      const newLastRow = expanded.newLastRow;
      const rowsCount = newLastRow - m.firstItemRow + 1;
      const ref = (r: string) => shiftRefByExtra(r, extra, m.lastItemRow);

      xml = setCellString(xml, m.header.issueWarehouse, ` DEPÓSITO EMISSOR:  ${data.issueWarehouse}`);
      xml = setCellString(xml, m.header.destinationWarehouse, ` DEPÓSITO DESTINO:  ${data.destinationWarehouse}`);
      xml = setCellString(xml, m.header.date, ` DATA:  ${isoToBr(data.date)}`);
      xml = setCellString(xml, m.header.page, '1 de 1');

      let total = 0;
      for (let i = 0; i < rowsCount; i++) {
        const row = m.firstItemRow + i;
        const item = data.items[i];
        xml = setCellNumber(xml, colRef(m.items.number, row), i + 1, styles.number);
        if (item) {
          const lineTotal = roundTo((item.quantity || 0) * (item.unitPrice || 0), 6);
          total += lineTotal;
          xml = setCellString(xml, colRef(m.items.description, row), item.description ?? '', styles.description);
          xml = setCellNumber(xml, colRef(m.items.quantity, row), item.quantity ?? 0, styles.quantity);
          xml = setCellString(xml, colRef(m.items.unit, row), item.unit ?? '', styles.unit);
          xml = setCellNumber(xml, colRef(m.items.unitPrice, row), item.unitPrice ?? 0, styles.unitPrice);
          xml = setCellFormulaValue(xml, colRef(m.items.lineTotal, row), lineTotal);
        } else {
          xml = setCellString(xml, colRef(m.items.description, row), '', styles.description);
          xml = setCellNumber(xml, colRef(m.items.quantity, row), null, styles.quantity);
          xml = setCellString(xml, colRef(m.items.unit, row), '', styles.unit);
          xml = setCellNumber(xml, colRef(m.items.unitPrice, row), null, styles.unitPrice);
          xml = setCellFormulaValue(xml, colRef(m.items.lineTotal, row), 0);
        }
      }
      xml = setCellFormulaValue(xml, ref(m.footer.total), roundTo(total, 6));

      xml = setCellString(xml, ref(m.footer.deliveredBy), ` ENTREGUE POR:  ${data.deliveredBy}`);
      xml = setCellString(xml, ref(m.footer.receivedBy), ` RETIRADOR POR:  ${data.receivedBy}`);
      xml = setCellString(xml, ref(m.footer.pickupDate), isoToBr(data.pickupDate || data.date), styles.pickupDate);

      const placements: SignaturePlacement[] = [];
      if (data.deliveredBySignature && data.deliveredBySignature.length > 0) {
        placements.push({
          anchor: shiftAnchor(m.signatureAnchors.delivered, extra),
          png: data.deliveredBySignature,
          name: 'Assinatura entregue por',
        });
      }
      if (data.receivedBySignature && data.receivedBySignature.length > 0) {
        placements.push({
          anchor: shiftAnchor(m.signatureAnchors.received, extra),
          png: data.receivedBySignature,
          name: 'Assinatura retirador',
        });
      }
      return { xml, placements };
    },
  });
  void extraForPrint;

  return { bytes: result.bytes, pages: 1 };
}

export function generateRequisition(template: Uint8Array, data: RequisitionData): GeneratedDocument {
  if (!data.items || data.items.length === 0) throw new Error('Nenhum item para gerar a requisição');
  if (analyzeTemplate(template).recognized.length > 0) {
    const mode = data.requesterMode || (data.requesterSignature && data.requesterSignature.length > 0 ? 'signature' : 'text');
    const bytes = fillTemplate(template, {
      date: data.date,
      issueDate: data.issueDate,
      requesterName: data.requester,
      requesterMode: mode,
      requesterText: data.requester,
      requesterSignature: data.requesterSignature ?? null,
      authorizerName: data.authorizer,
      authorizerSignature: data.authorizerSignature ?? null,
      clerkName: data.clerk,
      clerkSignature: data.clerkSignature ?? null,
      items: data.items.map((it) => ({
        code: it.code,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        costCenter: it.costCenter,
        application: it.application,
        unitPrice: null,
      })),
      headerValues: defaultHeaderValues('requisition', data.issueDate),
    });
    return { bytes, pages: 1 };
  }
  const m = REQUISITION_MAPPING;

  const result = assembleWorkbook(template, {
    sheetName: m.sheetName,
    pageCount: 1,
    printArea: shiftPrintArea(m.printArea, Math.max(0, data.items.length - m.rowsPerPage), m.lastItemRow),
    patchStyles: (stylesXml) => addWrapToStyle(stylesXml, 41),
    buildPage: (baseXml) => {
      const styles = {
        quantity: readCellStyle(baseXml, 'A5'),
        unit: readCellStyle(baseXml, 'C5'),
        code: readCellStyle(baseXml, 'D5'),
        description: readCellStyle(baseXml, 'G5'),
        costCenter: readCellStyle(baseXml, 'Q5'),
        application: readCellStyle(baseXml, 'T5'),
      };
      const expanded = expandItemRows(baseXml, m.firstItemRow, m.lastItemRow, data.items.length);
      const extra = expanded.extra;
      const newLastRow = expanded.newLastRow;
      const rowsCount = newLastRow - m.firstItemRow + 1;
      let xml = expanded.xml;
      const ref = (r: string) => shiftRefByExtra(r, extra, m.lastItemRow);

      const issueDate = data.issueDate ?? new Date();
      xml = setCellString(xml, m.header.issueDate, `Data de emissão:\n${dateToBr(issueDate)}`);
      xml = setCellString(xml, m.header.date, `Data da operação:\n${isoToBr(data.date)}`);

      for (let i = 0; i < rowsCount; i++) {
        const row = m.firstItemRow + i;
        const item = data.items[i];
        if (item) {
          xml = setCellNumber(xml, colRef(m.items.quantity, row), item.quantity ?? 0, styles.quantity);
          xml = setCellString(xml, colRef(m.items.unit, row), item.unit ?? '', styles.unit);
          xml = setCellString(xml, colRef(m.items.code, row), item.code ?? '', styles.code);
          xml = setCellString(xml, colRef(m.items.description, row), item.description ?? '', styles.description);
          xml = setCellString(xml, colRef(m.items.costCenter, row), item.costCenter ?? '', styles.costCenter);
          xml = setCellString(xml, colRef(m.items.application, row), item.application ?? '', styles.application);
        } else {
          xml = setCellNumber(xml, colRef(m.items.quantity, row), null, styles.quantity);
          xml = setCellString(xml, colRef(m.items.unit, row), '', styles.unit);
          xml = setCellString(xml, colRef(m.items.code, row), '', styles.code);
          xml = setCellString(xml, colRef(m.items.description, row), '', styles.description);
          xml = setCellString(xml, colRef(m.items.costCenter, row), '', styles.costCenter);
          xml = setCellString(xml, colRef(m.items.application, row), '', styles.application);
        }
      }

      const mode = data.requesterMode || (data.requesterSignature && data.requesterSignature.length > 0 ? 'signature' : 'text');
      const reqText = (data.requester ?? '').trim();
      if (mode !== 'signature' && reqText) {
        xml = setCellStringSized(
          xml,
          ref(m.footer.requesterLine),
          `${reqText}\n________________________`,
          fontSizeFor(reqText),
        );
        xml = setCellString(xml, ref(m.footer.requester), `Nome legível:  ${reqText}`);
      }

      const placements: SignaturePlacement[] = [];
      const sigs: { key: keyof typeof m.signatureAnchors; png?: Uint8Array | null; name: string }[] = [
        { key: 'requester', png: mode === 'signature' ? data.requesterSignature : null, name: 'Assinatura solicitante' },
        { key: 'authorizer', png: data.authorizerSignature, name: 'Assinatura autorizada por' },
        { key: 'clerk', png: data.clerkSignature, name: 'Assinatura almoxarife' },
      ];
      for (const s of sigs) {
        if (s.png && s.png.length > 0) {
          placements.push({ anchor: shiftAnchor(m.signatureAnchors[s.key], extra), png: s.png, name: s.name });
        }
      }
      return { xml, placements };
    },
  });

  return { bytes: result.bytes, pages: 1 };
}
