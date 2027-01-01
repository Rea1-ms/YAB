"""Replay full and cropped game screenshots without connecting to a device."""

import runpy
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock, call, patch

import cv2
import numpy as np

from core.Baas_thread import Baas_thread

# isort: split
from core import image, picture, position
from core.exception import FunctionCallTimeout, GameUnderMaintenance, OcrInternalError, PackageIncorrect, RequestHumanTakeOver
from develop_tools.test.offline_support import FrameReplay, ReplayClock, load_fixture
from module import collect_daily_free_power as free_power
from module import arena, google_play_update, restart

ROOT = Path(__file__).resolve().parents[2]
IDENTIFIERS = ('Global_en-us', 'Global_zh-tw', 'Global_ko-kr')
REPORTED_PROMOTIONS = (
    'global_startup_promo_livestream',
    'global_startup_promo_fest_character_background',
    'global_startup_promo_fest_city_background',
    'global_startup_promo_preregistration',
)


class MainPagePopupTests(unittest.TestCase):
    def setUp(self):
        self.clock = ReplayClock()
        clock_patch = patch.object(picture, 'time', self.clock)
        clock_patch.start()
        self.addCleanup(clock_patch.stop)
        self.templates = {}
        self.ranges = {}
        for identifier in (*IDENTIFIERS, 'CN'):
            folder = ROOT / 'src/images' / identifier
            ranges = runpy.run_path(str(folder / 'x_y_range/main_page.py'))['x_y_range']
            self.ranges[identifier] = {'main_page': ranges}
            self.templates[identifier] = {
                'main_page_' + name: cv2.imread(str(folder / 'main_page' / (name + '.png')))
                for name in ranges if (folder / 'main_page' / (name + '.png')).is_file()
            }
        for target, values in ((position.image_dic, self.templates), (position.image_x_y_range, self.ranges)):
            patcher = patch.dict(target, values)
            patcher.start()
            self.addCleanup(patcher.stop)

    def frame(self, kind, home_visible=False):
        frame = (load_fixture('global_startup_promo_20261108') if kind == 'promo-capture'
                 else np.zeros((720, 1280, 3), dtype=np.uint8))
        fixtures = {
            'promo': [('global_startup_close.png', (1143, 48)), ('global_startup_dismiss.png', (78, 622))],
            'promo-2': [('global_startup_close.png', (1143, 48)), ('global_startup_dismiss_2.png', (78, 622))],
            'news': [('global_news_chrome.png', (35, 84)), ('global_news_close.png', (1180, 15))],
            'launch': [('global_store_login.png', (359, 136)), ('global_store_session.png', (551, 589))],
            'store': [('global_store_login.png', (359, 136)), ('global_store_no_session.png', (551, 589))],
            'checked': [('global_store_login.png', (359, 136)), ('global_store_session.png', (551, 589))],
        }
        for name, (x, y) in fixtures.get(kind, []):
            crop = load_fixture(name)
            height, width = crop.shape[:2]
            frame[y:y + height, x:x + width] = crop
        if kind == 'checked':
            cv2.polylines(frame, [np.array([[563, 609], [570, 617], [583, 601]])],
                          False, (255, 255, 255), 3)
        # Synthetic end markers make it possible to check overlay precedence.
        if kind == 'home' or home_visible:
            frame[:6, :6] = (3, 2, 1)
        if kind == 'reward':
            frame[:6, 10:16] = (6, 5, 4)
        return frame

    def worker(self, frames, identifier='Global_en-us', ratio=1):
        worker = object.__new__(Baas_thread)
        worker.server = 'Global'
        worker.identifier = identifier
        worker.ratio = ratio
        worker.is_android_device = False
        worker.flag_run = True
        worker.logger = Mock()
        worker.screenshot_interval = .1
        worker.last_click_name = ''
        worker.last_click_position = (0, 0)
        worker.last_click_time = 0
        worker.rgb_feature = {
            'main_page': [[(2, 2)], [(1, 1, 2, 2, 3, 3)]],
            'reward_acquired': [[(12, 2)], [(4, 4, 5, 5, 6, 6)]],
        }
        frames = [cv2.resize(frame, (int(1280 * ratio), int(720 * ratio))) for frame in frames]
        worker.replay = FrameReplay(frames, self.clock)
        worker.get_screenshot_array = Mock(side_effect=worker.replay.screenshot)
        worker.click = Mock(side_effect=worker.replay.click)
        worker.latest_img_array = frames[0]
        return worker

    def store_frame(self, *features, identifier='Global_en-us'):
        menu = self.frame('empty')
        for feature in features:
            name = 'main_page_purchase-pyroxenes-' + feature
            x1, y1, x2, y2 = position.get_area(identifier, name)
            template = position.image_dic[identifier][name]
            menu[y1:y2, x1:x2] = cv2.resize(template, (x2 - x1, y2 - y1))
        return menu

    def store_navigation_frames(self, identifier='Global_en-us', availability='daily-free-purchasable'):
        return [
            self.store_frame('menu', identifier=identifier),
            self.store_frame('menu', 'general-selected-2', identifier=identifier),
            self.store_frame('menu', 'general-selected-2', 'daily-selected', availability, identifier=identifier),
        ]

    @contextmanager
    def android_worker(self, frames, ratio=1, identifier='Global_en-us', activity=None):
        worker = self.worker(frames, identifier=identifier, ratio=ratio)
        worker.is_android_device = True
        worker.resolution = (int(1280 * ratio), int(720 * ratio))
        worker.package_name = 'com.nexon.bluearchive'
        worker.activity_name = '.MainActivity'
        worker.u2 = Mock()
        worker.u2.app_current.return_value = {'package': 'com.android.launcher3'}
        worker.connection = Mock()
        worker.connection.get_current_package.return_value = worker.package_name
        worker.control = Mock(method='nemu')
        worker.control.click.side_effect = worker.replay.click
        worker.screenshot = Mock()
        worker.screenshot.screenshot.side_effect = worker.replay.screenshot
        worker.button_signal = Mock()
        worker.push_and_log_error_msg = Mock()
        worker.current_game_activity = activity
        worker.dailyGameActivity = None
        # Restore production screenshot normalization and device coordinate conversion.
        del worker.click
        del worker.get_screenshot_array
        identifier = worker.identifier
        with (patch.dict(position.initialized_image, {identifier: False}),
              patch.dict(position.image_dic, {identifier: {}}),
              patch.dict(position.image_x_y_range, {identifier: {}}),
              patch('core.Baas_thread.np.random.uniform', return_value=0)):
            self.assertTrue(worker.init_image_resource())
            yield worker

    def test_google_play_captures(self):
        names = ('notice', 'update', 'pending', 'ready', 'maintenance', 'ready_again')
        notice, update, pending, ready, maintenance, ready_again = (
            load_fixture('global_play_' + name) for name in names)
        for ratio in (0.5, 1, 2):
            frames = [notice, notice, update, update, pending, pending, ready, maintenance]
            with (self.subTest(ratio=ratio), self.android_worker(frames, ratio) as worker,
                  patch.object(google_play_update, 'time', self.clock)):
                worker.connection.get_current_package.side_effect = lambda: (
                    google_play_update.STORE if 2 <= worker.replay.index <= 6 else worker.package_name)
                with self.assertRaisesRegex(GameUnderMaintenance, '正在维护'):
                    worker.to_main_page()
                worker.u2.app_start.assert_called_once_with(worker.package_name, worker.activity_name)
                actions = [(a['frame'], a['position']) for a in worker.replay.actions]
                self.assertEqual(actions, [(0, [int(640 * ratio), int(505 * ratio)]),
                                           (2, [int(174 * ratio), int(439 * ratio)])])

        home = self.frame('home')
        with (self.android_worker([ready_again, home, home]) as worker,
              patch.object(google_play_update, 'time', self.clock)):
            worker.u2.app_current.return_value = {'package': google_play_update.STORE}
            worker.connection.get_current_package.side_effect = [google_play_update.STORE, worker.package_name]
            self.assertTrue(restart.implement(worker))
            worker.u2.app_start.assert_called_once_with(worker.package_name, worker.activity_name)
            self.assertFalse(worker.replay.actions)

    def test_google_play_timeout_never_clicks_unverified_store_controls(self):
        frame = load_fixture('global_play_update')
        other_game = frame.copy()
        other_game[160:286, 26:360] = 0
        with (self.android_worker([other_game] * 3) as worker,
              patch.object(google_play_update, 'time', self.clock)):
            worker.replay.step = 150
            worker.connection.get_current_package.return_value = google_play_update.STORE
            worker.update_screenshot_array()
            with self.assertRaisesRegex(RequestHumanTakeOver, '超时'):
                google_play_update.handle(worker)
            self.assertFalse(worker.replay.actions)
            worker.u2.app_start.assert_not_called()

    def test_google_play_retries_only_visible_update_then_stops_on_repeat_notice(self):
        update = load_fixture('global_play_update')
        pending = load_fixture('global_play_pending')
        ready = load_fixture('global_play_ready')
        notice = load_fixture('global_play_notice')
        frames = [update] * 6 + [pending] * 5 + [ready, notice]
        with (self.android_worker(frames) as worker,
              patch.object(google_play_update, 'time', self.clock)):
            worker.connection.get_current_package.side_effect = lambda: (
                worker.package_name if worker.replay.index == len(frames) - 1 else google_play_update.STORE)
            with self.assertRaisesRegex(RequestHumanTakeOver, '仍要求商店更新'):
                worker.to_main_page()
            self.assertEqual([(a['frame'], a['position']) for a in worker.replay.actions],
                             [(0, [174, 439]), (4, [174, 439])])
            worker.u2.app_start.assert_called_once()

    def login_frames(self, kind):
        return [self.frame('launch'), self.frame('checked')] if kind == 'launch' else [self.frame(kind)]

    def login_clicks(self, kind):
        clicks = [call(572, 610, wait_over=True)] if kind == 'launch' else []
        return clicks + [call(886, 165, wait_over=True)]

    def test_update_notice_reads_the_schedule_before_closing(self):
        for identifier in IDENTIFIERS:
            for ratio in (0.5, 1, 2):
                with self.subTest(identifier=identifier, ratio=ratio):
                    notice = load_fixture('global_update_notice_en')
                    worker = self.worker([notice, notice, self.frame('home')], identifier, ratio)
                    worker.ocr = Mock()

                    def read_schedule(*args, **kwargs):
                        worker.click.assert_not_called()
                        return '11/10 (Tue) 2:00 AM - 6:00 AM (UTC)'

                    worker.ocr.get_region_res.side_effect = read_schedule
                    worker.to_main_page()
                    worker.ocr.get_region_res.assert_called_once_with(
                        worker, (317, 355, 763, 388), language='en-us', log_info='维护时段'
                    )
                    worker.click.assert_called_once_with(1173, 75, wait_over=True)
                    worker.logger.info.assert_any_call('Stage ended with matched RGB feature: main_page')

    def test_update_notice_closes_when_the_schedule_cannot_be_read(self):
        notice = load_fixture('global_update_notice_en')
        for error in (None, OcrInternalError('识别服务异常')):
            with self.subTest(error=error):
                worker = self.worker([notice, self.frame('home')])
                worker.ocr = Mock()
                worker.ocr.get_region_res.side_effect = error
                worker.ocr.get_region_res.return_value = ''
                worker.to_main_page()
                worker.logger.warning.assert_called_once()
                worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_resource_download_prompts_confirm_at_all_resolutions(self):
        for name in ('global_download_essential', 'global_download_additional'):
            for ratio in (.75, 1, 1.5, 2):
                with self.subTest(name=name, ratio=ratio):
                    worker = self.worker([load_fixture(name), self.frame('home')], ratio=ratio)
                    worker.to_main_page()
                    worker.click.assert_called_once_with(761, 504)
                    self.assertEqual(worker.replay.index, 1)

    def test_resource_download_sequence_waits_for_home_and_throttles_confirm(self):
        essential = load_fixture('global_download_essential')
        additional = load_fixture('global_download_additional')
        worker = self.worker([essential] * 6 + [self.frame('empty')] * 2
                             + [additional] * 6 + [self.frame('home')])
        worker.to_main_page()
        self.assertEqual(worker.click.call_args_list, [call(761, 504)] * 4)
        self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 4, 8, 12])
        self.assertEqual(worker.replay.index, 14)

    def test_resource_download_confirm_without_next_screen_cannot_finish(self):
        for name in ('global_download_essential', 'global_download_additional'):
            with self.subTest(name=name):
                worker = self.worker([load_fixture(name)] * 4)
                with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                    worker.to_main_page()
                worker.click.assert_called_once_with(761, 504)

    def test_resource_download_recognition_ignores_file_size_but_requires_download_text(self):
        for name in ('global_download_essential', 'global_download_additional'):
            with self.subTest(name=name):
                frame = load_fixture(name)
                frame[260:333, 390:890] = 240  # Synthetic change to download size and description.
                worker = self.worker([frame, self.frame('home')])
                worker.to_main_page()
                worker.click.assert_called_once_with(761, 504)
                frame[338:399, 415:865] = 240  # A generic Confirm button is insufficient.
                worker.latest_img_array = frame
                self.assertFalse(image.compare_image(worker, 'main_page_game-download-resource-notice2'))
        worker = self.worker([self.frame('store')])
        self.assertFalse(image.compare_image(worker, 'main_page_game-download-resource-notice2'))

    def test_black_launch_recovers_without_clicking_and_reaches_home(self):
        frames = [self.frame('empty')] * 4 + [self.frame('home')]
        with self.android_worker(frames) as worker, patch.object(restart, 'check_need_restart', return_value=False):
            worker.replay.step = 20
            worker.u2.app_current.side_effect = lambda: {
                'package': worker.package_name if worker.replay.index == 4 else 'com.android.launcher3'}
            self.assertTrue(worker.solve('restart'))
            self.assertEqual(worker.replay.index, 4)
            worker.control.click.assert_not_called()
            worker.connection.close_current_app.assert_called_once_with(worker.package_name)
            self.assertEqual(worker.u2.app_start.call_count, 2)
            worker.push_and_log_error_msg.assert_not_called()

    def cn_notice(self, name):
        frame = self.frame('empty')
        x1, y1, x2, y2 = self.ranges['CN']['main_page'][name]
        frame[y1:y2, x1:x2] = self.templates['CN']['main_page_' + name]
        return frame

    def test_cn_lobby_dismisses_expiry_and_event_notice_without_restart(self):
        worker = self.worker([self.cn_notice('auth-timeout-notice'),
                              self.cn_notice('event-ending-notice'), self.frame('home')], 'CN')
        worker.server = 'CN'
        worker.to_main_page()
        self.assertEqual(worker.click.call_args_list, [call(640, 504), call(925, 119)])
        self.assertEqual(worker.replay.index, 2)

    def test_cn_expiry_interrupts_task_even_when_end_marker_visible(self):
        frame = self.cn_notice('auth-timeout-notice')
        frame[:6, :6] = (3, 2, 1)
        worker = self.worker([frame], 'CN')
        worker.server = 'CN'
        with self.assertRaisesRegex(FunctionCallTimeout, '登录已超时'):
            picture.co_detect(worker, 'main_page')
        worker.click.assert_called_once_with(640, 504)

    def test_persistent_black_screen_times_out_without_a_single_probe(self):
        worker = self.worker([self.frame('empty')] * 13)
        worker.replay.step = 5
        with self.assertRaisesRegex(FunctionCallTimeout, '全黑'):
            worker.to_main_page()
        self.assertEqual(worker.replay.index, 12)
        worker.click.assert_not_called()

    def test_black_screen_still_checks_the_foreground_package(self):
        with self.android_worker([self.frame('empty')] * 3) as worker:
            worker.replay.step = 15
            worker.connection.get_current_package.return_value = 'other.app'
            with self.assertRaisesRegex(PackageIncorrect, 'other.app'):
                worker.to_main_page()
            worker.control.click.assert_not_called()

    def test_visible_frame_breaks_black_streak_even_on_a_dark_screen(self):
        black = self.frame('empty')
        dark = black.copy()
        dark[100, 100, 0] = 1
        worker = self.worker([black, black, dark, black, black, self.frame('home')])
        worker.replay.step = 25
        self.assertEqual(picture.co_detect(worker, 'main_page', tentative_click=True,
                                           max_fail_cnt=1), 'main_page')
        worker.click.assert_not_called()

    def test_probes_require_fresh_consecutive_misses(self):
        unknown = self.frame('empty')
        unknown[100, 100] = 255
        frames = [unknown] * 5 + [self.frame('empty')] + [unknown] * 4 + [self.frame('home')]
        worker = self.worker(frames)
        self.assertEqual(picture.co_detect(worker, 'main_page', tentative_click=True,
                                           max_fail_cnt=2), 'main_page')
        self.assertEqual([(a['frame'], a['position']) for a in worker.replay.actions],
                         [(2, [1238, 45]), (8, [1238, 45])])

    def test_android_start_confirms_both_downloads_with_scaled_device_clicks(self):
        frames = ([load_fixture('global_download_essential')] * 3 + [self.frame('empty')] * 2
                  + [load_fixture('global_download_additional')] * 3 + [self.frame('home')])
        for ratio in (.75, 1, 1.5, 2):
            with self.subTest(ratio=ratio), self.android_worker(frames, ratio) as worker:
                self.assertTrue(worker.solve('restart'))
                worker.u2.app_start.assert_called_once_with(worker.package_name, worker.activity_name)
                worker.u2.app_stop.assert_not_called()
                worker.connection.close_current_app.assert_not_called()
                self.assertEqual(worker.control.click.call_args_list,
                                 [call(int(761 * ratio), int(504 * ratio))] * 2)
                self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])
                self.assertEqual(worker.replay.index, len(frames) - 1)
                self.assertEqual(worker.screenshot.screenshot.call_count, len(frames))
                worker.push_and_log_error_msg.assert_not_called()

    def test_android_download_stop_prevents_more_clicks_and_restart_errors(self):
        frames = ([load_fixture('global_download_essential')] * 3 + [self.frame('empty')] * 2
                  + [load_fixture('global_download_additional')] * 3 + [self.frame('home')])
        for stop_frame in (0, 5):
            with self.subTest(stop_frame=stop_frame), self.android_worker(frames) as worker:
                def screenshot_and_stop(stop_frame=stop_frame):
                    frame = worker.replay.screenshot()
                    if worker.replay.index == stop_frame:
                        worker.signal_stop()
                    return frame

                worker.screenshot.screenshot.side_effect = screenshot_and_stop
                self.assertTrue(worker.solve('restart'))
                self.assertFalse(worker.flag_run)
                worker.button_signal.emit.assert_called_once_with('启动')
                self.assertEqual(worker.control.click.call_args_list,
                                 [] if stop_frame == 0 else [call(761, 504)])
                self.assertEqual(worker.replay.index, stop_frame)
                worker.u2.app_start.assert_called_once_with(worker.package_name, worker.activity_name)
                worker.u2.app_stop.assert_not_called()
                worker.connection.close_current_app.assert_not_called()
                worker.push_and_log_error_msg.assert_not_called()

    def test_android_downloads_cannot_complete_with_only_legacy_templates(self):
        for name in ('global_download_essential', 'global_download_additional'):
            with self.subTest(name=name), self.android_worker([load_fixture(name)] * 3) as worker:
                legacy = {key: value for key, value in position.image_dic[worker.identifier].items()
                          if key != 'main_page_game-download-resource-notice2'}
                self.assertIn('main_page_game-download-resource-notice', legacy)
                with patch.dict(position.image_dic, {worker.identifier: legacy}):
                    self.assertFalse(worker.solve('restart'))
                self.assertNotIn(call(761, 504), worker.control.click.call_args_list)
                self.assertEqual(worker.replay.index, 3)
                worker.u2.app_start.assert_called_once_with(worker.package_name, worker.activity_name)
                worker.push_and_log_error_msg.assert_called_once()
                self.assertIn('回放帧已用完', worker.push_and_log_error_msg.call_args.args[1])

    def test_startup_promotion_closes_without_close_control_in_all_languages_and_resolutions(self):
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                for kind in ('promo', 'promo-2'):
                    with self.subTest(identifier=identifier, ratio=ratio, kind=kind):
                        frame = self.frame(kind)
                        frame[48:104, 1143:1203] = 0
                        worker = self.worker([frame, self.frame('home')], identifier, ratio)
                        worker.to_main_page()
                        worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_request_failed_10010_confirms_before_generic_unlock_notice(self):
        dialog = load_fixture('global_request_failed_10010')
        for ratio in (.75, 1, 1.5, 2):
            with self.subTest(ratio=ratio), self.android_worker([dialog] * 3 + [self.frame('home')], ratio) as worker:
                worker.to_main_page()
                worker.control.click.assert_called_once_with(int(640 * ratio), int(505 * ratio))
                self.assertEqual(worker.replay.index, 3)

        for bounds in ((432, 300, 848, 372), (577, 482, 705, 528)):
            x1, y1, x2, y2 = bounds
            other = dialog.copy()
            other[y1:y2, x1:x2] = 240
            worker = self.worker([other])
            self.assertFalse(picture.handle_global_main_page_overlay(worker))
            worker.click.assert_not_called()

    def test_startup_promotion_closes_before_accepting_visible_home_features(self):
        worker = self.worker([self.frame('promo', home_visible=True), self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(1173, 75, wait_over=True)
        self.assertGreaterEqual(worker.get_screenshot_array.call_count, 2)

    def test_reported_startup_capture_closes_in_all_languages_and_resolutions(self):
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                with self.subTest(identifier=identifier, ratio=ratio):
                    worker = self.worker([self.frame('promo-capture'), self.frame('home')], identifier, ratio)
                    worker.to_main_page()
                    worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_new_startup_captures_close_in_all_languages_and_resolutions(self):
        for name in REPORTED_PROMOTIONS:
            frame = load_fixture(name)
            for identifier in IDENTIFIERS:
                for ratio in (.75, 1, 1.5, 2):
                    with self.subTest(name=name, identifier=identifier, ratio=ratio):
                        worker = self.worker([frame, self.frame('home')], identifier, ratio)
                        worker.to_main_page()
                        worker.click.assert_called_once_with(1173, 75, wait_over=True)
                        self.assertEqual(worker.replay.index, 1)

    def test_new_year_promotion_retries_until_home(self):
        promo = load_fixture('global_startup_promo_new_year')
        home = load_fixture('global_home_mumu_20261113')
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.android_worker([promo] * 6 + [home], ratio, identifier) as worker):
                    worker.project_dir = str(ROOT)
                    self.assertTrue(worker.init_rgb())
                    worker.to_main_page()
                    close = call(int(1173 * ratio), int(75 * ratio))
                    self.assertEqual(worker.control.click.call_args_list, [close, close])
                    self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])
                    self.assertEqual(worker.replay.index, 6)

    def test_new_year_promotion_interrupts_arena_navigation(self):
        promo = load_fixture('global_startup_promo_new_year')
        promo[40:110, 1120:1200] = 0  # The artwork may replace the close icon.
        worker = self.worker([promo, promo], ratio=promo.shape[1] / 1280)
        with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
            arena.to_tactical_challenge(worker)
        worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_promotion_requires_a_visible_check_in_the_footer(self):
        frame = cv2.resize(load_fixture('global_startup_promo_new_year'), (1280, 720))
        footer = frame[626:666, 80:124].copy()
        frame[626:666, 140:184] = footer
        for kind, replacement in (
            ('displaced', 185), ('mirrored', cv2.flip(footer, 1)),
            ('faint', 180 + footer // 20), ('dark', footer // 2),
        ):
            with self.subTest(kind=kind):
                frame[626:666, 80:124] = replacement
                worker = self.worker([frame])
                self.assertFalse(picture.handle_global_main_page_overlay(worker))
                worker.click.assert_not_called()

    def test_new_startup_captures_require_footer_but_not_close_artwork(self):
        for name in REPORTED_PROMOTIONS:
            frame = load_fixture(name)
            for identifier in IDENTIFIERS:
                for ratio in (.75, 1, 1.5, 2):
                    with self.subTest(name=name, identifier=identifier, ratio=ratio):
                        no_close = frame.copy()
                        no_close[48:104, 1143:1203] = 0
                        worker = self.worker([no_close, self.frame('home')], identifier, ratio)
                        worker.to_main_page()
                        worker.click.assert_called_once_with(1173, 75, wait_over=True)
                        self.assertEqual(worker.replay.index, 1)

                        no_footer = frame.copy()
                        no_footer[622:670, 78:310] = 0
                        worker = self.worker([no_footer], identifier, ratio)
                        self.assertFalse(picture.handle_global_main_page_overlay(worker))
                        worker.click.assert_not_called()
                        self.assertEqual(worker.replay.index, -1)

    def test_new_startup_captures_close_before_visible_home_features(self):
        for name in REPORTED_PROMOTIONS:
            with self.subTest(name=name):
                frame = load_fixture(name)
                frame[:6, :6] = (3, 2, 1)
                worker = self.worker([frame, self.frame('home')])
                worker.to_main_page()
                worker.click.assert_called_once_with(1173, 75, wait_over=True)
                self.assertEqual(worker.replay.index, 1)

    def test_new_startup_captures_retry_only_after_close_cooldown(self):
        for name in REPORTED_PROMOTIONS:
            with self.subTest(name=name):
                worker = self.worker([load_fixture(name)] * 6 + [self.frame('home')])
                worker.to_main_page()
                self.assertEqual(worker.click.call_args_list, [call(1173, 75, wait_over=True)] * 2)
                self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])
                first, second = worker.replay.actions
                self.assertGreater(second['time'] - first['time'], 2)
                self.assertEqual(worker.replay.index, 6)

    def test_new_startup_captures_cannot_finish_without_home(self):
        for name in REPORTED_PROMOTIONS:
            with self.subTest(name=name):
                worker = self.worker([load_fixture(name)] * 6)
                with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
                    worker.to_main_page()
                self.assertEqual(worker.click.call_args_list, [call(1173, 75, wait_over=True)] * 2)
                self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])

    def test_android_new_startup_sequence_scales_close_and_waits_for_home(self):
        # Captures are real; their order, repeats and final home marker are synthetic.
        frames = [frame for name in REPORTED_PROMOTIONS for frame in [load_fixture(name)] * 6]
        frames.append(self.frame('home'))
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.android_worker(frames, ratio, identifier) as worker):
                    worker.to_main_page()
                    click = call(int(1173 * ratio), int(75 * ratio))
                    self.assertEqual(worker.control.click.call_args_list, [click] * 5)
                    self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5, 10, 15, 20])
                    self.assertEqual(worker.replay.index, 24)

    def test_new_startup_captures_do_not_apply_to_other_servers(self):
        for name in REPORTED_PROMOTIONS:
            for server in ('CN', 'JP'):
                with self.subTest(name=name, server=server):
                    worker = self.worker([load_fixture(name)])
                    worker.server = server
                    self.assertFalse(picture.handle_global_main_page_overlay(worker))
                    worker.click.assert_not_called()

    def test_missed_promotion_close_waits_before_retrying_on_repeated_frames(self):
        frame = self.frame('promo-capture')
        worker = self.worker([frame] * 6 + [self.frame('home')])
        worker.to_main_page()
        self.assertEqual(worker.click.call_args_list, [call(1173, 75, wait_over=True)] * 2)
        self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])
        first, second = worker.replay.actions
        self.assertGreater(second['time'] - first['time'], 2)

    def test_promotion_click_without_a_confirmed_next_screen_cannot_finish(self):
        worker = self.worker([self.frame('promo-capture')] * 4)
        with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
            worker.to_main_page()
        worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_startup_promotion_requires_footer_control(self):
        for kind in ('promo', 'promo-2'):
            with self.subTest(kind=kind):
                frame = self.frame(kind)
                frame[622:670, 78:126] = 0
                worker = self.worker([frame])
                self.assertFalse(picture.handle_global_main_page_overlay(worker))
                worker.click.assert_not_called()

    def test_startup_promotion_does_not_depend_on_banner_artwork_or_label(self):
        frame = self.frame('promo')
        frame[110:620, 82:1205] = (90, 180, 230)
        frame[628:664, 123:302] = (220, 100, 70)
        worker = self.worker([frame, self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_startup_promotion_does_not_repeat_click_on_a_stale_frame(self):
        worker = self.worker([self.frame('promo'), self.frame('home')])
        self.assertTrue(picture.handle_global_main_page_overlay(worker))
        self.assertTrue(picture.handle_global_main_page_overlay(worker))
        worker.click.assert_called_once_with(1173, 75, wait_over=True)

    def test_global_one_time_prompts_and_skip_variants(self):
        for identifier in IDENTIFIERS:
            for suffix, click in [('notice2', (936, 96)), ('welcome-reward', (640, 548)),
                                  ('skip-notice', (762, 507)), ('skip-notice-alt', (762, 507))]:
                if suffix == 'skip-notice-alt' and identifier == 'Global_zh-tw':
                    continue
                key = 'main_page_' + suffix
                with self.subTest(identifier=identifier, suffix=suffix):
                    if not suffix.startswith('skip'):
                        self.assertEqual(picture.GAME_ONE_TIME_POP_UPS['Global'][key], click)
                        self.assertNotIn(key, picture.GAME_ONE_TIME_POP_UPS['JP'])
                        self.assertNotIn(key, picture.GAME_ONE_TIME_POP_UPS['CN'])
                    frame = self.frame('empty')
                    left, top, right, bottom = position.get_area(identifier, key)
                    self.assertFalse(image.compare_image(self.worker([frame], identifier), key))
                    frame[top:bottom, left:right] = cv2.resize(self.templates[identifier][key],
                                                               (right-left, bottom-top))
                    worker = self.worker([frame, frame, self.frame('home')], identifier)
                    worker.to_main_page()
                    worker.click.assert_called_once_with(*click)

    def test_news_ui_is_recognized_independently_of_game_language_and_resolution(self):
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                with self.subTest(identifier=identifier, ratio=ratio):
                    worker = self.worker([self.frame('news'), self.frame('home')], identifier, ratio)
                    self.assertTrue(picture.handle_global_main_page_overlay(worker))
                    worker.click.assert_called_once_with(1214, 43, wait_over=True)

    def test_news_closes_before_accepting_visible_home_features(self):
        worker = self.worker([self.frame('news', home_visible=True), self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(1214, 43, wait_over=True)
        self.assertGreaterEqual(worker.get_screenshot_array.call_count, 2)

    def test_news_requires_both_toolbar_and_close_button(self):
        for area in ((35, 84, 106, 655), (1180, 15, 1255, 77)):
            frame = self.frame('news')
            x1, y1, x2, y2 = area
            frame[y1:y2, x1:x2] = 0
            worker = self.worker([frame])
            self.assertFalse(picture.handle_global_main_page_overlay(worker))
            worker.click.assert_not_called()

    def test_reported_news_detail_closes_in_all_languages_and_resolutions(self):
        frame = load_fixture('global_news_detail_20261115')
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.android_worker([frame, self.frame('home')], ratio, identifier) as worker):
                    worker.to_main_page()
                    worker.control.click.assert_called_once_with(int(1214 * ratio), int(43 * ratio))
                    self.assertEqual(worker.replay.index, 1)

    def test_news_detail_closes_before_accepting_visible_home_features(self):
        frame = load_fixture('global_news_detail_20261115')
        frame[:6, :6] = (3, 2, 1)
        worker = self.worker([frame, self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(1214, 43, wait_over=True)
        self.assertEqual(worker.replay.index, 1)

    def test_news_detail_retry_waits_for_close_cooldown(self):
        worker = self.worker([load_fixture('global_news_detail_20261115')] * 6 + [self.frame('home')])
        worker.to_main_page()
        self.assertEqual(worker.click.call_args_list, [call(1214, 43, wait_over=True)] * 2)
        self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])
        first, second = worker.replay.actions
        self.assertGreater(second['time'] - first['time'], 2)
        self.assertEqual(worker.replay.index, 6)

    def test_news_detail_cannot_finish_without_home(self):
        worker = self.worker([load_fixture('global_news_detail_20261115')] * 6)
        with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
            worker.to_main_page()
        self.assertEqual(worker.click.call_args_list, [call(1214, 43, wait_over=True)] * 2)
        self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])

    def test_news_detail_requires_toolbar_and_close_button(self):
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                for area in ((35, 84, 106, 655), (1180, 15, 1255, 77)):
                    with self.subTest(identifier=identifier, ratio=ratio, missing=area):
                        frame = load_fixture('global_news_detail_20261115')
                        x1, y1, x2, y2 = area
                        frame[y1:y2, x1:x2] = 0
                        worker = self.worker([frame], identifier, ratio)
                        self.assertFalse(picture.handle_global_main_page_overlay(worker))
                        worker.click.assert_not_called()

    def test_news_detail_does_not_apply_to_other_servers(self):
        for server in ('CN', 'JP'):
            with self.subTest(server=server):
                worker = self.worker([load_fixture('global_news_detail_20261115')])
                worker.server = server
                self.assertFalse(picture.handle_global_main_page_overlay(worker))
                worker.click.assert_not_called()

    def test_news_detail_does_not_depend_on_article_text(self):
        frame = load_fixture('global_news_detail_20261115')
        frame[159:654, 107:1245] = (90, 180, 230)
        worker = self.worker([frame, self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(1214, 43, wait_over=True)
        self.assertEqual(worker.replay.index, 1)

    def test_new_product_notice_retries_close_until_home(self):
        notice = load_fixture('global_new_product_notice')
        home = load_fixture('global_home_mumu_20261113')
        for identifier in IDENTIFIERS:
            for ratio in (.75, 1, 1.5, 2):
                with (self.subTest(identifier=identifier, ratio=ratio),
                      self.android_worker([notice] * 6 + [home], ratio, identifier) as worker):
                    worker.project_dir = str(ROOT)
                    self.assertTrue(worker.init_rgb())
                    worker.to_main_page()
                    close = call(int(936 * ratio), int(96 * ratio))
                    self.assertEqual(worker.control.click.call_args_list, [close, close])
                    self.assertEqual([action['frame'] for action in worker.replay.actions], [0, 5])
                    self.assertEqual(worker.replay.index, 6)

    def test_new_product_notice_blocks_arena_navigation_until_dismissed(self):
        notice = load_fixture('global_new_product_notice')
        # Simulate a different product with the lobby marker still visible behind the notice.
        notice[138:336, 516:764] = 0
        notice[372:402, 576:716] = 0
        notice[:6, :6] = (3, 2, 1)
        worker = self.worker([notice, notice])
        with self.assertRaisesRegex(AssertionError, '回放帧已用完'):
            arena.to_tactical_challenge(worker)
        worker.click.assert_called_once_with(936, 96, wait_over=True)

    def test_new_product_notice_requires_close_card_and_buttons(self):
        for area in ((916, 76, 956, 116), (512, 360, 576, 416), (604, 504, 676, 596)):
            with self.subTest(missing=area):
                frame = load_fixture('global_new_product_notice')
                x1, y1, x2, y2 = area
                frame[y1:y2, x1:x2] = 0
                worker = self.worker([frame])
                self.assertFalse(picture.handle_global_main_page_overlay(worker))
                worker.click.assert_not_called()

    def test_launch_prompt_checks_suppression_then_closes_without_logging_in(self):
        for ratio in (1, 2):
            with self.subTest(ratio=ratio):
                worker = self.worker([self.frame('launch'), self.frame('checked'), self.frame('home')], ratio=ratio)
                worker.to_main_page()
                self.assertEqual(worker.click.call_args_list, [
                    call(572, 610, wait_over=True), call(886, 165, wait_over=True),
                ])

    def test_checkbox_can_also_dismiss_the_launch_prompt_immediately(self):
        worker = self.worker([self.frame('launch'), self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(572, 610, wait_over=True)

    def test_checked_prompt_is_not_toggled_off(self):
        worker = self.worker([self.frame('checked'), self.frame('home')])
        self.assertFalse(image.compare_image(worker, 'main_page_login-store-session-unchecked', threshold=.95))
        worker.to_main_page()
        worker.click.assert_called_once_with(886, 165, wait_over=True)

    def test_optional_home_prompt_without_checkbox_is_closed(self):
        worker = self.worker([self.frame('store'), self.frame('home')])
        worker.to_main_page()
        worker.click.assert_called_once_with(886, 165, wait_over=True)

    def test_same_frame_does_not_click_checkbox_twice(self):
        worker = self.worker([self.frame('launch'), self.frame('home')])
        self.assertTrue(picture.handle_global_main_page_overlay(worker))
        self.assertTrue(picture.handle_global_main_page_overlay(worker))
        worker.click.assert_called_once_with(572, 610, wait_over=True)

    def test_other_servers_do_not_use_global_overlay_buttons(self):
        for server in ('CN', 'JP'):
            for kind in ('launch', 'promo'):
                with self.subTest(server=server, kind=kind):
                    worker = self.worker([self.frame(kind)])
                    worker.server = server
                    self.assertFalse(picture.handle_global_main_page_overlay(worker))
                    worker.click.assert_not_called()

    def test_navigation_stages_dismiss_a_delayed_login_before_continuing(self):
        daily_shop = self.store_navigation_frames()[-1]
        stages = [
            (free_power.to_purchase_pyroxenes_menu, daily_shop),
            (free_power.to_daily_free_product, daily_shop),
            (free_power.detect_free_power_availability, daily_shop),
            (free_power.return_to_main_page, self.frame('home')),
        ]
        for function, target in stages:
            for kind in ('store', 'launch', 'checked'):
                with self.subTest(stage=function.__name__, kind=kind):
                    worker = self.worker(self.login_frames(kind) + [target])
                    function(worker)
                    self.assertEqual(worker.click.call_args_list, self.login_clicks(kind))

    def test_late_startup_prompt_after_store_entry_still_allows_collection(self):
        for kind in ('store', 'launch', 'checked'):
            for ratio in (1, 2):
                with self.subTest(kind=kind, ratio=ratio):
                    frames = ([self.frame('home')] + self.login_frames(kind)
                              + self.store_navigation_frames() + [self.frame('reward'), self.frame('home')])
                    worker = self.worker(frames, ratio=ratio)
                    self.assertTrue(free_power.implement(worker))
                    self.assertEqual(worker.click.call_args_list, [call(982, 28)] + self.login_clicks(kind)
                                     + [call(130, 318), call(885, 100), call(385, 423), call(640, 180)])

    def test_claim_guard_starts_after_the_actual_free_product_click(self):
        for kind in ('store', 'launch', 'checked'):
            with self.subTest(kind=kind):
                worker = self.worker(self.login_frames(kind) + [self.store_frame('menu'), self.frame('store')])
                with self.assertRaisesRegex(RequestHumanTakeOver, '应用商店未登录'):
                    free_power.collect_daily_free_power(worker)
                self.assertEqual(worker.click.call_args_list, self.login_clicks(kind) + [call(385, 423)])

    def test_task_stops_on_login_after_claim_without_dismissing_or_restarting(self):
        for kind in ('store', 'launch', 'checked'):
            with self.subTest(kind=kind):
                worker = self.worker([self.frame('home'), *self.store_navigation_frames(), self.frame(kind)])
                worker.push_and_log_error_msg = Mock()
                worker.deal_with_func_call_timeout = Mock()
                worker.deal_with_package_incorrect = Mock()
                self.assertFalse(worker.solve('collect_daily_free_power'))
                self.assertEqual(worker.click.call_args_list,
                                 [call(982, 28), call(130, 318), call(885, 100), call(385, 423)])
                worker.push_and_log_error_msg.assert_called_once()
                self.assertIn('应用商店未登录', worker.push_and_log_error_msg.call_args.args[1])
                worker.deal_with_func_call_timeout.assert_not_called()
                worker.deal_with_package_incorrect.assert_not_called()

    def test_task_stops_when_login_repeatedly_blocks_store_entry(self):
        worker = self.worker([self.frame('home'), self.frame('store'), self.frame('home'), self.frame('store')])
        worker.push_and_log_error_msg = Mock()
        worker.deal_with_func_call_timeout = Mock()
        worker.deal_with_package_incorrect = Mock()
        self.assertFalse(worker.solve('collect_daily_free_power'))
        self.assertEqual(worker.click.call_args_list, [call(982, 28), call(886, 165, wait_over=True), call(982, 28)])
        worker.push_and_log_error_msg.assert_called_once()
        self.assertIn('登录提示反复出现', worker.push_and_log_error_msg.call_args.args[1])
        worker.deal_with_func_call_timeout.assert_not_called()
        worker.deal_with_package_incorrect.assert_not_called()

    def test_repeated_session_checkbox_also_stops_before_another_retry(self):
        worker = self.worker([self.frame('home'), self.frame('launch'), self.frame('home'), self.frame('launch')])
        with self.assertRaisesRegex(RequestHumanTakeOver, '登录提示反复出现'):
            free_power.implement(worker)
        self.assertEqual(worker.click.call_args_list, [call(982, 28), call(572, 610, wait_over=True), call(982, 28)])

    def test_duplicate_frames_do_not_use_up_another_login_dismissal(self):
        for kind in ('store', 'launch'):
            with self.subTest(kind=kind):
                worker = self.worker([self.frame(kind), self.frame('home')])
                guard = free_power.StoreLoginGuard()
                self.assertTrue(picture.handle_global_main_page_overlay(worker, guard.before_reaction))
                self.assertTrue(picture.handle_global_main_page_overlay(worker, guard.before_reaction))
                worker.click.assert_called_once_with(*((572, 610) if kind == 'launch' else (886, 165)), wait_over=True)

    def test_store_service_error_also_stops_before_generic_retry(self):
        frame = self.frame('empty')
        name = 'main_page_store-service-unavailable'
        area = position.get_area('Global_en-us', name)
        template = position.image_dic['Global_en-us'][name]
        x1, y1, x2, y2 = area
        frame[y1:y2, x1:x2] = cv2.resize(template, (x2 - x1, y2 - y1))
        worker = self.worker([frame])
        with self.assertRaisesRegex(RequestHumanTakeOver, '商店服务不可用'):
            free_power.to_purchase_pyroxenes_menu(worker)
        worker.click.assert_not_called()

    def test_logged_in_store_still_collects_free_power(self):
        for identifier in IDENTIFIERS:
            for ratio in (1, 2):
                with self.subTest(identifier=identifier, ratio=ratio):
                    frames = [
                        self.frame('home'), *self.store_navigation_frames(identifier),
                        self.store_frame('confirm-purchase-notice', identifier=identifier),
                        self.frame('reward'), self.store_frame('menu', identifier=identifier), self.frame('home'),
                    ]
                    worker = self.worker(frames, identifier=identifier, ratio=ratio)
                    self.assertTrue(free_power.implement(worker))
                    self.assertEqual(worker.click.call_args_list, [
                        call(982, 28), call(130, 318), call(885, 100), call(385, 423),
                        call(765, 594), call(640, 180), call(52, 38),
                    ])

    def test_already_claimed_free_power_exits_without_buying(self):
        for identifier in IDENTIFIERS:
            with self.subTest(identifier=identifier):
                frames = [self.frame('home'), *self.store_navigation_frames(identifier, 'daily-free-non-purchasable'),
                          self.frame('home')]
                worker = self.worker(frames, identifier=identifier)
                self.assertTrue(free_power.implement(worker))
                self.assertEqual(worker.click.call_args_list,
                                 [call(982, 28), call(130, 318), call(885, 100), call(52, 38)])


if __name__ == '__main__':
    unittest.main()
