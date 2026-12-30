from datetime import datetime, timedelta, timezone
import importlib
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2
import numpy as np

from core.exception import RequestHumanTakeOver

from core import position
from core.season_schedule import (
    format_duration,
    is_last_season_day,
    log_kv,
    log_section,
    parse_md,
    parse_season_period,
    parse_season_period_from_text,
    resolve_next_season_open_dt,
    retry_ocr_parse,
    schedule_next_wakeup,
    update_config_state,
)
from module import final_restriction_rls, total_assault

TZ_UTC8 = timezone(timedelta(hours=8))
TZ_UTC9 = timezone(timedelta(hours=9))
TZ_UTC_MINUS5 = timezone(timedelta(hours=-5))


class _MemoryLogger:
    BANNER_WIDTH = 48
    KV_KEY_WIDTH = 20

    def __init__(self):
        self.records = []

    def section(self, title: str):
        self.records.append(("INFO", f" {title} ".center(self.BANNER_WIDTH, "-")))

    def kv(self, key: str, value):
        self.records.append(("INFO", f"{key:<{self.KV_KEY_WIDTH}} : {value}"))

    def info(self, msg: str):
        self.records.append(("INFO", msg))

    def warning(self, msg: str):
        self.records.append(("WARNING", msg))

    def error(self, msg: str):
        self.records.append(("ERROR", msg))


