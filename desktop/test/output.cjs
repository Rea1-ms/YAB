'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { after } = require('node:test');
require('../cache-root.cjs').configureToolCache();
const { describeFailure } = require('../diagnostics.cjs');
const { createRun, finishRun, manageTests, prune } = require('./test-scratch.cjs');

const reports = new Map();
let directory;

// Node 24 sets the final test-file exit code after the root `after` hook.
// Exit callbacks are synchronous, including when this file runs without run.cjs.
function finish(code) {
  if (!code) return finishRun(directory);
  const cases = [];
  for (const [name, item] of reports) {
    if (item.context?.passed) {
      reports.delete(name);
      continue;
    }
    const error = item.context?.error;
    cases.push({ name, error: error && describeFailure(error.cause ?? error) });
  }
  const destination = finishRun(directory, relative => {
    const [name, ...parts] = relative.split(path.sep);
    return reports.get(name)?.patterns.some(pattern => path.matchesGlob(parts.join('/'), pattern));
  }, { code, cases });
  console.error('桌面回归失败现场：' + destination);
  prune();
}

function scratchDirectory(prefix, patterns) {
  if (!/^[\w-]+$/.test(prefix)) throw new Error('无效的测试目录前缀');
  if (!directory) {
    prune();
    const keep = process.env.YAB_KEEP_TEST_SCRATCH === '1' || process.argv.includes('--keep');
    directory = createRun(keep);
    if (keep) console.log('保留桌面回归临时目录：' + directory);
    else process.once('exit', finish);
  }
  const scratch = fs.mkdtempSync(path.join(directory, prefix));
  reports.set(path.basename(scratch), { patterns });
  return scratch;
}

function testDirectories(reportPatterns = []) {
  return async prefix => {
    const scratch = scratchDirectory(prefix, reportPatterns);
    const item = reports.get(path.basename(scratch));
    // Bind to the current test, including when several tests run concurrently.
    after(context => { item.context = context; });
    return scratch;
  };
}

module.exports = { manageTests, scratchDirectory, testDirectories };
