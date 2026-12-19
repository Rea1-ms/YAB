"""Offline regressions for daily refresh of optional sweep lists."""

from copy import deepcopy
import json
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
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

    def test_game_day_persists_once_across_midnight_and_restart(self):
        for server, hour in [('CN', 4), ('JP', 3), ('Global', 3)]:
            for day in (datetime(2026, 5, 12), datetime(2026, 6, 1), datetime(2027, 1, 1)):
                reset = day + timedelta(hours=hour)
                for now, changed in [(day, False), (reset - timedelta(seconds=1), False),
                                     (reset, True), (reset + timedelta(seconds=1), True),
                                     (day + timedelta(days=4), True)]:
                    with self.subTest(server=server, now=now), TemporaryDirectory() as folder:
                        previous = (day - timedelta(minutes=1)).timestamp()
                        path = Path(folder) / 'config.json'
                        path.write_text(json.dumps(dict(
                            last_refresh_config_time=previous, alreadyCreateTime=2,
                            mainlinePriority='1-1-3', hardPriority='2-2-2',
                            unfinished_normal_tasks=[[3, 1, 1]], unfinished_hard_tasks=[[4, 1, 1]],
                        )), encoding='utf-8')
                        worker = self.worker('')
                        worker.server = server
                        worker.config_set = ConfigSet(folder)
                        worker.config = deepcopy(worker.config_set.config)
                        with patch('core.Baas_thread.datetime', wraps=datetime) as clock, \
                                patch('core.Baas_thread.time.time', return_value=now.timestamp()):
                            clock.now.return_value = now
                            worker.daily_config_refresh()
                            persisted = ConfigSet(folder).config
                            self.assertEqual(persisted.alreadyCreateTime, 0 if changed else 2)
                            self.assertEqual(persisted.last_refresh_config_time,
                                             now.timestamp() if changed else previous)
                            self.assertEqual(persisted.unfinished_normal_tasks,
                                             [[1, 1, 3]] if changed else [[3, 1, 1]])
                            self.assertEqual(persisted.unfinished_hard_tasks,
                                             [[2, 2, 2]] if changed else [[4, 1, 1]])
                            worker.daily_config_refresh()
                            worker.config_set = ConfigSet(folder)
                            worker.config = deepcopy(worker.config_set.config)
                            worker.daily_config_refresh()
                            self.assertEqual(worker.logger.info.call_count, int(changed))

    def test_real_replace_refusal_retry_and_play(self):
        from core.config.config_io import ConfigFileError
        from module import create
        from module.explore_tasks import sweep_task as sweep

        for server in ('JP', 'Global', 'CN'):
            with self.subTest(server=server), TemporaryDirectory() as folder:
                path = Path(folder) / 'config.json'
                before = dict(last_refresh_config_time=0, alreadyCreateTime=2,
                              unfinished_normal_tasks=[[3, 1, 1]], unfinished_hard_tasks=[[4, 1, 1]])
                path.write_text(json.dumps(dict(before, mainlinePriority='1-1-2', hardPriority='2-2-2',
                                                createTime=1, create_phase=1)), encoding='utf-8')
                worker = self.worker('')
                worker.server = server
                manager = worker.config_set = ConfigSet(folder)
                worker.config = deepcopy(manager.config)

                def verify(expected):
                    for values in (json.loads(path.read_text(encoding='utf-8')), vars(manager.config),
                                   manager._loaded, vars(worker.config)):
                        actual = {key: values[key] for key in expected}
                        self.assertEqual(json.loads(json.dumps(actual)), expected)

                replace = Path.replace
                previous_revision = manager.revision

                def refuse(source, destination):
                    if destination == path:
                        raise PermissionError('locked')
                    return replace(source, destination)

                with patch.object(Path, 'replace', refuse), self.assertRaises(ConfigFileError):
                    worker.daily_config_refresh()
                verify(before)
                self.assertEqual(manager.revision, previous_revision)
                worker.daily_config_refresh()
                stamp = worker.config.last_refresh_config_time
                from core.config.config_io import RevisionConflict
                with self.assertRaises(RevisionConflict):
                    manager.set_fields({'alreadyCreateTime': 9}, expected=previous_revision)
                current = ConfigSet(folder).revision
                written = manager.set_fields({'name': 'after reset'}, expected=current)
                self.assertEqual(manager.revision, written)
                self.assertEqual(ConfigSet(folder).revision, written)
                verify(dict(last_refresh_config_time=stamp, alreadyCreateTime=0,
                            unfinished_normal_tasks=[[1, 1, 2]], unfinished_hard_tasks=[[2, 2, 2]]))
                worker.flag_run = True
                worker.get_ap = Mock(return_value=200)
                worker.click = worker.to_main_page = Mock()
                with patch.multiple(create, to_manufacture_store=Mock(return_value='home'),
                                    receive_objects_and_check_crafting_list_status=Mock(return_value=['empty']),
                                    to_phase1=Mock(return_value='ok'), create_phase=Mock(return_value=True),
                                    confirm_select_node=Mock(), get_next_execute_time=Mock()):
                    self.assertTrue(create.implement(worker))
                with patch.multiple(sweep, to_normal_event=Mock(), to_hard_event=Mock(), to_region=Mock(),
                                    to_mission_info=Mock(), start_sweep=Mock(),
                                    check_sweep_availability=Mock(return_value='sss')), patch.object(
                                        sweep.image, 'swipe_search_target_str', return_value=(0, 1)):
                    self.assertTrue(sweep.sweep_normal_task(worker))
                    self.assertTrue(sweep.sweep_hard_task(worker))
                worker.daily_config_refresh()
                verify(dict(last_refresh_config_time=stamp, alreadyCreateTime=1,
                            unfinished_normal_tasks=[], unfinished_hard_tasks=[]))
                self.assertEqual(worker.logger.info.call_args_list.count(
                    unittest.mock.call('daily config refreshed')), 1)

    def test_failed_save_does_not_advance_marker_or_clear_progress(self):
        worker = self.worker('')
        worker.server = 'JP'
        worker.config.last_refresh_config_time = 0
        worker.config.alreadyCreateTime = 2
        before = deepcopy(worker.config)
        worker.config_set.set_fields.side_effect = OSError
        with self.assertRaises(OSError):
            worker.daily_config_refresh()
        self.assertEqual(worker.config, before)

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
        worker.config_set.set_fields.assert_called_once_with({
            'last_refresh_config_time': worker.config.last_refresh_config_time, 'alreadyCreateTime': 0,
            'unfinished_normal_tasks': [], 'unfinished_hard_tasks': [(2, 2, 3)],
        })
        worker.logger.error.assert_not_called()
        worker.logger.info.assert_called_once_with('daily config refreshed')


if __name__ == '__main__':
    unittest.main()
