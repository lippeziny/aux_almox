import { isoToBr, roundTo } from '../format';
import type { TemplateKind } from '../types';
import { assembleWorkbook, type Anchor, type SignaturePlacement } from './writer';
import {
  readCellStyle,
  setCellFormulaValue,
  setCellNumber,
  setCellString,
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
  sheetName: 'Requisição interna',
  rowsPerPage: 20,
  firstItemRow: 6,
  lastItemRow: 25,
  header: { date: 'E1' },
  items: {
    quantity: 'A',
    unit: 'B',
    code: 'C',
    description: 'D',
    costCenter: 'E',
    application: 'F',
  },
  footer: { requester: 'A28', authorizer: 'D28', clerk: 'E28' },
  signatureAnchors: {
    requester: { fromCol: 0, fromRow: 26, toCol: 3, toRow: 27 },
    authorizer: { fromCol: 3, fromRow: 26, toCol: 4, toRow: 27 },
    clerk: { fromCol: 4, fromRow: 26, toCol: 6, toRow: 27 },
  },
  signatureKeys: { requester: 'requester', authorizer: 'authorizer', clerk: 'clerk' },
  printArea: '$A$1:$F$29',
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
  items: RequisitionItem[];
  requester: string;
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

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  if (out.length === 0) out.push([]);
  return out;
}

export function generateManifest(template: Uint8Array, data: ManifestData): GeneratedDocument {
  if (!data.items || data.items.length === 0) throw new Error('Nenhum item para gerar o romaneio');
  const m = MANIFEST_MAPPING;
  const pages = chunk(data.items, m.rowsPerPage);

  const result = assembleWorkbook(template, {
    sheetName: m.sheetName,
    pageCount: pages.length,
    printArea: m.printArea,
    buildPage: (baseXml, page) => {
      let xml = baseXml;
      const pageItems = pages[page - 1];
      const pageOffset = (page - 1) * m.rowsPerPage;

      const styles = {
        number: readCellStyle(baseXml, 'A6'),
        description: readCellStyle(baseXml, 'B6'),
        quantity: readCellStyle(baseXml, 'C6'),
        unit: readCellStyle(baseXml, 'D6'),
        unitPrice: readCellStyle(baseXml, 'E6'),
        lineTotal: readCellStyle(baseXml, 'F6'),
        pickupDate: readCellStyle(baseXml, 'E41'),
      };

      xml = setCellString(xml, m.header.issueWarehouse, ` DEPÓSITO EMISSOR:  ${data.issueWarehouse}`);
      xml = setCellString(xml, m.header.destinationWarehouse, ` DEPÓSITO DESTINO:  ${data.destinationWarehouse}`);
      xml = setCellString(xml, m.header.date, ` DATA:  ${isoToBr(data.date)}`);
      xml = setCellString(xml, m.header.page, `${page} de ${pages.length}`);

      let pageTotal = 0;
      for (let i = 0; i < m.rowsPerPage; i++) {
        const row = m.firstItemRow + i;
        const item = pageItems[i];
        const globalIndex = pageOffset + i;
        xml = setCellNumber(xml, colRef(m.items.number, row), globalIndex + 1, styles.number);
        if (item) {
          const lineTotal = roundTo((item.quantity || 0) * (item.unitPrice || 0), 6);
          pageTotal += lineTotal;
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
      xml = setCellFormulaValue(xml, m.footer.total, roundTo(pageTotal, 6));

      xml = setCellString(xml, m.footer.deliveredBy, ` ENTREGUE POR:  ${data.deliveredBy}`);
      xml = setCellString(xml, m.footer.receivedBy, ` RETIRADOR POR:  ${data.receivedBy}`);
      xml = setCellString(xml, m.footer.pickupDate, isoToBr(data.pickupDate || data.date), styles.pickupDate);

      const placements: SignaturePlacement[] = [];
      if (data.deliveredBySignature && data.deliveredBySignature.length > 0) {
        placements.push({
          anchor: m.signatureAnchors.delivered,
          png: data.deliveredBySignature,
          name: 'Assinatura entregue por',
        });
      }
      if (data.receivedBySignature && data.receivedBySignature.length > 0) {
        placements.push({
          anchor: m.signatureAnchors.received,
          png: data.receivedBySignature,
          name: 'Assinatura retirador',
        });
      }
      return { xml, placements };
    },
  });

  return { bytes: result.bytes, pages: result.pages };
}

export function generateRequisition(template: Uint8Array, data: RequisitionData): GeneratedDocument {
  if (!data.items || data.items.length === 0) throw new Error('Nenhum item para gerar a requisição');
  const m = REQUISITION_MAPPING;
  const pages = chunk(data.items, m.rowsPerPage);

  const result = assembleWorkbook(template, {
    sheetName: m.sheetName,
    pageCount: pages.length,
    printArea: m.printArea,
    buildPage: (baseXml, page) => {
      let xml = baseXml;
      const pageItems = pages[page - 1];
      const styles = {
        quantity: readCellStyle(baseXml, 'A6'),
        unit: readCellStyle(baseXml, 'B6'),
        code: readCellStyle(baseXml, 'C6'),
        description: readCellStyle(baseXml, 'D6'),
        costCenter: readCellStyle(baseXml, 'E6'),
        application: readCellStyle(baseXml, 'F6'),
      };

      xml = setCellString(xml, m.header.date, ` DATA:  ${isoToBr(data.date)}`);

      for (let i = 0; i < m.rowsPerPage; i++) {
        const row = m.firstItemRow + i;
        const item = pageItems[i];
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

      xml = setCellString(xml, m.footer.requester, `  Nome legível:  ${data.requester}`);
      xml = setCellString(xml, m.footer.authorizer, `  Nome legível:  ${data.authorizer}`);
      xml = setCellString(xml, m.footer.clerk, `  Nome legível:  ${data.clerk}`);

      const placements: SignaturePlacement[] = [];
      const sigs: { key: keyof typeof m.signatureAnchors; png?: Uint8Array | null; name: string }[] = [
        { key: 'requester', png: data.requesterSignature, name: 'Assinatura solicitante' },
        { key: 'authorizer', png: data.authorizerSignature, name: 'Assinatura autorizada por' },
        { key: 'clerk', png: data.clerkSignature, name: 'Assinatura almoxarife' },
      ];
      for (const s of sigs) {
        if (s.png && s.png.length > 0) {
          placements.push({ anchor: m.signatureAnchors[s.key], png: s.png, name: s.name });
        }
      }
      return { xml, placements };
    },
  });

  return { bytes: result.bytes, pages: result.pages };
}
