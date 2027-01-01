'use strict';

const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { configureToolCache } = require('../cache-root.cjs');
const { prune } = require('./test-scratch.cjs');

function main() {
  configureToolCache();
  const args = process.argv.slice(2);
  const files = args.includes('--web') ? ['test/web-*.test.cjs', 'test/config-navigation.test.cjs']
    : args.includes('--nsis') ? ['test/installer.test.cjs', 'test/uninstall-navigation.test.cjs']
      : ['test/*.test.cjs'];
  const options = args.filter(option => !['--web', '--nsis', '--keep', '--'].includes(option));
  process.env.YAB_TEST_RUN_ID = randomUUID();
  if (args.includes('--keep')) process.env.YAB_KEEP_TEST_SCRATCH = '1';
  prune();
  try {
    const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...options, ...files],
      { cwd: require('node:path').dirname(__dirname), stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    prune();
  }
}

main();
