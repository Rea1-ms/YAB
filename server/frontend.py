"""Build the source checkout's WebUI, reusing packaged assets when present."""

import argparse
import re
import shutil
import subprocess
from pathlib import Path

from core.distribution import is_distribution

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _supports_node(version, major):
    return re.fullmatch(rf'v?{major}\.\d+\.\d+', version.strip()) is not None


def frontend_inputs(webapp):
    inputs = [webapp / name for name in ('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'index.html', 'build.mjs',
                                         'vite.config.ts', 'svelte.config.js', 'tsconfig.json')]
    inputs.extend((webapp / 'src').rglob('*'))
    inputs.extend((webapp / 'public').rglob('*'))
    return inputs


def ensure_frontend(root=None, force=False, destination=None):
    root = Path(root) if root is not None else PROJECT_ROOT
    webapp = root / 'webapp'
    index = (destination if destination is not None else webapp / 'dist') / 'index.html'
    if is_distribution(root):
        if not index.is_file():
            raise RuntimeError('发行包缺少网页资源，请重新下载完整发行包')
        return
    inputs = frontend_inputs(webapp)
    if (not force and index.is_file()
            and all(path.stat().st_mtime <= index.stat().st_mtime for path in inputs if path.is_file())):
        return
    if not (webapp / 'package.json').is_file():
        raise RuntimeError('缺少网页源文件，请使用完整源码或发行包')
    major = int((PROJECT_ROOT / '.node-version').read_text(encoding='ascii'))
    node = shutil.which('node')
    if not node:
        raise RuntimeError(f'源码启动需要 Node.js {major}（网页构建运行环境），请安装后重新打开终端')
    version = subprocess.check_output([node, '--version'], text=True).strip()
    if not _supports_node(version, major):
        raise RuntimeError(f'当前 Node.js 版本为 {version}，请使用 Node.js {major} 构建网页')
    pnpm = shutil.which('pnpm')
    if not pnpm:
        raise RuntimeError('源码启动需要 pnpm（前端依赖管理工具），请安装后重新打开终端，版本可自行选择')
    print('正在使用本机环境准备网页界面，首次启动需要下载前端依赖……', flush=True)
    build_args = ['run', 'build', '--emptyOutDir', 'false']
    if destination is not None:
        build_args += ['--outDir', str(destination)]
    elif force:
        build_args = ['exec', 'vite', 'build', '--emptyOutDir', 'false']
    for args in (['install', '--frozen-lockfile'], build_args):
        subprocess.run([pnpm] + args, cwd=webapp, check=True)
    if not index.is_file():
        raise RuntimeError('网页构建没有生成首页')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='准备 YAB 网页资源')
    parser.add_argument('--force', action='store_true', help='重新构建网页资源')
    ensure_frontend(force=parser.parse_args().force)
