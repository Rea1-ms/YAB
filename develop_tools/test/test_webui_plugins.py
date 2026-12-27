"""Plugin integration with disposable profiles, real workers and a simulated device."""

import asyncio
import io
import json
import os
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4
from zipfile import ZipFile

from server.app import create_app
from server.hub import Hub
from server.plugins.errors import PluginError
from server.service import BaasService
from develop_tools.test import test_webui_access as access


class ActivityTakeoverTests(unittest.TestCase):
    def test_takeover_requires_quest_tab_and_supported_stage_data(self):
        from core import picture
        from module.activities import activity_utils
        from server.plugins.automation_current import push_current_stage

        worker = Mock(current_game_activity='ThePromiseOfTheSummerSky')
        with patch.object(picture, 'co_detect', return_value='activity_menu'), \
                patch.object(picture, 'match_any_img_feature', return_value=False) as quest, \
                patch.object(activity_utils, 'explore_missions_from_list') as explore:
            with self.assertRaises(PluginError) as rejected:
                push_current_stage(worker)
            self.assertEqual(rejected.exception.code, 'UNSUPPORTED_PAGE')
            quest.return_value = True
            for missions in ([], ['unknown'], ['burst'] * 101):
                with patch.object(activity_utils, 'get_stage_data', return_value={'mission': missions, 'total_story': 0}), \
                        self.assertRaises(PluginError) as rejected:
                    push_current_stage(worker)
                self.assertEqual(rejected.exception.code, 'UNSUPPORTED_ACTIVITY')
            explore.assert_not_called()
            worker.click.assert_not_called()
            explore.return_value = False
            self.assertFalse(push_current_stage(worker))
            self.assertEqual(explore.call_args.args[1]['mission'], ['shock'] * 12)
            worker.to_main_page.assert_not_called()


class WebPluginTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(os.environ, {'YAB_CONFIG_DIR': tmp.name, 'YAB_DATA_DIR': tmp.name})
        env.start()
        self.addCleanup(env.stop)
        for name in ('first', 'second'):
            p = self.root / 'profiles' / name
            p.mkdir(parents=True)
            (p / 'config.json').write_text('{}', encoding='utf-8')
        self.service = BaasService(Hub())
        self.service.hub.set_loop(asyncio.get_running_loop())
        self.manager = self.service.plugins
        self.addAsyncCleanup(self.manager.stop_all)

    async def enable(self, plugin, **extra):
        return await self.manager.set_enabled('first', {'plugin_id': plugin, 'enabled': True, **extra})

    async def run_job(self, plugin, action, **inputs):
        payload = dict(plugin_id=plugin, action_id=action, input=inputs, request_id=str(uuid4()))
        job = await self.manager.run('first', payload)
        self.assertEqual((await self.manager.run('first', payload))['id'], job['id'])
        for _ in range(300):
            job = await self.manager.get_job('first', job['id'])
            if job['state'] not in ('running', 'queued'):
                break
            await asyncio.sleep(.02)
        self.assertEqual(job['state'], 'succeeded', job.get('error'))
        return job

    async def test_catalog_settings_and_bundled_workers(self):
        catalog = await self.manager.catalog('first')
        self.assertEqual(catalog['errors'], [])
        self.assertEqual(len(catalog['plugins']), 5)
        for plugin, action in [('baas.equipment-planner', 'catalog'), ('baas.inventory-calculator', 'solve')]:
            await self.enable(plugin)
            job = await self.run_job(plugin, action)
            self.assertTrue(job['result'])
            with self.assertRaises(PluginError):
                await self.manager.get_job('second', job['id'])
        plugin = 'baas.home-editor'
        change = dict(plugin_id=plugin, revision=0, values={'assets_visible': False})
        await self.manager.update_settings('first', change)
        with self.assertRaisesRegex(PluginError, 'reload'):
            await self.manager.update_settings('first', change)
        self.assertTrue((await self.manager.settings('second',plugin))['values']['assets_visible'])

    async def test_hoard_forecast_uses_no_device(self):
        plugin = 'baas.hoard-ap'
        await self.enable(plugin)
        settings = await self.manager.settings('first', plugin)
        target = datetime.now(timezone.utc) + timedelta(hours=2)
        values = {**settings['values'], 'target_at': target.isoformat(timespec='seconds')}
        await self.manager.update_settings('first', dict(plugin_id=plugin, revision=0, values=values))
        job = await self.run_job(plugin, 'plan')
        self.assertIn('available_at_target', job['result'])
        self.assertFalse(self.service.workers)

    async def test_per_run_stages_and_device_cancellation(self):
        self.service.ocr_ready = True
        worker = Mock()
        self.service._create_thread = lambda config: worker
        await self.enable('baas.auto-push')
        with patch('server.plugins.automation.run_auto_push', return_value={'completed': True}) as run:
            await self.run_job('baas.auto-push', 'normal', normal_stages='12-1')
            self.assertEqual(run.call_args.args[2]['normal_stages'], '12-1')
            settings = await self.manager.settings('first', 'baas.auto-push')
            self.assertNotEqual(settings['values']['normal_stages'], '12-1')

        entered, finish = threading.Event(), threading.Event()
        worker.send.side_effect = lambda op: finish.set() if op == 'stop' else None
        def holding(_worker):
            entered.set()
            finish.wait(5)
            return True
        task = asyncio.create_task(self.service._run_plugin_owned_task('first','hold',handler=holding))
        self.assertTrue(await asyncio.to_thread(entered.wait, 3))
        try:
            with self.assertRaisesRegex(PluginError,'正在运行'):
                await self.service._run_plugin_owned_task('first','another',handler=holding)
            with self.assertRaises(ValueError):
                self.service.run_task('first','lesson')
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertTrue(finish.is_set())
        finally:
            finish.set()

    async def test_installed_package_trust_and_removal(self):
        plugin = 'test.simple'
        schema = {'type':'object','properties':{},'additionalProperties':False}
        manifest = dict(schema_version=1, api_version=1, id=plugin, version='1.0.0',
                        name='Local example', description='Return a constant', permissions=['compute'],
                        settings_schema=schema, actions=[dict(id='value',name='Value',execution='compute',
                                                             entrypoint='main:value',input_schema=schema)])
        data = io.BytesIO()
        with ZipFile(data,'w') as archive:
            archive.writestr('plugin.json',json.dumps(manifest))
            archive.writestr('main.py','def value(context, inputs):\n    return 42\n')
        self.assertFalse((await self.manager.install(data.getvalue()))['enabled'])
        with self.assertRaises(PluginError):
            await self.enable(plugin)
        await self.enable(plugin,trust_code=True)
        self.assertEqual((await self.run_job(plugin,'value'))['result'],42)
        await self.manager.uninstall(plugin)
        self.assertFalse((self.root/'plugins'/plugin).exists())

    async def test_api_access(self):
        app = create_app(False, access_token='local-test')
        path = '/api/plugins/catalog'
        request = access.AccessTests().request
        headers = {'content-type':'application/json','x-yab-plugin':'1'}
        async def post(custom):
            return await request(app,path,method='POST',headers=custom,body=b'{"config_id":"first"}')
        self.assertEqual((await post(headers))[0]['status'],401)
        headers['authorization']='Bearer local-test'
        response = await post(headers)
        self.assertEqual(response[0]['status'],200)
        self.assertEqual(len(json.loads(response[1]['body'])['plugins']),5)
        headers.pop('x-yab-plugin')
        self.assertEqual((await post(headers))[0]['status'],403)
