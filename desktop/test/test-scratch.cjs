'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const root = fs.realpathSync.native(path.resolve(__dirname, '../..'));
const marker = '.yab-desktop-test.json';
const runId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const week = 7 * 24 * 60 * 60 * 1000;
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function folder(kind, create = false) {
  let directory = root;
  for (const part of ['.cache', 'tests', kind]) {
    directory = path.join(directory, part);
    if (create) {
      try { fs.mkdirSync(directory); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    const info = stat(directory);
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('测试目录不能使用链接：' + directory);
  }
  return directory;
}

function createRun(keep) {
  const run = process.env.YAB_TEST_RUN_ID || randomUUID();
  if (!runId.test(run)) throw new Error('YAB_TEST_RUN_ID 必须为 UUID');
  const directory = fs.mkdtempSync(path.join(folder(keep ? 'debug' : 'running', true), 'desktop-'));
  const metadata = { name: path.basename(directory), pid: process.pid, run, file: path.basename(process.argv[1] || '') };
  fs.writeFileSync(path.join(directory, marker), JSON.stringify(metadata), { flag: 'wx' });
  return directory;
}

function readRun(directory) {
  if (!stat(directory)?.isDirectory()) return;
  const file = path.join(directory, marker);
  const info = stat(file);
  if (!info?.isFile() || info.nlink !== 1 || info.size > 2048) return;
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return;
    throw error;
  }
  if (data?.name !== path.basename(directory) || !runId.test(data.run) ||
      !Number.isSafeInteger(data.pid) || data.pid <= 0 || data.pid > 0x7fffffff) return;
  return { directory, pid: data.pid, run: data.run, time: info.mtimeMs };
}

function runs(kind) {
  const parent = folder(kind);
  if (!parent) return [];
  return fs.readdirSync(parent).filter(name => /^desktop-[a-zA-Z0-9]{6}$/.test(name))
    .map(name => readRun(path.join(parent, name))).filter(Boolean);
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) {
    return error.code !== 'ESRCH';
  }
}

// Only descend into real directories. In particular, test fixtures can contain
// junctions to a bundle or another directory that does not belong to this run.
function filterTree(directory, keep, relative = '') {
  let retained = false;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!relative && entry.name === marker) continue;
    const file = path.join(directory, entry.name);
    const name = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) {
      fs.unlinkSync(file);
    } else if (entry.isDirectory()) {
      if (filterTree(file, keep, name)) retained = true;
      else fs.rmdirSync(file);
    } else if (keep && entry.isFile() && keep(name) && stat(file)?.nlink === 1) {
      retained = true;
    } else {
      fs.rmSync(file, { force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  return retained;
}

function discard(directory) {
  // Remove the ownership record last so an interrupted cleanup can be retried.
  try {
    filterTree(directory);
    fs.unlinkSync(path.join(directory, marker));
    fs.rmdirSync(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function finishRun(directory, keepReport, failure) {
  if (path.dirname(directory) !== folder('running') || readRun(directory)?.pid !== process.pid) {
    throw new Error('测试临时目录位置或归属已变更：' + directory);
  }
  if (!keepReport) return discard(directory);
  filterTree(directory, keepReport);
  fs.writeFileSync(path.join(directory, 'failure.json'), JSON.stringify(failure, null, 2), { flag: 'wx' });
  const destination = path.join(folder('failures', true), path.basename(directory));
  if (stat(destination)) throw new Error('测试报告目录已存在：' + destination);
  const now = new Date();
  fs.utimesSync(path.join(directory, marker), now, now);
  fs.renameSync(directory, destination);
  return destination;
}

function prune(clean = false) {
  const active = new Set();
  for (const item of runs('running')) {
    if (alive(item.pid)) active.add(item.run);
    else discard(item.directory);
  }
  // A single node --test invocation spawns one process per test file.
  const failures = runs('failures').sort((a, b) => b.time - a.time || b.run.localeCompare(a.run));
  const recent = new Set();
  const cutoff = Date.now() - week;
  for (const item of failures) {
    if (recent.size < 3 && item.time >= cutoff) recent.add(item.run);
    if (active.has(item.run) || (!clean && recent.has(item.run)) || alive(item.pid)) continue;
    discard(item.directory);
  }
}

function size(directory) {
  let bytes = 0;
  try {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) bytes += size(file);
      else if (entry.isFile()) bytes += stat(file)?.size || 0;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return bytes;
}

async function manageTests(action) {
  if (!['status', 'prune', 'clean'].includes(action)) throw new Error('未知测试管理操作：' + action);
  if (action !== 'status') prune(action === 'clean');
  const summary = {};
  for (const kind of ['running', 'failures', 'debug']) {
    const entries = runs(kind);
    summary[kind] = {
      count: new Set(entries.map(item => item.run)).size,
      bytes: entries.reduce((total, item) => total + size(item.directory), 0),
    };
  }
  return summary;
}

module.exports = { createRun, finishRun, manageTests, prune };
