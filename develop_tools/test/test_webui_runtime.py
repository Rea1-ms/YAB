"""Offline regressions for worker ownership, startup, paths, and gestures."""

import asyncio
import json
import os
from pathlib import Path
import secrets
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from develop_tools.test_output import new_test_directory
from server import frontend
from server.service import BaasService, config_path, scan_configs


class ScratchTest(unittest.TestCase):
    def setUp(self):
        self.scratch = new_test_directory(self, 'webui-regression-')
        previous = Path.cwd()
        os.chdir(self.scratch)
        self.addCleanup(os.chdir, previous)


class FakeHub:
    def __init__(self):
        self.messages = []
        self.meta_changed = threading.Event()

    def push(self, topic, op, value):
        self.messages.append((topic, op, value))
        if topic == 'Meta':
            self.meta_changed.set()

    def push_full(self, topic):
        pass

    def log(self, *args):
        pass


class FakeTask:
    def __init__(self, service, config, block_init=False):
        self.service = service
        self.config = config
        self.commands = []
        self.initializing = threading.Event()
        self.executing = threading.Event()
        self.release = threading.Event()
        self.block_init = block_init

    def init_all_data(self):
        self.initializing.set()
        if self.block_init:
            self.release.wait(5)
        return True

    def send(self, command, *args):
        self.commands.append(command)
        if command == 'stop':
            self.service._on_button(self.config, '启动')
        else:
            self.executing.set()
            self.release.wait(5)


class StateSubscriptionTests(unittest.IsolatedAsyncioTestCase):
    async def race(self, repeat, stop):
        from server.hub import Hub

        hub = Hub()
        loop = asyncio.get_running_loop()
        hub.set_loop(loop)
        frames = []

        class Socket:
            async def send_text(self, text):
                frames.append(json.loads(text)['v'])

        ws = Socket()
        hub.connect(ws)
        topic = 'State:account'
        captured = asyncio.Event()
        release = threading.Event()
        with patch('server.service.config_path'), patch('server.plugins.manager.PluginManager'):
            service = BaasService(hub)
            service.ocr_ready = True
            task = FakeTask(service, 'account')
            service._create_thread = Mock(return_value=task)
            service.start('account')
            try:
                self.assertTrue(await asyncio.to_thread(task.executing.wait, 2))
                task.device_signal.emit('192.0.2.1:5555')
                await asyncio.sleep(0)
                if repeat:
                    hub.register_provider('State', service.get_state)
                    await hub.subscribe(ws, topic)

                def paused(config):
                    snapshot = service.get_state(config)
                    loop.call_soon_threadsafe(captured.set)
                    if not release.wait(5):
                        raise TimeoutError('state provider blocked')
                    return snapshot

                hub.register_provider('State', paused)
                subscription = asyncio.create_task(hub.subscribe(ws, topic))
                await asyncio.wait_for(captured.wait(), 2)
                if stop:
                    service.stop('account')
                    task.release.set()
                    await asyncio.to_thread(service.workers['account'].join, 2)
                    self.assertFalse(service.workers['account'].is_alive())
                else:
                    task.device_signal.emit(None)
                    task.device_signal.emit('192.0.2.2:5555')
                # FIFO marker after push callbacks, then after their scheduled sends.
                drained = asyncio.Event()
                loop.call_soon(loop.call_soon, drained.set)
                await asyncio.wait_for(drained.wait(), 2)
                release.set()
                await asyncio.wait_for(subscription, 2)
                actual = service.get_state('account')
                trace = [(v['running'], v['runtime_device']) for v in frames]
                self.assertEqual(frames[-1], actual, trace)
                expected = [(True, '192.0.2.1:5555')] if repeat else []
                expected.append((True, None))
                if stop:
                    expected.extend([(True, None), (False, None)])
                else:
                    expected.append((True, '192.0.2.2:5555'))
                self.assertEqual(trace, expected)
            finally:
                release.set()
                task.release.set()
                await asyncio.to_thread(service.workers['account'].join, 2)
                hub.disconnect(ws)

    async def resubscribe(self, *, state, unsubscribe=True, disconnect=False):
        from server.hub import Hub

        hub = Hub()
        loop = asyncio.get_running_loop()
        hub.set_loop(loop)
        blocked, release, queued = asyncio.Event(), asyncio.Event(), asyncio.Event()
        frames = []
        topic = 'State:account' if state else 'ConfigArg:account'
        first, third = '192.0.2.1:5555', '192.0.2.3:5555'
        cfg = {'address': first}

        class Socket:
            async def send_text(self, text):
                value = json.loads(text)['v']
                if len(frames) == 1 and not blocked.is_set():
                    blocked.set()
                    await release.wait()
                frames.append(value)

        ws = Socket()
        hub.connect(ws)
        with patch('server.service.config_path'), patch('server.plugins.manager.PluginManager'):
            service = BaasService(hub)
            service.ocr_ready = True
            task = FakeTask(service, 'account')
            service._create_thread = Mock(return_value=task)
            hub.register_provider('State', service.get_state)
            hub.register_provider('ConfigArg', lambda _: cfg.copy())
            try:
                if state:
                    service.start('account')
                    self.assertTrue(await asyncio.to_thread(task.executing.wait, 2))
                    task.device_signal.emit(first)
                    flushed = asyncio.Event()
                    loop.call_soon(flushed.set)
                    await flushed.wait()
                await hub.subscribe(ws, topic)
                for value in (None, third):
                    if state:
                        task.device_signal.emit(value)
                    else:
                        cfg['address'] = value
                        hub.push_full(topic)
                await asyncio.wait_for(blocked.wait(), 2)
                old_tail = hub._full_sends[ws, topic]
                if unsubscribe:
                    await hub.unsubscribe(ws, topic)
                if disconnect:
                    hub.disconnect(ws)
                    self.assertNotIn((ws, topic), hub._full_sends)
                    done, _ = await asyncio.wait({old_tail}, timeout=1)
                    self.assertIn(old_tail, done)
                    self.assertEqual(len(frames), 1)
                    return

                if state:
                    service.stop('account')
                    task.release.set()
                    await asyncio.to_thread(service.workers['account'].join, 2)
                    self.assertFalse(service.workers['account'].is_alive())
                    final = service.get_state('account')
                else:
                    cfg['address'] = first
                    hub.push_full(topic)
                    final = cfg.copy()
                flushed = asyncio.Event()
                loop.call_soon(flushed.set)
                await flushed.wait()

                original = hub._queue_full

                def observe(key, text):
                    tail = original(key, text)
                    loop.call_soon(queued.set)
                    return tail

                hub._queue_full = observe
                pending = asyncio.create_task(hub.subscribe(ws, topic))
                await asyncio.wait_for(queued.wait(), 2)
                release.set()
                await asyncio.wait_for(asyncio.gather(old_tail, pending), 2)
                self.assertEqual(frames[-1], final, frames)
                field = 'runtime_device' if state else 'address'
                self.assertEqual([v[field] for v in frames[:3]], [first, None, third])
                for _ in range(2):
                    await hub.unsubscribe(ws, topic)
                    await asyncio.wait_for(hub.subscribe(ws, topic), 2)
                    self.assertEqual(frames[-1], final)
            finally:
                release.set()
                task.release.set()
                if state:
                    await asyncio.to_thread(service.workers['account'].join, 2)
                hub.disconnect(ws)

    async def test_resubscribe_state_after_exit(self):
        await self.resubscribe(state=True)

    async def test_resubscribe_config_after_change(self):
        await self.resubscribe(state=False)

    async def test_continuous_state_and_config_subscriptions(self):
        for state in (True, False):
            await self.resubscribe(state=state, unsubscribe=False)

    async def test_unsubscribe_invalidates_pending_provider(self):
        from server.hub import Hub

        hub = Hub()
        loop = asyncio.get_running_loop()
        hub.set_loop(loop)
        topic = 'ConfigArg:account'
        captured = asyncio.Event()
        release = threading.Event()
        frames = []

        class Socket:
            async def send_text(self, text):
                frames.append(json.loads(text)['v'])

        def paused(_):
            loop.call_soon_threadsafe(captured.set)
            if not release.wait(5):
                raise TimeoutError('snapshot provider blocked')
            return 'old'

        ws = Socket()
        hub.connect(ws)
        hub.register_provider('ConfigArg', paused)
        old = asyncio.create_task(hub.subscribe(ws, topic))
        try:
            await asyncio.wait_for(captured.wait(), 2)
            await hub.unsubscribe(ws, topic)
            hub.register_provider('ConfigArg', lambda _: 'current')
            await asyncio.wait_for(hub.subscribe(ws, topic), 2)
        finally:
            release.set()
            await asyncio.wait_for(old, 2)
            hub.disconnect(ws)
        self.assertEqual(frames, ['current'])

    async def test_disconnect_during_unsubscribed_send(self):
        await self.resubscribe(state=False, disconnect=True)

    async def test_slow_snapshot_preserves_push_order_without_blocking_other_topics(self):
        from server.hub import Hub

        hub = Hub()
        hub.set_loop(asyncio.get_running_loop())
        topic = 'State:account'
        hub.register_provider('State', lambda _: 'initial')
        blocked, release, other = asyncio.Event(), asyncio.Event(), asyncio.Event()
        sent = []

        class Socket:
            async def send_text(self, text):
                frame = json.loads(text)
                if frame['t'] == topic:
                    if frame['v'] == 'initial':
                        blocked.set()
                        await release.wait()
                    sent.append(frame['v'])
                elif frame['o'] == 'add':
                    other.set()

        ws = Socket()
        hub.connect(ws)
        await hub.subscribe(ws, 'Log:account')
        pending = asyncio.create_task(hub.subscribe(ws, topic))
        try:
            await asyncio.wait_for(blocked.wait(), 2)
            hub.push(topic, 'full', None)
            hub.push(topic, 'full', 'new')
            hub.log('account', 1, 'progress')
            await asyncio.wait_for(other.wait(), 2)
            self.assertEqual(sent, [])
        finally:
            release.set()
            await asyncio.wait_for(pending, 2)
        hub.register_provider('State', lambda _: 'new')
        await hub.subscribe(ws, topic)
        self.assertEqual(sent, ['initial', None, 'new', 'new'])
        await hub.unsubscribe(ws, topic)
        self.assertNotIn(ws, hub.topics[topic])
        hub.disconnect(ws)

    async def test_first_subscription_stop(self):
        await self.race(False, True)

    async def test_first_subscription_switch(self):
        await self.race(False, False)

    async def test_repeat_subscription_stop(self):
        await self.race(True, True)

    async def test_repeat_subscription_switch(self):
        await self.race(True, False)


