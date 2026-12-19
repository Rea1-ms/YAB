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
        for server, last in [('CN', 29), ('Global', 28), ('JP', 30)]:
            worker = SimpleNamespace(server=server, static_config=self.static, server_mode=server)
            stages = _resolve_options('hard_student_stages', worker)
            self.assertEqual(self.static.max_region[server], last)
            self.assertEqual(any('29-3-3' in row['stages'] for row in stages), last >= 29)
            for normal, count in [(True, 5), (False, 3)]:
                tasks = []
                result, _ = explore_task.validate_and_add_task(worker, '29', tasks, normal)
                self.assertEqual(result, last >= 29)
                self.assertEqual(len(tasks), count if last >= 29 else 0)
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
        worker = self.worker(' 29-1-1, invalid, 29-2-max, 1-3-0, 30-1-1 ', [])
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
