'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const git = fs.existsSync(path.join(root, '.git')) && spawnSync('git',
  ['rev-parse', '--path-format=absolute', '--git-common-dir'],
  { cwd: root, encoding: 'utf8', windowsHide: true });
const commonDir = git && git.status === 0 ? path.resolve(git.stdout.trim()) : null;
const cache = path.join(commonDir || path.join(root, '.cache'), 'yab-cache', 'v1');
const toolCache = path.join(cache, 'tools');
const python = process.env.BAAS_PYTHON || path.join(root, '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function configureToolCache() {
  for (const folder of [path.dirname(cache), cache, toolCache, path.join(toolCache, 'electron-builder'),
    path.join(toolCache, 'electron')]) {
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('工具缓存路径无效：' + folder);
  }
  process.env.ELECTRON_BUILDER_CACHE ||= path.join(toolCache, 'electron-builder');
  process.env.electron_config_cache ||= process.env.ELECTRON_CACHE || path.join(toolCache, 'electron');
  process.env.ELECTRON_CACHE ||= process.env.electron_config_cache;
}

module.exports = { root, commonDir, cache, toolCache, configureToolCache, python };
