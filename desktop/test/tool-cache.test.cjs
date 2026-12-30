'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installerTools } = require('../installer-progress.cjs');
const newTestDirectory = require('./output.cjs').testDirectories();

test('installer previews ignore incomplete and linked toolsets and prefer ready shared tools', async () => {
  const scratch = await newTestDirectory('installer-tools-');
  const shared = path.join(scratch, 'shared');
  const previous = path.join(scratch, 'previous');
  const roots = [shared, previous];
  function tool(root, release, file, state = 'complete') {
    const folder = path.join(root, release, (release.startsWith('7zip@') ? '7zip-win-x64' : release) + '-123ab');
    const target = path.join(folder, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'fixture');
    fs.writeFileSync(folder + '.state', JSON.stringify({ version: 1, state, timestamp: Date.now(), fileCount: 1 }));
    return target;
  }
  const compiler = tool(previous, 'nsis-3.0.4.1', 'makensis.exe');
  const plugins = path.dirname(tool(previous, 'nsis-resources-3.4.1', 'plugins/x86-unicode/StdUtils.dll'));
  const sevenZip = tool(previous, '7zip@1.0.0', 'bin/7za.exe');
  const pending = tool(shared, 'nsis-3.0.4.1', 'makensis.exe', 'pending');
  tool(shared, 'nsis-3.0.4.2', 'makensis.exe');
  fs.symlinkSync(path.join(previous, 'nsis-resources-3.4.1'), path.join(shared, 'nsis-resources-3.4.1'), 'junction');
  assert.deepEqual(await installerTools([shared]), { compiler: null, plugins: null, sevenZip: null });
  assert.deepEqual(await installerTools(roots), { compiler, plugins, sevenZip });
  const state = path.dirname(pending) + '.state';
  assert.equal(JSON.parse(fs.readFileSync(state)).state, 'pending');
  fs.writeFileSync(state, JSON.stringify({ version: 1, state: 'complete', fileCount: 1 }));
  assert.deepEqual(await installerTools(roots), { compiler: pending, plugins, sevenZip });
});
