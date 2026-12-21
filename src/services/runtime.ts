import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { openExpoDb } from '../db/expoDb';
import { Repo } from '../db/repo';
import { migrate } from '../db/schema';
import type { SqlDb } from '../db/sql';
import { MANIFEST_MAPPING, REQUISITION_MAPPING } from '../core/xlsx/templates';
import type { TemplateKind } from '../core/types';
import { expoFileStore } from './expoFileStore';
import { TEMPLATE_FILES, type FileStore } from './fileStore';

export interface Runtime {
  repo: Repo;
  fs: FileStore;
  db: SqlDb;
}

const BUNDLED_TEMPLATES: Record<TemplateKind, number> = {
  requisition: require('../../assets/modelos/requisicao_interna.xlsx'),
  manifest: require('../../assets/modelos/romaneio_fora_de_estoque_FOR-ALM-012.xlsx'),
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

export async function restoreDefaultTemplate(repo: Repo, fs: FileStore, kind: TemplateKind): Promise<void> {
  const bytes = await readBundledTemplate(kind);
  const path = TEMPLATE_FILES[kind];
  await fs.write(path, bytes);
  await repo.upsertTemplate(kind, path, JSON.stringify(templateMapping(kind)));
}

export async function ensureTemplates(repo: Repo, fs: FileStore): Promise<void> {
  const kinds: TemplateKind[] = ['requisition', 'manifest'];
  for (const kind of kinds) {
    const existing = await repo.getTemplate(kind);
    if (existing && (await fs.exists(existing.filePath))) continue;
    await restoreDefaultTemplate(repo, fs, kind);
  }
  const phase = await repo.getSetting('templates_phase');
  if (phase !== '1.1') {
    await restoreDefaultTemplate(repo, fs, 'requisition');
    await repo.upsertTemplate('manifest', TEMPLATE_FILES.manifest, JSON.stringify(MANIFEST_MAPPING));
    await repo.setSetting('templates_phase', '1.1');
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
