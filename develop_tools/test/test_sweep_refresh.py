"""Offline regressions for daily refresh of optional sweep lists."""

from copy import deepcopy
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from core.Baas_thread import Baas_thread
from core.config.config_set import ConfigSet
from core.config.default_config import STATIC_DEFAULT_CONFIG
from core.config.generated_static_config import StaticConfig


class SweepRefreshTests(unittest.TestCase):
    def setUp(self):
        static = StaticConfig(**json.loads(STATIC_DEFAULT_CONFIG))
        static_patch = patch.object(ConfigSet, 'static_config', static)
        static_patch.start()
        self.addCleanup(static_patch.stop)

    def worker(self, value):
        worker = object.__new__(Baas_thread)
        worker.config = SimpleNamespace(
            mainlinePriority=deepcopy(value), hardPriority=deepcopy(value),
            unfinished_normal_tasks=[(5, 1, 9)], unfinished_hard_tasks=[(5, 1, 3)],
        )
        worker.server = 'CN'
        worker.static_config = ConfigSet.static_config
        worker.config_set = Mock()
        worker.logger = Mock()
        return worker

    def assert_refresh(self, value, expected, error_count=0):
        for method, source, target in (
            ('refresh_common_tasks', 'mainlinePriority', 'unfinished_normal_tasks'),
            ('refresh_hard_tasks', 'hardPriority', 'unfinished_hard_tasks'),
        ):
            with self.subTest(method=method, value=value):
                worker = self.worker(value)
                getattr(worker, method)()
                self.assertEqual(getattr(worker.config, target), expected)
                self.assertEqual(getattr(worker.config, source), value)
                worker.config_set.set.assert_called_once_with(target, expected)
                self.assertEqual(worker.logger.error.call_count, error_count)

    def test_empty_settings_clear_stale_tasks_without_logging_errors(self):
        for value in ('', ' \t\n', [], ['', ' \t'], ', ,\t,'):
            self.assert_refresh(value, [])

    def test_valid_tasks_keep_order_and_maximum_count(self):
        self.assert_refresh('1-1-3,2-2-max', [(1, 1, 3), (2, 2, 'max')])

    def test_empty_entries_and_outer_whitespace_do_not_drop_valid_tasks(self):
        self.assert_refresh(' , 1-1-3, , 2-2-max, ', [(1, 1, 3), (2, 2, 'max')])
        self.assert_refresh(['', ' 1-1-3 ', ' \t', '2-2-max'], [(1, 1, 3), (2, 2, 'max')])

    def test_nonempty_format_errors_are_still_reported_and_valid_tasks_continue(self):
        self.assert_refresh('1-1-3,wrong,2-2-max', [(1, 1, 3), (2, 2, 'max')], error_count=1)

    def test_malformed_non_string_entries_are_not_silently_ignored(self):
        self.assert_refresh([None, '1-1-3'], [(1, 1, 3)], error_count=1)

    def test_daily_refresh_with_empty_normal_list_still_refreshes_hard_tasks(self):
        worker = self.worker('')
        worker.server = 'Global'
        worker.config.last_refresh_config_time = 0
        worker.config.alreadyCreateTime = 2
        worker.config.hardPriority = '2-2-3'
        worker.daily_config_refresh()
        self.assertEqual(worker.config.unfinished_normal_tasks, [])
        self.assertEqual(worker.config.unfinished_hard_tasks, [(2, 2, 3)])
        self.assertEqual(worker.config.alreadyCreateTime, 0)
        worker.config_set.set.assert_any_call('unfinished_normal_tasks', [])
        worker.config_set.set.assert_any_call('unfinished_hard_tasks', [(2, 2, 3)])
        worker.logger.error.assert_not_called()
        worker.logger.info.assert_called_once_with('daily config refreshed')


