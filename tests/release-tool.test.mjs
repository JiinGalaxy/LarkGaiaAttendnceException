import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildRelease, collectReleaseFiles, createZip, isRuntimeFile } from '../tools/release.mjs';
import { readZip } from '../src/updater/zip.mjs';
import { extractRelease } from '../src/updater/package.mjs';

const MANIFEST = { manifest_version: 3, name: 'AEOMS 测试', version: '2.3.4', version_name: 'beta 2.3.4' };

async function makeTree(root) {
  const files = {
    'manifest.json': JSON.stringify(MANIFEST),
    'background.mjs': 'export {}',
    'dashboard.html': '<!doctype html>',
    'dashboard.css': 'body{}',
    'README.md': '# readme',
    'helper.py': 'print(1)',
    'notes.txt': 'not shipped',
    'icons/calendar-16.png': 'png',
    'assets/font.woff2': 'font',
    'assets/doc.md': 'skip me',
    'src/updater/ui.mjs': 'export const x = 1;\n'.repeat(200),
    'app/shell.mjs': 'export {}',
    'tests/a.test.mjs': 'test',
    'tools/release.mjs': 'tool',
    'docs/guide.html': 'doc',
    'releases/update.xml': '<xml/>',
    'dist/old.zip': 'old',
    'other/thing.mjs': 'skip',
  };
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, ...name.split('/'));
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

test('isRuntimeFile include/exclude rules', () => {
  assert.equal(isRuntimeFile('manifest.json'), true);
  assert.equal(isRuntimeFile('a.mjs'), true);
  assert.equal(isRuntimeFile('src/x/y.mjs'), true);
  assert.equal(isRuntimeFile('package.json'), false);
  assert.equal(isRuntimeFile('src/notes.md'), false);
  assert.equal(isRuntimeFile('tests/x.mjs'), false);
  assert.equal(isRuntimeFile('other/x.mjs'), false);
});

test('buildRelease zips runtime files at the archive root and writes version.json', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aeoms-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await makeTree(root);

  assert.deepEqual(await collectReleaseFiles(root), [
    'app/shell.mjs', 'assets/font.woff2', 'background.mjs', 'dashboard.css', 'dashboard.html',
    'icons/calendar-16.png', 'manifest.json', 'src/updater/ui.mjs',
  ]);

  const result = await buildRelease({ root, out: 'dist', notes: '测试说明', now: new Date('2026-12-16T00:00:00Z') });
  assert.equal(result.zipPath, path.join(root, 'dist', 'AEOMS-v2.3.4.zip'));
  const zip = new Uint8Array(await readFile(result.zipPath));
  assert.equal(result.sha256, createHash('sha256').update(zip).digest('hex'));

  const entries = readZip(zip);
  assert.ok(entries.some((e) => e.method === 8), 'large file should be deflated');
  const release = await extractRelease(zip, { expectedName: MANIFEST.name });
  assert.equal(release.version, '2.3.4');
  assert.deepEqual([...release.files.keys()].sort(), result.files);
  assert.equal(new TextDecoder().decode(release.files.get('src/updater/ui.mjs')), 'export const x = 1;\n'.repeat(200));

  const info = JSON.parse(await readFile(result.versionPath, 'utf8'));
  assert.deepEqual(info, {
    version: '2.3.4', version_name: 'beta 2.3.4', url: 'AEOMS-v2.3.4.zip', sha256: result.sha256,
    notes: '测试说明', publishedAt: '2026-12-16T00:00:00.000Z',
  });

  const again = await buildRelease({ root, out: 'dist2' });
  assert.equal(again.sha256, result.sha256, 'output is reproducible');
});

test('createZip handles empty files and UTF-8 names', async () => {
  const zip = new Uint8Array(createZip([
    { name: 'empty.txt', data: new Uint8Array() },
    { name: '_locales/zh_CN/说明.json', data: new TextEncoder().encode('{"a":1}') },
  ]));
  const entries = readZip(zip);
  assert.deepEqual(entries.map((e) => e.name), ['empty.txt', '_locales/zh_CN/说明.json']);
  assert.equal((await entries[0].read()).length, 0);
  assert.equal(new TextDecoder().decode(await entries[1].read()), '{"a":1}');
});