class SchedulerExitTests(ScratchTest):
    """Use the real scheduler and solve loop, with only device/task dependencies stubbed."""

    def setUp(self):
        super().setUp()
        path = self.scratch / 'config/account'
        path.mkdir(parents=True)
        (path / 'config.json').write_text('{}', encoding='utf-8')
        self.service = BaasService(FakeHub())
        self.service.ocr_ready = True
        self.service.main = Mock()

    def run_schedule(self, action, code, *, wake=False, refresh=False, cleanup=None, phase='current_task', then='退出 Baas', on_error=None,
                     retries=False, single=False):
        from core.Baas_thread import Baas_thread, func_dict

        service = self.service
        previous = service.get_state('account')['run_id']
        task = object.__new__(Baas_thread)
        task.flag_run = True
        task.init_all_data = Mock(return_value=True)
        task.last_refresh_u2_time = 0 if refresh else time.time()
        task.logger = Mock()
        task.daily_config_refresh = Mock()
        task.config = SimpleNamespace(then=then)
        task.exit_emulator = Mock(return_value=False)
        task.deal_with_func_call_timeout = Mock(return_value=True)
        task.config_set = SimpleNamespace(config=task.config)
        task.scheduler = Mock()
        due = dict(pre_task=[], current_task='pass', post_task=[])
        due[phase] = 'demo' if phase == 'current_task' else ['demo']

        # The scheduler resets the closed flag at startup, so supply it on the first heartbeat.
        def next_task():
            if task.scheduler.heartbeat.call_count == 1:
                task._game_closed = wake
                return due
            task.task_finish_to_main_page = False
            return None

        task.scheduler.heartbeat.side_effect = next_task
        task.scheduler.is_wait_long.return_value = True

        def create(config, **signals):
            task.exit_signal = signals['exit_signal']
            task.button_signal = signals['button_signal']
            return task

        service.main.get_thread.side_effect = create
        original = task.thread_starter

        def loop():
            original()
            if cleanup:
                cleanup(task)

        task.thread_starter = loop
        execute = Mock(side_effect=action)
        commands = {'pass': lambda _: True, 'demo': execute, 'restart': execute, 'refresh_uiautomator2': execute}
        service.hub.messages.clear()
        with patch('core.config.config_set.ConfigSet'), patch.dict(func_dict, commands), \
                patch('core.Baas_thread.push', side_effect=on_error), patch('core.exception.traceback.print_exc'), \
                patch('core.Baas_thread.time.sleep'):
            if single:
                service.run_task('account', 'demo')
            else:
                service.start('account')
            service.workers['account'].join(3)
        self.assertFalse(service.workers['account'].is_alive())
        self.assertEqual(execute.call_count, 3 if retries else 1)
        execute.assert_called_with(task)
        state = service.get_state('account')
        self.assertNotEqual(state['run_id'], previous)
        frames = [v for topic, op, v in service.hub.messages if topic == 'State:account' and op == 'full']
        self.assertTrue(all(f['run_id'] == state['run_id'] for f in frames))
        self.assertTrue(all(f['running'] and f['exit_code'] is None for f in frames[:-1]))
        self.assertEqual(frames[-1], state)
        self.assertFalse(state['running'])
        self.assertIsNotNone(state['ended_at'])
        self.assertEqual(state['exit_code'], code)
        return task

    def test_internal_exception_and_new_run(self):
        first = self.run_schedule(ZeroDivisionError('task fault'), 1)
        first.logger.error.assert_any_call('Script Error Occurred')

        def success(task):
            first.exit_signal.emit(7)
            return True

        self.run_schedule(success, 0)

    def test_false_in_each_phase_and_wake(self):
        for phase in ('pre_task', 'current_task', 'post_task'):
            with self.subTest(phase=phase):
                self.run_schedule(lambda _: False, 1, phase=phase)
        self.run_schedule(lambda _: False, 1, wake=True)

    def test_wake_failure(self):
        self.run_schedule(RuntimeError('restart failed'), 1, wake=True)

    def test_refresh_failure_prevents_task(self):
        self.run_schedule(lambda _: False, 1, refresh=True)

    def test_retries_exhausted(self):
        from core.exception import FunctionCallTimeout

        for single in (False, True):
            with self.subTest(single=single):
                self.run_schedule(FunctionCallTimeout(), 1, retries=True, single=single)

    def test_human_intervention_requested_without_user_stop(self):
        from core.exception import RequestHumanTakeOver

        self.run_schedule(RequestHumanTakeOver('device error'), 1)

    def test_user_stop_during_task(self):
        def cancel(task):
            self.service.stop('account')
            raise RuntimeError('cancelled')

        self.run_schedule(cancel, 130)
        self.run_schedule(lambda _: self.service.stop('account') or False, 130)

    def test_failure_survives_cleanup_and_late_stop(self):
        def cleanup(task):
            task.exit_baas()
            self.service.stop('account')

        self.run_schedule(lambda _: False, 1, cleanup=cleanup)

    def test_stop_while_reporting_error(self):
        self.run_schedule(RuntimeError('task fault'), 1, on_error=lambda *_: self.service.stop('account'))

    def test_emulator_exit_failure(self):
        for action in ('退出 模拟器', '退出 Baas 和 模拟器'):
            with self.subTest(action=action):
                task = self.run_schedule(lambda _: True, 1, then=action)
                task.exit_emulator.assert_called_once_with()

    def test_invalid_exit_does_not_hide_failure(self):
        def fail(task):
            task.exit_signal.emit(None)
            task.exit_signal.emit(False)
            return False

        self.run_schedule(fail, 1)

    def test_normal_exit_survives_late_failure(self):
        self.run_schedule(lambda _: True, 0, cleanup=lambda task: task.exit_signal.emit(9))


