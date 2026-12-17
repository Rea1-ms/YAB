import asyncio
import json
import os
import unittest
from unittest.mock import patch

from develop_tools.test import test_webui_access
from develop_tools.test_output import new_test_directory
from server.app import create_app
from server.hub import Hub
from server.service import BaasService


class Shortcuts(unittest.IsolatedAsyncioTestCase):
    request = test_webui_access.AccessTests.request

    async def test_private_controls_and_directory_identity(self):
        base = new_test_directory(self, 'hotkeys-')
        with patch.dict(os.environ, YAB_CONFIG_DIR=str(base), YAB_DATA_DIR=str(base),
                        YAB_DESKTOP_UPDATE_TOKEN='fixture'), \
                patch.object(BaasService, 'start') as start, patch.object(BaasService, 'stop') as stop:
            for name in ('a', 'b'):
                profile = base / 'profiles' / name
                profile.mkdir(parents=True)
                (profile / 'config.json').write_text('{"name":"same"}')
            app = create_app(False, access_token='web')
            headers = {'authorization': 'Bearer web', 'x-yab-desktop-token': 'fixture'}

            async def send(body, status=200, **args):
                response = await self.request(app, '/api/desktop-shortcuts', 'POST',
                                              headers=args.pop('headers', headers),
                                              body=json.dumps(body).encode(), **args)
                self.assertEqual(response[0]['status'], status)
                return json.loads(response[-1]['body'])

            await send({}, 403, headers={'authorization': 'Bearer web'})
            await send({}, 403, client='192.0.2.5')
            await send({}, 403, headers={**headers, 'origin': 'https://example.invalid'})
            await send({'action': 'list', 'padding': 'x' * 4096}, 413)
            await send({'action': 'list', 'path': '..'}, 400)
            ids = await send({'action': 'list'})
            with patch('server.service.config_path', side_effect=PermissionError):
                unknown = await send({'action': 'list'})
                self.assertIsNone(unknown['b'])
            self.assertEqual(await send({'action': 'list'}), ids)
            toggle = {'action': 'toggle', 'dir': 'b', 'id': ids['b']}
            for invalid in ('F9', 'ALT+X', 'Ctrl+F99', None, ['Alt+B']):
                await send(dict(toggle, sequence=1, key=invalid), 400)
            await send(dict(toggle, dir='a'), 409)
            await send(dict(toggle, dir='same'), 409)
            await send(dict(toggle, dir='../b'), 409)
            (profile / 'config.json').write_text('{"name":"changed"}')
            await send(toggle)
            start.assert_called_once_with('b')
            # A lost reply can precede or follow the server accepting the request.
            fence = {'action': 'settle', 'dir': 'b', 'sequence': 5}
            for invalid in [True, 0, -1, None, '5', 2**53]:
                await send(dict(fence, sequence=invalid), 400)
            await send(fence, 403, client='192.0.2.5')
            self.assertEqual(await send(fence), {'settled': 5})
            await send(dict(toggle, sequence=5), 409)
            await send(dict(toggle, sequence=4), 409)
            start.assert_called_once_with('b')
            await send(dict(toggle, sequence=6))
            await send(fence)
            await send(dict(toggle, sequence=6), 409)
            self.assertEqual(start.call_count, 2)
            start.reset_mock()
            profile.rename(base / 'old')
            profile.mkdir()
            (profile / 'config.json').write_text('{}')
            await send(toggle, 409)
            start.assert_not_called()
            stop.assert_not_called()

            service = BaasService(Hub())
            service.hub.set_loop(asyncio.get_running_loop())
            service._set_state('a', running=True, mode='single')
            with self.assertRaises(ValueError):
                service.toggle_shortcut('a', ids['a'])
            service._set_state('a', running=True, mode='scheduler')
            service.toggle_shortcut('a', ids['a'])
            stop.assert_called_once_with('a')
            service._set_state('a', current='正在停止')
            with self.assertRaises(ValueError):
                service.toggle_shortcut('a', ids['a'])
            service._desktop_update_pending = True
            with self.assertRaises(ValueError):
                service.toggle_shortcut('a', ids['a'])
            stop.assert_called_once_with('a')

    def test_loopback_validation(self):
        from server.security import is_loopback
        for host in ['localhost', '127.0.0.1', '127.0.0.2', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.2']:
            self.assertTrue(is_loopback(host), host)
        for host in ['::', '0.0.0.0', '127.1', '127.0.0.1.invalid', '::ffff:192.0.2.2', '192.0.2.2']:
            self.assertFalse(is_loopback(host), host)
