import { zipSync, strToU8 } from 'fflate';
import { escapeXml } from './xlsx/xml';
import { validateXlsx } from './xlsx/writer';
import type { CostCenter, Site, Warehouse } from './types';

function colLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function cellInline(ref: string, text: string, style = 0): string {
  const s = style ? ` s="${style}"` : '';
  if (!text) return `<c r="${ref}"${s}/>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

export function buildSitesTableXlsx(
  sites: Site[],
  costCenters: CostCenter[],
  warehouses: Warehouse[],
): Uint8Array {
  const rowsData: [string, string, string][] = [];
  for (const site of sites) {
    const ccs = costCenters.filter((c) => c.siteId === site.id);
    const whs = warehouses.filter((w) => w.siteId === site.id).map((w) => w.name);
    const dep = whs.join('; ');
    if (ccs.length === 0) {
      rowsData.push([site.name, '', dep]);
    } else {
      for (const cc of ccs) {
        rowsData.push([site.name, cc.description ? `${cc.code} - ${cc.description}` : cc.code, dep]);
      }
    }
  }
  const allRows: string[][] = [['Obra', 'Centro de custo', 'Depósitos da obra'], ...rowsData];
  const rowXml = allRows
    .map((cells, i) => {
      const r = i + 1;
      const cs = cells.map((text, j) => cellInline(`${colLetter(j + 1)}${r}`, text, i === 0 ? 1 : 0)).join('');
      return `<row r="${r}"${i === 0 ? ' ht="22" customHeight="1"' : ''}>${cs}</row>`;
    })
    .join('');
  const lastRow = Math.max(1, allRows.length);
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C${lastRow}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols><col min="1" max="1" width="32" customWidth="1"/><col min="2" max="2" width="28" customWidth="1"/><col min="3" max="3" width="48" customWidth="1"/></cols><sheetData>${rowXml}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Obras, centros e depósitos" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rootRels),
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(wbRels),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
    'xl/styles.xml': strToU8(styles),
  };
  const bytes = zipSync(files, { level: 6 });
  validateXlsx(bytes);
  return bytes;
}

export function sitesTableFileName(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `obras_centros_depositos_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}.xlsx`;
}