class WorkerTests(ScratchTest):
    def setUp(self):
        super().setUp()
        for name in ('account', 'default_config'):
            folder = self.scratch / 'config' / name
            folder.mkdir(parents=True)
            (folder / 'config.json').write_text('{}', encoding='utf-8')
        self.service = BaasService(FakeHub())
        self.service.ocr_ready = True

    def task(self, block_init=False):
        task = FakeTask(self.service, 'account', block_init)
        self.service._create_thread = Mock(return_value=task)

        def finish():
            task.release.set()
            for worker in self.service.workers.values():
                worker.join(2)
        self.addCleanup(finish)
        return task

    def test_shortcut_races_panel_single_task_and_timeout_fence(self):
        from concurrent.futures import ThreadPoolExecutor
        s = self.service
        identity = s.shortcut_id('account')
        original_run = s._run
        for sequence, owner in enumerate(('shortcut', 'single', 'panel'), 1):
            with self.subTest(owner=owner):
                entered = threading.Event()
                release = threading.Event()
                task = FakeTask(s, 'account')
                launches = []

                def create(config):
                    launches.append(s.get_state(config))
                    entered.set()
                    if not release.wait(5):
                        raise RuntimeError('launch gate')
                    return task

                # Keep the worker alive until all contenders have observed it,
                # even if stop wins before initialization on a busy machine.
                finish = threading.Event()

                def run(*args):
                    finish.wait(5)
                    original_run(*args)

                s._run = run
                s._create_thread = create

                def toggle():
                    s.toggle_shortcut('account', identity, sequence)

                def single():
                    s.run_task('account', 'mail')

                def panel():
                    s.start('account')

                def fence():
                    s.settle_shortcut('account', sequence)

                calls = {'shortcut': toggle, 'panel': panel, 'single': single}
                first = calls.pop(owner)
                # The first request is inside _launch. Every other entry must
                # observe this same run before deciding whether to proceed.
                waiting = threading.Barrier(4)

                def contend(call):
                    waiting.wait(5)
                    try:
                        call()
                    except ValueError:
                        return 'rejected'
                    return 'accepted'

                with ThreadPoolExecutor(max_workers=4) as pool:
                    try:
                        initial = pool.submit(first)
                        self.assertTrue(entered.wait(3))
                        others = [pool.submit(contend, fn) for fn in (*calls.values(), fence)]
                        waiting.wait(5)
                        release.set()
                        initial.result(timeout=5)
                        results = [job.result(timeout=5) for job in others]
                        self.assertEqual(results[-1], 'accepted')
                        self.assertEqual(len(launches), 1)
                        state = s.get_state('account')
                        self.assertEqual(state['run_id'], launches[0]['run_id'])
                        self.assertEqual(state['mode'], 'single' if owner == 'single' else 'scheduler')
                        self.assertTrue(state['running'])
                        if owner == 'single':
                            self.assertNotIn('stop', task.commands)
                        with self.assertRaises(ValueError):
                            toggle()
                    finally:
                        release.set()
                        finish.set()
                        task.release.set()
                        if worker := s.workers.get('account'):
                            worker.join(3)
                            self.assertFalse(worker.is_alive())
                self.assertFalse(s.get_state('account')['running'])

    def test_shortcut_owner_survives_other_stop_entries(self):
        s = self.service
        a, b = 'account', 'default_config'
        aid, bid = s.shortcut_id(a), s.shortcut_id(b)
        key = 'Ctrl+F9'
        for entry in ('panel', 'numbered', 'other-key', 'failure', 'unknown', 'same-key'):
            with self.subTest(entry=entry):
                first, other = self.task(), FakeTask(s, b)
                s._create_thread = Mock(side_effect=[first, other])
                try:
                    s.toggle_shortcut(a, aid, key=key)
                    self.assertTrue(first.executing.wait(3))
                    worker = s.workers[a]
                    original = s.get_state(a)['run_id']
                    if entry == 'failure':
                        with patch.object(first, 'send', side_effect=RuntimeError), self.assertRaises(RuntimeError):
                            s.control(a, 'stop', {})
                    elif entry in ('other-key', 'same-key'):
                        s.toggle_shortcut(a, aid, key='Alt+F6' if entry == 'other-key' else key)
                    else:
                        if entry == 'unknown':
                            s._set_state(a, run_id=None)
                        s.control(a, 'stop', {'run_id': original} if entry == 'numbered' else {})
                    self.assertTrue(worker.is_alive())
                    self.assertEqual(s.get_state(a)['current'], '正在停止')
                    s.toggle_shortcut(b, bid, key=key)
                    self.assertEqual(s._create_thread.call_count, 1, (original, s.get_state(b)['run_id']))
                    if entry == 'other-key':
                        self.assertIs(s.toggle_shortcut(b, bid, key='Alt+F6'), False)
                    s._set_state(a, run_id=original)
                    # An unrelated accelerator remains available while A exits.
                    s.toggle_shortcut(b, bid, key='Alt+B')
                    self.assertTrue(other.executing.wait(3))
                    self.assertTrue(worker.is_alive())
                    second = s.get_state(b)['run_id']
                    self.assertNotEqual(second, original)
                    other.release.set()
                    s.workers[b].join(3)
                    self.assertFalse(s.workers[b].is_alive())
                    first.release.set()
                    worker.join(3)
                    self.assertFalse(worker.is_alive())
                    self.assertEqual(s.get_state(a)['run_id'], original)
                    self.assertEqual(s.get_state(a)['exit_code'], 130)
                    fresh = FakeTask(s, b)
                    try:
                        s._create_thread = Mock(return_value=fresh)
                        s.toggle_shortcut(b, bid, key=key)
                        self.assertTrue(fresh.executing.wait(3))
                        self.assertNotIn(s.get_state(b)['run_id'], (original, second))
                    finally:
                        fresh.release.set()
                finally:
                    first.release.set()
                    other.release.set()
                    for thread in s.workers.values():
                        thread.join(3)

    def test_handoff_tracks_original_worker_across_failed_stop_and_replacement(self):
        s = self.service
        a, b = 'account', 'default_config'
        aid, bid = s.shortcut_id(a), s.shortcut_id(b)
        key = 'Ctrl+F9'
        task = self.task()
        finishing, returned = threading.Event(), threading.Event()
        original_run = s._run

        def hold_return(*args):
            original_run(*args)
            finishing.set()
            returned.wait(5)

        s._run = hold_return
        self.addCleanup(returned.set)
        s.toggle_shortcut(a, aid, 1, key)
        self.assertTrue(task.executing.wait(3))
        worker = s.workers[a]
        first = s.get_state(a)['run_id']
        with patch.object(task, 'send', side_effect=RuntimeError('stop failed')), self.assertRaises(RuntimeError):
            s.toggle_shortcut(a, aid, 2, key)
        # Neither a missing status nor a different status is an exit proof.
        for status in (None, 'replacement'):
            s._set_state(a, run_id=status)
            self.assertIs(s.toggle_shortcut(b, bid, key=key), False)
        s._set_state(a, run_id=first)
        task.release.set()
        self.assertTrue(finishing.wait(3))
        self.assertFalse(s.get_state(a)['running'])
        self.assertTrue(worker.is_alive())
        self.assertIs(s.toggle_shortcut(b, bid, key=key), False)
        self.assertIsNone(s.get_state(b)['run_id'])
        returned.set()
        worker.join(3)
        self.assertFalse(worker.is_alive())
        s._run = original_run
        replacement = self.task()
        s.start(a)
        self.assertTrue(replacement.executing.wait(3))
        self.assertNotEqual(s.get_state(a)['run_id'], first)
        other = FakeTask(s, b)
        self.addCleanup(other.release.set)
        s._create_thread = Mock(return_value=other)
        s.toggle_shortcut(b, bid, key=key)
        self.assertTrue(other.executing.wait(3))
        self.assertTrue(s.get_state(a)['running'])

    def test_stop_pending_rejects_new_modes_and_allows_next_run(self):
        s = self.service
        task = self.task()
        identity = s.shortcut_id('account')
        s.toggle_shortcut('account', identity, 1)
        self.assertTrue(task.executing.wait(3))
        current = s.get_state('account')
        s.toggle_shortcut('account', identity, 2)
        with self.assertRaises(ValueError):
            s.toggle_shortcut('account', identity, 3)
        with self.assertRaises(ValueError):
            s.run_task('account', 'mail')
        s.start('account')
        self.assertEqual(s.get_state('account')['run_id'], current['run_id'])
        self.assertEqual(task.commands.count('stop'), 1)
        task.release.set()
        s.workers['account'].join(3)
        self.assertEqual(s.get_state('account')['exit_code'], 130)
        next_task = self.task()
        s.toggle_shortcut('account', identity, 4)
        self.assertTrue(next_task.executing.wait(3))
        self.assertNotEqual(s.get_state('account')['run_id'], current['run_id'])

    def test_run_identity_and_conditional_control(self):
        s = self.service
        self.assertIsNone(s.get_state('account')['run_id'])
        t = self.task()
        s.start('account')
        self.assertTrue(t.executing.wait(2))
        first = s.get_state('account')
        self.assertEqual(first['mode'], 'scheduler')
        self.assertIsNone(first['ended_at'])
        s.start('account')
        self.assertEqual(first, s.get_state('account'))
        with self.assertRaises(ValueError):
            s.control('account', 'stop', {'run_id': 'old'})
        self.assertEqual(s.control('account', 'stop', {'run_id': first['run_id']}), first['run_id'])
        t.release.set()
        s.workers['account'].join(2)
        last = s.get_state('account')
        self.assertEqual(last['exit_code'], 130)
        self.assertGreaterEqual(last['ended_at'], first['started_at'])
        t = self.task()
        s.run_task('account', 'test')
        second = s.get_state('account')
        self.assertNotEqual(first['run_id'], second['run_id'])
        self.assertEqual(second['mode'], 'single')
        self.assertIsNone(second['exit_code'])
        t.release.set()
        s.workers['account'].join(2)
        self.assertEqual(s.get_state('account')['exit_code'], 0)

    def test_exit_signal_and_run_reset(self):
        ids = set()
        for code in (7, 0, 2):
            task = self.task()
            self.service.start('account')
            self.assertTrue(task.executing.wait(2))
            current = self.service.get_state('account')
            self.assertNotIn(current['run_id'], ids)
            ids.add(current['run_id'])
            self.assertIsNone(current['exit_code'])
            self.service._on_exit('account', code)
            task.release.set()
            self.service.workers['account'].join(2)
            self.assertEqual(self.service.get_state('account')['exit_code'], code)
            self.assertNotIn('account', self.service.threads)
        with self.assertRaises(ValueError):
            self.service.run_task('account', None)

    def test_create_failure_is_terminal(self):
        self.service._create_thread = Mock(side_effect=RuntimeError)
        with self.assertRaises(RuntimeError):
            self.service.start('account')
        state = self.service.get_state('account')
        self.assertTrue(state['run_id'])
        self.assertEqual(state['exit_code'], 1)
        self.assertFalse(state['running'])

    def test_stop_during_failure_logging(self):
        service = self.service

        def on_log(config, level, message):
            if level == 3:
                service.stop(config)

        service.hub.log = on_log
        for init in (True, False):
            with self.subTest(init=init):
                task = self.task()
                if init:
                    task.init_all_data = Mock(return_value=False)
                else:
                    task.send = Mock(side_effect=lambda cmd: None if cmd == 'stop' else 1 / 0)
                service.start('account')
                service.workers['account'].join(2)
                self.assertEqual(service.get_state('account')['exit_code'], 1)

    def test_runtime_device_push_reconnect_and_stop(self):
        task = self.task(block_init=True)
        self.service.start('account')
        self.assertTrue(task.initializing.wait(2))
        initial = self.service.get_state('account')
        self.assertIsNone(initial['runtime_device'])
        task.device_signal.emit('192.0.2.1:5555')
        self.assertIsNone(self.service.get_state('account')['runtime_device'])
        task.release.set()
        self.service.workers['account'].join(2)
        pushes = [v['runtime_device'] for t, op, v in self.service.hub.messages
                  if t == 'State:account' and op == 'full']
        self.assertIn('192.0.2.1:5555', pushes)
        self.assertIsNone(pushes[-1])
        self.assertIsNone(initial['runtime_device'])

        current = self.task()
        self.service.start('account')
        self.assertTrue(current.executing.wait(2))
        current.device_signal.emit('USB123')
        task.device_signal.emit('stale')
        self.assertEqual(self.service.get_state('account')['runtime_device'], 'USB123')
        self.assertIsNone(self.service.get_state('default_config')['runtime_device'])
        current.device_signal.emit(None)
        self.assertIsNone(self.service.get_state('account')['runtime_device'])
        current.device_signal.emit('USB456')
        self.assertEqual(self.service.get_state('account')['runtime_device'], 'USB456')
        self.service.stop('account')
        current.device_signal.emit('late')
        self.assertEqual(self.service.get_state('account')['current'], '正在停止')
        self.assertIsNone(self.service.get_state('account')['runtime_device'])

    def test_failed_init_and_script_exception_discard_device(self):
        for success in (False, True):
            task = self.task()

            def initialize():
                task.device_signal.emit('USB123')
                return success

            task.init_all_data = initialize
            task.send = Mock(side_effect=RuntimeError('failure'))
            self.service.start('account')
            self.service.workers['account'].join(2)
            task.device_signal.emit('stale')
            self.assertIsNone(self.service.get_state('account')['runtime_device'])
            self.assertFalse(self.service.get_state('account')['running'])
            self.assertEqual(self.service.get_state('account')['exit_code'], 1)
            if not success:
                self.assertFalse(any(v['runtime_device'] for _, _, v in self.service.hub.messages))

    def test_concurrent_workers_publish_independent_device_snapshots(self):
        tasks = {name: FakeTask(self.service, name) for name in ('account', 'default_config')}
        self.service._create_thread = tasks.__getitem__
        for name, task in tasks.items():
            self.service.run_task(name, 'mail')
            self.addCleanup(self.service.workers[name].join, 2)
            self.addCleanup(task.release.set)
            self.assertTrue(task.executing.wait(2))
            task.device_signal.emit('USB-' + name)
        self.assertNotEqual(self.service.get_state('account')['run_id'],
                            self.service.get_state('default_config')['run_id'])
        self.service.stop('account')
        self.service._on_update('account', ['late'])
        self.assertEqual(self.service.get_state('account')['current'], '正在停止')
        self.assertIsNone(self.service.get_state('account')['runtime_device'])
        self.assertEqual(self.service.get_state('default_config')['runtime_device'], 'USB-default_config')

    def test_old_worker_signals_cannot_change_new_run(self):
        self.service.main = Mock()
        self.service.main.get_thread.side_effect = lambda *args, **kw: FakeTask(self.service, 'account')
        with patch('core.config.config_set.ConfigSet'):
            self.service.start('account')
            old = self.service.threads['account']
            old.release.set()
            self.service.workers['account'].join(2)
            signals = self.service.main.get_thread.call_args.kwargs
            self.service.start('account')
            current = self.service.threads['account']
            self.addCleanup(self.service.workers['account'].join, 2)
            self.addCleanup(current.release.set)
            self.assertTrue(current.executing.wait(2))
            current.device_signal.emit('USB123')
            before = dict(self.service.get_state('account'))
            signals['update_signal'].emit(['stale'])
            signals['button_signal'].emit('启动')
            signals['exit_signal'].emit(0)
            old.device_signal.emit(None)
            self.assertEqual(self.service.get_state('account'), before)

    def test_single_task_cannot_replace_active_scheduler(self):
        task = self.task()
        self.service.start('account')
        self.assertTrue(task.executing.wait(2))
        with self.assertRaises(ValueError):
            self.service.run_task('account', 'mail')
        self.assertIs(self.service.threads['account'], task)
        self.service.stop('account')
        self.assertIn('stop', task.commands)
        self.assertTrue(self.service.get_state('account')['running'])
        self.service.start('account')
        self.service._create_thread.assert_called_once()

    def test_single_task_reports_running_and_clears_on_finish(self):
        task = self.task()
        self.service.run_task('account', 'mail')
        self.assertTrue(task.executing.wait(2))
        self.assertTrue(self.service.get_state('account')['running'])
        with self.assertRaises(ValueError):
            self.service.run_task('account', 'mail')
        task.release.set()
        self.service.workers['account'].join(2)
        self.assertFalse(self.service.get_state('account')['running'])
        self.assertNotIn('account', self.service.threads)

    def test_stop_during_initialization_prevents_execution(self):
        task = self.task(block_init=True)
        self.service.start('account')
        self.assertTrue(task.initializing.wait(2))
        task.device_signal.emit('USB123')
        self.service.stop('account')
        task.device_signal.emit('late')
        task.release.set()
        self.service.workers['account'].join(2)
        self.assertFalse(any(v['runtime_device'] for _, _, v in self.service.hub.messages))
        self.assertNotIn('start', task.commands)
        self.assertNotIn('solve', task.commands)
        self.assertFalse(self.service.get_state('account')['running'])

    def test_parallel_requests_create_only_one_worker(self):
        task = self.task()
        barrier = threading.Barrier(3)
        errors = []

        def launch():
            barrier.wait(2)
            try:
                self.service.run_task('account', 'mail')
            except ValueError as error:
                errors.append(error)

        callers = [threading.Thread(target=launch) for _ in range(2)]
        for caller in callers:
            caller.start()
        barrier.wait(2)
        for caller in callers:
            caller.join(2)
        self.assertTrue(task.executing.wait(2))
        self.service._create_thread.assert_called_once()
        self.assertEqual(len(errors), 1)

    def test_aliases_and_parent_paths_never_reach_deletion(self):
        with patch('server.service.shutil.rmtree') as delete:
            for name in ('default_config', './default_config', '../config/default_config',
                         '..\\config\\default_config', '.', '..', 'account.', 'account '):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    self.service.config_delete(name)
            delete.assert_not_called()
        self.assertTrue((self.scratch / 'config/default_config/config.json').is_file())

    def test_running_worker_cannot_be_deleted_even_after_stop_request(self):
        task = self.task()
        self.service.start('account')
        self.assertTrue(task.executing.wait(2))
        self.service.stop('account')
        with patch('server.service.shutil.rmtree') as delete, self.assertRaises(ValueError):
            self.service.config_delete('account')
        delete.assert_not_called()

    def test_all_config_entrypoints_reject_paths(self):
        for call in (lambda: self.service.get_state('../account'),
                     lambda: self.service.provide_config_arg('../account'),
                     lambda: self.service.config_set('../account', {'key': 'name', 'value': ''}),
                     lambda: self.service.provide_event_config('../account')):
            with self.assertRaises(ValueError):
                call()
        self.assertEqual(config_path('account'), self.scratch / 'config/account')

    def test_desktop_update_waits_for_live_worker_and_blocks_new_tasks(self):
        task = self.task()
        self.service.start('account')
        self.assertTrue(task.executing.wait(2))
        status = self.service.desktop_update('prepare')
        self.assertEqual(status, {'pending': True, 'running': ['account'], 'ready': False})
        self.assertIn('stop', task.commands)
        for launch in (self.service.start, lambda config: self.service.run_task(config, 'mail')):
            with self.assertRaisesRegex(RuntimeError, '桌面更新'):
                launch('account')
        task.release.set()
        self.service.workers['account'].join(2)
        self.assertTrue(self.service.desktop_update('status')['ready'])
        self.assertFalse(self.service.desktop_update('cancel')['pending'])
        self.service.start('account')

    def test_desktop_update_during_initialization_prevents_execution(self):
        task = self.task(block_init=True)
        self.service.start('account')
        self.assertTrue(task.initializing.wait(2))
        self.assertFalse(self.service.desktop_update('prepare')['ready'])
        task.release.set()
        self.service.workers['account'].join(2)
        self.assertNotIn('start', task.commands)
        self.assertTrue(self.service.desktop_update('status')['ready'])

    def test_desktop_update_guards_all_mutating_rpc_handlers(self):
        from server.app import register_topics
        from server.hub import Hub
        hub = Hub()
        register_topics(hub, self.service)
        self.service.desktop_update('prepare')
        for topic, function in (('ConfigScan', 'add'), ('ConfigScan', 'delete'), ('ConfigScan', 'rename'),
                                ('ConfigArg', 'set'), ('ConfigArg', 'set_fields'),
                                ('ConfigArg', 'set_sweep'), ('ConfigArg', 'push_test'),
                                ('EventConfig', 'set_event'), ('EventConfig', 'enable_all'),
                                ('EventConfig', 'refresh_all'), ('Meta', 'update_save'), ('Meta', 'webui_save')):
            with self.subTest(topic=topic, function=function), self.assertRaisesRegex(RuntimeError, '桌面更新'):
                hub.rpc_handlers[(topic, function)]('account', {})
        handler = Mock()
        guarded = self.service.guard_write(handler)
        self.service.desktop_update('cancel')
        guarded('account', {})
        handler.assert_called_once_with('account', {})


class UpdateSettingsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.values = {
            'General.mirrorc_cdk': 'obsolete-fixture-cdk',
            'URLs.REPO_URL_HTTP': 'https://github.com/pur1fying/blue_archive_auto_script.git',
            'General.get_remote_sha_method': 'mirrorc',
        }
        self.config = Mock()
        self.config.get.side_effect = self.values.get
        self.config.set_and_save.side_effect = self.values.__setitem__

    async def rpc(self, function, params=None):
        from server.app import create_app
        scope = {'type': 'websocket', 'path': '/api/ws', 'scheme': 'ws',
                 'headers': [(b'host', b'127.0.0.1:22267'),
                             (b'origin', b'http://127.0.0.1:22267')],
                 'client': ('127.0.0.1', 1000), 'server': ('127.0.0.1', 22267),
                 'query_string': b'', 'root_path': '', 'subprotocols': []}
        incoming = iter([
            {'type': 'websocket.connect'},
            {'type': 'websocket.receive', 'text': json.dumps(
                {'t': 'Meta', 'o': 'rpc', 'f': function, 'v': params or {}, 'i': 7})},
            {'type': 'websocket.disconnect', 'code': 1000},
        ])
        outgoing = []

        async def receive():
            return next(incoming)

        async def send(message):
            outgoing.append(message)

        with patch.object(BaasService, '_toml_config', return_value=self.config), \
                patch('server.app.build_meta', return_value={}), \
                patch('server.app.scan_configs', return_value=[]):
            await create_app(serve_webapp=False, access_token='')(scope, receive, send)
        self.assertEqual(outgoing[0]['type'], 'websocket.accept')
        replies = [json.loads(message['text']) for message in outgoing if message['type'] == 'websocket.send']
        return next(reply for reply in replies if reply.get('i') == 7)

    async def test_update_get_omits_retired_credentials_and_normalizes_old_method(self):
        for method in ('mirrorc', 'mirrorc_api'):
            with self.subTest(method=method):
                self.values['General.get_remote_sha_method'] = method
                reply = await self.rpc('update_get')
                self.assertIsNone(reply['e'])
                self.assertNotIn('mirrorc_cdk', reply['r'])
                self.assertNotIn('obsolete-fixture-cdk', json.dumps(reply))
                self.assertEqual(reply['r']['get_remote_sha_method'], '')
        self.config.set_and_save.assert_not_called()

    async def test_update_save_rejects_retired_settings_before_any_write(self):
        for obsolete in ({'mirrorc_cdk': 'unused-fixture-cdk'},
                         {'get_remote_sha_method': 'mirrorc'},
                         {'get_remote_sha_method': 'mirrorc_api'}):
            with self.subTest(obsolete=obsolete):
                reply = await self.rpc('update_save', {'patch': {
                    'repo_url_http': 'https://gitee.com/pur1fy/blue_archive_auto_script.git',
                    **obsolete,
                }})
                self.assertIsNotNone(reply['e'])
                self.config.set_and_save.assert_not_called()

    async def test_update_save_keeps_supported_git_methods(self):
        for method in ('', 'github', 'gitee', 'gitcode', 'tencent_c_coding'):
            with self.subTest(method=method):
                reply = await self.rpc('update_save', {'patch': {'get_remote_sha_method': method}})
                self.assertIsNone(reply['e'])
                self.assertEqual(reply['r']['get_remote_sha_method'], method)
                self.assertEqual(self.values['General.get_remote_sha_method'], method)

    async def test_retired_cdk_test_is_not_registered(self):
        reply = await self.rpc('cdk_test', {'cdk': 'unused-fixture-cdk'})
        self.assertEqual(reply['e'], 'Unknown rpc: Meta.cdk_test')
        self.config.get.assert_not_called()
        self.config.set_and_save.assert_not_called()


