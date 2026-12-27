"""国际服当期活动配置与入口、关卡的截图回放。"""

import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

import cv2
import numpy as np

from core import image, position
from core.config.default_config import STATIC_DEFAULT_CONFIG
from develop_tools.test import test_main_page_popups as popup_tests
from develop_tools.test.offline_support import ROOT, load_fixture
from module import (
    explore_activity_challenge,
    explore_activity_mission,
    explore_activity_story,
    sweep_activity,
)
from module.activities import activity_utils

ACTIVITY = 'SetSailPandemoniumShip'
PANCAKE_RERUN = 'PandemicHazardAMiraclePancake'
PANCAKE_HOME = 'global_pancake_rerun_home'
PANCAKE_PLAY_GUIDE = 'global_pancake_rerun_play_guide'
PANCAKE_BATTLE_RESULT = 'global_pancake_rerun_story_battle_result'
PANCAKE_REWARD = 'global_pancake_rerun_story_reward'
HOME = 'global_makoto_activity_home'
STORY = 'global_makoto_activity_story'
QUEST = 'global_makoto_activity_quest'
RATIOS = (.75, 1, 1.5, 2)


class CurrentActivityTests(unittest.TestCase):
    def setUp(self):
        self.harness = popup_tests.MainPagePopupTests()
        self.harness.setUp()
        self.addCleanup(self.harness.doCleanups)

    def worker(self, frames, ratio=1, identifier='Global_en-us', activity=ACTIVITY):
        return self.harness.android_worker(frames, ratio, identifier, activity)

    def home_with_end_marker(self):
        # The home screenshot is real; only the RGB end marker is synthetic.
        frame = load_fixture(HOME)
        frame[:6, :6] = (3, 2, 1)
        return frame

    def test_cn_rotating_lobby_requires_both_event_images_on_lobby_frames(self):
        worker = SimpleNamespace(server='CN', current_game_activity='event', flag_run=True,
                                 logger=Mock(), to_main_page=Mock(), update_screenshot_array=Mock())

        def match_entry(_, key, **kwargs):
            visible = 'activity_enter3' if worker.update_screenshot_array.called else 'activity_enter1'
            return key == visible

        for lobby, expected in [([True, False, True], True), ([True, False, False], False)]:
            with (self.subTest(lobby=lobby),
                  patch.object(activity_utils.time, 'monotonic', side_effect=[0, 1, 2, 3, 26]),
                  patch.object(activity_utils.color, 'match_rgb_feature', side_effect=lobby),
                  patch.object(activity_utils, 'compare_image', side_effect=match_entry),
                  patch.object(activity_utils, 'to_activity') as enter):
                worker.update_screenshot_array.reset_mock()
                self.assertEqual(activity_utils._open_activity_from_lobby(worker, 'mission'), expected)
                if expected:
                    enter.assert_called_once_with(worker, 'mission', True)
                else:
                    enter.assert_not_called()

    def test_summer_rerun_navigation(self):
        activity = json.loads(STATIC_DEFAULT_CONFIG)['current_game_activity']['Global']
        home, story, quest = [load_fixture('global_summer_rerun_' + scene)
                              for scene in ('home', 'story', 'quest')]
        for ratio in RATIOS:
            for identifier in popup_tests.IDENTIFIERS:
                with self.subTest(identifier=identifier, ratio=ratio), self.worker(
                        [home], ratio, identifier, activity=activity) as worker:
                    self.assertTrue(image.compare_image(worker, 'activity_enter1'))
                    if identifier == 'Global_en-us':
                        self.assertTrue(image.compare_image(worker, 'activity_enter3'))
            with self.subTest(ratio=ratio), self.worker(
                    [home, story, quest, story], ratio, activity=activity) as worker:
                activity_utils.to_activity(worker, 'mission')
                activity_utils.to_activity(worker, 'story', skip_first_screenshot=True)
                self.assertEqual(worker.control.click.call_args_list, [
                    call(int(x * ratio), int(y * ratio))
                    for x, y in [(1196, 195), (1200, 91), (936, 89)]
                ])

    def test_summer_rerun_challenge_is_manual(self):
        activity = 'ThePromiseOfTheSummerSky'
        worker = SimpleNamespace(current_game_activity=activity, logger=Mock())
        self.assertTrue(explore_activity_challenge.implement(worker))
        worker.logger.info.assert_any_call("本期挑战关需要手动完成。")

    def test_dive_into_ocean_navigation(self):
        home, guide, story, quest, challenge = [
            load_fixture('global_dive_into_ocean_' + scene)
            for scene in ('home', 'guide', 'story', 'quest', 'challenge')
        ]
        for identifier in popup_tests.IDENTIFIERS:
            for ratio in RATIOS:
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.worker([home], ratio, identifier, activity='DiveIntoOcean') as worker):
                    self.assertTrue(image.compare_image(worker, 'activity_enter1'))
        frames = [load_fixture(PANCAKE_HOME), home, guide, story, quest, challenge, story]
        for ratio in RATIOS:
            with self.subTest(ratio=ratio), self.worker(frames, ratio, activity='DiveIntoOcean') as worker:
                activity_utils.to_activity(worker, 'mission')
                activity_utils.to_activity(worker, 'challenge', skip_first_screenshot=True)
                activity_utils.to_activity(worker, 'story', skip_first_screenshot=True)
                self.assertEqual(worker.control.click.call_args_list, [
                    call(int(x * ratio), int(y * ratio))
                    for x, y in [(1196, 195), (1184, 152), (1028, 91), (1200, 89), (844, 89)]
                ])
                self.assertEqual(worker.replay.index, len(frames) - 1)

    def test_dive_into_ocean_stage_data(self):
        data = activity_utils.get_stage_data(SimpleNamespace(current_game_activity='DiveIntoOcean'))
        self.assertEqual(data['total_story'], 11)
        self.assertEqual(data['mission'], ['mystic', 'burst'] * 6)
        self.assertEqual(data['sweep_ap_cost_mission'], [0] + [10] * 4 + [15] * 4 + [20] * 4)

    def test_mission_attempt_is_not_repeated(self):
        worker = SimpleNamespace(flag_run=True, logger=Mock(), to_main_page=Mock())
        data = {'mission': ['burst', 'mystic'], 'total_story': 1}
        with (patch.object(activity_utils, 'get_stage_data', return_value=data),
              patch.object(activity_utils, 'to_activity'),
              patch.object(activity_utils, 'to_mission_task_info') as select,
              patch.object(activity_utils, 'inspect_activity_task_state',
                           side_effect=[(state, None, 'no-challenge') for state in ('no-pass', 'pass', 'no-pass', 'no-pass')]),
              patch.object(activity_utils, 'start_mission') as start):
            self.assertTrue(activity_utils.explore_activity_mission(worker))
            self.assertEqual(start.call_args_list, [call(worker, 'burst'), call(worker, 'mystic')])
            self.assertEqual([c.args[1] for c in select.call_args_list], [1, 1, 2, 2])

    def test_story_and_mission_stop_at_ap_purchase(self):
        popup = load_fixture('global_summer_rerun_purchase_ap')
        for region, label in (('story', '推活动剧情'), ('mission', '推活动任务')):
            for ratio in RATIOS:
                with (self.subTest(region=region, ratio=ratio),
                      self.worker([popup], ratio, activity='ThePromiseOfTheSummerSky') as worker,
                      patch.object(activity_utils, 'to_activity') as navigate,
                      patch.object(activity_utils, f'to_{region}_task_info', return_value='activity_task-info'),
                      patch.object(activity_utils, 'inspect_activity_task_state',
                                   side_effect=[('sss', (1, 1, 1), 1)] * 11 + [('no-pass', (0, 0, 0), 0)]),
                      patch.object(activity_utils, 'check_sweep_availability', return_value='no-pass'),
                      patch('core.Baas_thread.push') as push):
                    worker.to_main_page = Mock()
                    worker.project_dir = str(ROOT)
                    self.assertTrue(worker.init_rgb())
                    # Only the preceding mission info header is synthetic. The next frame is the real AP dialog.
                    info = np.zeros_like(popup)
                    x1, y1, x2, y2 = position.get_area(worker.identifier, 'activity_task-info')
                    info[y1:y2, x1:x2] = image.getImageByName(worker, 'activity_task-info')
                    worker.latest_img_array = cv2.resize(info, worker.resolution)

                    worker.config = SimpleNamespace(push_after_completion=True)
                    self.assertTrue(worker.send('solve', f'explore_activity_{region}'))
                    push.assert_called_once_with(worker.logger, worker.config, task_name=label)
                    self.assertEqual(worker.control.click.call_args_list, [
                        call(int(x * ratio), int(y * ratio)) for x, y in [(940, 538), (919, 168)]
                    ])
                    self.assertEqual([action['frame'] for action in worker.replay.actions], [-1, 0])
                    self.assertEqual(navigate.call_count, 12 if region == 'mission' else 1)
                    if region == 'mission':
                        worker.logger.info.assert_any_call('| 12    | ---  C: X | ---  C: X |')
                        self.assertNotIn(call('All MISSION SSS'), worker.logger.info.call_args_list)

    def test_pancake_rerun_historical_stage_data(self):
        data = activity_utils.get_stage_data(SimpleNamespace(current_game_activity=PANCAKE_RERUN))
        self.assertEqual(data['total_story'], 8)
        self.assertEqual(len(data['mission']), 12)

    def test_pancake_rerun_clicks_lobby_entry_only_when_visible(self):
        frames = [load_fixture(HOME), load_fixture(PANCAKE_HOME), load_fixture(PANCAKE_HOME)]
        for identifier in popup_tests.IDENTIFIERS:
            for ratio in RATIOS:
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.worker(frames, ratio, identifier, activity=PANCAKE_RERUN) as worker):
                    with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                        activity_utils.to_activity(worker, 'mission')
                    worker.control.click.assert_called_once_with(int(1196 * ratio), int(195 * ratio))
                    self.assertEqual(worker.replay.actions[0]['frame'], 1)

    def test_pancake_rerun_retries_play_guide_and_waits_for_story(self):
        # Use the earlier event's story capture for the shared story tab after dismissal.
        frames = [load_fixture(PANCAKE_PLAY_GUIDE)] * 6 + [load_fixture(STORY)]
        for ratio in RATIOS:
            with self.subTest(ratio=ratio), self.worker(frames, ratio, activity=PANCAKE_RERUN) as worker:
                activity_utils.to_activity(worker, 'story')
                close = call(int(1184 * ratio), int(152 * ratio))
                self.assertEqual(worker.control.click.call_args_list, [close, close])
                first, second = worker.replay.actions
                self.assertEqual(first['frame'], 0)
                self.assertGreaterEqual(second['time'] - first['time'], 2)
                self.assertEqual(worker.replay.index, 6)

    def test_pancake_rerun_cannot_finish_while_play_guide_is_visible(self):
        frames = [load_fixture(PANCAKE_PLAY_GUIDE)] * 3
        with self.worker(frames, activity=PANCAKE_RERUN) as worker:
            with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                activity_utils.to_activity(worker, 'story')
            worker.control.click.assert_called_once_with(1184, 152)

    def test_pancake_rerun_story_confirms_battle_and_reward(self):
        # The results are from Pancake. The surrounding tabs use earlier activity captures.
        story, quest = load_fixture(STORY), load_fixture(QUEST)
        battle, reward = load_fixture(PANCAKE_BATTLE_RESULT), load_fixture(PANCAKE_REWARD)
        frames = [story] + [battle] * 6 + [reward] * 6 + [story, quest, story]
        for ratio in RATIOS:
            with (self.subTest(ratio=ratio), self.worker(frames, ratio, activity=PANCAKE_RERUN) as worker,
                  patch.object(activity_utils, 'to_story_task_info', return_value='main_story_episode-info'),
                  patch.object(activity_utils, 'check_sweep_availability', side_effect=['no-pass'] + ['sss'] * 8)):
                worker.to_main_page = Mock()
                worker.project_dir = str(ROOT)
                self.assertTrue(worker.init_rgb())

                self.assertTrue(activity_utils.explore_activity_story(worker))

                clicks = [(1168, 659)] * 2 + [(640, 663)] * 2 + [(1200, 91), (936, 89)]
                self.assertEqual(worker.control.click.call_args_list,
                                 [call(int(x * ratio), int(y * ratio)) for x, y in clicks])
                self.assertEqual(worker.replay.index, len(frames) - 1)
                self.assertTrue(image.compare_image(worker, 'activity_story-chosen-1'))

    def test_pancake_rerun_story_waits_when_reward_does_not_close(self):
        frames = [load_fixture(PANCAKE_REWARD)] * 3
        with self.worker(frames, activity=PANCAKE_RERUN) as worker:
            worker.project_dir = str(ROOT)
            self.assertTrue(worker.init_rgb())

            activity_utils.start_story(worker)
            worker.control.click.assert_not_called()
            with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                activity_utils.to_activity(worker, 'mission', skip_first_screenshot=True)
            worker.control.click.assert_called_once_with(640, 663)

    def test_makoto_stage_data_matches_replay(self):
        data = activity_utils.get_stage_data(SimpleNamespace(current_game_activity=ACTIVITY))
        self.assertEqual(data['total_story'], 9)
        self.assertEqual(data['mission'], ['burst'] * 12)
        self.assertEqual(data['sweep_ap_cost_mission'], [0] + [10] * 4 + [15] * 4 + [20] * 4)
        self.assertEqual(data['grid_tasks_challenge'], [])
        self.assertFalse(data['has_draw_card'])
        self.assertFalse(data['has_exchange_reward'])

    def test_entry_matches_in_all_languages_and_resolutions(self):
        frame = load_fixture(HOME)
        for identifier in popup_tests.IDENTIFIERS:
            for ratio in RATIOS:
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.worker([frame], ratio, identifier) as worker):
                    self.assertTrue(image.compare_image(worker, 'activity_enter1'))
                    worker.control.click.assert_not_called()

    def test_legacy_activity_does_not_match_new_entry(self):
        for identifier in popup_tests.IDENTIFIERS:
            with (self.subTest(identifier=identifier),
                  self.worker([load_fixture(HOME)], identifier=identifier,
                              activity='HighlanderRailroadExplosionIncident') as worker):
                self.assertFalse(image.compare_image(worker, 'activity_enter1'))
                worker.control.click.assert_not_called()

    def test_home_entry_waits_for_story_page_and_retries_missed_clicks(self):
        frames = [load_fixture(HOME)] * 6 + [load_fixture(STORY)]
        for ratio in RATIOS:
            with self.subTest(ratio=ratio), self.worker(frames, ratio) as worker:
                activity_utils.to_activity(worker, 'story')
                click = call(int(1196 * ratio), int(195 * ratio))
                self.assertEqual(worker.control.click.call_args_list, [click] * 2)
                self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 4])
                first, second = worker.replay.actions
                self.assertGreaterEqual(second['time'] - first['time'], 2)
                self.assertEqual(worker.replay.index, 6)
                self.assertTrue(image.compare_image(worker, 'activity_story-chosen-1'))

    def test_quest_switch_retries_without_accepting_stale_story_page(self):
        frames = [load_fixture(STORY)] * 7 + [load_fixture(QUEST)]
        for ratio in RATIOS:
            with self.subTest(ratio=ratio), self.worker(frames, ratio) as worker:
                activity_utils.to_activity(worker, 'mission')
                click = call(int(1200 * ratio), int(91 * ratio))
                self.assertEqual(worker.control.click.call_args_list, [click] * 2)
                first, second = worker.replay.actions
                self.assertGreater(second['time'] - first['time'], 2)
                self.assertEqual(worker.replay.index, 7)
                self.assertTrue(image.compare_image(worker, 'activity_mission-chosen-1'))

    def test_quest_to_story_uses_the_two_tab_layout(self):
        frames = [load_fixture(QUEST), load_fixture(STORY)]
        for ratio in RATIOS:
            with self.subTest(ratio=ratio), self.worker(frames, ratio) as worker:
                activity_utils.to_activity(worker, 'story')
                worker.control.click.assert_called_once_with(int(936 * ratio), int(89 * ratio))
                self.assertEqual(worker.replay.index, 1)
                self.assertTrue(image.compare_image(worker, 'activity_story-chosen-1'))

    def test_clicked_entry_without_observed_event_page_cannot_finish(self):
        with self.worker([load_fixture(HOME)] * 4) as worker:
            with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                activity_utils.to_activity(worker, 'story')
            worker.control.click.assert_called_once_with(1196, 195)

    def test_quest_switch_without_observed_selection_cannot_finish(self):
        with self.worker([load_fixture(STORY)] * 3) as worker:
            with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                activity_utils.to_activity(worker, 'mission')
            worker.control.click.assert_called_once_with(1200, 91)

    def test_missing_entry_artwork_never_clicks_the_activity_position(self):
        frame = load_fixture(HOME)
        frame[164:212, 1152:1232] = 0
        with self.worker([frame]) as worker:
            with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                activity_utils.to_activity(worker, 'story')
            worker.control.click.assert_not_called()

    def test_no_challenge_skips_navigation_and_clicks(self):
        worker = SimpleNamespace(current_game_activity=ACTIVITY, logger=Mock(),
                                 to_main_page=Mock(), click=Mock())
        self.assertTrue(explore_activity_challenge.implement(worker))
        worker.to_main_page.assert_not_called()
        worker.click.assert_not_called()
        self.assertTrue(any('没有独立挑战' in item.args[0] for item in worker.logger.info.call_args_list))

    def test_sweep_uses_current_stage_data_after_real_navigation(self):
        frames = [self.home_with_end_marker(), load_fixture(STORY), load_fixture(QUEST)]
        with (self.worker(frames) as worker,
              patch.object(activity_utils, 'to_mission_task_info') as select_stage,
              patch.object(activity_utils.color, 'check_sweep_availability', return_value='sss'),
              patch.object(activity_utils, 'start_sweep', return_value='sweep_complete') as sweep):
            # Stage detail, AP and completion are simulated; navigation uses real screenshots.
            worker.config = SimpleNamespace(activity_sweep_times='2', activity_sweep_task_number=9)
            worker.get_ap = Mock(return_value=40)
            self.assertTrue(sweep_activity.implement(worker))
            select_stage.assert_called_once_with(worker, 9, 12)
            sweep.assert_called_once_with(worker, True)
            self.assertEqual(worker.stage_data['sweep_ap_cost_mission'][9], 20)
            self.assertEqual(worker.control.click.call_args_list,
                             [call(1196, 195), call(1200, 91), call(1032, 299)])
            self.assertEqual(worker.replay.index, 2)

    def test_story_exploration_stops_at_ninth_cleared_story(self):
        frames = [self.home_with_end_marker(), load_fixture(STORY)]
        with (self.worker(frames) as worker,
              patch.object(activity_utils, 'to_story_task_info', return_value='main_story_episode-info') as select,
              patch.object(activity_utils, 'check_sweep_availability', return_value='sss'),
              patch.object(activity_utils, 'start_story') as start):
            # Cleared stages are simulated to verify the configured final story boundary.
            self.assertTrue(explore_activity_story.implement(worker))
            self.assertEqual(select.call_args_list, [call(worker, number, 9) for number in range(1, 10)])
            start.assert_not_called()
            worker.control.click.assert_called_once_with(1196, 195)
            self.assertEqual(worker.replay.index, 1)

    def test_mission_exploration_uses_burst_and_returns_through_story(self):
        frames = [self.home_with_end_marker(), load_fixture(STORY), load_fixture(QUEST),
                  load_fixture(STORY), load_fixture(QUEST)]
        with (self.worker(frames) as worker,
              patch.object(activity_utils, 'to_mission_task_info', return_value='activity_task-info') as select,
              patch.object(activity_utils, 'inspect_activity_task_state',
                           side_effect=[('no-pass', None, 'no-challenge')] + [('sss', (1, 1, 1), 'no-challenge')] * 12),
              patch.object(activity_utils, 'start_mission') as start):
            # One battle and all completion states are simulated; tab transitions are real frames.
            self.assertTrue(explore_activity_mission.implement(worker))
            start.assert_called_once_with(worker, 'burst')
            self.assertEqual(select.call_args_list,
                             [call(worker, 1, 12)] + [call(worker, number, 12) for number in range(1, 13)])
            self.assertEqual(worker.control.click.call_args_list,
                             [call(1196, 195), call(1200, 91), call(936, 89), call(1200, 91)])
            self.assertEqual(worker.replay.index, 4)
