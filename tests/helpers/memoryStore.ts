import type { FileStore } from '../../src/services/fileStore';

export interface MemoryFileStore extends FileStore {
  files: Map<string, Uint8Array>;
}

const norm = (p: string) => p.replace(/^\/+/, '');

export function createMemoryFileStore(initial: Record<string, Uint8Array> = {}): MemoryFileStore {
  const files = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(initial)) files.set(norm(k), new Uint8Array(v));
  const encoder = new TextEncoder();
  return {
    files,
    async read(p: string): Promise<Uint8Array> {
      const b = files.get(norm(p));
      if (!b) throw new Error(`Arquivo não encontrado: ${p}`);
      return new Uint8Array(b);
    },
    async write(p: string, data: Uint8Array | string): Promise<void> {
      files.set(norm(p), typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data));
    },
    async exists(p: string): Promise<boolean> {
      return files.has(norm(p));
    },
    async copy(from: string, to: string): Promise<void> {
      const b = files.get(norm(from));
      if (!b) throw new Error(`Arquivo não encontrado: ${from}`);
      files.set(norm(to), new Uint8Array(b));
    },
    async remove(p: string): Promise<void> {
      files.delete(norm(p));
    },
    async list(dir: string): Promise<string[]> {
      const d = norm(dir).replace(/\/+$/, '');
      return [...files.keys()].filter((k) => k.startsWith(d + '/'));
    },
    uri(p: string): string {
      return 'mem://' + norm(p);
    },
  };
}
