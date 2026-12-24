import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { openExpoDb } from '../db/expoDb';
import { Repo } from '../db/repo';
import { migrate } from '../db/schema';
import type { SqlDb } from '../db/sql';
import { MANIFEST_MAPPING, REQUISITION_MAPPING } from '../core/xlsx/templates';
import { defaultHeaderValues } from '../core/xlsx/labels';
import type { TemplateKind } from '../core/types';
import { expoFileStore } from './expoFileStore';
import { TEMPLATE_FILES, type FileStore } from './fileStore';

export interface Runtime {
  repo: Repo;
  fs: FileStore;
  db: SqlDb;
}

const BUNDLED_TEMPLATES: Record<TemplateKind, number> = {
  requisition: require('../../assets/modelos/requisicao_interna_etiquetas.xlsx'),
  manifest: require('../../assets/modelos/romaneio_fora_de_estoque_etiquetas.xlsx'),
};

export function templateMapping(kind: TemplateKind) {
  return kind === 'manifest' ? MANIFEST_MAPPING : REQUISITION_MAPPING;
}

export async function readBundledTemplate(kind: TemplateKind): Promise<Uint8Array> {
  const asset = Asset.fromModule(BUNDLED_TEMPLATES[kind]);
  await asset.downloadAsync();
  const uri = asset.localUri ?? asset.uri;
  return new File(uri).bytes();
}

export const EXAMPLE_TEMPLATE_NAMES: Record<TemplateKind, string> = {
  requisition: 'exemplo_requisicao_com_etiquetas.xlsx',
  manifest: 'exemplo_romaneio_com_etiquetas.xlsx',
};

export async function downloadExampleTemplate(
  kind: TemplateKind,
  fs: FileStore,
): Promise<{ filePath: string; fileName: string }> {
  const bytes = await readBundledTemplate(kind);
  const fileName = EXAMPLE_TEMPLATE_NAMES[kind];
  const filePath = `generated/exemplos/${fileName}`;
  await fs.write(filePath, bytes);
  return { filePath, fileName };
}

export async function restoreDefaultTemplate(repo: Repo, fs: FileStore, kind: TemplateKind): Promise<void> {
  const bytes = await readBundledTemplate(kind);
  const path = TEMPLATE_FILES[kind];
  await fs.write(path, bytes);
  await repo.upsertTemplate(kind, path, JSON.stringify(templateMapping(kind)), JSON.stringify(defaultHeaderValues(kind)), '');
}

export async function ensureTemplates(repo: Repo, fs: FileStore): Promise<void> {
  const kinds: TemplateKind[] = ['requisition', 'manifest'];
  for (const kind of kinds) {
    const existing = await repo.getTemplate(kind);
    if (existing && (await fs.exists(existing.filePath))) continue;
    await restoreDefaultTemplate(repo, fs, kind);
  }
  const phase = await repo.getSetting('templates_phase');
  if (phase !== '1.3') {
    await restoreDefaultTemplate(repo, fs, 'requisition');
    await restoreDefaultTemplate(repo, fs, 'manifest');
    await repo.setSetting('templates_phase', '1.3');
  }
}

let runtimePromise: Promise<Runtime> | null = null;

async function createRuntime(): Promise<Runtime> {
  const db = await openExpoDb();
  await migrate(db);
  const repo = new Repo(db);
  await ensureTemplates(repo, expoFileStore);
  return { repo, fs: expoFileStore, db };
}

export function getRuntime(): Promise<Runtime> {
  if (!runtimePromise) {
    runtimePromise = createRuntime().catch((err) => {
      runtimePromise = null;
      throw err;
    });
  }
  return runtimePromise;
}
