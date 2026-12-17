"""Synchronous bounded JSONL journals. Each append closes its own handle."""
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

from core.redact import redact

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


class Journal:
    def __init__(self, system_limit=10 * 1024**2, task_limit=100_000_000):
        base = os.getenv('YAB_LOG_ROOT') or os.getenv('YAB_DATA_DIR') or os.getenv('YAB_CONFIG_DIR') or 'config'
        self.directory = Path(base).absolute() / 'logs'
        self.launch = uuid4().hex
        self.limits = {'system': system_limit, 'tasks': task_limit}
        self.first_task = True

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

    def event(self, level, message, config=None, run_id=None):
        group = 'system' if config is None else 'tasks'
        try:
            entry = dict(t=time.time(), l=level, m=redact(message), launch=self.launch)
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
            with _LOCK:
                self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
                path = self._path(group)
                size = _file(path)
                if group == 'tasks' and self.first_task:
                    self._rotate(group, 10)
                    self.first_task = False
                elif size + len(line) > limit:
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
            for line in lines[-500:]:
                try:
                    item = json.loads(line)
                    t, level, msg = item['t'], item['l'], item['m']
                    if (type(t) in (int, float) and 0 < t < 1e11 and math.isfinite(t)
                            and type(level) is int and level in range(1, 5) and isinstance(msg, str)):
                        msg.encode('utf8')  # Invalid surrogate escapes must not break the response.
                        entries.append(dict(t=t, l=level, m=redact(msg)))
                except (ValueError, KeyError, TypeError, RecursionError):
                    continue
        return sorted(entries, key=lambda row: row['t'])[-500:]

    def failure(self, error):
        # No source lines, locals, repr of async contexts, or raw exception payloads.
        stack = traceback.extract_tb(error.__traceback__)
        frames = [f'{Path(frame.filename).name}:{frame.lineno} {frame.name}' for frame in stack[-24:]]
        self.event(4, '\n'.join([type(error).__name__, *frames]))


class SafeFormatter(logging.Formatter):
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
