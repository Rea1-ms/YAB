'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

function verifyPolicy(row, expected) {
  const { id, status, signal, error, stages, result, children, cleanup } = row;
  assert.ok(row.pid > 0 && !error && !signal && !row.stderr, JSON.stringify(row));
  assert.equal(status, expected.reject ? 2 : 0, JSON.stringify(row));
  const trace = ['init', 'before-theme', 'before-policy', 'parsed'];
  if (expected.reject) {
    trace.push(expected.reject);
    assert.deepEqual([result, children, cleanup], [id, id, id]);
  } else {
    trace.push('after-policy', 'initialized', 'section');
    if (expected.remove) {
      if (expected.folder) trace.push('forward');
      trace.push('cleanup');
    }
    trace.push('done');
    assert.ok([result, children, cleanup].every(text => text !== null && text !== id));
  }
  assert.deepEqual(stages, trace.map(stage => id + ':' + stage), JSON.stringify(row));
}

// Give each process private evidence. Persist it before checking the result:
// a startup failure can return the same status as a deliberate policy rejection.
async function runPolicy(exe, args, directory, scenario) {
  const id = randomUUID();
  const base = path.dirname(exe);
  const output = path.join(base, id);
  await fs.mkdir(output);
  const files = ['result.txt', 'child-cleanup.txt', 'empty-cleanup.txt'];
  for (const file of files) await fs.writeFile(path.join(output, file), id, { flag: 'wx' });
  const env = {
    YAB_PREVIEW_CASE: id, YAB_PREVIEW_EMPTY_BUSY: scenario.busy ? '1' : scenario.transient ? 'once' : '0',
    YAB_PREVIEW_LANGUAGE: scenario.language || '2052', YAB_PREVIEW_READING: scenario.reading || '0',
    YAB_PREVIEW_MODE: scenario.folder ? 'all' : 'CurrentUser', YAB_PREVIEW_INNER: scenario.folder ? '1' : '0',
  };
  const audit = path.join(base, 'policy-' + id + '.jsonl');
  const aliases = [[base, '<fixture>'], [process.env.TEMP, '<temp>'], [process.env.LOCALAPPDATA, '<local>'],
    [process.env.APPDATA, '<roaming>'], [process.env.USERPROFILE, '<profile>']];
  const serialize = entry => JSON.stringify(entry, (_key, value) => typeof value !== 'string' ? value
    : aliases.reduce((text, [folder, label]) => folder ? text.replaceAll(folder, label) : text, value)) + '\n';
  const start = Date.now();
  const command = [...args, '_?=' + directory];
  const sha256 = createHash('sha256').update(await fs.readFile(exe)).digest('hex');
  await fs.writeFile(audit, serialize({ id, start, exe: path.basename(exe), sha256, command, env }), { flag: 'wx' });
  const run = spawnSync(exe, command, {
    encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env },
  });
  const row = {
    id, pid: run.pid, status: run.status, signal: run.signal, error: run.error?.message,
    stdout: run.stdout, stderr: run.stderr, elapsed: Date.now() - start,
  };
  await fs.appendFile(audit, serialize(row));
  const read = file => fs.readFile(path.join(output, file), 'utf8').then(s => s.trim()).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  [row.result, row.children, row.cleanup] = await Promise.all(files.map(read));
  row.stages = (await read('trace.txt') || '').split(/\r?\n/);
  row.callbacks = row.stages.filter(s => s === id + ':cleanup').length;
  row.forwards = row.stages.filter(s => s === id + ':forward').length;
  await fs.appendFile(audit, serialize(row));
  verifyPolicy(row, scenario);
  return row;
}

module.exports = { runPolicy, verifyPolicy };
