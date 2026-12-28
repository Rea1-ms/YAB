import runpy
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import cv2
import numpy as np

from core import image, position
from module import joint_firing_drill as drill
from develop_tools.test.offline_support import load_fixture, record_frame

ROOT = Path(__file__).resolve().parents[2]


class JointFiringDrillTest(unittest.TestCase):
    def test_cn_quick_battle_dialog_is_recognized(self):
        self.check_dialog("sweep-menu", "cn_drill_sweep_title.png", (560, 165, 715, 225))

    def test_cn_quick_battle_confirmation_is_recognized(self):
        self.check_dialog("start-sweep-notice", "cn_drill_sweep_notice.png", (560, 130, 720, 200))

    def test_global_sweep_dialog(self):
        self.check_dialog("sweep-menu2", "global_drill_sweep_title.png", (560, 165, 715, 225), "Global_en-us")

    def test_ticket_count_needs_two_consistent_readings(self):
        worker = Mock(identifier="Global_en-us")
        for raw, expected in [("0/6", 0), ("3/6", 3), ("6/6", 6), ("7/6", None), ("3", None), ("36", None)]:
            with self.subTest(raw=raw):
                worker.ocr.get_region_res.side_effect = [raw, "", raw]
                self.assertEqual(drill.get_drill_ticket(worker), expected)

    def test_unreadable_tickets_do_not_start_or_sweep(self):
        worker = Mock(identifier="Global_en-us")
        worker.ocr.get_region_res.side_effect = ["DT", "3/6", "2/6"]
        with patch.object(drill, "to_drill"), patch.object(drill, "fight_one_drill") as fight, \
                patch.object(drill, "sweep_drill") as sweep:
            drill.solve_drill(worker, ("Assault", "open"))
            fight.assert_not_called()
            sweep.assert_not_called()

    def check_dialog(self, feature, fixture, area, identifier="CN"):
        title = load_fixture(fixture)
        root = ROOT / "src/images" / identifier
        coordinates = runpy.run_path(str(root / "x_y_range/joint_firing_drill.py"))
        template = cv2.imread(str(root / "joint_firing_drill" / (feature + ".png")))

        name = "drill_" + feature
        with patch.dict(position.image_dic, {identifier: {name: template}}), patch.dict(
            position.image_x_y_range, {identifier: {"drill": coordinates["x_y_range"]}}
        ):
            for ratio in (1, 2):
                with self.subTest(ratio=ratio):
                    screenshot = np.zeros((720 * ratio, 1280 * ratio, 3), dtype=np.uint8)
                    screenshot[area[1] * ratio:area[3] * ratio, area[0] * ratio:area[2] * ratio] = cv2.resize(
                        title, ((area[2] - area[0]) * ratio, (area[3] - area[1]) * ratio),
                        interpolation=cv2.INTER_AREA,
                    )
                    thread = SimpleNamespace(identifier=identifier, ratio=ratio, latest_img_array=screenshot)
                    record_frame(screenshot)
                    self.assertTrue(image.compare_image(thread, name))


if __name__ == "__main__":
    unittest.main()
