"""Worktree-local scratch space for Python tests and offline reports."""

import argparse
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import time
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parent.parent
RETENTION_SECONDS = 7 * 24 * 60 * 60
_TESTS = Path('.cache/tests/python')
_NAME = re.compile(r'run-([1-9][0-9]{0,9})-[0-9a-f]{32}')
_MARKER = '.yab-python-test'
_current = ContextVar('python_test_run', default=None)


def _linked(info):
    return stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT


def _directory(path, *, create=False):
    """Check each component before descending, including Windows junctions."""
    current = ROOT
    for part in path.relative_to(ROOT).parts:
        current /= part
        try:
            info = current.lstat()
        except FileNotFoundError:
            if not create:
                return False
            current.mkdir(exist_ok=True)
            info = current.lstat()
        if _linked(info) or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f'测试目录不可使用链接或普通文件：{current}')
    return True


def output_directory(value):
    """Explicit reports are user data and must stay outside the managed runs."""
    path = Path(os.path.abspath(value))
    if not path.is_relative_to(ROOT) or path.is_relative_to(ROOT / _TESTS):
        raise ValueError('报告目录必须位于当前仓库内、测试缓存目录外')
    _directory(path.parent, create=True)
    path.mkdir()
    return path


def _owner(path):
    return f'YAB Python test v1 {path.name}\n'.encode('ascii')


def _owned(path):
    info = path.lstat()
    if _linked(info) or not stat.S_ISDIR(info.st_mode):
        return False
    marker = path / _MARKER
    info = marker.lstat()
    expected = _owner(path)
    return (stat.S_ISREG(info.st_mode) and not _linked(info) and info.st_nlink == 1
            and info.st_size == len(expected) and marker.read_bytes() == expected)


def _runs(group):
    parent = ROOT / _TESTS / group
    if not _directory(parent):
        return
    for path in parent.iterdir():
        match = _NAME.fullmatch(path.name)
        if not match:
            continue
        try:
            if _owned(path):
                yield path, int(match[1]), (path / _MARKER).lstat().st_mtime_ns
        except FileNotFoundError:
            # Unmarked directories are not ours. A concurrent run may also have finished.
            continue


def _exited(pid):
    # os.kill(pid, 0) terminates the process on Windows. Query a wait handle instead.
    if pid == os.getpid() or pid > 0x7fffffff:
        return False
    if os.name == 'nt':
        import _winapi
        try:
            handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
        except OSError as error:
            return error.winerror == 87  # ERROR_INVALID_PARAMETER: no process with this ID
        try:
            return _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_OBJECT_0
        finally:
            _winapi.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        pass
    return False


def _remove(path):
    try:
        if _owned(path):
            shutil.rmtree(path)
    except FileNotFoundError:
        # Another manager can prune the same expired run concurrently.
        return


def _prune(clean=False):
    for path, pid, _ in _runs('running'):
        if _exited(pid):
            _remove(path)
    cutoff = time.time_ns() - RETENTION_SECONDS * 10**9
    failures = sorted(_runs('failures'), key=lambda item: (item[2], item[0]), reverse=True)
    for index, (path, _, completed) in enumerate(failures):
        if clean or index >= 3 or completed <= cutoff:
            _remove(path)


def _size(path):
    size = 0
    with os.scandir(path) as entries:
        for entry in entries:
            try:
                info = entry.stat(follow_symlinks=False)
                if _linked(info):
                    continue
                if stat.S_ISDIR(info.st_mode):
                    size += _size(entry.path)
                elif stat.S_ISREG(info.st_mode):
                    size += info.st_size
            except FileNotFoundError:
                continue
    return size


def manage_tests(action: str):
    if action in ('prune', 'clean'):
        _prune(clean=action == 'clean')
    elif action != 'status':
        raise ValueError(f'未知测试缓存操作：{action}')
    result = {}
    for group in ('running', 'failures', 'debug'):
        count = size = 0
        for path, _, _ in _runs(group):
            try:
                size += _size(path)
                count += 1
            except FileNotFoundError:
                continue
        result[group] = {'count': count, 'bytes': size}
    return result


class ScratchRun:
    def __init__(self, keep=False):
        _prune()
        self.keep = keep or os.environ.get('YAB_KEEP_TEST_SCRATCH') == '1'
        parent = ROOT / _TESTS / ('debug' if self.keep else 'running')
        _directory(parent, create=True)
        self.path = parent / f'run-{os.getpid()}-{uuid4().hex}'
        self.path.mkdir()
        with (self.path / _MARKER).open('xb') as marker:
            marker.write(_owner(self.path))

    @contextmanager
    def collect(self):
        token = _current.set(self)
        try:
            yield
        finally:
            _current.reset(token)

    def finish(self, success):
        if not _directory(self.path.parent) or not _owned(self.path):
            raise ValueError(f'无法确认测试目录归属：{self.path}')
        if self.keep:
            return self.path
        if success:
            shutil.rmtree(self.path)
            return None
        parent = ROOT / _TESTS / 'failures'
        _directory(parent, create=True)
        (self.path / _MARKER).touch()
        self.path = self.path.rename(parent / self.path.name)
        _prune()
        return self.path


def _finish_case(test, run):
    # unittest runs cleanups before addSuccess, but failed tests and subtests are recorded.
    del test._scratch_run
    outcome = test._outcome
    if hasattr(outcome, 'errors'):  # Python 3.9/3.10
        failed = any(error for _, error in outcome.errors)
    else:
        result = outcome.result
        failed = any(case is test or getattr(case, 'test_case', None) is test
                     for entries in (result.errors, result.failures) for case, _ in entries)
    retained = run.finish(not failed)
    if retained:
        print(f'测试现场：{retained}', file=sys.stderr)


def new_test_directory(test, prefix):
    if not re.fullmatch(r'[A-Za-z0-9_-]+', prefix):
        raise ValueError('测试目录前缀不能包含路径')
    run = _current.get()
    if run is None:
        run = getattr(test, '_scratch_run', None)
        if run is None:
            run = test._scratch_run = ScratchRun()
            test.addCleanup(_finish_case, test, run)
    return Path(tempfile.mkdtemp(prefix=prefix, dir=run.path))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='管理当前工作树的 Python 测试缓存')
    parser.add_argument('action', choices=('status', 'prune', 'clean'), default='status', nargs='?')
    print(json.dumps(manage_tests(parser.parse_args().action)))
