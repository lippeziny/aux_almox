import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isUpdateAvailable, parseGithubRelease } from '../src/core/update';

test('interpreta release apk-latest com build e versão no corpo', () => {
  const info = parseGithubRelease({
    draft: false,
    prerelease: true,
    tag_name: 'apk-latest',
    name: 'APK mais recente',
    body: 'APK Android do Almoxarife gerado automaticamente.\nVersão: 1.0.12 · Build: #1012\nCommit: abc123',
    assets: [
      { name: 'notas.txt', browser_download_url: 'https://example.com/notas.txt', size: 10 },
      {
        name: 'almoxarife-latest.apk',
        browser_download_url: 'https://github.com/lippeziny/aux_almox/releases/download/apk-latest/almoxarife-latest.apk',
        size: 44560176,
      },
    ],
  });
  assert.ok(info);
  assert.equal(info?.build, 1012);
  assert.equal(info?.version, '1.0.12');
  assert.equal(info?.assetName, 'almoxarife-latest.apk');
  assert.equal(info?.assetSize, 44560176);
  assert.match(info?.notes ?? '', /Almoxarife/);
});

test('aceita release legada com Build entre crases e apk versionado', () => {
  const info = parseGithubRelease({
    draft: false,
    tag_name: 'apk-latest',
    name: 'apk-latest',
    body: 'APK Android do Almoxarife gerado automaticamente (release signed).\nCommit: 2122c7ed · Build: `#7`',
    assets: [
      {
        name: 'almoxarife-v1.0.0.apk',
        browser_download_url: 'https://github.com/lippeziny/aux_almox/releases/download/apk-latest/almoxarife-v1.0.0.apk',
        size: 44560176,
      },
    ],
  });
  assert.equal(info?.build, 7);
  assert.equal(info?.version, '1.0.0');
  assert.equal(info?.assetName, 'almoxarife-v1.0.0.apk');
});

test('seleciona APK canônico e rejeita release inválida', () => {
  const info = parseGithubRelease({
    tag_name: 'apk-latest',
    body: 'Versão: 2.0.0 · Build: 2000',
    assets: [
      { name: 'almoxarife-old.apk', browser_download_url: 'https://example.com/old.apk' },
      { name: 'almoxarife-latest.apk', browser_download_url: 'https://example.com/latest.apk' },
      { name: 'outro.apk', browser_download_url: 'https://example.com/outro.apk' },
    ],
  });
  assert.equal(info?.assetName, 'almoxarife-latest.apk');
  assert.equal(parseGithubRelease({ draft: true, assets: [{ name: 'almoxarife-latest.apk', browser_download_url: 'https://example.com/a.apk' }] }), null);
  assert.equal(parseGithubRelease({ assets: [{ name: 'notas.txt', browser_download_url: 'https://example.com/a.txt' }] }), null);
  assert.equal(parseGithubRelease({ assets: [{ name: 'almoxarife-latest.apk', browser_download_url: 'ftp://example.com/a.apk' }] }), null);
  assert.equal(parseGithubRelease(null), null);
});

test('interpreta release versionada (tag vX.Y.Z) como as do GitHub Releases', () => {
  const info = parseGithubRelease({
    draft: false,
    prerelease: false,
    tag_name: 'v1.0.57',
    name: 'Almoxarife v1.0.57',
    body:
      'APK Android do Almoxarife (release signed).\n\nVersão: `1.0.57` · Build: `#1057` · Commit: `abc123`\n\nArquivo: `almoxarife-v1.0.57.apk`',
    assets: [
      {
        name: 'almoxarife-v1.0.57.apk',
        browser_download_url: 'https://github.com/lippeziny/aux_almox/releases/download/v1.0.57/almoxarife-v1.0.57.apk',
        size: 46200000,
      },
    ],
  });
  assert.ok(info);
  assert.equal(info?.build, 1057);
  assert.equal(info?.version, '1.0.57');
  assert.equal(info?.assetName, 'almoxarife-v1.0.57.apk');
  assert.equal(isUpdateAvailable(1056, '1.0.56', info!), true);
  assert.equal(isUpdateAvailable(1057, '1.0.57', info!), false);
});

test('release versionada só com o nome da tag ainda informa versão', () => {
  const info = parseGithubRelease({
    tag_name: 'v2.1.0',
    name: 'Almoxarife v2.1.0',
    assets: [
      { name: 'almoxarife-v2.1.0.apk', browser_download_url: 'https://github.com/lippeziny/aux_almox/releases/download/v2.1.0/almoxarife-v2.1.0.apk', size: 46000000 },
    ],
  });
  assert.equal(info?.version, '2.1.0');
  assert.equal(isUpdateAvailable(1, '1.0.0', info!), true);
  assert.equal(isUpdateAvailable(2, '2.1.0', info!), false);
});

test('compara builds e versões para decidir atualização', () => {
  assert.equal(isUpdateAvailable(1, '1.0.0', { build: 7, version: '1.0.0' }), true);
  assert.equal(isUpdateAvailable(1007, '1.0.7', { build: 1007, version: '1.0.7' }), false);
  assert.equal(isUpdateAvailable(1007, '1.0.7', { build: 1008, version: '1.0.8' }), true);
  assert.equal(isUpdateAvailable(1, '1.0.0', { build: null, version: '1.1.0' }), true);
  assert.equal(isUpdateAvailable(1, '1.2.0', { build: null, version: '1.1.0' }), false);
  assert.equal(isUpdateAvailable(1, '1.0.0', { build: null, version: '' }), false);
  assert.equal(compareVersions('1.2.3', '1.2.2'), 1);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.2.0', '1.10.0'), -1);
});
