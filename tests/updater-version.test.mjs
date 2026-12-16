import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isNewer, normalizeVersion, parseVersion } from '../src/updater/version.mjs';

test('parseVersion accepts 1-4 integer parts and a leading v', () => {
  assert.deepEqual(parseVersion('1'), [1]);
  assert.deepEqual(parseVersion('0.5.13'), [0, 5, 13]);
  assert.deepEqual(parseVersion('v1.2.3.4'), [1, 2, 3, 4]);
  assert.deepEqual(parseVersion('V65535.0'), [65535, 0]);
  assert.equal(normalizeVersion('v0.6.0'), '0.6.0');
});

test('parseVersion rejects invalid input', () => {
  for (const bad of ['', 'v', '1.2.3.4.5', '1..2', '01.2', '1.65536', '-1', '1.2a', ' . ', '1.2.', null, 5]) {
    assert.equal(parseVersion(bad), null, String(bad));
  }
});

test('compareVersions treats missing parts as zero', () => {
  assert.equal(compareVersions('1.0', '1.0.0.0'), 0);
  assert.equal(compareVersions('0.5.13', '0.5.9'), 1);
  assert.equal(compareVersions('0.5.9', '0.5.13'), -1);
  assert.equal(compareVersions('v2', '1.99.99'), 1);
  assert.throws(() => compareVersions('x', '1'), TypeError);
});

test('isNewer is strict and false for invalid versions', () => {
  assert.equal(isNewer('0.5.14', '0.5.13'), true);
  assert.equal(isNewer('0.5.13', '0.5.13'), false);
  assert.equal(isNewer('0.5.12', '0.5.13'), false);
  assert.equal(isNewer('garbage', '0.5.13'), false);
});