class ConfigNameTests(ScratchTest):
    def setUp(self):
        super().setUp()
        from core.config.config_set import ConfigSet
        from core.config.default_config import STATIC_DEFAULT_CONFIG
        from core.config.generated_static_config import StaticConfig
        static = StaticConfig(**json.loads(STATIC_DEFAULT_CONFIG))
        static_patch = patch.object(ConfigSet, 'static_config', static)
        static_patch.start()
        self.addCleanup(static_patch.stop)
        self.hub = FakeHub()
        self.hub.push_full = Mock()
        self.service = BaasService(self.hub)

    def test_revision_race_and_external_edit(self):
        from concurrent.futures import ThreadPoolExecutor
        s = self.service
        s.config_add('a')
        s.config_add('b')
        initial = s.provide_config_arg('a')
        def write(name, revision=initial['_revision']):
            return s.config_set('a', {'key': 'name', 'value': name, 'revision': revision})
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(write, ['one', 'two']))
        self.assertCountEqual([r['type'] for r in results], ['ack', 'conflict'])
        self.assertEqual(results[0]['snapshot'], results[1]['snapshot'])
        latest = s.provide_config_arg('a')
        self.assertEqual(write('bad', s.provide_config_arg('b')['_revision'])['type'], 'conflict')
        path = config_path('a') / 'config.json'
        ts = path.stat().st_mtime_ns
        path.write_bytes(path.read_bytes().replace(latest['name'].encode(), b'xyz'))
        os.utime(path, ns=(ts, ts))
        result = write('bad', latest['_revision'])
        self.assertEqual(result['type'], 'conflict')
        self.assertEqual(result['snapshot']['name'], 'xyz')
        self.assertEqual(s.config_set_fields('a', {'values': {'adbPort': '1'}})['type'], 'conflict')
        self.assertEqual(s.set_sweep('a', {'key': 'mainlinePriority', 'value': ''})['type'], 'conflict')

    def test_external_write_inside_final_replace(self):
        self._race_replace(False)

    def test_external_swap_inside_final_replace(self):
        self._race_replace(True)

    def _race_replace(self, swap):
        self.service.config_add('a')
        path = config_path('a') / 'config.json'
        rev = self.service.provide_config_arg('a')['_revision']
        external = json.loads(path.read_text(encoding='utf-8'))
        external['name'] = 'external'
        from core.config.config_io import _exchange
        injected = False

        def race(source, dest, previous):
            nonlocal injected
            if not injected and dest == path:
                injected = True
                other = path.with_suffix('.external') if swap else path
                other.write_text(json.dumps(external), encoding='utf-8')
                if swap:
                    other.replace(path)
            return _exchange(source, dest, previous)

        with patch('core.config.config_io._exchange', race):
            result = self.service.config_rename('a', 'mine', rev)
        self.assertTrue(injected)
        self.assertEqual((result['type'], result['snapshot']['name']), ('conflict', 'external'))
        self.assertEqual(json.loads(path.read_text(encoding='utf-8')), external)

    def test_external_edit_during_recovery_is_retained(self):
        from core.config.config_io import ConfigFileError, _exchange
        self.service.config_add('a')
        path = config_path('a') / 'config.json'
        rev = self.service.provide_config_arg('a')['_revision']
        external = json.loads(path.read_text(encoding='utf-8'))
        names = iter(('first', 'second'))

        def race(source, dest, previous):
            external['name'] = next(names)
            path.write_text(json.dumps(external), encoding='utf-8')
            return _exchange(source, dest, previous)

        with patch('core.config.config_io._exchange', race), self.assertRaises(ConfigFileError) as failure:
            self.service.config_rename('a', 'mine', rev)
        self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['name'], 'first')
        retained = [f for f in path.parent.glob('.config.json.*') if str(f) in str(failure.exception)]
        self.assertEqual(len(retained), 1)
        self.assertEqual(json.loads(retained[0].read_text(encoding='utf-8'))['name'], 'second')

    def test_edit_during_flush_and_failed_replace(self):
        s = self.service
        s.config_add('a')
        path = config_path('a') / 'config.json'
        rev = s.provide_config_arg('a')['_revision']
        raw = path.read_bytes()
        with patch('core.config.config_io.os.fsync', side_effect=lambda _: path.write_bytes(raw+b' ')):
            result = s.config_rename('a', 'bad', rev)
        self.assertEqual(result['type'], 'conflict')
        self.assertEqual(path.read_bytes(), raw+b' ')
        rev = result['snapshot']['_revision']
        with patch('core.config.config_io._exchange', side_effect=OSError), self.assertRaises(ValueError):
            s.config_rename('a', 'bad', rev)
        self.assertEqual(s.provide_config_arg('a')['_revision'], rev)

    def test_new_config_uses_requested_display_name(self):
        self.service.config_add('设备一')
        self.assertEqual(scan_configs(), [{'dir': '设备一', 'name': '设备一'}])
        self.assertEqual(self.service.provide_config_arg('设备一')['name'], '设备一')

    def test_rename_refreshes_both_views_and_preserves_directory_and_values(self):
        self.service.config_add('account')
        before = self.service.provide_config_arg('account')
        self.hub.push_full.reset_mock()
        self.service.config_rename('account', '  主账号  ', before['_revision'])
        self.assertEqual(scan_configs(), [{'dir': 'account', 'name': '主账号'}])
        after = self.service.provide_config_arg('account')
        self.assertNotEqual(after.pop('_revision'), before.pop('_revision'))
        self.assertEqual(after, {**before, 'name': '主账号'})
        self.assertEqual([call.args[0] for call in self.hub.push_full.call_args_list],
                         ['ConfigScan', 'ConfigArg:account'])
        self.assertTrue((self.scratch / 'config/account/config.json').is_file())
        self.assertFalse((self.scratch / 'config/主账号').exists())

    def test_name_edit_in_advanced_config_also_refreshes_list(self):
        self.service.config_add('account')
        self.hub.push_full.reset_mock()
        self.service.config_set('account', {'key': 'name', 'value': '  备用账号  ',
                                            'revision': self.service.provide_config_arg('account')['_revision']})
        self.assertEqual(scan_configs(), [{'dir': 'account', 'name': '备用账号'}])
        self.assertEqual(self.service.provide_config_arg('account')['name'], '备用账号')
        self.assertEqual([call.args[0] for call in self.hub.push_full.call_args_list],
                         ['ConfigScan', 'ConfigArg:account'])

    def test_invalid_names_are_rejected_by_both_edit_paths(self):
        self.service.config_add('account')
        before = self.service.provide_config_arg('account')
        self.hub.push_full.reset_mock()
        for value in ('', '  ', None, 42):
            for entrypoint in ('rename', 'set'):
                with self.subTest(value=value, entrypoint=entrypoint):
                    with self.assertRaises(ValueError):
                        if entrypoint == 'rename':
                            self.service.config_rename('account', value)
                        else:
                            self.service.config_set('account', {'key': 'name', 'value': value})
                    self.assertEqual(self.service.provide_config_arg('account'), before)
        self.hub.push_full.assert_not_called()


