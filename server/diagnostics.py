"""Synchronous bounded JSONL journals. Each append closes its own handle."""
from contextlib import contextmanager
import json
import logging
import math
import os
from pathlib import Path
import stat
import sys
import threading
import time
import traceback
from uuid import uuid4

from core.redact import Redactor, redact

_LOCK = threading.RLock()


def _file(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return 0
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
            getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise OSError('unsafe journal')
    return info.st_size


def _open(path, mode):
    _file(path)
    def opener(name, flags):
        fd = os.open(name, flags | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        try:
            if not os.path.samestat(path.lstat(), os.fstat(fd)) or os.fstat(fd).st_nlink != 1:
                raise OSError('journal changed')
            return fd
        except BaseException:
            os.close(fd)
            raise
    return open(path, mode, opener=opener)


@contextmanager
def _writer_lock(directory):
    """Serialize rotation and append across backend processes sharing one root."""
    with _LOCK, _open(directory / '.writer.lock', 'a+b') as guard:
        if os.name == 'nt':
            import msvcrt
            guard.seek(0)
            msvcrt.locking(guard.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(guard.fileno(), fcntl.LOCK_EX)
        # Closing the descriptor releases the lock, including on exceptional exits.
        yield


class Journal:
    def __init__(self, system_limit=10 * 1024**2, task_limit=100_000_000):
        base = os.getenv('YAB_LOG_ROOT') or os.getenv('YAB_DATA_DIR') or os.getenv('YAB_CONFIG_DIR') or '.'
        self.directory = Path(base).absolute() / 'logs'
        self.launch = uuid4().hex
        self.limits = {'system': system_limit, 'tasks': task_limit}
        self.task_slot = None
        self.filters = {}

    def _path(self, group, index=0):
        root = self.directory
        if root.resolve() != root.parent.resolve() / 'logs':
            raise OSError('unsafe log directory')
        suffix = f'.{index}' if index else ''
        return root / f'yab-{group}{suffix}.jsonl'

    def _rotate(self, group, count):
        paths = [self._path(group, i) for i in range(count)]
        for path in paths:
            _file(path)
        for i in range(count - 1, 0, -1):
            if paths[i-1].exists():
                paths[i-1].replace(paths[i])

    def _task_path(self):
        # A different process may have rotated our file since our last write.
        # Check the saved slot first. Never append to a different launch.
        if self.task_slot is not None:
            for i in dict.fromkeys([self.task_slot, *range(10)]):
                path = self._path('tasks', i)
                if not _file(path):
                    continue
                with _open(path, 'rb') as stream:
                    first = stream.readline(131072)
                try:
                    if json.loads(first)['launch'] == self.launch:
                        self.task_slot = i
                        return path
                except (ValueError, KeyError, TypeError, RecursionError):
                    continue
        self._rotate('tasks', 10)
        self.task_slot = 0
        return self._path('tasks')

    def event(self, level, message, config=None, run_id=None):
        group = 'system' if config is None else 'tasks'
        try:
            clean = self.filters.setdefault(config, Redactor())(message)
            entry = dict(t=time.time(), l=level, m=clean, launch=self.launch, id=uuid4().hex)
            if config is not None:
                entry.update(config=redact(config), run_id=redact(run_id) if run_id else None)
            limit = self.limits[group]
            while True:
                line = (json.dumps(entry, ensure_ascii=False) + '\n').encode('utf8', 'replace')
                if len(line) <= limit:
                    break
                if not entry['m']:
                    return
                entry['m'] = entry['m'][len(entry['m']) // 2 + 1:]
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            path = self._path(group)
            with _writer_lock(self.directory):
                if group == 'tasks':
                    path = self._task_path()
                size = _file(path)
                if size + len(line) > limit:
                    if group == 'system':
                        self._rotate(group, 5)
                    else:
                        # Keep complete recent records, leaving headroom for new writes.
                        with _open(path, 'r+b') as stream:
                            stream.seek(max(0, size - (limit - len(line)) // 2))
                            stream.readline()
                            tail = stream.read()
                            stream.seek(0)
                            stream.write(tail + line)
                            stream.truncate()
                        return
                with _open(path, 'ab') as stream:
                    stream.write(line)
        except (OSError, ValueError, RuntimeError):
            pass  # Diagnostics must never stop scheduling or log recursively.

    def tail(self):
        entries = []
        for group in ('system', 'desktop'):
            try:
                with _LOCK, _open(self._path(group), 'rb') as stream:
                    offset = max(0, stream.seek(0, 2) - 131072)
                    stream.seek(offset)
                    lines = stream.read(131072).splitlines()[int(bool(offset)):]
            except (OSError, RuntimeError):
                continue
            filters = {}
            latest = 0
            for line in lines:
                try:
                    item = json.loads(line)
                    t, level, msg = item['t'], item['l'], item['m']
                    if (type(t) in (int, float) and 0 < t < 1e11 and math.isfinite(t)
                            and type(level) is int and level in range(1, 5) and isinstance(msg, str)):
                        msg.encode('utf8')  # Invalid surrogate escapes must not break the response.
                        source = msg.partition('] ')[0] if group == 'desktop' else ''
                        if source in ('[stdout', '[stderr', '[setup', '[desktop'):
                            clean = filters.setdefault(source, Redactor())(msg[len(source) + 2:])
                            clean = source + '] ' + clean
                        else:
                            clean = filters.setdefault('', Redactor())(msg)
                        row = dict(t=t, l=level, m=clean)
                        identity = item.get('id')
                        if isinstance(identity, str) and len(identity) == 32 and all(
                                ch in '0123456789abcdef' for ch in identity):
                            row['id'] = identity
                        # Preserve per-file append order across clock corrections.
                        latest = max(latest, t)
                        entries.append((latest, row))
                except (ValueError, KeyError, TypeError, RecursionError):
                    continue
        return [row for _, row in sorted(entries, key=lambda pair: pair[0])[-500:]]

    def failure(self, error):
        # No source lines, locals, repr of async contexts, or raw exception payloads.
        stack = traceback.extract_tb(error.__traceback__)
        frames = [f'{Path(frame.filename).name}:{frame.lineno} {frame.name}' for frame in stack[-24:]]
        self.event(4, '\n'.join([type(error).__name__, *frames]))


class SafeFormatter(logging.Formatter):
    def __init__(self, *, use_colors: bool = False):
        # Uvicorn passes this flag even when disabled. Always format as plain text.
        super().__init__()

    def format(self, record):
        return redact(super().format(record))

    def formatException(self, info):
        return info[0].__name__


def install(journal):
    def report(kind, value, tb):
        journal.failure(value)
        if sys.stderr:
            print(redact(kind.__name__), file=sys.stderr)
    sys.excepthook = report
    threading.excepthook = lambda args: report(args.exc_type, args.exc_value, args.exc_traceback)
    sys.unraisablehook = lambda args: journal.failure(args.exc_value) if args.exc_value else None
