"""Concurrency and retention use genuine child processes and private build inputs."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import psutil

from desktop.build_cache import prepare_frontend
from desktop.cache_store import cached_output, manage_builds, shared_cache
from develop_tools.test_output import new_test_directory

CHILD = '''
from pathlib import Path
import sys
from desktop.cache_store import cached_output
root = Path(sys.argv[1])
def build(out):
    out.mkdir()
    (root / 'started').open('x').close()
    print('building', flush=True)
    input()
    (out / 'index.html').write_text('shared')
result = cached_output(root/'build/frontend', lambda: 'c'*64, 'index.html', build)
print('reading ' + (result/'index.html').read_text(), flush=True)
input()
'''


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.root = new_test_directory(self, 'cache-').resolve()
        self.parent = self.root / 'build/frontend'

    def test_active_build_and_reader_are_protected_across_processes(self):
        def start():
            child = subprocess.Popen([sys.executable, '-B', '-c', CHILD, str(self.root)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            self.addCleanup(child.__exit__, None, None, None)
            self.addCleanup(child.kill)
            assert child.stdout and child.stdin
            return child

        first = start()
        self.assertEqual(first.stdout.readline().strip(), 'building')
        self.assertEqual(manage_builds(self.root, 'clean')['frontend']['active'], 1)
        peer = start()
        print(file=first.stdin, flush=True)
        self.assertEqual(first.stdout.readline().strip(), 'reading shared')
        self.assertEqual((self.parent / ('c' * 64) / 'data/index.html').read_text(), 'shared')
        peer.stdout.readline()
        self.assertEqual(peer.stdout.readline().strip(), 'reading shared')
        print(file=first.stdin, flush=True)
        self.assertEqual(first.wait(10), 0)
        self.assertEqual(manage_builds(self.root, 'clean')['frontend']['active'], 1)
        peer.kill()
        peer.wait(10)
        self.assertEqual(manage_builds(self.root, 'clean')['frontend']['count'], 0)

    def test_dead_writer_recovery(self):
        with subprocess.Popen([sys.executable, '-B', '-c', CHILD, str(self.root)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
            assert child.stdout
            self.assertEqual(child.stdout.readline().strip(), 'building')
            child.kill()
        self.assertEqual(manage_builds(self.root, 'prune')['frontend']['count'], 0)
        self.assertFalse((self.parent / ('c' * 64)).exists())

    def test_lru_limit_and_unowned_files(self):
        def make(key):
            def build(folder):
                folder.mkdir()
                (folder / 'index').write_text(key)
            return cached_output(self.parent, lambda: key * 64, 'index', build)

        with patch('desktop.cache_store.psutil.Process') as process:
            process.return_value.pid = 999999
            process.return_value.create_time.return_value = 1.0
            paths = [make(k) for k in 'abc']
        for n, folder in enumerate(paths):
            os.utime(folder.parent / '.ready', (n+1, n+1))
        other = self.parent / ('f' * 64)
        other.mkdir()
        (other / 'mine').write_text('untouched')
        with patch('desktop.cache_store.psutil.Process', side_effect=psutil.NoSuchProcess(999999)):
            self.assertEqual(manage_builds(self.root, 'prune')['frontend']['count'], 2)
        self.assertFalse(paths[0].exists())
        self.assertEqual(manage_builds(self.root, 'prune', limit=1)['frontend']['bytes'], 1)
        self.assertTrue(paths[2].exists())
        manage_builds(self.root, 'clean')
        self.assertEqual((other / 'mine').read_text(), 'untouched')

    def test_integrity_and_racing_input(self):
        def build(path):
            path.mkdir()
            (path / 'index').write_text('entry')
            (path / 'chunk').write_text('original')
        def signature():
            return 'e' * 64
        output = cached_output(self.parent, signature, 'index', build)
        (output / 'chunk').write_text('modified')
        with self.assertRaises(RuntimeError):
            cached_output(self.parent, signature, 'index', build)
        with patch('desktop.cache_store._active', return_value=False):
            rebuilt = cached_output(self.parent, signature, 'index', build)
        self.assertEqual((rebuilt / 'chunk').read_text(), 'original')
        changed = iter(['d' * 64, 'f' * 64])
        with self.assertRaises(RuntimeError):
            cached_output(self.parent, lambda: next(changed), 'index', build)
        self.assertFalse((self.parent / ('d' * 64) / 'data').exists())

    def test_equivalent_worktrees_and_distinct_environments(self):
        if not shutil.which('git'):
            self.skipTest('Git required')
        root = self.root / 'main'
        subprocess.run(['git', 'init', '-q', str(root)], check=True)
        second = self.root / 'second'
        second.mkdir()
        # Independent worktree metadata points to the same common Git directory.
        admin = root / '.git/worktrees/second'
        admin.mkdir(parents=True)
        (admin / 'commondir').write_text('../..\n')
        (admin / 'HEAD').write_text('ref: refs/heads/second\n')
        (admin / 'gitdir').write_text(str(second / '.git')+'\n', encoding='utf8')
        (second / '.git').write_text('gitdir: '+str(admin)+'\n', encoding='utf8')
        self.assertEqual(shared_cache(root), shared_cache(second))
        def build(source, *, force, destination):
            self.assertTrue(force)
            destination.mkdir()
            (destination / 'index.html').write_text((source / 'webapp/index.html').read_text())
        def prepare(source, version='24'):
            with patch('desktop.build_cache.bundle.ROOT', source):
                return prepare_frontend(shared_cache(source), version)
        for source in (root, second):
            (source / 'webapp').mkdir()
            (source / 'webapp/index.html').write_text('A')
            (source / 'server').mkdir()
            (source / 'server/frontend.py').write_text('same')
        with patch('desktop.build_cache.ensure_frontend', side_effect=build) as builder:
            a = prepare(root)
            self.assertEqual(prepare(second), a)
            self.assertEqual(builder.call_count, 1)
            (second / 'webapp/index.html').write_text('B')
            self.assertEqual((prepare(second)/'index.html').read_text(), 'B')
            (second / 'webapp/index.html').write_text('A')
            self.assertEqual(prepare(second), a)
            self.assertNotEqual(prepare(root, '24.1'), a)
            with patch.dict(os.environ, VITE_TITLE='another'):
                self.assertNotEqual(prepare(second), a)
            self.assertEqual((a/'index.html').read_text(), 'A')

    def test_cli_clean_is_limited_to_this_repository(self):
        source = Path(__file__).resolve().parents[2]
        for name in ('desktop/cache.cjs', 'desktop/cache-root.cjs', 'desktop/cache_store.py',
                     'desktop/test/test-scratch.cjs', 'develop_tools/test_output.py'):
            destination = self.root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / name, destination)
        (self.root / 'desktop/package.json').write_text((source / 'desktop/package.json').read_text('utf8'), encoding='utf8')
        cache = shared_cache(self.root)
        release = self.root / 'desktop/release/preserved.exe'
        release.parent.mkdir()
        release.write_bytes(b'keep')
        def build(pending):
            pending.mkdir()
            (pending / 'index').write_bytes(b'cache')
        output = cached_output(cache / 'build/frontend', lambda: 'a' * 64, 'index', build)
        def command(action):
            env = dict(os.environ, BAAS_PYTHON=sys.executable, PYTHONPATH=str(self.root))
            return json.loads(subprocess.check_output(['node', 'desktop/cache.cjs', action, '--json'],
                                                      cwd=self.root, env=env, text=True))
        self.assertEqual(command('status')['build']['frontend']['bytes'], 5)
        self.assertEqual(command('prune')['build']['frontend']['count'], 1)
        self.assertEqual(command('clean')['build']['frontend']['active'], 1)
        self.assertEqual((output / 'index').read_bytes(), b'cache')
        self.assertEqual(release.read_bytes(), b'keep')

    def test_links_never_redirect_cleanup(self):
        foreign = self.root / 'foreign'
        foreign.mkdir()
        (foreign / 'important').write_text('safe')
        self.parent.mkdir(parents=True)
        link = self.parent / hashlib.sha256(b'link').hexdigest()
        if os.name == 'nt':
            subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(foreign)], check=True, capture_output=True)
        else:
            link.symlink_to(foreign, target_is_directory=True)
        manage_builds(self.root, 'clean')
        self.assertEqual((foreign / 'important').read_text(), 'safe')
