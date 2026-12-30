"""Schedule revisions are per task. All writes compare with the locked disk snapshot."""

import json
import os
import unittest
from unittest.mock import Mock, patch

from core.config.config_init import check_config
from core.config.config_io import update_events
from develop_tools.test_output import new_test_directory
from server.service import BaasService


class ScheduleRevisionTests(unittest.TestCase):
    def setUp(self):
        root = new_test_directory(self, 'schedule-revision-')
        env = patch.dict(os.environ, {'YAB_CONFIG_DIR': str(root)})
        env.start()
        self.addCleanup(env.stop)
        self.path = root / 'profiles/account/event.json'
        self.path.parent.mkdir(parents=True)
        check_config('account')
        self.service = BaasService(Mock())
        self.base = self.service.provide_event_config('account')

    def save(self, event, **changes):
        return self.service.event_set('account', {'func_name': event['func_name'],
                                                  'revision': event['_revision'], 'patch': changes})

    def test_peer_and_scheduler_writes(self):
        a, b = self.base[:2]
        self.assertIsNone(self.save(a, enabled=not a['enabled']))
        self.assertIsNone(self.save(b, priority=b['priority'] + 1))
        before = self.path.read_bytes()
        result = self.save(a, interval=a['interval'] + 1)
        self.assertEqual(before, self.path.read_bytes())
        latest = result['conflict'][0]
        self.assertNotEqual(latest['_revision'], a['_revision'])
        self.assertEqual(latest['enabled'], not a['enabled'])

        def execute(events):
            events[0]['next_tick'] += 120
            return True

        update_events(self.path, execute)
        newer = self.save(latest, interval=a['interval'] + 1)['conflict'][0]
        self.assertIsNone(self.save(newer, interval=a['interval'] + 1))
        saved = json.loads(self.path.read_bytes())
        self.assertEqual(saved[0], {**{k: v for k, v in a.items() if k != '_revision'},
                                    'enabled': not a['enabled'], 'interval': a['interval'] + 1,
                                    'next_tick': a['next_tick'] + 120})
        self.assertTrue(all('_revision' not in event for event in saved))

    def test_missing_and_stale_versions_never_write_partial_batch(self):
        revisions = {item['func_name']: item['_revision'] for item in self.base}
        last = self.base[-1]
        self.assertIsNone(self.save(last, next_tick=last['next_tick'] + 1))
        before = self.path.read_bytes()
        self.assertIn('conflict', self.service.event_set('account', {
            'func_name': last['func_name'], 'patch': {'enabled': not last['enabled']}}))
        for versions in (None, revisions, dict(list(revisions.items())[:-1])):
            params = {'revisions': versions, 'enabled': not self.base[0]['enabled']}
            self.assertIn('conflict', self.service.event_enable_all('account', params))
            result = self.service.event_refresh_all('account', params)
            self.assertIn('conflict', result)
            self.assertEqual(before, self.path.read_bytes())
        params['revisions'] = {item['func_name']: item['_revision'] for item in result['conflict']}
        self.assertIsNone(self.service.event_enable_all('account', params))
        saved = json.loads(self.path.read_bytes())
        self.assertTrue(all(item['enabled'] == params['enabled'] for item in saved))
        self.assertEqual(saved[-1]['next_tick'], last['next_tick'] + 1)
