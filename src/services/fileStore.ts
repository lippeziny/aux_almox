import type { TemplateKind } from '../core/types';

export interface FileStore {
  read(path: string): Promise<Uint8Array>;
  write(path: string, data: Uint8Array | string): Promise<void>;
  exists(path: string): Promise<boolean>;
  copy(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  list(dir: string): Promise<string[]>;
  uri(path: string): string;
}

/** Chave em setting com o caminho da assinatura padrão do almoxarife deste dispositivo. */
export const DEFAULT_CLERK_SIGNATURE_KEY = 'default_clerk_signature';
export const DEFAULT_CLERK_SIGNATURE_PATH = 'signatures/almoxarife_padrao.png';

export const TEMPLATE_FILES: Record<TemplateKind, string> = {
  manifest: 'templates/romaneio_fora_de_estoque_FOR-ALM-012.xlsx',
  requisition: 'templates/requisicao_interna.xlsx',
};

export function templateAssetKey(kind: TemplateKind): 'romaneio' | 'requisicao' {
  return kind === 'manifest' ? 'romaneio' : 'requisicao';
}

export function signaturePath(opId: number, key: string): string {
  return `signatures/op_${opId}_${key}.png`;
}

export function generatedPath(fileName: string): string {
  return `generated/${fileName}`;
}

export function docBackupPath(fileName: string): string {
  return `backups/docs/${fileName}`;
}

export function dirOf(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i === -1 ? '' : rel.slice(0, i);
}

export function backupStamp(date: Date): string {
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}_${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}_${p(date.getMilliseconds(), 3)}`;
}

export function uniqueSuffix(fileName: string, attempt: number): string {
  if (attempt <= 1) return fileName;
  const dot = fileName.lastIndexOf('.');
  if (dot === -1) return `${fileName}_${attempt}`;
  return `${fileName.slice(0, dot)}_${attempt}${fileName.slice(dot)}`;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = (b64 ?? '').replace(/^data:[^,]+,/, '').replace(/\s+/g, '');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(128);
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
  let len = clean.length;
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  const out = new Uint8Array((len * 3) / 4 - padding);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = lookup[clean.charCodeAt(i)];
    const b = lookup[clean.charCodeAt(i + 1)];
    const c = i + 2 < len ? lookup[clean.charCodeAt(i + 2)] : 0;
    const d = i + 3 < len ? lookup[clean.charCodeAt(i + 3)] : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < len) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < len) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}
