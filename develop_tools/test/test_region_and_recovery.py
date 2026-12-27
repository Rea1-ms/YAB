import json
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from core import Baas_thread, picture
from core.config.config_set import ConfigSet
from core.config.default_config import STATIC_DEFAULT_CONFIG
from core.exception import FunctionCallTimeout
from module.explore_tasks import explore_task, sweep_task, task_utils
from server.panels import _resolve_options


class RegionTests(unittest.TestCase):
    def setUp(self):
        self.static = SimpleNamespace(**json.loads(STATIC_DEFAULT_CONFIG))

    def test_limits_and_student_options(self):
        for server, last in [('CN', 29), ('Global', 30), ('JP', 30)]:
            worker = SimpleNamespace(server=server, static_config=self.static, server_mode=server)
            stages = _resolve_options('hard_student_stages', worker)
            self.assertEqual(self.static.max_region[server], last)
            self.assertTrue({'29-1-3', '29-2-3', '29-3-3'}.issubset(
                stage for row in stages for stage in row['stages']))
            for normal, count in [(True, 5), (False, 3)]:
                tasks = []
                result, _ = explore_task.validate_and_add_task(worker, '29', tasks, normal)
                self.assertTrue(result)
                self.assertEqual(len(tasks), count)
                self.assertFalse(explore_task.validate_and_add_task(worker, str(last + 1), [], normal)[0])

    def test_detail_close_button(self):
        for server in ['CN', 'JP', 'Global']:
            for navigate in [task_utils.to_normal_event, task_utils.to_hard_event]:
                with patch.object(picture, 'co_detect') as detect:
                    navigate(SimpleNamespace(server=server))
                    self.assertEqual(detect.call_args.args[4]['normal_task_task-info'],
                                     (1128, 110 if server == 'CN' else 130))

    def worker(self, priority, queue):
        worker = MagicMock(server='CN', static_config=self.static, flag_run=True)
        worker.config = SimpleNamespace(mainlinePriority=priority, unfinished_normal_tasks=queue)
        worker.get_ap.return_value = 0
        return worker

    def test_empty_queue_rebuilt_once_per_run_not_on_retry(self):
        worker = self.worker(' 29-1-1, invalid, 29-2-max, 1-3-0, 31-1-1 ', [])
        seen = []

        def run(obj):
            sweep_task.sweep_normal_task(obj)
            seen.append(obj.config.unfinished_normal_tasks.copy())
            obj.config.unfinished_normal_tasks.clear()
            if len(seen) == 1:
                raise FunctionCallTimeout('test')
            return True

        with patch.object(ConfigSet, 'static_config', self.static), patch.dict(Baas_thread.func_dict, normal_task=run):
            for _ in range(2):
                self.assertTrue(Baas_thread.Baas_thread.solve(worker, 'normal_task'))
        self.assertEqual(seen, [[(29, 1, 1), (29, 2, 'max')], [], [(29, 1, 1), (29, 2, 'max')]])
        self.assertEqual(worker.config_set.set.call_count, 2)

    def test_pending_and_empty_priority(self):
        with patch.object(ConfigSet, 'static_config', self.static):
            for priority, queue in [(['5-1-2'], [(6, 2, 3)]), ('', []), (['bad'], [])]:
                worker = self.worker(priority, queue)
                Baas_thread.Baas_thread.solve(worker, 'normal_task')
                worker.config_set.set.assert_not_called()

    def test_failed_save_does_not_start_sweep(self):
        worker = self.worker(['5-1-2'], [])
        worker.config_set.set.side_effect = OSError('test')
        with patch.object(ConfigSet, 'static_config', self.static):
            self.assertFalse(Baas_thread.Baas_thread.solve(worker, 'normal_task'))
            self.assertEqual(worker.config.unfinished_normal_tasks, [])

    def test_real_sweep_recovery_keeps_skipped_rows_and_removes_exact_duplicate(self):
        from develop_tools.test.test_task_errors import TaskErrorTests
        for skip in ('region', 'mission'):
            with self.subTest(skip=skip):
                w = TaskErrorTests().worker()
                w.config.mainlinePriority = '29-1-1,5-1-1,6-1-1,5-1-1'
                w.config.unfinished_normal_tasks = []
                w.server, w.static_config = 'CN', self.static
                w.config_set = MagicMock()
                w.click = w.to_main_page = MagicMock()
                w.get_ap = MagicMock(return_value=300)
                w.deal_with_func_call_timeout = MagicMock(return_value=True)
                with patch.object(ConfigSet, 'static_config', self.static), \
                        patch.object(sweep_task, 'to_normal_event', side_effect=[None, None, FunctionCallTimeout()] + [None]*6), \
                        patch.object(sweep_task, 'to_region', side_effect=lambda _, n, *a: skip != 'region' or n != 29) as visit, \
                        patch.object(sweep_task.image, 'swipe_search_target_str', return_value=(1, 300)), \
                        patch.object(sweep_task, 'to_mission_info', side_effect=[False, True, False, True, True]
                                     if skip == 'mission' else None, return_value=True), \
                        patch.object(sweep_task, 'start_sweep', return_value='sweep_complete') as start:
                    self.assertTrue(w.solve('normal_task'))
                    self.assertEqual([c.args[1] for c in visit.call_args_list], [29, 5, 29, 6, 5])
                    self.assertEqual(start.call_count, 3)
                    self.assertEqual(w.config_set.set.call_args_list[1].args[1], [(29, 1, 1), (6, 1, 1), (5, 1, 1)])
                    self.assertEqual(w.config.unfinished_normal_tasks, [(29, 1, 1)])

    def test_priority_daily_recovery_and_bounded_plugin_share_limits(self):
        from server.plugins import automation
        last = 30
        for server in ('Global', 'CN', 'JP'):
            for normal in (True, False):
                name = 'unfinished_normal_tasks' if normal else 'unfinished_hard_tasks'
                refresh = Baas_thread.Baas_thread.refresh_common_tasks if normal else Baas_thread.Baas_thread.refresh_hard_tasks
                run = sweep_task.sweep_normal_task if normal else sweep_task.sweep_hard_task
                for entry, valid in [(f'{last}-1-max', True), (f'{last}-1-1', True), (f'{last+1}-1-1', False), ('1-1-0', False)]:
                    with self.subTest(server=server, entry=entry, normal=normal):
                        w = self.worker(entry, [])
                        w.config.hardPriority = entry
                        w.server = server
                        refresh(w)
                        self.assertEqual(bool(getattr(w.config, name)), valid)
                        if valid:
                            self.assertEqual(automation._sweep_rows(w, normal)[0][0], last)
                        else:
                            with self.assertRaises(automation.PluginError):
                                automation._sweep_rows(w, normal)
                            setattr(w.config, name, [list(map(int, entry.split('-')))])
                            run(w)
                            w.to_main_page.assert_not_called()
                            if normal:
                                w.config.unfinished_normal_tasks = []
                                sweep_task.rebuild_normal_queue(w)
                                self.assertEqual(w.config.unfinished_normal_tasks, [])

    def test_bounded_plugin_does_not_refill_or_persist_temporary_sweeps(self):
        from server.plugins import automation
        w = self.worker('5-1-30', [])
        w.config_set.config = w.config
        seen = []
        with patch.object(automation, '_read_ap', side_effect=[100, 80]), \
                patch.dict(Baas_thread.func_dict, normal_task=lambda obj: seen.append(obj.config.unfinished_normal_tasks) or True):
            self.assertEqual(automation._clear_ap(w, 'normal_task', 80), 80)
        self.assertEqual(seen, [[[5, 1, 2]]])
        self.assertEqual(w.config.unfinished_normal_tasks, [])
        w.config_set.set.assert_not_called()

    def test_persistent_save_failure_stops_without_replaying_the_sweep(self):
        w = self.worker('', [[1, 1, 1], [2, 1, 1]])
        w.get_ap.return_value = 100
        w.config_set.set.side_effect = OSError('busy')
        with patch.object(sweep_task, 'to_normal_event'), patch.object(sweep_task, 'to_region', return_value=True), \
                patch.object(sweep_task.image, 'swipe_search_target_str', return_value=(1, 300)), \
                patch.object(sweep_task, 'to_mission_info', return_value=True), \
                patch.object(sweep_task, 'start_sweep', return_value='sweep_complete') as start:
            self.assertFalse(Baas_thread.Baas_thread.solve(w, 'normal_task'))
        self.assertEqual(start.call_count, 1)
        self.assertEqual(w.config_set.set.call_count, 2)
        self.assertEqual(w.config.unfinished_normal_tasks, [[1, 1, 1], [2, 1, 1]])
