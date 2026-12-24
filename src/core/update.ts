// language: TypeScript, file: src/core/update.ts
// Pure helpers for the GitHub release auto-updater.

export interface UpdateInfo {
  build: number | null;
  version: string;
  assetName: string;
  assetUrl: string;
  assetSize: number | null;
  notes: string;
}

interface RawAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function positiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseBuildFromText(value: string): number | null {
  const patterns = [
    /(?:build|versioncode)\s*[:=]\s*[`'"]?\s*#?\s*(\d+)/i,
    /(?:build|versioncode)\s+#?\s*(\d+)/i,
    /#\s*(\d+)\s*$/i,
  ];
  for (const pattern of patterns) {
    const m = pattern.exec(value);
    const n = positiveInt(m?.[1]);
    if (n !== null) return n;
  }
  return null;
}

function parseVersionFromText(value: string): string {
  const m = /(?:vers[aã]o|version)\s*[:=]\s*[`'"]?v?([\w.\-]+)/i.exec(value);
  return m?.[1]?.trim() ?? '';
}

function selectAsset(assets: RawAsset[]): RawAsset | null {
  const apks = assets.filter((asset) => {
    const name = text(asset.name);
    const url = text(asset.browser_download_url);
    return /\.apk$/i.test(name) && /^https?:\/\//i.test(url);
  });
  if (apks.length === 0) return null;
  const canonical = apks.find((asset) => text(asset.name).toLowerCase() === 'almoxarife-latest.apk');
  if (canonical) return canonical;
  const named = apks.find((asset) => /almoxarife/i.test(text(asset.name)));
  return named ?? apks[0];
}

export function parseGithubRelease(raw: unknown): UpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const release = raw as Record<string, unknown>;
  if (release.draft === true) return null;
  const assets = Array.isArray(release.assets) ? (release.assets as RawAsset[]) : [];
  const asset = selectAsset(assets);
  if (!asset) return null;
  const assetName = text(asset.name);
  const assetUrl = text(asset.browser_download_url);
  if (!assetName || !assetUrl) return null;

  const body = text(release.body);
  const tag = text(release.tag_name);
  const name = text(release.name);
  const build =
    parseBuildFromText(body) ??
    parseBuildFromText(name) ??
    parseBuildFromText(tag) ??
    parseBuildFromText(assetName);

  let version = parseVersionFromText(body);
  if (!version) {
    const assetVersion = /almoxarife-v?(\d+(?:\.\d+)+)/i.exec(assetName);
    if (assetVersion) version = assetVersion[1];
  }
  if (!version && /^v?\d+(?:\.\d+)+/.test(tag)) version = tag.replace(/^v/i, '');
  if (!version) version = tag || name || assetName;

  const size = typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : null;
  return { build, version, assetName, assetUrl, assetSize: size, notes: body };
}

export function compareVersions(left: string, right: string): number {
  const a = left.replace(/^v/i, '').split(/[.\-+]/).map((part) => Number(part));
  const b = right.replace(/^v/i, '').split(/[.\-+]/).map((part) => Number(part));
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = Number.isFinite(a[i]) ? a[i] : 0;
    const bv = Number.isFinite(b[i]) ? b[i] : 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

export function isUpdateAvailable(
  localBuild: number,
  localVersion: string,
  info: Pick<UpdateInfo, 'build' | 'version'>,
): boolean {
  if (info.build !== null) return info.build > localBuild;
  if (localVersion && info.version) return compareVersions(info.version, localVersion) > 0;
  return false;
}
