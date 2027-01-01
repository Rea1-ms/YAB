"""Worktree-independent, immutable build entries with process-scoped readers."""

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path

import psutil

KINDS = ('frontend', 'application', 'backend', 'wheels')
LIMIT = 8 * 1024 ** 3
KEY = re.compile('[a-f0-9]{64}')


def shared_cache(root: Path) -> Path:
    base = root / '.cache'
    if (root / '.git').exists() and shutil.which('git'):
        result = subprocess.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
                                cwd=root, capture_output=True, text=True, encoding='utf-8', check=False)
        if not result.returncode:
            base = Path(result.stdout.strip())
    return base / 'yab-cache' / 'v1'


def local_directory(path):
    if path.resolve() != path.absolute():
        raise ValueError(f'缓存目录不能经过链接：{path}')
    return path


def _plain(path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
            getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError(f'缓存文件必须是独立的普通文件：{path}')
    return info


@contextmanager
def _lock(path, *, wait=True):
    # Opening/closing entry locks and removing entries are serialized by the registry.
    # The (potentially long) actual build only holds its own key lock.
    if os.path.lexists(path):
        _plain(path)
    with path.open('a+b') as stream:
        if os.name == 'nt':
            import msvcrt
            def acquire():
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            def acquire():
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        while True:
            try:
                acquire()
                break
            except (PermissionError, BlockingIOError):
                if not wait:
                    yield False
                    return
                time.sleep(0.05)
        yield True


def _owned(entry):
    try:
        local_directory(entry)
        owner = entry / '.yab-entry'
        _plain(owner)
        return owner.read_text('ascii') == entry.name
    except (OSError, ValueError):
        return False


@contextmanager
def _building(entry):
    local_directory(entry.parent).mkdir(parents=True, exist_ok=True)
    with ExitStack() as held:
        while True:
            with _lock(entry.parent.parent / '.registry'):
                if not os.path.lexists(entry):
                    entry.mkdir()
                    (entry / '.yab-entry').write_text(entry.name, encoding='ascii')
                elif not _owned(entry):
                    raise ValueError(f'拒绝接管未知缓存目录：{entry}')
                if held.enter_context(_lock(entry / '.lock', wait=False)):
                    break
                held.close()
            time.sleep(0.1)
        yield


def _tree(path):
    """Hash names and bytes, including non-entrypoint chunks. Never traverse links."""
    local_directory(path)
    if not path.is_dir():
        raise ValueError(f'缺少构建目录：{path}')
    digest = hashlib.sha256()
    size = 0
    def fail(error):
        raise error
    for directory, dirs, files in os.walk(path, onerror=fail):
        dirs.sort()
        parent = Path(directory)
        for name in dirs:
            info = (parent / name).lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError(f'构建产物包含目录链接：{parent / name}')
        for name in sorted(files):
            file = parent / name
            length = _plain(file).st_size
            size += length
            digest.update(file.relative_to(path).as_posix().encode('utf8') + b'\0')
            digest.update(length.to_bytes(8, 'big'))
            with file.open('rb') as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(chunk)
    return {'bytes': size, 'digest': digest.hexdigest()}


def _metadata(entry):
    try:
        file = entry / '.ready'
        info = _plain(file)
        data = json.loads(file.read_text('utf8'))
        if isinstance(data, dict) and isinstance(data.get('bytes'), int) and data['bytes'] >= 0:
            return data, info.st_mtime_ns
    except (OSError, ValueError):
        pass
    return None, 0


def _active(entry, *, prune):
    # PID alone is unsafe after a reboot or PID reuse.
    active = False
    for lease in entry.glob('.reader-*'):
        try:
            _plain(lease)
            pid = int(lease.name[len('.reader-'):])
            if psutil.Process(pid).create_time() == float(lease.read_text('ascii')):
                active = True
                continue
        except psutil.NoSuchProcess:
            pass
        except (psutil.AccessDenied, OSError, ValueError):
            return True
        if prune:
            lease.unlink()
    return active


def _remove(path):
    if os.path.lexists(path):
        # Only owned build directories are eligible. rmtree does not follow nested
        # symlinks or Windows junctions. Reject a substituted root as well.
        shutil.rmtree(local_directory(path))


def cached_output(parent, signature, marker, build, *, owner_pid=None):
    key = signature()
    if not KEY.fullmatch(key) or parent.name not in KINDS:
        raise ValueError('无效的构建缓存标识')
    entry = parent / key
    output = entry / 'data'
    # The producer may still be packaging inputs if its Node parent is interrupted.
    readers = [psutil.Process()]
    if owner_pid and owner_pid != os.getpid():
        readers.append(psutil.Process(owner_pid))
    with _building(entry):
        active = _active(entry, prune=True)
        metadata, _ = _metadata(entry)
        if metadata and (output / marker).is_file() and metadata == _tree(output):
            print(f'复用构建产物：{output}', flush=True)
        else:
            if active:
                raise RuntimeError(f'缓存不完整且仍在使用：{entry}')
            pending = entry / 'pending'
            _remove(pending)
            try:
                build(pending)
                if not (pending / marker).is_file() or signature() != key:
                    raise RuntimeError(f'构建期间输入发生变化或产物不完整：{pending}')
                metadata = _tree(pending)
                (entry / '.ready').unlink(missing_ok=True)
                _remove(output)
                pending.rename(output)
                with (entry / '.ready').open('x', encoding='ascii') as handle:
                    json.dump(metadata, handle)
            finally:
                _remove(pending)
        for process in readers:
            lease = entry / f'.reader-{process.pid}'
            if not lease.exists():
                with lease.open('x', encoding='ascii') as handle:
                    handle.write(str(process.create_time()))
        os.utime(entry / '.ready')
    return output


def manage_builds(cache, action, limit=LIMIT):
    """Keep the two most recently used versions per kind, then apply a global byte limit."""
    if action not in ('status', 'prune', 'clean'):
        raise ValueError(action)
    root = local_directory(cache / 'build')
    totals = {kind: {'count': 0, 'bytes': 0, 'active': 0} for kind in KINDS}
    if not root.exists():
        return totals
    with _lock(root / '.registry'):
        candidates = []
        for kind in KINDS:
            folder = local_directory(root / kind)
            if not folder.is_dir():
                continue
            for entry in folder.iterdir():
                if not KEY.fullmatch(entry.name) or not _owned(entry):
                    continue
                with _lock(entry / '.lock', wait=False) as locked:
                    busy = not locked or _active(entry, prune=action != 'status')
                    data, used = _metadata(entry)
                    size = data['bytes'] if data else 0
                    candidates.append((used, entry, busy, size))
        reserved = sum(size for _, _, busy, size in candidates if busy)
        for used, entry, busy, size in sorted(candidates, reverse=True):
            group = totals[entry.parent.name]
            evict = action == 'clean' or not used or group['count'] >= 2 or reserved + size > limit
            if action != 'status' and evict and not busy:
                _remove(entry)
                continue
            group['count'] += 1
            group['bytes'] += size
            group['active'] += int(busy)
            if not busy:
                reserved += size
    return totals


def _tools(folder):
    size = 0
    count = 0
    if local_directory(folder).is_dir():
        for directory, dirs, files in os.walk(folder):
            parent = Path(directory)
            dirs[:] = [name for name in dirs if (parent / name).resolve() == parent / name]
            if parent == folder:
                count = len(dirs)
            for name in files:
                try:
                    size += (parent / name).lstat().st_size
                except FileNotFoundError:
                    continue
    return {'count': count, 'bytes': size}


def main():
    from develop_tools.test_output import manage_tests

    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('status', 'prune', 'clean'))
    args = parser.parse_args()
    cache = shared_cache(Path(__file__).resolve().parents[1])
    builds = manage_builds(cache, args.action)
    builds['tools'] = _tools(cache / 'tools')
    print(json.dumps({'build': builds, 'limit': LIMIT, 'python': manage_tests(args.action)}))


if __name__ == '__main__':
    main()
