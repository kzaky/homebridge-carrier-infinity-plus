import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  changelogSection,
  checkTag,
  compareVersions,
  confirmPublished,
  isPublished,
  readRegistry,
  type Registry,
  shouldMoveBeta,
} from './release-rules.mts';

const npm = (versions: Record<string, string | undefined>, tags = {}): Registry => ({
  versions: Object.fromEntries(Object.entries(versions).map(([v, gitHead]) => [v, { gitHead }])),
  'dist-tags': tags,
});
const noWait = { sleep: async () => undefined };

test('versions sort the way npm sorts them', () => {
  const sorted = ['1.1.9', '1.2.0-alpha', '1.2.0-beta', '1.2.0-beta.2', '1.2.0-beta.10', '1.2.0', '1.10.0'];
  assert.deepEqual([...sorted].reverse().sort(compareVersions), sorted);
  assert.equal(compareVersions('1.2.0-beta.2', '1.2.0-beta.2'), 0);
});

test('a tag must match the version and be on main', () => {
  checkTag('v1.2.0', '1.2.0', true);
  checkTag('v1.2.0-beta.3', '1.2.0-beta.3', true);
  assert.throws(() => checkTag('v1.2.1', '1.2.0', true), /package.json has version 1.2.0/);
  assert.throws(() => checkTag('v1.2.0', '1.2.0', false), /not on the main branch/);
  assert.throws(() => checkTag('v1.2.0"; id', '1.2.0', true), /not a release tag/);
});

test('release notes come from the changelog, and must be there', () => {
  const log = '# Changelog\n\n## [Unreleased]\n\n## [1.2.0] - 2026-12-30\n\n- New.\n\n## [1.1.0]\n\n- Old.\n';
  assert.equal(changelogSection(log, '1.2.0'), '- New.');
  assert.equal(changelogSection(log, '1.1.0'), '- Old.');
  assert.throws(() => changelogSection(log, '1.2'), /no section for 1.2\./);
  assert.throws(() => changelogSection(log, '1.3.0'), /no section for 1.3.0/);
  assert.throws(() => changelogSection('## [1.0.0]\n\n## [0.9.0]\n- x', '1.0.0'), /is empty/);
});

test('a retry continues only when npm has this version from the same commit', () => {
  assert.equal(isPublished(npm({ '1.1.0': 'aaa' }), '1.2.0', 'bbb'), false);
  assert.equal(isPublished(npm({ '1.2.0': 'bbb' }), '1.2.0', 'bbb'), true);
  assert.throws(() => isPublished(npm({ '1.2.0': 'aaa' }), '1.2.0', 'bbb'), /from commit aaa instead of bbb/);
  assert.throws(() => isPublished(npm({ '1.2.0': undefined }), '1.2.0', 'bbb'), /from commit unknown/);
});

test('beta moves only when a stable release leaves it behind', () => {
  assert.equal(shouldMoveBeta(npm({}, { beta: '1.2.0-beta.2' }), '1.2.0'), true);
  assert.equal(shouldMoveBeta(npm({}), '1.2.0'), true);
  assert.equal(shouldMoveBeta(npm({}, { beta: '1.3.0-beta.1' }), '1.2.0'), false);
  assert.equal(shouldMoveBeta(npm({}, { beta: '1.2.0' }), '1.2.0'), false);
  assert.equal(shouldMoveBeta(npm({}, { beta: '1.2.0-beta.2' }), '1.3.0-beta.1'), false);
});

test('a version npm is still processing is waited for', async () => {
  let reads = 0;
  const read = async () => npm(++reads > 12 ? { '1.2.0': 'bbb' } : {});
  await confirmPublished(read, '1.2.0', 'bbb', noWait);
  assert.equal(reads, 13);
  await assert.rejects(confirmPublished(read, '1.2.0', 'ccc', noWait), /instead of ccc/);
  await assert.rejects(
    confirmPublished(async () => npm({}), '1.2.0', 'bbb', noWait),
    /still processing 1.2.0. Nothing is lost/,
  );
});

test('a hiccup at npm is retried, and never taken for "not published"', async () => {
  const replies = [() => { throw new Error('ECONNRESET'); }, () => new Response('', { status: 503 }), () => Response.json(npm({ '1.2.0': 'bbb' }))];
  const fetch = async () => replies.shift()!();
  assert.ok((await readRegistry('x', { fetch, ...noWait })).versions['1.2.0']);
  await assert.rejects(
    readRegistry('x', { fetch: async () => new Response('', { status: 500 }), ...noWait }),
    /Could not read x from npm: HTTP 500/,
  );
});