class OcrTests(unittest.TestCase):
    def test_recovered_desktop_service_is_ready_without_autostarting_profiles(self):
        for recovery in ('', '1'):
            with self.subTest(recovery=recovery):
                service = BaasService(FakeHub())
                service._autostart = Mock()
                with patch.dict(os.environ, {'YAB_DESKTOP_RECOVERY': recovery}), \
                        patch('main.Main', return_value=SimpleNamespace(ready=True)), \
                        patch('server.service.threading.Thread') as thread:
                    service.init_ocr(['en-us'])
                    thread.call_args.kwargs['target']()
                self.assertTrue(service.ocr_ready)
                self.assertEqual(service._autostart.call_count, 0 if recovery else 1)

    def test_core_failure_does_not_become_ready_or_autostart(self):
        import main
        with patch.object(main.Main, 'init_ocr', return_value=False):
            core = main.Main(ocr_needed=['en-us'])
        self.assertFalse(core.ready)
        hub = FakeHub()
        service = BaasService(hub)
        service._autostart = Mock()
        with patch.object(main, 'Main', return_value=core):
            service.init_ocr(['en-us'])
            self.assertTrue(hub.meta_changed.wait(2))
        self.assertFalse(service.ocr_ready)
        self.assertTrue(service.ocr_error)
        service._autostart.assert_not_called()

    def test_client_object_left_after_failure_is_not_sufficient(self):
        hub = FakeHub()
        service = BaasService(hub)
        core = SimpleNamespace(ready=False, init_error='识别服务启动失败', ocr=object())
        with patch('main.Main', return_value=core):
            service.init_ocr(['en-us'])
            self.assertTrue(hub.meta_changed.wait(2))
        self.assertFalse(service.ocr_ready)
        self.assertEqual(service.ocr_error, '识别服务启动失败')


