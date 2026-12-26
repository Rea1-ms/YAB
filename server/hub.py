import asyncio
import json
import threading
import time
from collections import deque
from uuid import uuid4

from core.redact import Redactor, redact
from core.config.config_io import ConfigFileError
from server.diagnostics import LogRate


class Hub:
    """
    WebSocket topic hub, Alasio-style protocol:

    client -> server : {"t": topic, "o": "sub"|"unsub"|"rpc", "f": fn, "v": params, "i": rpc_id}
    server -> client : {"t": topic, "o": "full"|"add"|"set", "v": value}
                       {"t": topic, "i": rpc_id, "e": error|null, "r": result}

    Topic naming: global topics are plain names (`Meta`, `ConfigScan`),
    per-config topics are suffixed with the config dir (`Log:<config>`,
    `State:<config>`, `ConfigArg:<config>`, `EventConfig:<config>`).

    push()/log() are thread-safe: events are queued and flushed on the
    asyncio loop in batches.
    """

    LOG_BUFFER = 500

    def __init__(self):
        self.loop = None
        self.subs = {}  # ws -> set(topic)
        self.topics = {}  # topic -> set(ws)
        self.providers = {}  # prefix -> callable(config|None) -> full value
        self.rpc_handlers = {}  # (prefix, fn) -> callable(config|None, params) -> result
        self.journal = None
        self.run_id = lambda config: None
        self._log_lock = threading.RLock()
        self.log_cache = {}  # config -> deque[entry]
        self._log_filters = {}
        self._log_rates = {}
        self._log_outbox = {}
        self._log_seq = 0
        self._log_cutoff = {}  # (socket, topic) -> last sequence covered by full
        self._pending = []
        self._pending_lock = threading.Lock()
        self._flush_scheduled = False
        # Loop-owned send tails for topics whose pushes are complete snapshots.
        self._full_sends = {}  # (ws, topic) -> last scheduled send or None
        self._full_reads = {}  # subscription generation for asynchronous providers
        self._writes = {}  # ws -> unfinished sends, including unsubscribed topics

    # ---------- registration ----------

    def set_loop(self, loop):
        self.loop = loop

    def register_provider(self, prefix, fn):
        self.providers[prefix] = fn

    def register_rpc(self, prefix, fn, handler):
        self.rpc_handlers[(prefix, fn)] = handler

    # ---------- push (thread-safe) ----------

    def push(self, topic, op, value):
        with self._pending_lock:
            self._pending.append((topic, op, value))
            if self._flush_scheduled:
                return
            self._flush_scheduled = True
        self.loop.call_soon_threadsafe(self._flush)

    def push_full(self, topic):
        prefix, _, arg = topic.partition(':')
        provider = self.providers.get(prefix)
        if provider is None:
            return
        value = provider(arg or None)
        self.push(topic, 'full', value)

    def log(self, config, level, message):
        if config is None:
            if self.journal:
                self.journal.event(level, message)
            return
        run_id = self.run_id(config)
        with self._log_lock:
            message = self._log_filters.setdefault(config, Redactor())(message)
            if config not in self._log_rates:
                self._log_rates[config] = LogRate()
            notice, skip = self._log_rates[config].observe(level, message)
            if skip and not notice:
                return
            draining = config in self._log_outbox
            queue = self._log_outbox[config] if draining else deque()
            for severity, text in ((2, notice), (level, None if skip else message)):
                if text is None:
                    continue
                self._log_seq += 1
                entry = {'l': severity, 'm': text, 't': time.time(), 'seq': self._log_seq, 'id': uuid4().hex}
                self.log_cache.setdefault(config, deque(maxlen=self.LOG_BUFFER)).append(entry)
                queue.append((entry, run_id))
            # One producer drains this config in cache order, outside the lock.
            if draining:
                return
            self._log_outbox[config] = queue

        failure = None
        while True:
            with self._log_lock:
                if not queue:
                    del self._log_outbox[config]
                    break
                entry, run_id = queue.popleft()
            try:
                self.push(f'Log:{config}', 'add', entry)
            except Exception as exc:
                failure = exc
            if self.journal:
                try:
                    self.journal.event(entry['l'], entry['m'], config, run_id)
                except Exception as exc:
                    failure = exc
        if failure:
            raise failure

    def _flush(self):
        with self._pending_lock:
            batch, self._pending = self._pending, []
            self._flush_scheduled = False
        for topic, op, value in batch:
            self._broadcast(topic, op, value)

    def _broadcast(self, topic, op, value):
        msg = json.dumps({'t': topic, 'o': op, 'v': value}, ensure_ascii=False, default=str)
        for ws in list(self.topics.get(topic, ())):
            key = (ws, topic)
            if key in self._log_cutoff and op == 'add' and value.get('seq', float('inf')) <= self._log_cutoff[key]:
                continue
            if key in self._full_sends:
                self._queue_full(key, msg)
            else:
                self._send(ws, msg)

    def _queue_full(self, key, text):
        # A slow send cannot be overtaken by a later snapshot on this subscription.
        tail = self._send(key[0], text, self._full_sends[key])
        self._full_sends[key] = tail
        return tail

    def _send(self, ws, text, previous=None):
        async def _send():
            try:
                if previous is not None:
                    await asyncio.shield(previous)
                await ws.send_text(text)
            except Exception:
                self._drop(ws)

        task = asyncio.create_task(_send())
        pending = self._writes.setdefault(ws, set())
        pending.add(task)
        task.add_done_callback(pending.discard)
        return task

    def _drop(self, ws):
        self.disconnect(ws)

    # ---------- connection lifecycle (loop context) ----------

    def connect(self, ws):
        self.subs[ws] = set()

    def disconnect(self, ws):
        for task in self._writes.pop(ws, ()):
            if not task.done() and task is not asyncio.current_task(loop=task.get_loop()):
                task.cancel()
        for key in list(self._full_sends):
            if key[0] is ws:
                self._full_sends.pop(key)
                self._full_reads.pop(key, None)
                self._log_cutoff.pop(key, None)
        for topic in self.subs.pop(ws, ()):
            targets = self.topics.get(topic)
            if targets:
                targets.discard(ws)

    async def subscribe(self, ws, topic):
        prefix, _, arg = topic.partition(':')
        if prefix == 'Log':
            with self._log_lock:
                full = list(self.log_cache.get(arg, ()))
                key = (ws, topic)
                self._log_cutoff[key] = self._log_seq
            self._register(ws, topic)
            self._full_reads[key] = object()
            self._full_sends.setdefault(key, None)
            msg = json.dumps({'t': topic, 'o': 'full', 'v': full}, ensure_ascii=False, default=str)
            await asyncio.shield(self._queue_full(key, msg))
            return
        else:
            provider = self.providers.get(prefix)
            if provider is None:
                await ws.send_text(json.dumps({'t': topic, 'e': f'Unknown topic: {prefix}'}))
                return
            ordered = prefix in ('State', 'ConfigArg')
            if ordered:
                # Register before yielding. A concurrent full push supersedes the
                # provider result, but every transition must still be delivered.
                key = (ws, topic)
                first = topic not in self.subs.get(ws, ())
                generation = self._full_reads[key] = object()
                self._register(ws, topic)
                before = self._full_sends.setdefault(key, None)
            try:
                full = await asyncio.to_thread(provider, arg or None)
            except BaseException as error:
                if ordered:
                    if self._full_reads.get(key) is not generation:
                        if isinstance(error, ConfigFileError):
                            return
                    elif first:
                        await self.unsubscribe(ws, topic)
                if not isinstance(error, ConfigFileError):
                    raise
                await ws.send_text(json.dumps({'t': topic, 'e': redact(error)}, ensure_ascii=False))
                return
            if ordered:
                if self._full_reads.get(key) is not generation:
                    return
                tail = self._full_sends[key]
                if tail is before:
                    msg = json.dumps({'t': topic, 'o': 'full', 'v': full}, ensure_ascii=False, default=str)
                    tail = self._queue_full(key, msg)
                await asyncio.shield(tail)
                return
        self._register(ws, topic)
        await ws.send_text(json.dumps({'t': topic, 'o': 'full', 'v': full}, ensure_ascii=False, default=str))

    def _register(self, ws, topic):
        self.subs.setdefault(ws, set()).add(topic)
        self.topics.setdefault(topic, set()).add(ws)

    async def unsubscribe(self, ws, topic):
        key = (ws, topic)
        self._full_reads.pop(key, None)
        self._log_cutoff.pop(key, None)
        self.subs.get(ws, set()).discard(topic)
        # Stop accepting new pushes now, but a subsequent subscription on this
        # socket must still queue behind everything already accepted.
        tail = self._full_sends.get(key)
        if tail is None or tail.done():
            self._full_sends.pop(key, None)
        else:
            def drained(done):
                if key not in self._full_reads and self._full_sends.get(key) is done:
                    self._full_sends.pop(key)
            tail.add_done_callback(drained)
        targets = self.topics.get(topic)
        if targets:
            targets.discard(ws)

    async def rpc(self, ws, topic, fn, params, rpc_id):
        prefix, _, arg = topic.partition(':')
        handler = self.rpc_handlers.get((prefix, fn))
        if handler is None:
            await ws.send_text(json.dumps({'t': topic, 'i': rpc_id, 'e': f'Unknown rpc: {prefix}.{fn}'}))
            return
        try:
            result = await asyncio.to_thread(handler, arg or None, params or {})
            error = None
        except Exception as e:
            result, error = None, redact(e)
        await ws.send_text(
            json.dumps({'t': topic, 'i': rpc_id, 'e': error, 'r': result}, ensure_ascii=False, default=str))

    async def handle(self, ws, msg):
        topic = msg.get('t')
        op = msg.get('o', 'sub')
        if op == 'sub':
            await self.subscribe(ws, topic)
        elif op == 'unsub':
            await self.unsubscribe(ws, topic)
        elif op == 'rpc':
            await self.rpc(ws, topic, msg.get('f'), msg.get('v'), msg.get('i'))
