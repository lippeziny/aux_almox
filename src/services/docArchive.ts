// app-private archive: documentos/rascunhos and documentos/realizadas, named type_subject_id_date
import type { Operation } from '../core/types';
import { slugify } from '../core/text';
import { requesterDisplay } from '../core/validation';
import type { FileStore } from './fileStore';

export const ARCHIVE_ROOT = 'documentos';
export const DRAFT_DIR = `${ARCHIVE_ROOT}/rascunhos`;
export const DONE_DIR = `${ARCHIVE_ROOT}/realizadas`;

export function archiveTypeLabel(type: Operation['type']): string {
  return type === 'withdrawal' ? 'baixa' : type === 'transfer' ? 'transferencia' : 'romaneio';
}

export function archiveSubject(op: Operation): string {
  const first = (op.items ?? []).find((it) => it.code.trim() || it.description.trim());
  const raw =
    requesterDisplay(op) ||
    (op.type === 'manifest' ? '' : (op.destinationWarehouse ?? '').trim()) ||
    (first ? first.description || first.code : '') ||
    (op.originWarehouse ?? '').trim() ||
    '';
  return slugify(raw, 40) || 'documento';
}

export function archiveBaseName(op: Operation): string {
  const date = (op.operationDate || '').slice(0, 10) || 'sem-data';
  return `${archiveTypeLabel(op.type)}_${archiveSubject(op)}_${op.id}_${date}`;
}

export function draftArchivePath(op: Operation): string {
  return `${DRAFT_DIR}/${archiveBaseName(op)}.json`;
}

export function doneArchivePath(op: Operation, ext = 'xlsx'): string {
  return `${DONE_DIR}/${archiveBaseName(op)}.${ext}`;
}

export function draftArchiveJson(op: Operation, savedAt: string): string {
  return JSON.stringify(
    {
      kind: 'rascunho',
      tipo: op.type,
      assunto: archiveSubject(op),
      id: op.id,
      data: (op.operationDate || '').slice(0, 10),
      salvoEm: savedAt,
      documento: op.documentNumber ?? null,
      requisitante: requesterDisplay(op),
      almoxarife: op.clerkName,
      origem: op.originWarehouse,
      destino: op.destinationWarehouse,
      itens: (op.items ?? []).map((it) => ({
        codigo: it.code,
        descricao: it.description,
        quantidade: it.quantity,
        unidade: it.unit,
        centroCusto: it.costCenter,
        aplicacao: it.application,
        preco: it.unitPrice,
        origem: it.source,
      })),
    },
    null,
    2,
  );
}

function baseNameOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

function matchesOpId(fileName: string, opId: number): boolean {
  return fileName.includes(`_${opId}_`);
}

async function removeDraftFiles(fs: FileStore, op: Operation, keep: string | null): Promise<void> {
  const files = await fs.list(DRAFT_DIR);
  const keepName = keep ? baseNameOf(keep) : null;
  for (const f of files) {
    const base = baseNameOf(f);
    if (!base.endsWith('.json')) continue;
    if (keepName && base === keepName) continue;
    if (matchesOpId(base, op.id)) await fs.remove(f);
  }
}

export async function saveDraftArchive(fs: FileStore, op: Operation, savedAt: string): Promise<void> {
  const path = draftArchivePath(op);
  try {
    await removeDraftFiles(fs, op, path);
    await fs.write(path, draftArchiveJson(op, savedAt));
  } catch {
    // arquivo de arquivo é cópia extra; não impede o rascunho no banco
  }
}

export async function removeDraftArchive(fs: FileStore, op: Operation): Promise<void> {
  try {
    await removeDraftFiles(fs, op, null);
  } catch {
    // sem cópia para remover
  }
}

export async function removeDoneArchive(fs: FileStore, op: Operation): Promise<void> {
  try {
    const path = doneArchivePath(op);
    if (await fs.exists(path)) await fs.remove(path);
    else {
      const files = await fs.list(DONE_DIR);
      for (const f of files) {
        if (matchesOpId(baseNameOf(f), op.id)) await fs.remove(f);
      }
    }
  } catch {
    // sem cópia para remover
  }
}

export async function archiveFinalizedCopy(
  fs: FileStore,
  op: Operation,
  sourcePath: string,
): Promise<void> {
  try {
    await fs.copy(sourcePath, doneArchivePath(op));
    await removeDraftFiles(fs, op, null);
  } catch {
    // o arquivo gerado oficial continua em generated/
  }
}
