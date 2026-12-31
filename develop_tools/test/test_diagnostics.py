import asyncio
import gzip
from contextlib import chdir
from pathlib import Path
import json
import os
import subprocess
import sys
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
            archives = list(foreign.parent.glob(f'yab-{name}*.jsonl.gz'))
            self.assertEqual(len(files), count if name == 'tasks' else 1)
            self.assertEqual(len(archives), 10 if name == 'tasks' else 4)
            for file in files + archives:
                data = gzip.decompress(file.read_bytes()) if file.suffix == '.gz' else file.read_bytes()
                self.assertLessEqual(len(data), 800)
                self.assertNotIn(b'MARK', data)
                rows = [json.loads(line) for line in data.splitlines()]
                if name == 'tasks' and file.suffix == '.jsonl':
                    self.assertEqual(rows[-1]['run_id'], 'a42')
                    self.assertEqual(rows[-1]['m'], 'last')
        self.assertIn('异常 11 15', journal.tail()[-1]['m'])

    def test_day_change_and_full_segment_preserve_complete_records(self):
        journal = Journal(800, 800)
        journal.event(1, 'yesterday', 'a')
        active = journal.directory / 'yab-tasks.jsonl'
        old = active.stat().st_mtime - 86400
        os.utime(active, (old, old))
        journal = Journal(800, 800)
        for i in range(7):
            journal.event(1, str(i), 'a')
        archives = sorted(journal.directory.glob('yab-tasks.*.jsonl.gz'), reverse=True)
        messages = []
        for path in archives + [active]:
            data = gzip.decompress(path.read_bytes()) if path != active else path.read_bytes()
            messages.extend(json.loads(line)['m'] for line in data.splitlines())
        self.assertEqual(messages, ['yesterday', *map(str, range(7))])
        os.utime(archives[0], (old - 14 * 86400, old - 14 * 86400))
        Journal().event(1, 'new launch', 'b')
        self.assertFalse(archives[0].exists())

    def test_oversized_legacy_task_is_archived_even_on_same_day(self):
        import errno
        import shutil
        journal = Journal(task_limit=800)
        journal.directory.mkdir()
        path = journal.directory / 'yab-tasks.2.jsonl'
        path.write_bytes(b'x' * 900)
        modified = path.stat().st_mtime
        oldest = journal.directory / 'yab-tasks.10.jsonl.gz'
        oldest.write_bytes(gzip.compress(b'old'))
        copy = shutil.copyfileobj

        def interrupted(src, dst, length):
            if oldest.exists():
                raise OSError(errno.ENOSPC, 'disk full')
            copy(src, dst, length)

        with patch.object(shutil, 'copyfileobj', side_effect=interrupted):
            journal.event(1, 'after upgrade', 'a')
        archived = journal.directory / 'yab-tasks.1.jsonl.gz'
        self.assertEqual(gzip.decompress(archived.read_bytes()), b'x' * 900)
        self.assertAlmostEqual(archived.stat().st_mtime, modified, delta=1)
        self.assertIn('after upgrade', (journal.directory / 'yab-tasks.jsonl').read_text())
        self.assertFalse(list(journal.directory.glob('*.tmp')))

    def test_storm_is_visible_in_task_stream_and_disk_and_resets(self):
        hub = Hub()
        hub.journal = Journal()
        frames = []
        hub.push = lambda topic, op, entry: frames.append(entry['m'])
        for _ in range(120):
            hub.log('a', 3, 'network offline')
        hub.log('b', 3, 'network offline')
        hub.log('a', 1, 'connected')
        hub.log('a', 3, 'network offline')
        self.assertIn('日志重复异常', frames[99])
        self.assertEqual(frames[100:], ['network offline', 'connected', 'network offline'])
        saved = (hub.journal.directory / 'yab-tasks.jsonl').read_bytes().splitlines()
        self.assertEqual([json.loads(line)['m'] for line in saved], frames)

    def test_rate_warning_precedes_compression_and_rearms_after_a_minute(self):
        from server.diagnostics import LogRate
        with patch('server.diagnostics.time.monotonic', side_effect=[0, 1, 2, 61]):
            rate = LogRate()
            payload = 'x' * (10 * 1024**2)
            self.assertIn('10 MiB', rate.observe(1, payload)[0])
            self.assertEqual(rate.observe(1, 'normal'), (None, False))
            self.assertIn('10 MiB', rate.observe(1, payload)[0])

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

    def test_provider_fields_and_nested_credentials_are_filtered(self):
        from core.redact import redact, remember_private
        for key in ('agent_id', 'endpoint', 'user', 'email', 'session_id', 'api_url', 'ciphertext'):
            self.assertNotIn('SAMPLE_VALUE', redact(f'failed "{key}": "SAMPLE_VALUE"'))
        remember_private({'advanced': [{'session_id': 'NESTED_SAMPLE_VALUE'}]})
        self.assertEqual(redact('failed NESTED_SAMPLE_VALUE'), 'failed [***]')
        self.assertEqual(redact('user action completed'), 'user action completed')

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
        with patch('server.diagnostics.time.time', return_value=5):
            journal.event(2, 'rollback')
        self.assertEqual(journal.tail()[-1]['m'], 'rollback')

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
            await asyncio.wait_for(asyncio.to_thread(hub.log, 'a', 1, 'B'), 1)
            self.assertFalse(worker.done())
            release.set()
            await worker
            await hub.rpc(ws, 'Meta', 'ping', {}, 42)
            self.assertEqual(frames[-1]['i'], 42)
            slow.set()
            await asyncio.gather(*hub._writes[ws])
            self.assertEqual([x.get('o', x.get('i')) for x in frames], ['full', 42, 'add'])
            self.assertEqual(frames[-1]['v']['m'], 'B')
            self.assertEqual([json.loads(line)['m'] for line in
                              (self.root / 'logs/yab-tasks.jsonl').read_bytes().splitlines()],
                             ['telegram [***]', 'B'])
            await hub.rpc(ws, 'Meta', 'ping', {}, 43)
            self.assertEqual(frames[-1]['i'], 43)
            self.assertNotIn('MARK', str(frames))
        finally:
            release.set()
            slow.set()
            await worker
            hub.disconnect(ws)

    async def test_subscription_boundary_and_blocked_disk(self):
        hub = Hub()
        hub.set_loop(asyncio.get_running_loop())
        hub.journal = Journal()
        frames, gate = [], asyncio.Event()
        entered, resume = threading.Event(), threading.Event()
        original = hub.journal.event

        def write(*args):
            entered.set()
            resume.wait(4)
            original(*args)

        class Socket:
            async def send_text(self, message):
                await gate.wait()
                frames.append(json.loads(message))

        ws = Socket()
        hub.connect(ws)
        hub.journal.event = write
        with patch('server.hub.time.time', return_value=1000):
            worker = asyncio.create_task(asyncio.to_thread(hub.log, 'a', 2, 'repeat'))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                first = asyncio.create_task(hub.subscribe(ws, 'Log:a'))
                await asyncio.sleep(0)
                self.assertIn(ws, hub.topics['Log:a'])
                hub.log('a', 2, 'repeat')
                self.assertFalse(worker.done())
                self.assertFalse(first.done())
                gate.set()
                await first
            finally:
                gate.set()
                resume.set()
                await worker
        await asyncio.sleep(0)
        await asyncio.gather(*hub._writes[ws])
        self.assertEqual([f['o'] for f in frames], ['full', 'add'])
        self.assertNotEqual(frames[0]['v'][0]['id'], frames[1]['v']['id'])
        await hub.unsubscribe(ws, 'Log:a')
        hub.log('a', 1, 'after')
        await hub.subscribe(ws, 'Log:a')
        await asyncio.sleep(0)
        self.assertEqual(len(frames), 3)
        self.assertEqual(frames[-1]['v'], list(hub.log_cache['a']))
        hub.disconnect(ws)
        self.assertFalse(hub._log_cutoff)

    def test_launch_interleaving_between_processes(self):
        child = """
from server.diagnostics import Journal
import sys
j = Journal(800, 800)
for line in sys.stdin:
    j.event(1, line.strip(), 'same')
    print(j.launch, flush=True)
"""
        def launch():
            return subprocess.Popen([sys.executable, '-B', '-c', child], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, text=True)

        with launch() as a, launch() as b:
            try:
                for n in range(14):
                    for proc, name in [(a, 'A'), (b, 'B')]:
                        print(name + str(n), file=proc.stdin, flush=True)
                        self.assertTrue(proc.stdout.readline().strip())
            finally:
                a.stdin.close()
                b.stdin.close()
        self.assertEqual((a.returncode, b.returncode), (0, 0))
        paths = list((self.root / 'logs').glob('yab-tasks*.jsonl'))
        self.assertEqual(len(paths), 2)
        last = set()
        for path in paths:
            self.assertLessEqual(path.stat().st_size, 800)
            rows = [json.loads(line) for line in path.read_bytes().splitlines()]
            self.assertEqual(len({row['launch'] for row in rows}), 1)
            self.assertEqual(len({row['m'][0] for row in rows}), 1)
            last.add(rows[-1]['m'])
        self.assertEqual(last, {'A13', 'B13'})

    def test_multiline_masking_by_source_at_all_backend_exits(self):
        from core.config.config_io import read_main_config
        from core.push_config import validate_channels
        hub = Hub()
        hub.journal = Journal()
        frames = []
        hub.push = lambda *args: frames.append(args)
        profile = self.root / 'config.json'
        channels = validate_channels([
            {'provider': 'smtp', 'enabled': True,
             'params': {'password': 'Q7x', 'host': 'smtp.invalid', 'user': 'fixture-user'}},
            {'provider': 'telegram', 'enabled': True, 'params': {'token': 'fixture-key', 'userid': 123456}},
            {'provider': 'custom', 'enabled': True, 'params': {'url': 'https://example.invalid', 'datatype': 'json'}}
        ], require_complete=True)
        profile.write_text(json.dumps({'push_onepush': channels, 'push_telegram_chat_id': '-2468'}))
        read_main_config(profile)
        for source in ['__server__', None]:
            for message in ['Authorization: Bearer', '', 'MOCK-ONE', 'pass\nword=MOCK-TWO', 'pass\\nword=MOCK-ESCAPED',
                            'pass', 'word="', 'MOCK-THREE"', 'p', 'ass', 'word', ':', 'MOCK-SIX', 'token=abc', '  MOCK-FOUR',
                            'pass\x1b[31mword:', 'MOCK-FIVE', 'password=' + ' ' * 66000, 'MOCK-LONG',
                            'Q7x 123456 -2468', 'json telegram email']:
                hub.log(source, 1, message)
                hub.log('other', 2, 'other profile')
        self.assertTrue(all(row['m'] == 'other profile' for row in hub.log_cache['other']))
        self.assertEqual(hub.log_cache['__server__'][-1]['m'], 'json telegram email')
        self.assertNotIn('other profile', str(hub.journal.tail()))
        for output in [str(hub.log_cache), str(frames), str(hub.journal.tail()),
                       *(path.read_text('utf8') for path in (self.root / 'logs').glob('*.jsonl'))]:
            self.assertNotRegex(output, r'MOCK-|Q7x|\b123456\b|-2468')
            self.assertIn('json telegram email', output)

    def test_failed_delivery_does_not_wedge_next_append(self):
        hub = Hub()
        hub.journal = Journal()
        def fail(*_):
            raise RuntimeError('closed')
        hub.push = fail
        with self.assertRaises(RuntimeError):
            hub.log('a', 1, 'first')
        messages = []
        hub.push = lambda *args: messages.append(args[-1]['m'])
        hub.log('a', 1, 'next')
        self.assertEqual(messages, ['next'])
        self.assertEqual(len((self.root / 'logs/yab-tasks.jsonl').read_bytes().splitlines()), 2)

    async def test_profile_names_and_legacy_archives_are_independent(self):
        from server.service import BaasService
        with chdir(self.root), patch.dict(os.environ, YAB_DATA_DIR='', YAB_CONFIG_DIR='', YAB_LOG_ROOT=''):
            old = Path('config/logs/yab-system.jsonl')
            old.parent.mkdir(parents=True)
            old.write_text('old')
            hub = Hub()
            hub.journal = Journal()
            hub.set_loop(asyncio.get_running_loop())
            service = BaasService(hub)
            hub.log(None, 2, 'system only')
            for name in ('logs', '__server__'):
                service.config_add(name)
                hub.log(name, 1, 'profile only')
                self.assertEqual(hub.log_cache[name][-1]['m'], 'profile only')
                self.assertTrue(service.shortcut_profiles()[name])
            self.assertEqual([r['m'] for r in hub.journal.tail()], ['system only'])
            self.assertEqual(next(Path('logs/legacy').glob('*/yab-system.jsonl')).read_text(), 'old')
            old.write_text('shared')
            with patch('server.service.shutil.rmtree') as remove:
                service.config_delete('logs')
                remove.assert_called_once_with(old.parent.resolve())
            self.assertEqual({x.read_text() for x in Path('logs/legacy').glob('*/yab-system.jsonl')},
                             {'old', 'shared'})
            self.assertTrue(Path('logs/yab-tasks.jsonl').is_file())
            self.assertEqual(len(hub.journal.tail()), 1)

    def test_query_masks_legacy_continuations_by_stream(self):
        journal = Journal()
        journal.directory.mkdir()
        with (journal.directory / 'yab-desktop.jsonl').open('w', encoding='utf8') as stream:
            for message in ['[stderr] password="', '[stdout] json telegram', '[stderr] MOCK-VALUE"',
                            '[stdout] pass\nword=MOCK-OTHER', '[stderr] done']:
                print(json.dumps({'t': 5, 'l': 2, 'm': message}), file=stream)
        rows = journal.tail()
        self.assertNotIn('MOCK-', str(rows))
        self.assertEqual(rows[1]['m'], '[stdout] json telegram')
        self.assertEqual(rows[-1]['m'], '[stderr] done')

    def test_fragmented_fields_and_values_at_every_exit(self):
        from core.redact import Redactor, redact, remember_private
        secret = 'ZXcvY78A'
        remember_private({'push_onepush': [{'provider': 'telegram', 'params': {'token': secret}}]})
        stream = Redactor()
        self.assertEqual(stream('Z'), 'Z')
        self.assertEqual(stream(secret[1:]), '[***]')
        marked = '99:bb-77='
        remember_private({'push_onepush': [{'params': {'token': marked}}]})
        for split in range(1, len(marked)):
            self.assertEqual(stream('raw ' + marked[:split]), 'raw [***]')
            self.assertEqual(stream(marked[split:]), '[***]')
        self.assertEqual(stream('healthy'), 'healthy')
        for channel in ('SMTP', 'telegram', 'json', 'healthy'):
            stream('Authorization: Bearer first')
            self.assertEqual(stream(channel), channel)
        stream('Authorization: Bearer partial')
        stream('')
        self.assertEqual(stream('X900'), '[***]')
        self.assertEqual(stream('healthy'), 'healthy')
        hub = Hub()
        hub.journal = Journal()
        pushed = []
        hub.push = lambda topic, op, row: pushed.append(row['m'])
        samples = []
        for label in ('密码', '令牌', '密钥', '凭据', '口令'):
            samples.extend([label[0], label[1] + ':FAKE-CN', 'healthy'])
        for marker in ('|', '>-', '|+'):
            samples.extend(['token: ' + marker, '', 'FAKE-BLOCK', 'healthy'])
        for index in range(1, len(secret)):
            left, right = secret[:index], secret[index:]
            samples.extend(['raw ' + left + '\n' + right, 'raw ' + left, '', right,
                            'Authorization: Bearer ' + left, right, 'healthy'])
        for message in samples:
            hub.log('a', 1, message)
            hub.log('b', 1, 'telegram json')
            hub.log(None, 1, message)
        self.assertTrue(all(row['m'] == 'telegram json' for row in hub.log_cache['b']))
        for output in [[row['m'] for row in hub.log_cache['a']], pushed[::2],
                       [row['m'] for row in hub.journal.tail()],
                       *[[row['m'] for row in map(json.loads, path.read_bytes().splitlines())
                          if row.get('config') != 'b'] for path in hub.journal.directory.glob('*.jsonl')]]:
            self.assertEqual(len(output), len(samples))
            self.assertNotRegex(''.join(output), 'FAKE-|ZXcv|Y78A')
            for raw, value in zip(samples, output):
                if raw == 'healthy':
                    self.assertEqual(value, raw)
                elif raw.startswith('raw '):
                    self.assertEqual(value, 'raw [***]')
                elif raw and raw in secret:
                    self.assertEqual(value, '[***]')
        for i in range(1, len(secret)):
            self.assertEqual(redact('raw ' + secret[:i] + '\n' + secret[i:]), 'raw [***]')

    def test_adjacent_fragments_and_multiple_auth_continuations(self):
        from core.redact import Redactor, remember_private
        secret = 'ZXcvY78A'
        remember_private({'push_onepush': [{'params': {'token': secret}}]})
        hub = Hub()
        hub.journal = Journal()
        pushed = []
        hub.push = lambda topic, op, row: pushed.append(row['m'])
        rows = []
        for left, right in [('raw [', ']'), ('raw /', '/'), ('prefix', 'suffix'), ('中文', '正文')]:
            for i in range(1, len(secret)):
                rows.extend([(left + secret[:i], left + '[***]'), ('', ''),
                             (secret[i:] + right, '[***]' + right)])
        rows.extend([('raw [ZX', 'raw [[***]'), ('cv', '[***]'), ('Y7', '[***]'), ('8A]', '[***]]'),
                     ('Authorization: Bearer HEAD9', '[***]'), ('TAIL7', '[***]'), ('', ''),
                     ('END8', '[***]'), ('healthy telegram json', 'healthy telegram json'),
                     ('event2', 'event2')])
        for raw, _ in rows:
            hub.log('a', 1, raw)
            hub.log('b', 1, 'telegram json')
            hub.log(None, 1, raw)
        expected = [clean for _, clean in rows]
        self.assertEqual([r['m'] for r in hub.log_cache['a']], expected)
        self.assertEqual(pushed[::2], expected)
        self.assertTrue(all(m == 'telegram json' for m in pushed[1::2]))
        self.assertEqual([r['m'] for r in hub.journal.tail()], expected)
        for name in ('yab-tasks.jsonl', 'yab-system.jsonl'):
            path = hub.journal.directory / name
            self.assertEqual([r['m'] for r in map(json.loads, path.read_bytes().splitlines())
                              if r.get('config') != 'b'], expected)
        stream = Redactor()
        remember_private({'push_onepush': [{'params': {'token': 'fix-demo-9'}}]})
        self.assertEqual(stream('suffix'), 'suffix')
        self.assertEqual(stream('-demo-9]'), '[***]]')
        stream('Authorization: Bearer HEAD9')
        for _ in range(32):
            stream('TAIL7')
        self.assertEqual(stream('event2'), 'event2')

    def test_merge_registered_ranges_fragments_and_fields_before_delivery(self):
        import core.redact as privacy
        from unittest.mock import patch
        main = 'Lm6pqR7Q'
        for overlap in (1, 3, 6):
            neighbor = main[-overlap:] + 'Bx93'
            for values in ([main], [main, neighbor], [neighbor, main]):
                with self.subTest(overlap=overlap, order=values), patch.object(
                        privacy, '_secrets', return_value=values):
                    stream = privacy.Redactor()
                    self.assertEqual(stream(main), '[***]')
                    self.assertEqual(stream('普通 ' + main + ' password=x'), '普通 [***] [***]')
                    if len(values) == 2:
                        self.assertEqual(privacy.redact(main + 'Bx93'), '[***]')
                        self.assertEqual(stream(main + 'Bx93'), '[***]')
        with patch.object(privacy, '_secrets', return_value=[main, 'Qx9CbaEG', 'fix-demo-9']):
            hub = Hub()
            hub.journal = Journal()
            pushed = []
            hub.push = lambda topic, op, row: pushed.append(row['m'])
            samples = [(main, '[***]'), ('suffix', 'suffix'),
                       ('-demo-9 保留 password=unseen', '[***] 保留 [***]')]
            for i in range(1, len(main)):
                samples.extend([(main[:i], 'L' if i == 1 else '[***]'),
                                (main[i:] + ' 后缀 password=x', '[***] 后缀 [***]'),
                                ('密码=x ' + main[:i], '[***]'), (main[i:] + ' 正常', '[***] 正常')])
            samples.append(('正常 telegram json', '正常 telegram json'))
            for message, _ in samples:
                hub.log('a', 1, message)
                hub.log('b', 1, '正常 telegram json')
                hub.log(None, 1, message)
            expected = [value for _, value in samples]
            self.assertEqual([row['m'] for row in hub.log_cache['a']], expected)
            self.assertEqual(pushed[::2], expected)
            self.assertEqual(set(pushed[1::2]), {'正常 telegram json'})
            for name in ('yab-tasks.jsonl', 'yab-system.jsonl'):
                file = hub.journal.directory / name
                self.assertEqual([row['m'] for row in map(json.loads, file.read_bytes().splitlines())
                                  if row.get('config') != 'b'], expected)
            self.assertEqual([row['m'] for row in hub.journal.tail()], expected)