class GestureTests(unittest.TestCase):
    def control(self):
        from core.device.control.maatouch import MaaTouchControl
        control = MaaTouchControl.__new__(MaaTouchControl)
        control._lock = threading.Lock()
        control._sock = Mock()
        control._screen_size = (1280, 720)
        control.max_x, control.max_y = 1280, 720
        return control

    def test_long_click_waits_before_returning(self):
        control = self.control()
        started = time.monotonic()
        control.long_click(200, 200, .2)
        self.assertGreaterEqual(time.monotonic() - started, .2)
        self.assertIn(b'w 200\n', control._sock.sendall.call_args.args[0])

    def test_swipe_wait_covers_all_device_waits_and_holds_lock(self):
        import re
        control = self.control()
        waits = []

        def sleep(duration):
            self.assertTrue(control._lock.locked())
            waits.append(duration)

        with patch('core.device.control.maatouch.time.sleep', side_effect=sleep):
            control.swipe(0, 0, 100, 100, .3)
        content = control._sock.sendall.call_args.args[0]
        device_wait = sum(int(ms) for ms in re.findall(rb'w (\d+)\n', content)) / 1000
        self.assertGreaterEqual(sum(waits), device_wait)


class FrontendTests(ScratchTest):
    def source(self):
        webapp = self.scratch / 'webapp'
        webapp.mkdir()
        (webapp / 'package.json').write_text('{}', encoding='utf-8')
        return webapp

    def test_missing_assets_are_built_and_existing_files_are_retained(self):
        webapp = self.source()

        def build(command, **kwargs):
            if 'build' in command:
                self.assertIn('false', command)
                (webapp / 'dist').mkdir(exist_ok=True)
                (webapp / 'dist/index.html').write_text('网页', encoding='utf-8')

        with patch.object(frontend.shutil, 'which', return_value='tool'), \
                patch.object(frontend.subprocess, 'check_output', return_value='v24.0.0'), \
                patch.object(frontend.subprocess, 'run', side_effect=build) as run:
            frontend.ensure_frontend(self.scratch)
            self.assertTrue((webapp / 'dist/index.html').is_file())
            self.assertEqual(run.call_count, 2)
            frontend.ensure_frontend(self.scratch)
            self.assertEqual(run.call_count, 2)
            source = webapp / 'src/main.ts'
            source.parent.mkdir()
            source.write_text('// source changed', encoding='utf-8')
            newer = (webapp / 'dist/index.html').stat().st_mtime + 2
            os.utime(source, (newer, newer))
            frontend.ensure_frontend(self.scratch)
            self.assertEqual(run.call_count, 4)

    def test_missing_tools_report_setup_requirements_before_installing(self):
        self.source()
        for missing in ('node', 'pnpm'):
            with self.subTest(missing=missing), \
                    patch.object(frontend.shutil, 'which', side_effect=lambda name: None if name == missing else name), \
                    patch.object(frontend.subprocess, 'check_output', return_value='v24.22.1'), \
                    patch.object(frontend.subprocess, 'run') as run, \
                    self.assertRaisesRegex(RuntimeError, 'Node.js' if missing == 'node' else 'pnpm'):
                frontend.ensure_frontend(self.scratch)
            run.assert_not_called()

    def test_incompatible_installed_node_reports_requirement_before_installing(self):
        self.source()
        for version in ('v18.20.8', 'v20.19.0', 'v22.12.0', 'v23.11.0', 'v24.0.0-rc.1', 'v25.0.0'):
            with self.subTest(version=version), \
                    patch.object(frontend.shutil, 'which', return_value='tool'), \
                    patch.object(frontend.subprocess, 'check_output', return_value=version), \
                    patch.object(frontend.subprocess, 'run') as run, \
                    self.assertRaisesRegex(RuntimeError, 'Node.js 24'):
                frontend.ensure_frontend(self.scratch)
            run.assert_not_called()

    def test_existing_package_manager_is_used_without_version_pinning(self):
        webapp = self.source()

        def build(command, **kwargs):
            if 'build' in command:
                (webapp / 'dist').mkdir()
                (webapp / 'dist/index.html').write_text('网页', encoding='utf-8')

        with patch.object(frontend.shutil, 'which', side_effect=lambda name, **kwargs: name), \
                patch.object(frontend.subprocess, 'check_output', return_value='v24.22.1') as version, \
                patch.object(frontend.subprocess, 'run', side_effect=build) as run:
            frontend.ensure_frontend(self.scratch)
        version.assert_called_once_with(['node', '--version'], text=True)
        self.assertEqual(run.call_args_list[0].args[0], ['pnpm', 'install', '--frozen-lockfile'])
        self.assertEqual(run.call_args_list[1].args[0], ['pnpm', 'run', 'build', '--emptyOutDir', 'false'])
        self.assertNotIn('env', run.call_args.kwargs)

    def test_existing_built_assets_do_not_require_frontend_tools(self):
        webapp = self.source()
        (webapp / 'dist').mkdir()
        (webapp / 'dist/index.html').write_text('网页', encoding='utf-8')
        with patch.object(frontend.shutil, 'which', return_value=None) as which, \
                patch.object(frontend.subprocess, 'run') as run:
            frontend.ensure_frontend(self.scratch)
        which.assert_not_called()
        run.assert_not_called()

    def test_incomplete_packaged_app_fails_instead_of_serving_404(self):
        self.source()
        with patch.object(frontend.sys, 'frozen', True, create=True), self.assertRaises(RuntimeError):
            frontend.ensure_frontend(self.scratch)

    def test_source_distribution_uses_built_assets_without_developer_tools(self):
        webapp = self.source()
        (self.scratch / 'distribution.json').write_text('{"version":"1.4.3"}', encoding='utf-8')
        (webapp / 'dist').mkdir()
        (webapp / 'dist/index.html').write_text('网页', encoding='utf-8')
        newer = (webapp / 'dist/index.html').stat().st_mtime + 2
        os.utime(webapp / 'package.json', (newer, newer))
        with patch.object(frontend.shutil, 'which') as which, patch.object(frontend.subprocess, 'run') as run:
            frontend.ensure_frontend(self.scratch)
        which.assert_not_called()
        run.assert_not_called()

    def test_incomplete_source_distribution_never_installs_frontend_dependencies(self):
        self.source()
        (self.scratch / 'distribution.json').write_text('{}', encoding='utf-8')
        with patch.object(frontend.subprocess, 'run') as run, self.assertRaisesRegex(RuntimeError, '发行包缺少'):
            frontend.ensure_frontend(self.scratch)
        run.assert_not_called()


