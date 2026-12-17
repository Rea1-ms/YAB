import asyncio
import json
import os
import threading
import unittest
from unittest.mock import patch

from develop_tools.test import test_webui_access
from develop_tools.test_output import new_test_directory
from server.hub import Hub
from server.diagnostics import Journal


class Diagnostics(unittest.IsolatedAsyncioTestCase):
    request = test_webui_access.AccessTests.request

    def setUp(self):
        self.root = new_test_directory(self, 'diagnostics-')
        env = patch.dict(os.environ, YAB_DATA_DIR=str(self.root), BAAS_WEBUI_TOKEN='FAKE_MARK')
        env.start()
        self.addCleanup(env.stop)

    def test_launch_rotation_and_push(self):
        foreign = self.root / 'logs' / 'other.log'
        foreign.parent.mkdir()
        foreign.write_text('other')
        for i in range(12):
            journal = Journal(800, 800)
            hub = Hub()
            if not i:
                first = hub
            hub.journal = journal
            hub.run_id = lambda c: c + '42'
            hub.push = lambda *a: self.assertNotIn('MARK', str(a))
            def emit(c):
                for _ in range(251) if i == 0 else range(4):
                    hub.log(c, 2, '中文 password=OTHER_MARK')
                    hub.log(c, 1, 'FAKE_MARK')
            threads = [threading.Thread(target=emit, args=(c,)) for c in 'ab']
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            for n in range(16):
                journal.event(3, f'异常 {i} {n} Authorization: Bearer OTHER_MARK')
            hub.log('a', 1, 'last')
        self.assertEqual(len(first.log_cache['a']), 500)
        self.assertNotIn('MARK', str(hub.log_cache))
        self.assertEqual(foreign.read_text(), 'other')
        for name, count in [('system', 5), ('tasks', 10)]:
            files = list(foreign.parent.glob(f'yab-{name}*.jsonl'))
            self.assertEqual(len(files), count)
            for file in files:
                self.assertLessEqual(file.stat().st_size, 800)
                self.assertNotIn(b'MARK', file.read_bytes())
                rows = [json.loads(line) for line in file.read_bytes().splitlines()]
                if name == 'tasks':
                    self.assertEqual(rows[-1]['run_id'], 'a42')
                    self.assertEqual(rows[-1]['m'], 'last')
        self.assertIn('异常 11 15', journal.tail()[-1]['m'])

    def test_hook_and_private_config(self):
        import sys
        from core.redact import remember_private
        from server.diagnostics import install
        journal = Journal()
        remember_private({'push_onepush': [{'key': 'BARE_MARK'}]})
        journal.event(2, 'trouble BARE_MARK')
        with patch.object(sys, 'excepthook'), patch.object(sys, 'unraisablehook'), \
                patch.object(threading, 'excepthook'), patch.object(sys, 'stderr'):
            install(journal)
            install(journal)
            try:
                raise ValueError('UNLABELLED_MARK')
            except ValueError:
                sys.excepthook(*sys.exc_info())
        self.assertEqual(len(journal.tail()), 2)
        self.assertIn('ValueError', journal.tail()[-1]['m'])
        self.assertNotIn(b'MARK', (self.root / 'logs/yab-system.jsonl').read_bytes())

    async def test_auth_and_links(self):
        from server.app import create_app
        app = create_app(False)
        journal = Journal()
        journal.event(2, 'visible token=OTHER_MARK')
        headers = {'authorization': 'Bearer FAKE_MARK'}
        async def check(status, **kw):
            messages = await self.request(app, '/api/diagnostics', **kw)
            self.assertEqual(messages[0]['status'], status)
            return messages[-1]['body']
        await check(401)
        await check(403, headers=headers, client='192.0.2.1')
        await check(403, headers={**headers, 'x-forwarded-for': '127.0.0.1'})
        data = await check(200, headers=headers)
        self.assertIn(b'visible', data)
        self.assertNotIn(b'MARK', data)
        file = self.root / 'logs/yab-system.jsonl'
        file.rename(self.root / 'original')
        foreign = self.root / 'outside'
        foreign.write_text('{"m":"outside","l":1,"t":100}')
        os.link(foreign, file)
        journal.event(1, 'new')
        self.assertNotIn(b'outside', await check(200, headers=headers))
        self.assertNotIn('new', foreign.read_text())
        with patch('pathlib.Path.mkdir', side_effect=PermissionError):
            journal.event(1, 'write denied')

    def test_channel_labels_survive_private_parameter_masking(self):
        from core.push_config import provider_catalog
        from core.redact import redact, remember_private
        rows = [{'provider': item['id'], 'params': {'token': 'FAKE_CHANNEL_MARK'}}
                for item in provider_catalog()]
        remember_private({'push_onepush': rows})
        for row in rows:
            text = row['provider'] + ' FAKE_CHANNEL_MARK'
            self.assertEqual(redact(text), row['provider'] + ' [***]')
        self.assertEqual(redact('pass\x1b[31mword=FAKE_MARK'), '[***]')

    def test_tail_rechecks_fields_and_caps_each_file(self):
        journal = Journal()
        journal.event(1, 'start')
        file = self.root / 'logs/yab-system.jsonl'
        with file.open('ab') as output:
            output.write(b'{"t":1,"l":2,"m":"too old"}\n' + b'x' * 132000 + b'\n')
            output.write(b'{"t":1,"l":2,"m":"\\ud800"}\n')
            output.write(b'{"t":1,"l":2,"m":"short cookie=OTHER_MARK","hidden":"OTHER_MARK"}\n')
        self.assertEqual(journal.tail(), [{'t': 1, 'l': 2, 'm': 'short [***]'}])
        for i in range(550):
            journal.event(1, str(i))
        self.assertEqual(len(journal.tail()), 500)
        self.assertEqual(journal.tail()[0]['m'], '50')

    async def test_pending_log_does_not_hold_cache_or_delay_acknowledgements(self):
        hub = Hub()
        hub.set_loop(asyncio.get_running_loop())
        hub.journal = Journal()
        frames = []
        slow = asyncio.Event()
        class Socket:
            async def send_text(self, message):
                frame = json.loads(message)
                if frame.get('o') == 'add':
                    await slow.wait()
                frames.append(frame)
        ws = Socket()
        hub.connect(ws)
        hub.register_rpc('Meta', 'ping', lambda *_: 'ok')
        blocked, release = threading.Event(), threading.Event()
        push = hub.push

        def delay(*args):
            blocked.set()
            release.wait(3)
            push(*args)

        hub.push = delay
        worker = asyncio.create_task(asyncio.to_thread(hub.log, 'a', 1, 'telegram token=OTHER_MARK'))
        try:
            self.assertTrue(await asyncio.to_thread(blocked.wait, 2))
            self.assertTrue(hub._log_lock.acquire(blocking=False))
            hub._log_lock.release()
            await hub.subscribe(ws, 'Log:a')
            self.assertFalse(release.is_set() or worker.done())
            self.assertEqual(frames[0]['v'][0]['m'], 'telegram [***]')
            release.set()
            await worker
            await hub.rpc(ws, 'Meta', 'ping', {}, 42)
            self.assertEqual(frames[-1]['i'], 42)
            slow.set()
            await asyncio.gather(*hub._writes[ws])
            self.assertEqual(frames[-1]['v'], frames[0]['v'][0])
            self.assertNotIn('MARK', str(frames))
        finally:
            release.set()
            slow.set()
            await worker
            hub.disconnect(ws)
