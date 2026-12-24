"""Unit tests for Event Recap -> Event Stories automation across CN, JP, and Global."""
from __future__ import annotations

import ast
import importlib
import json
import pathlib
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, call, patch

import cv2
import numpy as np


from core import Baas_thread, color, image, picture
from module import event_recap_story

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
ALL_IDENTIFIERS = ("CN", "JP", "Global_en-us", "Global_zh-tw", "Global_ko-kr")
EXPECTED_TEMPLATE_KEYS = frozenset(
    {
        "menu",
        "story-tab-chosen",
        "story-tab-not-chosen",
        "sort-unfinished",
        "unfinished-radio-chosen",
        "sort-asc",
        "sort-desc",
        "display-setting",
        "stage-locked",
        "switch-event",
    }
)


class EventRecapStoryTests(unittest.TestCase):
    def _make_baas(self, server: str = "CN") -> SimpleNamespace:
        img = np.full((720, 1280, 3), 240, dtype=np.uint8)
        baas = SimpleNamespace(
            server=server,
            identifier=server,
            ratio=1.0,
            flag_run=True,
            latest_img_array=img,
            rgb_feature={},
            ocr=None,
            logger=MagicMock(),
            to_main_page=MagicMock(),
            click=MagicMock(),
            swipe=MagicMock(),
        )
        baas.update_screenshot_array = MagicMock()
        return baas

    def test_registry_and_zero_raw_click_or_screenshot_hygiene(self):
        from server.panels import PANELS
        actions = [a['task'] for p in PANELS if p['id'] == 'proceedPlot'
                   for g in p['groups'] for field in g['fields'] for a in field.get('actions', [])]
        self.assertEqual(actions.count('event_recap_story'), 1)
        self.assertIs(Baas_thread.func_dict.get("event_recap_story"), event_recap_story.implement)
        src_path = REPO_ROOT / "module" / "event_recap_story.py"
        tree = ast.parse(src_path.read_text(encoding="utf-8"))
        forbidden_methods = {"sleep", "click", "update_screenshot_array", "get_screenshot_array"}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                self.assertFalse(node.module.startswith("gui"), f"Forbidden gui import: {node.module}")
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertFalse(alias.name.startswith("gui"), f"Forbidden gui import: {alias.name}")
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                self.assertNotIn(
                    node.func.attr,
                    forbidden_methods,
                    f"Direct {node.func.attr}() call is forbidden in event_recap_story; use co_detect / core helpers",
                )

    def test_all_five_identifier_templates_exist_and_match_xy_ranges(self):
        for identifier in ALL_IDENTIFIERS:
            xy_mod = importlib.import_module(f"src.images.{identifier}.x_y_range.event_recap")
            img_dir = REPO_ROOT / "src" / "images" / identifier / xy_mod.path
            self.assertEqual(xy_mod.prefix, "event_recap")
            self.assertEqual(set(xy_mod.x_y_range.keys()), EXPECTED_TEMPLATE_KEYS)
            for key, (x1, y1, x2, y2) in xy_mod.x_y_range.items():
                with self.subTest(identifier=identifier, template=key):
                    self.assertNotIn("_", key, "Template key must use hyphens, not underscores")
                    png_path = img_dir / f"{key}.png"
                    self.assertTrue(png_path.is_file(), f"Missing template PNG: {png_path}")
                    mat = cv2.imread(str(png_path), cv2.IMREAD_UNCHANGED)
                    self.assertIsNotNone(mat)
                    self.assertEqual(mat.ndim, 3)
                    self.assertEqual(mat.shape[2], 3, "Template must be 3-channel BGR PNG")
                    self.assertEqual((mat.shape[1], mat.shape[0]), (x2 - x1, y2 - y1))

    def test_unsupported_server_skips_safely(self):
        baas = self._make_baas(server="UNKNOWN")
        self.assertFalse(event_recap_story.implement(baas))
        baas.to_main_page.assert_not_called()

    def test_to_event_recap_story_navigation_and_tab_selection(self):
        expected_by_server = {
            "CN": ((1062, 560), (90, 217)),
            "JP": ((1062, 622), (106, 217)),
            "Global": ((1062, 622), (106, 217)),
        }
        for server, (expected_main_btn, expected_tab_pos) in expected_by_server.items():
            with self.subTest(server=server):
                baas = self._make_baas(server)
                calls = []

                def fake_co_detect(_self, rgb_ends, rgb_possibles, img_ends, img_possibles, **kwargs):
                    calls.append((rgb_possibles, img_ends, img_possibles, kwargs))
                    return img_ends

                with patch.object(picture, "co_detect", side_effect=fake_co_detect):
                    event_recap_story.to_event_recap_story(baas, skip_first_screenshot=True)

                self.assertEqual(len(calls), 2)
                self.assertEqual(calls[0][0]["main_page"], expected_main_btn)
                self.assertEqual(calls[0][1], "event_recap_menu")
                self.assertEqual(calls[0][2]["activity_menu"], (57, 38))
                self.assertEqual(calls[1][1], "event_recap_story-tab-chosen")
                self.assertEqual(calls[1][2]["event_recap_story-tab-not-chosen"], expected_tab_pos)

    def test_ensure_unfinished_sort_drives_modal_and_arrow_via_co_detect(self):
        expected_by_server = {
            "CN": ((700, 604), (531, 190), (1065, 108)),
            "JP": ((760, 600), (805, 185), (1095, 108)),
            "Global": ((760, 600), (805, 185), (1095, 108)),
        }
        for server, (confirm_pos, radio_pos, dropdown_pos) in expected_by_server.items():
            with self.subTest(server=server):
                baas = self._make_baas(server)
                co_calls = []

                def fake_co_detect(_self, rgb_ends, rgb_possibles, img_ends, img_possibles, **kwargs):
                    co_calls.append((img_ends, list(img_possibles.items())))
                    return img_ends

                with patch.object(picture, "co_detect", side_effect=fake_co_detect):
                    event_recap_story.ensure_unfinished_sort(baas, direction="asc")

                self.assertEqual(len(co_calls), 2)
                self.assertEqual(co_calls[0][0], "event_recap_sort-unfinished")
                # Deepest modal state must be checked before outer grid state.
                self.assertEqual(
                    co_calls[0][1],
                    [
                        ("event_recap_unfinished-radio-chosen", confirm_pos),
                        ("event_recap_display-setting", radio_pos),
                        ("event_recap_story-tab-chosen", dropdown_pos),
                    ],
                )
                self.assertEqual(co_calls[1][0], "event_recap_sort-asc")
                self.assertIn(("event_recap_sort-desc", (1204, 106)), co_calls[1][1])

    def test_to_main_page_handles_event_recap_screens_on_all_servers(self):
        for server in ("CN", "JP", "Global"):
            with self.subTest(server=server):
                captured = {}

                def fake_co_detect(_self, _rgb_ends, _rgb_reactions, _img_ends, img_reactions, *_args, **_kwargs):
                    captured["img_reactions"] = dict(img_reactions)
                    return "main_page"

                with patch.object(picture, "co_detect", side_effect=fake_co_detect):
                    Baas_thread.Baas_thread.to_main_page(SimpleNamespace(server=server))

                self.assertEqual(captured["img_reactions"]["event_recap_display-setting"], (1211, 88))
                self.assertEqual(captured["img_reactions"]["event_recap_menu"], (57, 38))

    def test_enter_archived_event_card_uses_co_detect_until_activity_menu(self):
        baas = self._make_baas("CN")
        captured = {}

        def fake_co_detect(_self, rgb_ends, rgb_possibles, img_ends, img_possibles, **kwargs):
            captured["img_ends"] = img_ends
            captured["img_possibles"] = img_possibles
            return "activity_menu"

        with patch.object(picture, "co_detect", side_effect=fake_co_detect):
            res = event_recap_story.enter_archived_event_card(baas, 685, 223)

        self.assertEqual(res, "activity_menu")
        self.assertEqual(captured["img_ends"], "activity_menu")
        self.assertEqual(captured["img_possibles"]["event_recap_story-tab-chosen"], (685, 223))
        keys = list(captured["img_possibles"].keys())
        self.assertLess(keys.index("plot_skip-plot-notice"), keys.index("plot_skip-plot-button"))
        self.assertLess(keys.index("plot_skip-plot-button"), keys.index("plot_menu"))
        self.assertEqual(keys[-1], "event_recap_story-tab-chosen")
        baas.click.assert_not_called()

    def test_implement_always_clicks_first_card_without_grid_scrolling(self):
        baas = self._make_baas("CN")
        statuses = ["cleared", "cleared", "already_cleared"]

        with (
            patch.object(event_recap_story, "to_event_recap_story"),
            patch.object(event_recap_story, "ensure_unfinished_sort") as mock_sort,
            patch.object(event_recap_story, "clear_single_archived_event", side_effect=statuses) as mock_clear,
        ):
            self.assertTrue(event_recap_story.implement(baas))

        self.assertEqual(mock_clear.call_count, 3)
        for c in mock_clear.call_args_list:
            self.assertEqual(c, call(baas, 685, 223))
        self.assertEqual(
            mock_sort.call_args_list,
            [
                call(baas, direction="asc"),
                call(baas, direction="asc"),
                call(baas, direction="asc"),
            ],
        )
        baas.swipe.assert_not_called()

    def test_inadequate_ap_returns_to_recap_via_co_detect_without_raw_click(self):
        baas = self._make_baas("CN")
        with patch.object(picture, "co_detect", return_value="purchase_ap_notice"):
            res = event_recap_story.run_story_episode(baas, "activity_task-info")
        self.assertEqual(res, "inadequate_ap")
        baas.click.assert_not_called()

        with (
            patch.object(event_recap_story, "to_event_recap_story") as mock_to_recap,
            patch.object(event_recap_story, "ensure_unfinished_sort"),
            patch.object(event_recap_story, "clear_single_archived_event", return_value="inadequate_ap"),
        ):
            self.assertFalse(event_recap_story.implement(baas))
        self.assertEqual(mock_to_recap.call_count, 2)

    def test_empty_self_formation_triggers_auto_choose_formation(self):
        baas = self._make_baas("CN")
        co_calls = [0]

        def fake_co_detect(*_args, **_kwargs):
            co_calls[0] += 1
            if co_calls[0] == 1:
                raise event_recap_story.FunctionCallTimeout("empty team")
            if co_calls[0] == 2:
                return "fighting_feature"
            return "activity_story-fight-success-confirm"

        with (
            patch.object(picture, "co_detect", side_effect=fake_co_detect),
            patch.object(event_recap_story.main_story, "auto_choose_formation") as mock_auto_form,
            patch.object(event_recap_story.battle, "set_acc_and_auto") as mock_acc_auto,
        ):
            out = event_recap_story._start_and_finish_story_battle(baas, "plot_self-formation")

        self.assertEqual(out, "ok")
        mock_auto_form.assert_called_once()
        mock_acc_auto.assert_called_once_with(baas)

        # Non-plot formation screens must not invoke plot-only auto_choose_formation.
        with (
            patch.object(picture, "co_detect", side_effect=event_recap_story.FunctionCallTimeout("timeout")),
            patch.object(event_recap_story.main_story, "auto_choose_formation") as mock_auto_form_2,
        ):
            with self.assertRaises(event_recap_story.FunctionCallTimeout):
                event_recap_story._start_and_finish_story_battle(baas, "formation_edit1")
        mock_auto_form_2.assert_not_called()

    def test_core_mean_abs_diff_and_swipe_and_check_changed(self):
        a = np.full((20, 20, 3), 10, dtype=np.uint8)
        b = np.full((20, 20, 3), 15, dtype=np.uint8)
        self.assertAlmostEqual(color.calcTotalRGBMeanABSDiff(a, b), 5.0)
        self.assertAlmostEqual(color.calcTotalRGBMeanABSDiff(a, a), 0.0)

        baas = self._make_baas("CN")
        self.assertFalse(image.swipe_and_check_changed(baas, 907, 560, 907, 220, (680, 160, 1210, 680)))

        def shift_frame():
            baas.latest_img_array = np.full((720, 1280, 3), 120, dtype=np.uint8)

        baas.update_screenshot_array = shift_frame
        self.assertTrue(image.swipe_and_check_changed(baas, 907, 560, 907, 220, (680, 160, 1210, 680)))

        # wait_region_settle exits immediately when predicate turns truthy on a later frame.
        checks = [0]

        def advance_frame():
            checks[0] += 1
            baas.latest_img_array = np.full((720, 1280, 3), 120 + checks[0] * 10, dtype=np.uint8)

        baas.update_screenshot_array = advance_frame
        self.assertTrue(
            image.wait_region_settle(
                baas, (680, 160, 1210, 680), predicate=lambda: checks[0] >= 2, max_checks=5, stable_checks=2
            )
        )
        self.assertEqual(checks[0], 2)

        # wait_region_settle returns False once consecutive frames settle when predicate stays False.
        baas.update_screenshot_array = MagicMock()
        self.assertFalse(
            image.wait_region_settle(
                baas, (680, 160, 1210, 680), predicate=lambda: False, max_checks=5, stable_checks=2
            )
        )
        self.assertEqual(baas.update_screenshot_array.call_count, 2)

        # click_and_wait_change returns True once screenshot region changes after click, else False.
        baas_click = self._make_baas("CN")
        click_steps = [0]

        def change_on_second():
            click_steps[0] += 1
            if click_steps[0] >= 2:
                baas_click.latest_img_array = np.full((720, 1280, 3), 40, dtype=np.uint8)

        baas_click.update_screenshot_array = change_on_second
        self.assertTrue(image.click_and_wait_change(baas_click, 96, 215, (40, 155, 360, 620), max_checks=5))
        baas_click.click.assert_called_once_with(96, 215, count=1, duration=0.0)
        self.assertEqual(click_steps[0], 2)

        baas_stuck = self._make_baas("CN")
        self.assertFalse(image.click_and_wait_change(baas_stuck, 96, 215, (40, 155, 360, 620), max_checks=3))
        self.assertEqual(baas_stuck.update_screenshot_array.call_count, 3)

    def test_initial_padlock_unlock_waits_with_wait_region_settle(self):
        baas = self._make_baas("CN")
        button_calls = [0]

        def fake_find_buttons(_self):
            button_calls[0] += 1
            # First frame is covered by Stage 01 padlock-unlock glow; button appears during settle wait.
            return [] if button_calls[0] == 1 else [(1094, 170)]

        def fake_wait_settle(_self, _area, predicate=None, **_kwargs):
            return bool(predicate and predicate())

        with (
            patch.object(event_recap_story, "enter_archived_event_card", return_value="activity_menu"),
            patch.object(event_recap_story, "ensure_archived_story_tab"),
            patch.object(event_recap_story, "_find_visible_story_buttons", side_effect=fake_find_buttons),
            patch.object(event_recap_story, "_has_locked_story_stage", return_value=False),
            patch.object(event_recap_story, "_has_switch_event_button", return_value=False),
            patch.object(image, "wait_region_settle", side_effect=fake_wait_settle) as mock_settle,
            patch.object(event_recap_story, "_is_stage_row_three_star", return_value=True),
            patch.object(image, "compare_image", return_value=True),
            patch.object(image, "swipe_and_check_changed", return_value=False),
        ):
            status = event_recap_story.clear_single_archived_event(baas, 685, 223)

        self.assertEqual(status, "already_cleared")
        mock_settle.assert_called_once()

    def test_locked_stage_without_switch_returns_blocked_not_already_cleared(self):
        baas = self._make_baas("CN")
        with (
            patch.object(event_recap_story, "enter_archived_event_card", return_value="activity_menu"),
            patch.object(event_recap_story, "ensure_archived_story_tab"),
            patch.object(event_recap_story, "_find_visible_story_buttons", return_value=[(1094, 170)]),
            patch.object(event_recap_story, "_is_stage_row_three_star", return_value=True),
            patch.object(event_recap_story, "_has_locked_story_stage", return_value=True),
            patch.object(event_recap_story, "_has_switch_event_button", return_value=False),
            patch.object(image, "compare_image", return_value=True),
            patch.object(image, "swipe_and_check_changed", return_value=False),
        ):
            status = event_recap_story.clear_single_archived_event(baas, 685, 223)

        self.assertEqual(status, "blocked_by_locked_stage")

    def test_linked_event_switch_ping_pong_clears_both_sides(self):
        baas = self._make_baas("CN")
        # Pass 1 (Side A): Stage 01 3-star, Stage 02 locked -> ("locked", False)
        # Pass 2 (Side B): Clears Wakamo stages -> ("cleared", True)
        # Pass 3 (Side A): Clears newly unlocked Stage 02 -> ("cleared", True)
        side_outcomes = [("locked", False), ("cleared", True), ("cleared", True)]
        with (
            patch.object(event_recap_story, "enter_archived_event_card", return_value="activity_menu"),
            patch.object(event_recap_story, "_clear_current_event_side", side_effect=side_outcomes) as mock_side,
            patch.object(event_recap_story, "_has_switch_event_button", return_value=True),
            patch.object(event_recap_story, "_switch_linked_event", return_value=True) as mock_switch,
        ):
            status = event_recap_story.clear_single_archived_event(baas, 685, 223)

        self.assertEqual(status, "cleared")
        self.assertEqual(mock_side.call_count, 3)
        self.assertEqual(mock_switch.call_count, 2)

    def test_linked_event_both_sides_locked_breaks_without_loop(self):
        baas = self._make_baas("CN")
        side_outcomes = [("locked", False), ("locked", False)]
        with (
            patch.object(event_recap_story, "enter_archived_event_card", return_value="activity_menu"),
            patch.object(event_recap_story, "_clear_current_event_side", side_effect=side_outcomes),
            patch.object(event_recap_story, "_has_switch_event_button", return_value=True),
            patch.object(event_recap_story, "_switch_linked_event", return_value=True) as mock_switch,
        ):
            status = event_recap_story.clear_single_archived_event(baas, 685, 223)

        self.assertEqual(status, "blocked_by_locked_stage")
        self.assertEqual(mock_switch.call_count, 1)

    def test_implement_skips_blocked_card_and_continues_to_next_card(self):
        baas = self._make_baas("CN")
        # Card #1 blocked -> skip to Card #2 (clears, next unfinished shifts into Card #2) -> Card #2 already_cleared -> stop.
        statuses = ["blocked_by_locked_stage", "cleared", "already_cleared"]
        with (
            patch.object(event_recap_story, "to_event_recap_story"),
            patch.object(event_recap_story, "ensure_unfinished_sort"),
            patch.object(event_recap_story, "clear_single_archived_event", side_effect=statuses) as mock_clear,
        ):
            self.assertFalse(event_recap_story.implement(baas))

        self.assertEqual(
            mock_clear.call_args_list,
            [
                call(baas, 685, 223),
                call(baas, 900, 223),
                call(baas, 900, 223),
            ],
        )

    def test_failure_or_unconfirmed_return_never_reports_completion(self):
        worker = self._make_baas()
        with (patch.object(event_recap_story, "to_event_recap_story"),
              patch.object(event_recap_story, "ensure_unfinished_sort"),
              patch.object(event_recap_story, "clear_single_archived_event", return_value="battle_failed")):
            self.assertFalse(event_recap_story.implement(worker))
        with (patch.object(picture, "co_detect", side_effect=event_recap_story.FunctionCallTimeout()),
              patch.object(image, "compare_image", return_value=True)):
            self.assertEqual(event_recap_story.run_story_episode(worker, "activity_task-info"), "unconfirmed")

    def test_cooperative_stop_returns_false(self):
        baas = self._make_baas("CN")

        def stop_on_sort(_self, direction="asc"):
            _self.flag_run = False

        with (
            patch.object(event_recap_story, "to_event_recap_story"),
            patch.object(event_recap_story, "ensure_unfinished_sort", side_effect=stop_on_sort),
        ):
            self.assertFalse(event_recap_story.implement(baas))


