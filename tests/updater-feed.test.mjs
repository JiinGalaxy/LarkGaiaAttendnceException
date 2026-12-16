import test from 'node:test';
import assert from 'node:assert/strict';
import { UpdaterError, requiredOrigins, resolveLatestRelease } from '../src/updater/feed.mjs';
import { createFakeFetch } from './updater-fixtures.mjs';

const HASH = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);
const API = 'https://api.github.com/repos/me/aeoms/releases/latest';

function githubRelease(overrides = {}) {
  return {
    tag_name: 'v0.6.0',
    name: 'AEOMS 0.6.0',
    body: '修复若干问题',
    published_at: '2026-12-01T00:00:00Z',
    html_url: 'https://github.com/me/aeoms/releases/tag/v0.6.0',
    assets: [
      { name: 'aeoms-updater-helper.zip', browser_download_url: 'https://github.com/me/aeoms/releases/download/v0.6.0/updater.zip', size: 1 },
      { name: 'notes.txt', browser_download_url: 'https://github.com/x/notes.txt', size: 1 },
      { name: 'AEOMS-v0.6.0.ZIP', browser_download_url: 'https://github.com/me/aeoms/releases/download/v0.6.0/AEOMS-v0.6.0.zip', size: 1234, digest: `sha256:${HASH}` },
    ],
    ...overrides,
  };
}

test('github: picks the zip asset and digest sha256', async () => {
  const fetch = createFakeFetch({ [API]: { json: githubRelease() } });
  const release = await resolveLatestRelease({ type: 'github', repository: 'me/aeoms' }, { fetch });
  assert.deepEqual(release, {
    version: '0.6.0',
    name: 'AEOMS 0.6.0',
    notes: '修复若干问题',
    publishedAt: '2026-12-01T00:00:00Z',
    htmlUrl: 'https://github.com/me/aeoms/releases/tag/v0.6.0',
    downloadUrl: 'https://github.com/me/aeoms/releases/download/v0.6.0/AEOMS-v0.6.0.zip',
    sha256: HASH,
    size: 1234,
  });
  assert.equal(fetch.calls[0].init.headers.Accept, 'application/vnd.github+json');
  assert.equal(fetch.calls[0].init.credentials, 'omit');
});

test('github: falls back to sha256 in release body, then null', async () => {
  const assets = [{ name: 'AEOMS.zip', browser_download_url: 'https://github.com/a.zip', size: 5 }];
  let fetch = createFakeFetch({ [API]: { json: githubRelease({ assets, body: `更新说明\nSHA256： ${HASH2.toUpperCase()}\n` }) } });
  let release = await resolveLatestRelease({ type: 'github', repository: 'me/aeoms' }, { fetch });
  assert.equal(release.sha256, HASH2);
  fetch = createFakeFetch({ [API]: { json: githubRelease({ assets, body: null }) } });
  release = await resolveLatestRelease({ type: 'github', repository: 'me/aeoms' }, { fetch });
  assert.equal(release.sha256, null);
  assert.equal(release.notes, '');
});

test('github: error codes', async () => {
  const source = { type: 'github', repository: 'me/aeoms' };
  const expectCode = (code) => (error) => error instanceof UpdaterError && error.code === code;
  await assert.rejects(resolveLatestRelease({ type: 'github', repository: '' }), expectCode('NOT_CONFIGURED'));
  await assert.rejects(resolveLatestRelease({ type: 'github', repository: 'me/aeoms/../x' }), expectCode('NOT_CONFIGURED'));
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({}) }), expectCode('NO_RELEASE'));
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({ [API]: { error: new TypeError('offline') } }) }), expectCode('NETWORK'));
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({ [API]: { status: 500, json: {} } }) }), expectCode('NETWORK'));
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({ [API]: { json: githubRelease({ assets: [] }) } }) }), expectCode('NO_ASSET'));
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({ [API]: { json: githubRelease({ tag_name: 'latest' }) } }) }), expectCode('BAD_FEED'));
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({ [API]: { body: new TextEncoder().encode('<html>') } }) }), expectCode('BAD_FEED'));
  const httpAsset = [{ name: 'a.zip', browser_download_url: 'http://example.com/a.zip' }];
  await assert.rejects(resolveLatestRelease(source, { fetch: createFakeFetch({ [API]: { json: githubRelease({ assets: httpAsset }) } }) }), expectCode('BAD_FEED'));
});

test('manifest source: resolves relative url and optional fields', async () => {
  const url = 'https://updates.example.com/aeoms/version.json';
  const fetch = createFakeFetch({ [url]: { json: { version: '0.7.0', url: 'AEOMS-v0.7.0.zip', sha256: HASH, notes: '新功能', publishedAt: '2026-12-02' } } });
  const release = await resolveLatestRelease({ type: 'manifest', url }, { fetch });
  assert.equal(release.version, '0.7.0');
  assert.equal(release.downloadUrl, 'https://updates.example.com/aeoms/AEOMS-v0.7.0.zip');
  assert.equal(release.sha256, HASH);
  assert.equal(release.notes, '新功能');
  assert.equal(release.publishedAt, '2026-12-02');
});

test('manifest source: validation', async () => {
  const url = 'https://updates.example.com/version.json';
  await assert.rejects(resolveLatestRelease({ type: 'manifest', url: 'http://insecure.example.com/v.json' }), (e) => e.code === 'NOT_CONFIGURED');
  const cases = [
    [{ version: 'abc', url: 'a.zip' }, 'BAD_FEED'],
    [{ version: '1.0' }, 'NO_ASSET'],
    [{ version: '1.0', downloadUrl: 'http://x.example.com/a.zip' }, 'BAD_FEED'],
    [{ version: '1.0', url: 'a.zip', sha256: 'xyz' }, 'BAD_FEED'],
  ];
  for (const [json, code] of cases) {
    await assert.rejects(resolveLatestRelease({ type: 'manifest', url }, { fetch: createFakeFetch({ [url]: { json } }) }), (e) => e.code === code, JSON.stringify(json));
  }
  const ok = await resolveLatestRelease({ type: 'manifest', url }, { fetch: createFakeFetch({ [url]: { json: { version: '1.0', downloadUrl: 'https://cdn.example.com/a.zip' } } }) });
  assert.equal(ok.sha256, null);
});

test('requiredOrigins', () => {
  assert.deepEqual(requiredOrigins({ type: 'github', repository: 'me/aeoms' }), [
    'https://api.github.com/*',
    'https://github.com/*',
    'https://objects.githubusercontent.com/*',
    'https://release-assets.githubusercontent.com/*',
  ]);
  assert.deepEqual(requiredOrigins({ type: 'manifest', url: 'https://u.example.com/v.json' }, { downloadUrl: 'https://cdn.example.com/a.zip' }),
    ['https://u.example.com/*', 'https://cdn.example.com/*']);
  assert.deepEqual(requiredOrigins({ type: 'github', repository: '' }), []);
});
