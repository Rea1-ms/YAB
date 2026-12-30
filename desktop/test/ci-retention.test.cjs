'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { retainReleases } = require('../ci-retention.cjs');
const newTestDirectory = require('./output.cjs').testDirectories();

function batch(root, id, version, day) {
  const directory = path.join(root, id.repeat(40));
  for (const variant of ['offline', 'lite', 'lite-system']) {
    const dir = path.join(directory, variant);
    fs.mkdirSync(dir, { recursive: true });
    const suffix = variant === 'offline' ? '' : `-${variant}`;
    const base = `YAB-${version}-x64${suffix}`;
    for (const name of [`${base}-setup.exe`, `${base}-setup.exe.blockmap`, `${base}.zip`, `latest${suffix}.yml`]) {
      fs.writeFileSync(path.join(dir, name), version);
    }
  }
  const timestamp = new Date(Date.UTC(2026, 0, day));
  fs.utimesSync(directory, timestamp, timestamp);
  return directory;
}

test('a reused commit takes one slot and survives the next release across a version change', async () => {
  const root = await newTestDirectory('ci-retention-');
  const first = batch(root, 'a', '0.0.5', 1);
  retainReleases(root, path.basename(first));
  const second = batch(root, 'b', '0.0.6', 2);
  retainReleases(root, path.basename(second));
  assert.deepEqual(fs.readdirSync(root).sort(), [path.basename(first), path.basename(second)]);
  fs.utimesSync(first, 1, 1);
  fs.utimesSync(second, 2, 2);
  retainReleases(root, path.basename(first));
  batch(root, 'f', '0.0.7', 3);
  const current = batch(root, 'c', '0.0.8', 4);
  retainReleases(root, path.basename(current));
  assert.deepEqual(fs.readdirSync(root).sort(), [path.basename(first), path.basename(current)]);
  assert.equal(fs.readFileSync(path.join(first, 'lite', 'YAB-0.0.5-x64-lite.zip'), 'utf8'), '0.0.5');
});

test('incomplete builds, unrelated files and redirected paths cannot displace or remove good releases', async () => {
  const parent = await newTestDirectory('ci-boundary-');
  const root = path.join(parent, 'ci');
  const first = batch(root, 'a', '0.0.5', 1);
  const second = batch(root, 'b', '0.0.6', 2);
  const partial = path.join(root, 'c'.repeat(40));
  fs.mkdirSync(path.join(partial, 'offline'), { recursive: true });
  const extra = batch(root, 'd', '0.0.7', 3);
  fs.writeFileSync(path.join(extra, 'offline', 'notes.txt'), 'keep');
  const outside = batch(parent, 'f', '0.0.7', 4);
  const link = path.join(root, 'e'.repeat(40));
  fs.symlinkSync(outside, link, 'junction');
  const alias = path.join(parent, 'redirected');
  fs.symlinkSync(root, alias, 'junction');
  const current = batch(root, '0', '0.0.8', 5);
  assert.throws(() => retainReleases(root, path.basename(partial)), /不完整/);
  assert.throws(() => retainReleases(alias, path.basename(current)), /指向其他位置/);
  assert.ok(fs.existsSync(first));
  retainReleases(root, path.basename(current));
  assert.ok(!fs.existsSync(first));
  assert.deepEqual(fs.readdirSync(root).sort(), [current, second, partial, extra, link].map(dir => path.basename(dir)));
  assert.ok(fs.existsSync(path.join(outside, 'offline', 'YAB-0.0.7-x64.zip')));
});
