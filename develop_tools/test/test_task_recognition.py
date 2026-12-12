"""Exercise task recognition without a game client."""

import unittest
from types import SimpleNamespace
from unittest.mock import ANY, Mock, patch

import numpy as np

from core.Baas_thread import Baas_thread
from core import picture
from module import battle, cafe_reward, lesson, main_story
from module.explore_tasks import task_utils


class TaskRecognitionTests(unittest.TestCase):
    def test_grid_move_resumes_after_battle_and_confirmation(self):
        frames = iter(['reward_acquired', 'fighting_feature', 'normal_task_fight-confirm',
                       'normal_task_task-operating-feature', 'normal_task_mission-operating-task-info-notice'])
        events = []
        worker = SimpleNamespace(
            flag_run=True, is_android_device=False, server='CN', logger=Mock(), frame=next(frames),
            click=lambda x, y: events.append(('click', x, y)),
            set_screenshot_interval=lambda seconds: events.append(('interval', seconds)),
        )
        worker.update_screenshot_array = lambda: setattr(worker, 'frame', next(frames))

        def matches(worker, feature, *args):
            return feature == worker.frame

        with (
            patch.object(picture.color, 'wait_loading'),
            patch.object(picture.color, 'match_rgb_feature', matches),
            patch.object(picture, 'match_img_feature', matches),
            patch.object(picture.image, 'compare_image', matches),
            patch.object(battle, 'set_acc_and_auto', lambda w: events.append(('battle', w.frame))),
        ):
            task_utils.wait_over(worker)

        self.assertEqual(events, [
            ('click', 640, 100), ('battle', 'fighting_feature'), ('click', 1171, 670), ('interval', 1),
        ])
        self.assertEqual(worker.frame, 'normal_task_mission-operating-task-info-notice')

    def test_auto_fight_only_changes_settings_on_battle_entry(self):
        self.assertIs(main_story.auto_fight, battle.auto_fight)
        for feature, enabled, expected in (
            ('fighting_feature', True, 1),
            ('fighting_feature', False, 0),
            ('normal_task_fight-confirm', True, 0),
        ):
            with (
                self.subTest(feature=feature, enabled=enabled),
                patch.object(picture, 'co_detect', return_value=feature),
                patch.object(battle, 'set_acc_and_auto') as configure,
            ):
                worker = Mock()
                battle.auto_fight(worker, enabled)
                self.assertEqual(worker.update_screenshot_array.call_count, expected)
                self.assertEqual(configure.call_count, expected)

    def test_invitation_timer_retries_unreadable_values(self):
        worker = Mock()
        worker.ocr.get_region_res.side_effect = ['', '1::0', '00:01:02']
        self.assertEqual(cafe_reward.get_invitation_ticket_next_time(worker), 62)
        self.assertEqual(worker.update_screenshot_array.call_count, 2)
        worker.ocr.get_region_res.side_effect = ['25:00:00', '01:60:01', '01:01:60']
        self.assertIsNone(cafe_reward.get_invitation_ticket_next_time(worker))

    def ap_worker(self, reading):
        worker = object.__new__(Baas_thread)
        worker.server = 'Global'
        worker.ocr = Mock()
        worker.ocr.get_region_res.return_value = reading
        worker.config_set = Mock()
        worker.logger = Mock()
        return worker

    def test_ap_accepts_empty_meter_and_valid_overflow(self):
        for reading, count, maximum in (('0/240', 0, 240), ('999/240', 999, 240)):
            with self.subTest(reading=reading):
                worker = self.ap_worker(reading)
                self.assertEqual(worker.get_ap(is_main_page=True), count)
                worker.config_set.set.assert_called_once_with('ap', {'count': count, 'max': maximum, 'time': ANY})

    def test_ap_does_not_save_malformed_or_out_of_range_results(self):
        for reading in ('45', '45/', '/240', '45/240/2', '45/0', '1000/240', '45/1000', '-1/240'):
            with self.subTest(reading=reading):
                worker = self.ap_worker(reading)
                self.assertEqual(worker.get_ap(), 999)
                worker.config_set.set.assert_not_called()
                worker.logger.warning.assert_called_once()

    def test_lesson_counts_hearts_instead_of_sampling_their_edges(self):
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[294, (354, 282)] = (210, 200, 240)
        frame[444, 698] = (210, 200, 240)
        for server in ('Global', 'CN', 'JP'):
            with self.subTest(server=server):
                worker = SimpleNamespace(server=server, ratio=1, latest_img_array=frame)
                self.assertEqual(lesson.get_lesson_relationship_counts(worker), [2, 0, 0, 0, 1, 0, 0, 0, 0])

    def test_lesson_availability_samples_portraits_not_the_outer_edge(self):
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[307:309, 158:186] = 255
        frame[575:580, 171:181] = 255
        worker = SimpleNamespace(ratio=1, latest_img_array=frame)
        self.assertEqual(lesson.check_region_availability(worker, 0), 'done')
        self.assertEqual(lesson.check_region_availability(worker, 6), 'available')


if __name__ == '__main__':
    unittest.main()
