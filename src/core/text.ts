export function normalizeText(input: string): string {
  return (input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(query: string): string[] {
  const norm = normalizeText(query);
  if (!norm) return [];
  return Array.from(new Set(norm.split(' ').filter(Boolean)));
}

export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (m) => '\\' + m);
}

export function normalizeCode(input: string): string {
  return (input ?? '').trim();
}

export function slugify(input: string, maxLen = 40): string {
  const slug = normalizeText(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = slug.slice(0, maxLen).replace(/-+$/g, '');
  return cut;
}