_real_stage_id = event_recap_story._read_stage_id
_real_stars = event_recap_story._is_stage_row_three_star
_real_wait = image.wait_region_settle
_real_availability = event_recap_story.check_sweep_availability


class RecapEntryTests(unittest.TestCase):
    def setUp(self):
        from develop_tools.test.test_task_errors import TaskErrorTests
        self.w = TaskErrorTests().worker()
        self.w.server = 'CN'
        self.w.to_main_page = MagicMock()
        self.w.deal_with_func_call_timeout = MagicMock(return_value=True)
        self.push = self.mock(Baas_thread, 'push')
        er = event_recap_story
        self.mock(er, 'to_event_recap_story')
        self.mock(er, 'ensure_unfinished_sort')
        self.enter = self.mock(er, 'enter_archived_event_card', return_value='activity_menu')
        self.mock(er, 'ensure_archived_story_tab')
        self.mock(er, '_find_visible_story_buttons', return_value=[(1100, 235)])
        self.star = self.mock(er, '_is_stage_row_three_star', return_value=True)
        self.mock(er, '_read_stage_id', return_value='01')
        self.mock(er, 'open_story_stage_modal', return_value='activity_task-info')
        self.mock(er, 'check_sweep_availability', return_value='no-pass')
        self.battle = self.mock(er.battle, 'set_acc_and_auto')
        self.lobby = self.mock(er, 'to_archived_event_lobby', return_value='activity_menu')
        self.locked = self.mock(er, '_has_locked_story_stage', return_value=False)
        self.switch = self.mock(er, '_has_switch_event_button', return_value=False)
        self.mock(er, '_switch_linked_event', return_value=True)
        self.visible = self.mock(image, 'compare_image', return_value=True)
        self.mock(image, 'wait_region_settle')
        self.mock(image, 'swipe_and_check_changed', return_value=False)

    def mock(self, obj, key, **kwargs):
        guard = patch.object(obj, key, **kwargs)
        self.addCleanup(guard.stop)
        return guard.start()

    def test_manual_single_run_confirms_only_complete_card(self):
        self.assertTrue(self.w.send('solve', 'event_recap_story'))
        self.push.assert_called_once()

    def test_unknown_detail_never_starts_episode(self):
        self.star.return_value = False
        self.w.update_screenshot_array = MagicMock()
        event_recap_story.check_sweep_availability.return_value = 'unknown'
        with patch.object(event_recap_story, 'run_story_episode') as start:
            self.assertFalse(self.w.send('solve', 'event_recap_story'))
            self.assertEqual(event_recap_story.check_sweep_availability.call_count, 2)
            start.assert_not_called()
            self.push.assert_not_called()

    def test_lost_lobby_with_one_three_star_row_is_not_complete(self):
        self.visible.return_value = False
        self.lobby.return_value = 'event_recap_menu'
        self.assertFalse(self.w.send('solve', 'event_recap_story'))
        self.push.assert_not_called()

    def test_locked_then_other_side_exits_unconfirmed(self):
        self.switch.return_value = True
        self.locked.return_value = True
        self.visible.side_effect = [True, False]
        self.lobby.return_value = 'event_recap_menu'
        self.assertFalse(self.w.send('solve', 'event_recap_story'))
        self.push.assert_not_called()

    def test_completed_side_still_checks_linked_side(self):
        self.switch.return_value = True
        self.visible.side_effect = [True, False]
        self.lobby.return_value = 'event_recap_menu'
        self.assertFalse(self.w.send('solve', 'event_recap_story'))
        self.push.assert_not_called()

    def test_battle_requires_settlement_and_no_repeat_on_timeout_or_stale_stage(self):
        for end in ['activity_menu', 'event_recap_menu', 'normal_task_fail-confirm',
                    event_recap_story.FunctionCallTimeout(), 'activity_story-fight-success-confirm']:
            with self.subTest(end=end), patch.object(picture, 'co_detect', side_effect=['fighting_feature', end]*100):
                self.battle.reset_mock()
                self.star.return_value = False
                self.assertFalse(self.w.send('solve', 'event_recap_story'))
                self.battle.assert_called_once()
                self.w.deal_with_func_call_timeout.assert_not_called()
                self.push.assert_not_called()

    def test_victory_then_starred_row_and_next_completed_card(self):
        self.star.side_effect = lambda *_: self.battle.called
        with patch.object(picture, 'co_detect', side_effect=['fighting_feature', 'activity_story-fight-success-confirm']):
            self.assertTrue(self.w.send('solve', 'event_recap_story'))
        self.battle.assert_called_once()
        self.assertEqual(self.enter.call_count, 2)
        self.push.assert_called_once()

    def test_linked_return_to_stale_stage_does_not_open_another_battle(self):
        # A and B both have a stage 01. After two valid settlements A still shows 01 as unfinished.
        self.switch.return_value = True
        self.star.side_effect = [False, True, False, True, False]
        self.locked.side_effect = [True, False, False]
        with patch.object(picture, 'co_detect', side_effect=['fighting_feature', 'reward_acquired']*3):
            self.assertFalse(self.w.send('solve', 'event_recap_story'))
        self.assertEqual(self.battle.call_count, 2)
        self.push.assert_not_called()
        self.w.deal_with_func_call_timeout.assert_not_called()

    def run_with_ids(self, ids):
        self.w.ocr = MagicMock()
        self.w.ocr.get_region_res.side_effect = ids
        event_recap_story._read_stage_id.side_effect = _real_stage_id
        with patch.object(picture, 'co_detect', side_effect=['fighting_feature', 'reward_acquired'] * 6):
            return self.w.send('solve', 'event_recap_story')

    def test_frame_recheck_uses_current_row_stars_and_visual_progress(self):
        from module.activities import activity_utils

        for mode in ('starred', 'late', 'stable', 'blank', 'lost', 'moved', 'removed', 'digit',
                     'direct', 'noise', 'shift', 'progress', 'next_row', 'linked'):
            with self.subTest(mode=mode):
                self.push.reset_mock()
                self.battle.reset_mock()
                self.w.ratio = 1
                self.w.identifier = 'CN'
                self.w.rgb_feature = json.loads((REPO_ROOT / 'src/rgb_feature/CN.json').read_bytes())['rgb_feature']
                self.w.ocr = MagicMock()
                self.w.push_and_log_error_msg = MagicMock()
                opened, fought, ids = [], [], []
                row = SimpleNamespace(y=235, stage='10', cleared=mode == 'starred', visible=True)

                def frame():
                    a = np.zeros((720, 1280, 3), dtype=np.uint8)
                    cv2.putText(a, row.stage, (716, row.y + 16), cv2.FONT_HERSHEY_SIMPLEX,
                                0.65, (220, 220, 220), 2, cv2.LINE_AA)
                    if mode == 'noise' and fought:
                        a[row.y:row.y + 16, 716:756] += 3
                    if row.cleared:
                        a[row.y + 40, [721, 737, 753]] = [20, 221, 245]
                    self.w.latest_img_array = a

                def switch_side(*_):
                    row.cleared = False
                    frame()
                    return True

                def advance():
                    if mode == 'linked':
                        row.cleared = len(fought) > event_recap_story._switch_linked_event.call_count
                    if ids == ['']:
                        row.cleared = mode == 'late'
                        row.visible = mode != 'lost'
                        if mode == 'moved':
                            row.y = 340
                    if fought and mode in ('progress', 'next_row'):
                        row.stage = '11'
                        row.cleared = len(fought) == 2
                    if fought and mode in ('shift', 'next_row'):
                        row.y = 340
                    frame()

                def number(worker, area, *_):
                    self.assertTrue(image.screenshot_cut(worker, area).any())
                    value = row.stage
                    if (not ids and mode in ('late', 'blank', 'lost', 'moved', 'removed')
                            or len(ids) == 1 and mode in ('digit', 'progress') or mode == 'blank'):
                        value = ''
                    elif (len(ids) == 2 and mode == 'digit'
                          or len(ids) == 1 and mode in ('direct', 'noise', 'shift')):
                        value = '1'
                    ids.append(value)
                    return value

                def open_row(worker, x, y):
                    opened.append((row.stage, y, _real_stars(worker, x, y)))
                    worker.latest_img_array[[369, 402, 436], 169] = 200  # CN detail: three grey stars
                    return 'activity_task-info'

                frame()
                er = event_recap_story
                er._switch_linked_event.reset_mock()
                er._switch_linked_event.side_effect = switch_side
                self.switch.return_value = mode == 'linked'
                self.locked.side_effect = [True, False, False] if mode == 'linked' else None
                self.w.update_screenshot_array = MagicMock(side_effect=advance)
                self.w.ocr.get_region_res.side_effect = number
                self.visible.side_effect = lambda *_: row.visible
                er._find_visible_story_buttons.side_effect = lambda *_: (
                    [] if mode == 'removed' and ids else [(1100, row.y)])
                self.star.side_effect = _real_stars
                er._read_stage_id.side_effect = _real_stage_id
                image.wait_region_settle.side_effect = _real_wait
                er.open_story_stage_modal.side_effect = open_row
                er.check_sweep_availability.side_effect = _real_availability
                self.battle.side_effect = lambda *_: fought.append((row.stage, row.y, row.cleared))
                with (patch.object(activity_utils, 'compare_image', return_value=False),
                      patch.object(picture, 'co_detect', side_effect=['fighting_feature', 'reward_acquired'] * 6)):
                    result = self.w.send('solve', 'event_recap_story')
                self.w.push_and_log_error_msg.assert_not_called()
                self.w.deal_with_func_call_timeout.assert_not_called()
                complete = mode in ('starred', 'late', 'progress', 'next_row')
                expected = [] if mode in ('starred', 'late', 'blank', 'lost', 'moved', 'removed') else [
                    ('10', 235, False)]
                if mode in ('progress', 'next_row'):
                    expected.append(('11', row.y, False))
                if mode == 'linked':
                    self.assertEqual(er._switch_linked_event.call_count, 2)
                    expected.append(('10', 235, False))
                self.assertEqual(fought, expected)
                self.assertEqual(opened, expected)
                self.assertIs(result, complete)
                self.assertEqual(self.push.call_count, int(complete))
                if not complete:
                    self.assertTrue(any('核对' in str(c) for c in self.w.logger.mock_calls))
                self.w.logger.reset_mock()
                if mode == 'digit':
                    self.assertEqual(ids[:3], ['10', '', '1'])
                if mode == 'progress':
                    self.assertEqual(ids[:3], ['10', '', '11'])

    def test_missing_stage_number_is_never_a_new_stage(self):
        for ids, starts in [(['', '01', '01', '01'], 1), (['01', '', '01', '01'], 1),
                            (['', '', ''], 0), (['01', '', ''], 1), (['01', '01'], 1)]:
            with self.subTest(ids=ids):
                self.star.return_value = False
                self.battle.reset_mock()
                self.assertFalse(self.run_with_ids(ids))
                self.assertEqual(self.battle.call_count, starts)
                self.w.deal_with_func_call_timeout.assert_not_called()
                self.push.assert_not_called()
                if not ids[0]:
                    self.assertGreaterEqual(self.w.ocr.get_region_res.call_count, 2)

    def test_linked_missing_number_does_not_confuse_sides_or_replay_first_side(self):
        for ids in [['', '01', '01', '01'], ['01', '01', '', '01'], ['01', '01', '', '']]:
            with self.subTest(ids=ids):
                self.switch.return_value = True
                self.star.side_effect = [False, True, False, True, False, False]
                self.locked.side_effect = [True, False, False]
                switch = event_recap_story._switch_linked_event
                switch.reset_mock()
                sides = []
                self.battle.side_effect = lambda *_: sides.append(switch.call_count % 2)
                self.assertFalse(self.run_with_ids(ids))
                self.assertEqual(sides, [0, 1])
                self.w.deal_with_func_call_timeout.assert_not_called()
                self.push.assert_not_called()

    def test_new_stage_in_same_row_after_recheck_can_complete(self):
        self.star.side_effect = lambda *_: self.battle.call_count >= 2
        self.assertTrue(self.run_with_ids(['01', '', '02']))
        self.assertEqual(self.battle.call_count, 2)
        self.assertEqual(self.w.ocr.get_region_res.call_count, 3)
        self.push.assert_called_once()

    def test_old_scheduler_records_and_subtasks_cannot_start_manual_story(self):
        from copy import deepcopy
        from core.config.default_config import EVENT_DEFAULT_CONFIG
        from core.scheduler import Scheduler

        name = 'event_recap_story'
        defaults = json.loads(EVENT_DEFAULT_CONFIG)
        self.assertNotIn(name, [row['func_name'] for row in defaults])
        old = dict(defaults[0], func_name=name, enabled=True, next_tick=0, disabled_time_range=[])
        events = [old, dict(old, func_name='mail', pre_task=[name], post_task=[name])]
        original = deepcopy(events)
        with patch('core.scheduler.read_events', return_value=(events, b'')):
            for allowed in (None, Baas_thread.func_dict):
                scheduler = Scheduler(None, pathlib.Path('synthetic'), supported_tasks=allowed)
                self.assertNotIn(name, scheduler.funcs)
                self.assertEqual(scheduler.heartbeat(), {'current_task': 'mail', 'pre_task': [], 'post_task': []})
        self.assertEqual(events, original)


if __name__ == "__main__":
    unittest.main()
