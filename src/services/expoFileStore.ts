import { Directory, File, Paths } from 'expo-file-system';
import { dirOf, type FileStore } from './fileStore';

function resolve(rel: string): File {
  return new File(Paths.document, rel);
}

function ensureDir(rel: string): void {
  const dir = dirOf(rel);
  if (!dir) return;
  new Directory(Paths.document, dir).create({ intermediates: true, idempotent: true });
}

export const expoFileStore: FileStore = {
  async read(rel: string): Promise<Uint8Array> {
    return resolve(rel).bytes();
  },
  async write(rel: string, data: Uint8Array | string): Promise<void> {
    ensureDir(rel);
    const file = resolve(rel);
    file.create({ intermediates: true, overwrite: true });
    await file.write(data);
  },
  async exists(rel: string): Promise<boolean> {
    return resolve(rel).exists;
  },
  async copy(from: string, to: string): Promise<void> {
    ensureDir(to);
    try {
      const dest = resolve(to);
      if (dest.exists) dest.delete();
    } catch {
      // ignore
    }
    await resolve(from).copy(resolve(to), { overwrite: true });
  },
  async remove(rel: string): Promise<void> {
    const file = resolve(rel);
    if (file.exists) file.delete();
  },
  async list(dir: string): Promise<string[]> {
    const directory = new Directory(Paths.document, dir);
    if (!directory.exists) return [];
    const base = Paths.document.uri.replace(/\/$/, '') + '/';
    return directory
      .list()
      .filter((entry): entry is File => entry instanceof File)
      .map((f) => {
        const uri = f.uri;
        return uri.startsWith(base) ? decodeURIComponent(uri.slice(base.length)) : f.name;
      });
  },
  uri(rel: string): string {
    return resolve(rel).uri;
  },
};

export function tempFileUri(rel: string): string {
  return new File(Paths.cache, rel).uri;
}
