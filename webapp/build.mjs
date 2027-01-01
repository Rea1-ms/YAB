import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// Docker 的独立前端阶段没有 Python。自定义参数及缓存生产者直接走 Vite。
const args = process.argv.slice(2);
const normal = !args.length || (args.length === 2 && args[0] === '--emptyOutDir' && args[1] === 'false');
const require = createRequire(import.meta.url);
const project = normal && existsSync('../desktop/cache-root.cjs') && require('../desktop/cache-root.cjs');
if (project && existsSync(project.python) && project.commonDir) {
  const { prepareBuildInput } = require('../desktop/build-inputs.cjs');
  const source = await prepareBuildInput('frontend');
  const dist = join(await realpath('.'), 'dist');
  await mkdir(dist, { recursive: true });
  // 复制到本地可修改目录，保留既有资源，不允许跟随指向工作树之外的链接。
  await cp(source, dist, {
    recursive: true,
    async filter(_, dest) {
      const previous = await lstat(dest).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (previous?.isSymbolicLink() || (previous?.isFile() && previous.nlink !== 1)) {
        throw new Error('网页输出目录包含链接：' + dest);
      }
      return true;
    },
  });
} else {
  process.argv.splice(2, 0, 'build');
  await import('./node_modules/vite/bin/vite.js');
}