class SweepStorageTests(unittest.TestCase):
    def setUp(self):
        import os
        from develop_tools.test_output import new_test_directory

        root = new_test_directory(self, 'sweep-')
        self.path = root / 'profiles/test/config.json'
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({'server': '官服'}), encoding='utf8')
        for guard in (patch.dict(os.environ, {'YAB_CONFIG_DIR': str(root)}),
                      patch.object(ConfigSet, 'static_config', StaticConfig(**json.loads(STATIC_DEFAULT_CONFIG)))):
            guard.start()
            self.addCleanup(guard.stop)

    def test_resumed_slot_count_survives_reopen_and_failed_replace(self):
        from contextlib import ExitStack
        from develop_tools.test.test_submission import check_resumed_crafting

        for phase in (2, 3):
            for mode in ('direct', 'slot', 'clean', 'after', 'other', 'denied', 'two', 'old_slot'):
                with self.subTest(phase=phase, mode=mode), ExitStack() as stack:
                    store = ConfigSet('test')
                    check_resumed_crafting(self, stack, phase, mode, store, self.path)
                    self.assertEqual(ConfigSet('test').config.alreadyCreateTime, store.config.alreadyCreateTime)

    def test_manufacture_count_is_persisted_only_for_verified_slot(self):
        from contextlib import ExitStack
        from develop_tools.test.test_submission import craft_attempt

        for phase in (2, 3):
            for mode in ('before', 'during', 'timeout', 'empty', 'other', 'unverified', 'denied', 'ok'):
                with self.subTest(phase=phase, mode=mode), ExitStack() as stack:
                    store = ConfigSet('test')
                    store.set_fields(dict(createTime='1', alreadyCreateTime='0', use_acceleration_ticket=False,
                                          create_phase=phase))
                    w, starts = craft_attempt(stack, phase, mode, store)
                    expected = mode in ('before', 'during', 'timeout', 'ok')
                    self.assertEqual(w.solve('create'), expected)
                    self.assertEqual(starts, [1])
                    self.assertEqual(int(w.config.alreadyCreateTime), int(expected))
                    if mode == 'denied':
                        self.assertEqual(w.write.call_count, 1)
                    self.assertEqual(int(store.config.alreadyCreateTime), int(expected))
                    self.assertEqual(int(json.loads(self.path.read_bytes())['alreadyCreateTime']), int(expected))

    def test_real_confirmation_loop_keeps_pending_until_settlement_and_save(self):
        from contextlib import ExitStack
        from develop_tools.test.test_submission import sweep_attempt

        for mode in ('before', 'lost', 'stale', 'click_timeout', 'back', 'denied', 'ok'):
            with self.subTest(mode=mode), ExitStack() as stack:
                store = ConfigSet('test')
                original = [[5, 1, 2]]
                store.set_fields(dict(unfinished_normal_tasks=original, mainlinePriority='5-1-2'))
                w, confirms = sweep_attempt(stack, mode, store)
                success = mode in ('before', 'back', 'ok')
                self.assertEqual(w.solve('normal_task'), success)
                self.assertEqual(confirms, [2])
                expected = [] if success else original
                self.assertEqual(w.config.unfinished_normal_tasks, expected)
                if mode == 'denied':
                    self.assertEqual(w.write.call_count, 2)
                self.assertEqual(store.config.unfinished_normal_tasks, expected)
                self.assertEqual(json.loads(self.path.read_bytes())['unfinished_normal_tasks'], expected)

    def test_web_rejects_invalid_batch_without_partial_save(self):
        from server.service import BaasService
        svc = BaasService(Mock())
        guard = patch.object(svc, '_usable_profile')
        guard.start()
        self.addCleanup(guard.stop)
        for server, last in [('国际服', 28), ('官服', 29), ('日服', 30)]:
            ConfigSet('test').set('server', server)
            for key in ('mainlinePriority', 'hardPriority'):
                svc.set_sweep('test', dict(key=key, value=f'{last}-1-max'))
                before = self.path.read_bytes()
                for bad in (f'{last+1}-1-1,1-1-0', '1-1-0', '1-1-2,1-1-0'):
                    with self.assertRaises(ValueError):
                        svc.set_sweep('test', dict(key=key, value=bad))
                    with self.assertRaises(ValueError):
                        svc.config_set('test', dict(key=key, value=bad))
                    self.assertEqual(self.path.read_bytes(), before)

    def test_persist_before_navigation_and_retry_only_the_failed_write(self):
        from core.config import config_set
        from core.config.config_io import ConfigFileError
        from core.exception import FunctionCallTimeout
        from module.explore_tasks import sweep_task as sw
        from develop_tools.test.test_task_errors import TaskErrorTests

        w = TaskErrorTests().worker()
        w.config_set = ConfigSet('test')
        w.config_set.set('mainlinePriority', '29-1-1,5-1-1')
        w.config = deepcopy(w.config_set.config)
        w.server, w.static_config = 'CN', ConfigSet.static_config
        w.get_ap = Mock(return_value=300)
        w.click = w.to_main_page = Mock()
        w.deal_with_func_call_timeout = Mock(return_value=True)
        original = config_set.replace_json
        writes = []

        def save(path, data, **kw):
            writes.append(data['unfinished_normal_tasks'])
            if len(writes) == 2:
                raise ConfigFileError('busy')
            return original(path, data, **kw)

        with patch.object(sw, 'to_normal_event', side_effect=[None, None, FunctionCallTimeout(), None]), \
                patch.object(sw, 'to_region', side_effect=[False, True, False]), \
                patch.object(sw.image, 'swipe_search_target_str', return_value=(1, 300)), \
                patch.object(sw, 'to_mission_info', return_value=True), \
                patch.object(sw, 'start_sweep', return_value='sweep_complete') as start, \
                patch.object(config_set, 'replace_json', side_effect=save):
            self.assertTrue(w.solve('normal_task'))
            self.assertEqual(start.call_count, 1)
            self.assertEqual(writes[1], writes[2])
            self.assertEqual(json.loads(self.path.read_bytes())['unfinished_normal_tasks'], [[29, 1, 1]])
            self.assertEqual(list(map(list, w.config.unfinished_normal_tasks)), [[29, 1, 1]])


if __name__ == '__main__':
    unittest.main()