class DistributionTests(ScratchTest):
    def test_bundled_ocr_uses_platform_binary_without_downloading(self):
        from core.ocr.baas_ocr_client import server_installer

        for platform, executable in (('win32', 'BAAS_ocr_server.exe'), ('linux', 'BAAS_ocr_server')):
            with self.subTest(platform=platform):
                directory = self.scratch / platform
                directory.mkdir()
                from develop_tools.test.ocr_fixture import populate, miniature_catalog
                from core.ocr.baas_ocr_client.bundle_files import write_manifest
                populate(directory, executable)
                trusted = patch('core.ocr.baas_ocr_client.bundle_files.trusted_models', miniature_catalog)
                trusted.start()
                self.addCleanup(trusted.stop)
                write_manifest(directory, executable)
                with patch.object(server_installer, 'SERVER_BIN_DIR', str(directory)), \
                        patch.object(server_installer, 'is_distribution', return_value=True), \
                        patch.object(server_installer.sys, 'platform', platform), \
                        patch.object(server_installer, 'clone_repo') as clone, \
                        patch.object(server_installer.porcelain, 'ls_remote') as remote:
                    server_installer.check_git(Mock())
                    clone.assert_not_called()
                    remote.assert_not_called()

    def test_linux_bundle_rejects_windows_ocr_binary(self):
        from core.exception import OcrInternalError
        from core.ocr.baas_ocr_client import server_installer

        (self.scratch / 'BAAS_ocr_server.exe').write_bytes(b'wrong platform')
        with patch.object(server_installer, 'SERVER_BIN_DIR', str(self.scratch)), \
                patch.object(server_installer, 'is_distribution', return_value=True), \
                patch.object(server_installer.sys, 'platform', 'linux'), \
                patch.object(server_installer, 'clone_repo') as clone, \
                self.assertRaises(OcrInternalError):
            server_installer.check_git(Mock())
        clone.assert_not_called()

    def test_ocr_initializes_an_existing_empty_config_directory(self):
        from core.ocr.baas_ocr_client.Client import BaasOcrClient, ServerConfig
        ocr = self.scratch / 'ocr'
        (ocr / 'config').mkdir(parents=True)
        (ocr / 'resource').mkdir()
        defaults = {'ocr': {'server': {'host': '127.0.0.1', 'port': 8000}}}
        (ocr / 'resource/global_setting.json').write_text(json.dumps(defaults), encoding='utf-8')
        with patch.object(BaasOcrClient, 'server_folder_path', str(ocr)):
            config = ServerConfig()
        self.assertEqual(config.config, defaults)
        self.assertEqual(json.loads((ocr / 'config/global_setting.json').read_text()), defaults)

    @unittest.skipUnless(os.name == 'nt', 'Windows directory junction regression')
    def test_desktop_config_junctions_allow_first_start_and_preserve_settings(self):
        import _winapi
        from core.config.config_init import check_config
        from core.config.config_set import ConfigSet
        from core.ocr.baas_ocr_client.Client import BaasOcrClient, ServerConfig

        # Match the desktop layout: both mutable directories are shared junctions.
        shared = self.scratch / 'backend'
        version = self.scratch / 'versions' / 'test-version'
        ocr_relative = Path('core/ocr/baas_ocr_client/bin')
        ocr = version / ocr_relative
        ocr.mkdir(parents=True)
        for relative in (Path('config'), ocr_relative / 'config'):
            target = shared / relative
            target.mkdir(parents=True)
            _winapi.CreateJunction(str(target), str(version / relative))
        (ocr / 'resource').mkdir()
        defaults = {'ocr': {'server': {'host': '127.0.0.1', 'port': 8000}}}
        (ocr / 'resource/global_setting.json').write_text(json.dumps(defaults), encoding='utf-8')

        os.chdir(version)
        with patch.object(ConfigSet, 'static_config', None), \
                patch.object(BaasOcrClient, 'server_folder_path', str(ocr)):
            check_config(['default_config'])
            ConfigSet('default_config').set('name', '保留我的配置')
            config = ServerConfig()
            self.assertEqual(config.config, defaults)
            config.config['ocr']['server']['port'] = 9000
            config.save()
            check_config(['default_config'])
            self.assertEqual(ServerConfig().port, 9000)
            self.assertEqual(ConfigSet('default_config').get('name'), '保留我的配置')
        self.assertEqual(json.loads((shared / ocr_relative / 'config/global_setting.json').read_text())
                         ['ocr']['server']['port'], 9000)


class CliTests(unittest.TestCase):
    def test_api_only_skips_frontend_build(self):
        from server.__main__ import main
        with patch('sys.argv', ['server', '--api-only']), \
                patch.dict(os.environ, {'BAAS_WEBUI_TOKEN': ''}), \
                patch('server.__main__.ensure_frontend') as build, \
                patch('server.__main__.create_app') as app, \
                patch('server.__main__.uvicorn.run'):
            main()
        build.assert_not_called()
        app.assert_called_once_with(serve_webapp=False, listener={'host': '127.0.0.1', 'port': 22267})

    def test_remote_binding_requires_environment_password(self):
        from server.__main__ import main
        with patch('sys.argv', ['server', '--host', '0.0.0.0']), \
                patch.dict(os.environ, {'BAAS_WEBUI_TOKEN': ''}), \
                self.assertRaises(SystemExit) as error:
            main()
        self.assertEqual(error.exception.code, 2)

    def test_remote_binding_with_password_can_start(self):
        from server.__main__ import main
        with patch('sys.argv', ['server', '--host', '0.0.0.0']), \
                patch.dict(os.environ, {'BAAS_WEBUI_TOKEN': secrets.token_urlsafe(16)}), \
                patch('server.__main__.ensure_frontend') as build, \
                patch('server.__main__.create_app'), \
                patch('server.__main__.uvicorn.run') as run:
            main()
        build.assert_called_once()
        run.assert_called_once()


if __name__ == '__main__':
    unittest.main()
