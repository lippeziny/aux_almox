// language: TypeScript, file: src/services/updater.ts
// Android auto-updater: checks the latest GitHub release on every app open,
// downloads the APK and opens the system package installer.
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { isUpdateAvailable, parseGithubRelease, type UpdateInfo } from '../core/update';

const LATEST_RELEASE_URL = 'https://api.github.com/repos/lippeziny/aux_almox/releases/latest';
const LEGACY_RELEASE_URL = 'https://api.github.com/repos/lippeziny/aux_almox/releases/tags/apk-latest';

export type UpdateState =
  | { status: 'available'; build: number | null; version: string }
  | { status: 'downloading'; build: number | null; version: string; progress: number | null }
  | { status: 'installing'; build: number | null; version: string }
  | { status: 'idle' }
  | { status: 'error'; message: string };

export type UpdateOutcome = 'up-to-date' | 'installer-opened' | 'skipped' | 'error';
export type UpdateListener = (state: UpdateState) => void;

let inFlight: Promise<UpdateOutcome> | null = null;
let lastStart = 0;

function localBuild(): number {
  const extra = Constants.expoConfig?.extra as Record<string, unknown> | undefined;
  const candidates: unknown[] = [
    extra?.buildCode,
    Constants.expoConfig?.android?.versionCode,
    (Constants as unknown as { nativeBuildVersion?: unknown }).nativeBuildVersion,
  ];
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return 0;
}

function localVersion(): string {
  return Constants.expoConfig?.version ?? '';
}

function isSupported(): boolean {
  if (Platform.OS !== 'android') return false;
  if (Constants.executionEnvironment === 'storeClient') return false;
  if (Constants.appOwnership === 'expo') return false;
  return true;
}

async function fetchLatestRelease(): Promise<UpdateInfo | null> {
  for (const url of [LATEST_RELEASE_URL, LEGACY_RELEASE_URL]) {
    try {
      const response = await fetch(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Almoxarife-Android-Updater',
        },
      });
      if (!response.ok) continue;
      const release = parseGithubRelease(await response.json());
      if (release) return release;
    } catch {
      // tenta a próxima origem
    }
  }
  return null;
}

async function runUpdate(listener?: UpdateListener): Promise<UpdateOutcome> {
  try {
    const release = await fetchLatestRelease();
    if (!release) return 'skipped';
    const build = localBuild();
    const version = localVersion();
    if (!isUpdateAvailable(build, version, release)) return 'up-to-date';

    listener?.({ status: 'available', build: release.build, version: release.version });

    const cacheDirectory = FileSystem.cacheDirectory;
    if (!cacheDirectory) return 'error';
    const fileUri = `${cacheDirectory}almoxarife-update-${release.build ?? 'latest'}.apk`;

    let cached = false;
    try {
      const info = await FileSystem.getInfoAsync(fileUri);
      const size = info.exists ? (info as { size?: number }).size : undefined;
      if (info.exists && release.assetSize !== null && size === release.assetSize) cached = true;
      if (info.exists && release.assetSize === null && (size ?? 0) > 1024) cached = true;
    } catch {
      cached = false;
    }

    if (!cached) {
      try {
        await FileSystem.deleteAsync(fileUri, { idempotent: true });
      } catch {
        // arquivo antigo opcional
      }
      listener?.({
        status: 'downloading',
        build: release.build,
        version: release.version,
        progress: release.assetSize ? 0 : null,
      });
      let lastPoll = 0;
      const timer = setInterval(() => {
        if (!release.assetSize || Date.now() - lastPoll < 350) return;
        lastPoll = Date.now();
        void FileSystem.getInfoAsync(fileUri).then((info) => {
          const written = info.exists ? ((info as { size?: number }).size ?? 0) : 0;
          const progress = Math.min(0.99, written / release.assetSize!);
          listener?.({
            status: 'downloading',
            build: release.build,
            version: release.version,
            progress,
          });
        }).catch(() => undefined);
      }, 350);
      try {
        await FileSystem.downloadAsync(release.assetUrl, fileUri);
      } catch (error) {
        try {
          await FileSystem.deleteAsync(fileUri, { idempotent: true });
        } catch {
          // arquivo parcial opcional
        }
        throw error;
      } finally {
        clearInterval(timer);
      }
    }

    listener?.({ status: 'installing', build: release.build, version: release.version });
    const contentUri = await FileSystem.getContentUriAsync(fileUri);
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      flags: 1 | 0x10000000,
      type: 'application/vnd.android.package-archive',
    });
    return 'installer-opened';
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    listener?.({
      status: 'error',
      message: detail
        ? `Não foi possível baixar ou abrir o instalador (${detail}). Verifique a conexão e permita instalar apps desconhecidos para o Almoxarife.`
        : 'Não foi possível baixar ou abrir o instalador. Verifique a conexão e permita instalar apps desconhecidos para o Almoxarife.',
    });
    return 'error';
  }
}

export function checkAndInstallUpdate(listener?: UpdateListener): Promise<UpdateOutcome> {
  if (!isSupported()) return Promise.resolve('skipped');
  if (inFlight) return inFlight;
  if (Date.now() - lastStart < 3000) return Promise.resolve('skipped');
  lastStart = Date.now();
  inFlight = runUpdate(listener).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export function getLocalBuildInfo(): { build: number; version: string } {
  return { build: localBuild(), version: localVersion() };
}
