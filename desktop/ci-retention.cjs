'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { VARIANTS, installerName, updateConfig } = require('./update-config.cjs');

// 旧批次可能来自不同版本。只处理三种包齐全、没有链接或额外文件的提交目录。
function isRelease(directory) {
  const variants = fs.readdirSync(directory, { withFileTypes: true });
  if (variants.length !== VARIANTS.length ||
      !variants.every(entry => entry.isDirectory() && VARIANTS.includes(entry.name))) return false;

  let version;
  for (const variant of VARIANTS) {
    const files = fs.readdirSync(path.join(directory, variant), { withFileTypes: true });
    if (variant === 'offline') {
      const setup = files.find(file => file.name.endsWith('-setup.exe'));
      version = setup?.name.match(/^YAB-(\d+\.\d+\.\d+)-x64-setup\.exe$/)?.[1];
      if (!version) return false;
    }
    const installer = installerName(version, variant);
    const expected = [installer, `${installer}.blockmap`, installer.replace(/-setup\.exe$/, '.zip'),
      `${updateConfig(variant).channel}.yml`];
    if (files.length !== expected.length || !files.every(file => file.isFile() && expected.includes(file.name))) return false;
  }
  return true;
}

function retainReleases(root, commit) {
  if (fs.realpathSync(root) !== root) throw new Error(`构建制品目录指向其他位置：${root}`);
  const batches = new Map();
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{40}$/.test(entry.name)) continue;
    const directory = path.join(root, entry.name);
    if (isRelease(directory)) batches.set(entry.name, directory);
  }
  const current = batches.get(commit);
  if (!current) throw new Error(`本次制品目录不完整或包含非预期文件：${commit}`);
  // 同一提交可能直接复用已有包，按本次校验时间刷新顺序。
  const now = new Date();
  fs.utimesSync(current, now, now);
  batches.delete(commit);
  const previous = Array.from(batches.values(), directory => ({ directory, time: fs.statSync(directory).mtimeMs }));
  previous.sort((a, b) => b.time - a.time || b.directory.localeCompare(a.directory));
  for (const { directory } of previous.slice(1)) {
    fs.rmSync(directory, { recursive: true, maxRetries: 3 });
    console.log(`已清理旧构建制品：${directory}`);
  }
}

if (require.main === module) retainReleases(path.join(__dirname, 'release', 'ci'), process.argv[2]);

module.exports = { retainReleases };