class SeasonScheduleTests(unittest.TestCase):
    def test_format_duration_buckets(self):
        self.assertEqual(format_duration(45), "45s")
        self.assertEqual(format_duration(300), "5m")
        self.assertEqual(format_duration(5 * 3600 + 22 * 60), "5h 22m")
        self.assertEqual(format_duration(26 * 3600 + 19 * 60), "26h 19m")
        self.assertEqual(format_duration(20 * 86400 + 14 * 3600 + 18 * 60), "20d 14h")
        self.assertEqual(format_duration(3 * 86400), "3d")

    def test_parse_season_period_timezone_and_cross_year(self):
        # JP timestamps (UTC+9) converted to UTC+8 local timezone.
        now = datetime(2026, 12, 31, 12, 0, tzinfo=TZ_UTC8)
        start, end = parse_season_period("12/30 11:00", "01/06 03:59", "JP", now=now)
        self.assertEqual(start, datetime(2026, 12, 30, 10, 0, tzinfo=TZ_UTC8))
        self.assertEqual(end, datetime(2027, 1, 6, 2, 59, tzinfo=TZ_UTC8))

        # Pre-start cross-year (Dec 28 reading Dec 29 ~ Jan 5) must stay in 2026..2027.
        pre_now = datetime(2026, 12, 28, 12, 0, tzinfo=TZ_UTC8)
        s2, e2 = parse_season_period("12/29 14:00", "01/05 03:59", "CN", now=pre_now)
        self.assertEqual(s2, datetime(2026, 12, 29, 14, 0, tzinfo=TZ_UTC8))
        self.assertEqual(e2, datetime(2027, 1, 5, 3, 59, tzinfo=TZ_UTC8))

        # Early-January reading of previous-year start resolves to 2026..2027.
        jan_now = datetime(2027, 1, 2, 12, 0, tzinfo=TZ_UTC8)
        s3, e3 = parse_season_period("12/30 14:00", "01/06 03:59", "CN", now=jan_now)
        self.assertEqual(s3.year, 2026)
        self.assertEqual(e3.year, 2027)

    def test_parse_season_period_from_combined_frr_text(self):
        now = datetime(2026, 11, 28, 12, 0, tzinfo=TZ_UTC8)
        start, end = parse_season_period_from_text("11/2714:00~12/2503:59", "CN", now=now)
        self.assertEqual(start, datetime(2026, 11, 27, 14, 0, tzinfo=TZ_UTC8))
        self.assertEqual(end, datetime(2026, 12, 25, 3, 59, tzinfo=TZ_UTC8))
        self.assertIsNone(parse_season_period_from_text("invalid", "CN", now=now))

    def test_is_last_season_day_per_server_reset_tz(self):
        # CN daily reset is 04:00 UTC+8.
        cn_end = datetime(2026, 12, 24, 3, 59, tzinfo=TZ_UTC8)
        self.assertFalse(is_last_season_day(cn_end, "CN", now=datetime(2026, 12, 23, 3, 30, tzinfo=TZ_UTC8)))
        self.assertTrue(is_last_season_day(cn_end, "CN", now=datetime(2026, 12, 23, 4, 1, tzinfo=TZ_UTC8)))
        self.assertFalse(is_last_season_day(cn_end, "CN", now=datetime(2026, 12, 22, 22, 0, tzinfo=TZ_UTC8)))

        # Global displays in local tz (e.g. UTC-5) but resets at 19:00 UTC (04:00 UTC+9 = 14:00 UTC-5).
        global_end = datetime(2026, 12, 22, 13, 59, tzinfo=TZ_UTC_MINUS5)
        self.assertFalse(is_last_season_day(global_end, "Global", now=datetime(2026, 12, 21, 13, 30, tzinfo=TZ_UTC_MINUS5)))
        self.assertTrue(is_last_season_day(global_end, "Global", now=datetime(2026, 12, 21, 14, 1, tzinfo=TZ_UTC_MINUS5)))

    def test_resolve_next_season_open_dt_rollover_retry_and_cap(self):
        # Cross-year rollover (> 7 days behind in current year -> next year).
        now = datetime(2026, 12, 23, 0, 36, tzinfo=TZ_UTC8)
        nxt = resolve_next_season_open_dt((1, 12), "Global", 15, now=now)
        self.assertEqual(nxt, datetime(2027, 1, 12, 15, 0, tzinfo=TZ_UTC8))

        # Same-day / extended maintenance (within 7 days past) -> +1h retry.
        same_day = datetime(2027, 1, 12, 16, 10, tzinfo=TZ_UTC8)
        retry = resolve_next_season_open_dt((1, 12), "CN", 15, now=same_day)
        self.assertEqual(retry, datetime(2027, 1, 12, 17, 10, tzinfo=TZ_UTC8))

        # Cross-year opening delay (Jan 2 reading Dec 31 -> within 7 days) -> +1h retry.
        jan2 = datetime(2027, 1, 2, 10, 0, tzinfo=TZ_UTC8)
        retry_cross = resolve_next_season_open_dt((12, 31), "CN", 15, now=jan2)
        self.assertEqual(retry_cross, datetime(2027, 1, 2, 11, 0, tzinfo=TZ_UTC8))

        # > 60 days OCR misread rejected.
        self.assertIsNone(resolve_next_season_open_dt((6, 1), "CN", 15, now=now))
        self.assertIsNone(resolve_next_season_open_dt((2, 30), "CN", 15, now=now))

        # Leap year Feb 29 rolling into non-leap year clamps safely to Feb 28.
        leap_end = datetime(2024, 12, 31, 12, 0, tzinfo=TZ_UTC8)
        clamped = resolve_next_season_open_dt((2, 29), "CN", 15, now=leap_end)
        self.assertEqual(clamped, datetime(2025, 2, 28, 15, 0, tzinfo=TZ_UTC8))

    def test_frr_wrappers_use_shared_schedule(self):
        now = datetime(2026, 12, 20, 12, 0, tzinfo=TZ_UTC8)
        jp_next = final_restriction_rls._parse_battle_next_open_time("01/15", "JP", now=now)
        self.assertEqual(jp_next, datetime(2027, 1, 15, 9, 0, tzinfo=TZ_UTC8))
        cn_next = final_restriction_rls._parse_battle_next_open_time("01/15", "CN", now=now)
        self.assertEqual(cn_next, datetime(2027, 1, 15, 11, 0, tzinfo=TZ_UTC8))
        self.assertEqual(parse_md("12-05"), (12, 5))
        self.assertIsNone(parse_md("99/99"))

    def test_schedule_wakeup_logging_and_state_persistence(self):
        saved = {}
        baas = SimpleNamespace(
            logger=_MemoryLogger(),
            next_time=0,
            config=SimpleNamespace(total_assault={"open": "open"}),
            config_set=SimpleNamespace(set=lambda k, v: saved.__setitem__(k, dict(v))),
        )
        now = datetime(2026, 12, 23, 0, 36, tzinfo=TZ_UTC8)
        target = datetime(2027, 1, 12, 15, 0, tzinfo=TZ_UTC8)

        delay = schedule_next_wakeup(baas, target, "next_season", now=now)
        self.assertEqual(delay, int((target - now).total_seconds()))
        self.assertEqual(baas.next_time, delay)
        self.assertEqual(baas.logger.records[-1], ("INFO", "Next Wakeup          : 2027-01-12 15:00 (+20d 14h) [next_season]"))

        # Past target respects 60s floor; None resets to 0.
        self.assertEqual(schedule_next_wakeup(baas, now - timedelta(seconds=10), "settling", now=now), 60)
        self.assertEqual(schedule_next_wakeup(baas, None, "active_regular_day", now=now), 0)
        self.assertEqual(baas.next_time, 0)

        # update_config_state merges defaults and filters unknown keys.
        updated = update_config_state(
            baas,
            "total_assault",
            total_assault._DEFAULT_TA_STATE,
            open="off_season",
            next_open_time=1799737200,
            ignored_key="x",
        )
        self.assertEqual(updated["open"], "off_season")
        self.assertEqual(updated["next_open_time"], 1799737200)
        self.assertNotIn("ignored_key", updated)
        self.assertEqual(saved["total_assault"], updated)

        # log_section and warning log_kv preserve exact 48w / 20w alignment.
        log_section(baas, "Total Assault")
        log_kv(baas, "Unfinished Fight", "Detected (action=pause) -> skip battle/sweep", level="warning")
        self.assertEqual(len(baas.logger.records[-2][1]), 48)
        self.assertEqual(baas.logger.records[-1], ("WARNING", "Unfinished Fight     : Detected (action=pause) -> skip battle/sweep"))

    def test_retry_ocr_parse_and_position_has_template(self):
        frames = ["bad", "ok:42"]
        refreshes = []
        baas = SimpleNamespace(update_screenshot_array=lambda: refreshes.append(1))
        it = iter(frames)
        parsed, raw = retry_ocr_parse(baas, lambda: next(it), lambda s: int(s.split(":")[1]) if s.startswith("ok:") else None, attempts=3)
        self.assertEqual(parsed, 42)
        self.assertEqual(raw, "ok:42")
        self.assertEqual(len(refreshes), 1)

        ident = "_test_ident_season_schedule"
        position.image_dic[ident] = {"total_assault_menu": object(), "total_assault_missing-box": object()}
        position.image_x_y_range[ident] = {"total_assault": {"menu": (0, 0, 10, 10), "missing-box": None}}
        try:
            self.assertTrue(position.has_template(ident, "total_assault_menu"))
            self.assertFalse(position.has_template(ident, "total_assault_missing-box"))
            self.assertFalse(position.has_template(ident, "total_assault_nonexistent"))
            self.assertFalse(position.has_template(None, "total_assault_menu"))
        finally:
            position.image_dic.pop(ident, None)
            position.image_x_y_range.pop(ident, None)


class TotalAssaultTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[2] / 'src'
        self.templates = {}
        self.boxes = importlib.import_module('src.images.CN.x_y_range.total_assault').x_y_range
        for mapping, value in ((position.image_dic, self.templates),
                               (position.image_x_y_range, {'total_assault': self.boxes})):
            self.enterContext(patch.dict(mapping, {'test_assault': value}))
        self.clicks = []
        self.worker = SimpleNamespace(
            server='CN', identifier='test_assault', flag_run=True, is_android_device=False, ratio=1,
            rgb_feature=json.loads((self.root / 'rgb_feature/CN.json').read_text(encoding='utf8'))['rgb_feature'],
            logger=_MemoryLogger(), latest_img_array=np.zeros((720, 1280, 3), dtype=np.uint8),
            click=lambda x, y: self.clicks.append((x, y)), update_screenshot_array=Mock(),
            static_config=SimpleNamespace(total_assault_difficulties={'CN': ['NORMAL', 'HARD']}),
        )

    def frame(self, label):
        frame = np.zeros_like(self.worker.latest_img_array)
        if label.startswith('formation_edit'):
            points, bounds = self.worker.rgb_feature[label]
            for (x, y), (r, _, g, _, b, _) in zip(points, bounds):
                frame[y, x] = b, g, r
        else:
            x, y, right, bottom = self.boxes[label]
            template = cv2.imread(str(self.root / 'images/CN/total_assault' / (label + '.png')))
            self.templates['total_assault_' + label] = template
            frame[y:bottom, x:right] = template
        return frame

    def replay(self, *labels):
        frames = iter([self.frame(label) for label in labels])
        self.worker.latest_img_array = next(frames)
        self.worker.update_screenshot_array = lambda: setattr(self.worker, 'latest_img_array', next(frames))

    def test_reward_and_formation_tab_switch(self):
        self.replay('rank-reward-chosen', 'accumulated-point-reward-chosen')
        total_assault.to_reward_tab(self.worker, 'accumulated_point', True)
        self.replay('formation_edit1', 'formation_edit2')
        self.assertEqual(total_assault.to_formation_edit(self.worker, 2, skip_first_screenshot=True), 'ok')
        self.assertEqual(self.clicks, [(239, 306), (82, 265)])

    def test_first_battle_ticket_prompt_is_blocked_in_practice(self):
        self.replay('use-ticket-notice')
        with self.assertRaises(RequestHumanTakeOver):
            total_assault._run_single_battle(self.worker, practice=True)
        self.assertEqual(self.clicks, [])
        self.replay('formation_edit1', 'use-ticket-notice-insurance', 'battle-win-confirm')
        self.assertEqual(total_assault._run_single_battle(self.worker, practice=False), 'win')
        self.assertEqual(self.clicks, [(1159, 654), (767, 498)])

    def test_locked_button_rejected_and_ocr_label_normalized(self):
        self.replay('enter-button')
        self.worker.ocr = Mock()
        self.worker.ocr.get_region_res.return_value = 'H ard'
        frame = self.worker.latest_img_array
        x, y, right, bottom = self.boxes['enter-button']
        frame[y+134:bottom+134, x:right] = frame[y:bottom, x:right] // 2
        self.assertEqual(total_assault.find_difficulty(self.worker, 'HARD'), (x + 31, y + 16))
        frame[y:bottom, x:right] = 0
        self.assertEqual(total_assault._scan_unlocked_on_screen(self.worker), [])

    def test_ticket_ocr_requires_agreement_before_spending(self):
        self.worker.ocr = Mock()
        self.worker.ocr.get_region_res.side_effect = ['9/6', '1/6', '', '4/6', '1/6', '1/6']
        self.assertEqual(total_assault.get_tickets(self.worker), (-1, -1))
        self.assertEqual(total_assault.get_tickets(self.worker), (1, 6))

    def test_invalid_manual_target_cannot_cancel_current_fight(self):
        self.worker.config = SimpleNamespace(
            totalForceFightMode='manual_high', totalForceFightDifficulty='HARD',
            totalForceFightManualDifficulty='NORMAL', totalForceFightUnfinishedAction='cancel',
            totalForceFightCollectAccumulatedReward=False,
        )
        self.worker.config_set = Mock()
        self.worker.to_main_page = Mock()
        self.replay('menu')
        with patch.object(total_assault, 'get_tickets', return_value=(3, 6)), \
             patch.object(total_assault, 'has_unfinished_fight', return_value=True), \
             patch.object(total_assault, 'give_up_current_fight') as cancel:
            self.assertTrue(total_assault.implement(self.worker))
        cancel.assert_not_called()
        self.assertEqual(self.worker.next_time, 0)
        self.assertEqual(self.worker.config.total_assault['open'], 'open')

    def test_failed_write_leaves_active_state_unchanged(self):
        self.worker.config = SimpleNamespace(total_assault={'open': 'open'})
        self.worker.config_set = Mock()
        self.worker.config_set.set.side_effect = OSError('disk full')
        with self.assertRaises(OSError):
            total_assault._update_total_assault_state(self.worker, open='off_season')
        self.assertEqual(self.worker.config.total_assault, {'open': 'open'})


if __name__ == "__main__":
    unittest.main()
