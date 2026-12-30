'use strict';

const { spawnSync } = require('node:child_process');
const { cache, root, python } = require('./cache-root.cjs');
const { manageTests } = require('./test/test-scratch.cjs');

async function main(action) {
  if (!['status', 'prune', 'clean'].includes(action)) throw new Error('请选择 status、prune 或 clean');
  const result = spawnSync(python, ['-B', '-m', 'desktop.cache_store', action],
    { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || '缓存管理失败');
  const info = JSON.parse(result.stdout);
  info.desktop = await manageTests(action);
  if (process.argv.includes('--json')) return console.log(JSON.stringify(info));
  console.log('同源共享目录：' + cache);
  console.log('当前工作树：' + root);
  const labels = { frontend:'网页',application:'应用',backend:'后端',wheels:'离线依赖',tools:'工具与下载',
    running:'运行现场',failures:'失败现场',debug:'手动保留' };
  for (const [group, title] of [['build','共享构建'],['desktop','桌面测试'],['python','后端测试']]) {
    for (const [name, row] of Object.entries(info[group])) {
      console.log(title + ' · ' + labels[name], row.count + ' 项', (row.bytes/1048576).toFixed(2) + ' MiB',
        row.active ? '使用中 ' + row.active : '');
    }
  }
  console.log('共享构建上限 ' + info.limit / 1073741824 + ' GiB。工具、调试现场、使用中的数据和发行包不会被清理。');
}

main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
