"""Exercise cleanup against temporary worktrees, never real reports or caches."""

import io
import json
import os
import subprocess
import sys
import time
import unittest
from contextlib import redirect_stderr
from contextvars import Context
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from develop_tools import test_output as output


def link_directory(target, link):
    if os.name == 'nt':
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


class TestOutputRetention(unittest.TestCase):
    def setUp(self):
        self.project = Path(__file__).resolve().parents[2]
        cache = output.ROOT / '.cache'
        output._directory(cache, create=True)
        tree = TemporaryDirectory(dir=cache)
        self.addCleanup(tree.cleanup)
        self.root = Path(tree.name)
        self.tests = self.root / '.cache/tests/python'
        for guard in (patch.object(output, 'ROOT', self.root), patch.dict(os.environ, YAB_KEEP_TEST_SCRATCH='0')):
            guard.start()
            self.addCleanup(guard.stop)

    def test_status_is_read_only_and_clean_protects_live_debug_and_other_worktrees(self):
        self.assertEqual(output.manage_tests('status')['running'], {'count': 0, 'bytes': 0})
        self.assertFalse(self.tests.exists())
        active = output.ScratchRun()
        (active.path / 'trace').write_bytes(b'active')
        with patch.dict(os.environ, YAB_KEEP_TEST_SCRATCH='1'):
            debug = output.ScratchRun().finish(True)
        (debug / 'trace').write_bytes(b'debug')
        failure = output.ScratchRun().finish(False)
        other = self.root / 'other-worktree'
        other.mkdir()
        with patch.object(output, 'ROOT', other):
            self.assertEqual(output.manage_tests('clean')['failures']['count'], 0)
        self.assertTrue(failure.is_dir())
        stats = json.loads(json.dumps(output.manage_tests('clean')))
        self.assertEqual(stats['running']['count'], 1)
        self.assertEqual(stats['debug']['count'], 1)
        self.assertEqual(stats['failures'], {'count': 0, 'bytes': 0})
        self.assertFalse(failure.exists())
        self.assertEqual((debug / 'trace').read_bytes(), b'debug')
        self.assertEqual((active.path / 'trace').read_bytes(), b'active')
        self.assertEqual(stats['running']['bytes'], sum(p.stat().st_size for p in active.path.iterdir()))
        active.finish(True)
        self.assertFalse(active.path.exists())

    def test_prunes_by_completion_age_and_count(self):
        recent = []
        now = time.time()
        for index in range(4):
            failed = output.ScratchRun().finish(False)
            recent.append(failed)
            completed = now - 60 + index
            os.utime(failed / output._MARKER, (completed, completed))
        self.assertEqual(set((self.tests / 'failures').iterdir()), set(recent[1:]))
        old = now - output.RETENTION_SECONDS - 1
        os.utime(recent[1] / output._MARKER, (old, old))
        self.assertEqual(output.manage_tests('status')['failures']['count'], 3)
        self.assertEqual(output.manage_tests('prune')['failures']['count'], 2)
        self.assertEqual(set((self.tests / 'failures').iterdir()), set(recent[2:]))

    def test_next_run_reclaims_only_exited_processes(self):
        code = '''
import sys
from pathlib import Path
from develop_tools import test_output as output
output.ROOT = Path(sys.argv[1])
run = output.ScratchRun()
print(run.path.name, flush=True)
sys.stdin.read()
'''
        with subprocess.Popen([sys.executable, '-B', '-c', code, str(self.root)], cwd=self.project,
                              text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            name = child.stdout.readline().strip()
            try:
                self.assertTrue(name)
                orphan = self.tests / 'running' / name
                self.assertEqual(output.manage_tests('clean')['running']['count'], 1)
                self.assertTrue(orphan.is_dir())
            finally:
                child.communicate(timeout=10)
        self.assertTrue(orphan.is_dir())
        output.ScratchRun().finish(True)
        self.assertFalse(orphan.exists())

    def test_history_unmarked_and_mismatched_directories_are_never_owned(self):
        failed = output.ScratchRun().finish(False)
        paths = [self.root / 'develop_tools/out/results/offline-tests/run-old',
                 self.root / '.cache/test-results/offline-tests/run-old', self.root / 'releases',
                 failed.parent / ('run-1-' + 'a' * 32), failed.parent / ('run-1-' + 'b' * 32)]
        for path in paths:
            path.mkdir(parents=True)
            (path / 'user-data').write_bytes(b'keep')
            (path / '.complete').touch()
        (paths[-1] / output._MARKER).write_bytes((failed / output._MARKER).read_bytes())
        with self.assertRaises(ValueError):
            output.output_directory(failed / 'baseline')
        output.manage_tests('clean')
        self.assertFalse(failed.exists())
        for path in paths:
            self.assertEqual((path / 'user-data').read_bytes(), b'keep')

    def test_links_are_never_followed_by_status_or_cleanup(self):
        user = self.root / 'user'
        user.mkdir()
        (user / 'data').write_bytes(b'private' * 100)
        failed = output.ScratchRun().finish(False)
        link_directory(user, failed / 'nested')
        before = output.manage_tests('status')
        self.assertEqual(before['failures']['bytes'], (failed / output._MARKER).stat().st_size)
        output.manage_tests('clean')
        self.assertFalse(failed.exists())
        self.assertEqual((user / 'data').read_bytes(), b'private' * 100)
        failed = output.ScratchRun().finish(False)
        moved = user / 'moved'
        failed.rename(moved)
        link_directory(moved, failed)
        self.assertEqual(output.manage_tests('clean')['failures']['count'], 0)
        self.assertTrue((moved / output._MARKER).is_file())
        self.assertEqual((user / 'data').read_bytes(), b'private' * 100)
        linked = self.root / 'linked'
        link_directory(user, linked)
        with self.assertRaises(ValueError):
            output.output_directory(linked / 'report')
        self.assertFalse((user / 'report').exists())
        nested = self.root / 'worktree'
        nested.mkdir()
        link_directory(user, nested / '.cache')
        with patch.object(output, 'ROOT', nested), self.assertRaises(ValueError):
            output.ScratchRun()
        self.assertFalse((user / 'tests').exists())

    def test_unittest_failure_collects_all_case_directories(self):
        class Failure(unittest.TestCase):
            def runTest(self):
                for name in ('one', 'two'):
                    (output.new_test_directory(self, 'test-') / 'data').write_bytes(name.encode())
                with self.subTest(name='controlled'):
                    self.fail('intentional')

        with redirect_stderr(io.StringIO()):
            self.assertFalse(Context().run(Failure().run).wasSuccessful())
        failure, = (self.tests / 'failures').iterdir()
        self.assertEqual({p.read_bytes() for p in failure.glob('*/data')}, {b'one', b'two'})
