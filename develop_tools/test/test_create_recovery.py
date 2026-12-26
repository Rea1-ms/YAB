import importlib
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import cv2
import numpy as np

from core import color, image, picture
from module import create


class CreateTests(unittest.TestCase):
    def test_templates(self):
        for identifier, key, rect in [
            ('CN', 'insufficient-acceleration-ticket-notice', (534, 255, 730, 285)),
            ('Global_en-us', 'complete-instantly', (512, 259, 768, 290)),
            ('Global_ko-kr', 'complete-instantly', (513, 258, 767, 287)),
            ('Global_zh-tw', 'complete-instantly', (548, 256, 727, 286)),
        ]:
            with self.subTest(identifier=identifier):
                data = importlib.import_module(f'src.images.{identifier}.x_y_range.create')
                self.assertEqual(data.x_y_range[key], rect)
                mat = cv2.imread(str(Path('src/images') / identifier / 'create' / (key + '.png')))
                self.assertEqual(mat.shape[:2], (rect[3]-rect[1], rect[2]-rect[0]))

    def test_shortage_before_or_after_confirmation(self):
        worker = MagicMock(server='CN')
        shortage = 'create_insufficient-acceleration-ticket-notice'
        for sequence in [[shortage], ['create_complete-instantly', shortage]]:
            with patch.object(picture, 'co_detect', side_effect=sequence + ['create_crafting-list']) as detect:
                self.assertFalse(create.collect(worker, ['unfinished'], True))
                self.assertIn(shortage, detect.call_args_list[-2].args[3])
                self.assertEqual(detect.call_args.args[4]['create_complete-instantly'], (514, 516))
        with patch.object(picture, 'co_detect', side_effect=['create_complete-instantly', 'create_crafting-list']):
            self.assertTrue(create.collect(worker, ['unfinished'], True))

    def test_unknown_list_is_bounded_and_stop_is_respected(self):
        worker = MagicMock(flag_run=True)
        with patch.object(create, 'check_crafting_list_status', return_value=[None]*3), \
                patch.object(create, 'to_manufacture_store', return_value='list') as navigate:
            with self.assertRaises(RuntimeError):
                create.receive_objects_and_check_crafting_list_status(worker, True)
            self.assertEqual(navigate.call_count, 12)
            worker.flag_run = False
            self.assertEqual(create.receive_objects_and_check_crafting_list_status(worker, True), (None, True))

    def test_bad_times_and_zero_minutes(self):
        worker = MagicMock()
        worker.ocr.get_region_res.side_effect = [None, '1:72:0', '0:0:9']
        create.get_next_execute_time(worker, ['unfinished'] * 3)
        self.assertEqual(worker.next_time, 9)

    def test_ambiguous_material_list_cannot_restart_later_phase(self):
        worker = MagicMock(flag_run=True)
        worker.config.createTime = 1
        worker.config.alreadyCreateTime = 0
        worker.config.create_phase = 3
        with (patch.object(create, 'to_manufacture_store', return_value='create_crafting-list'),
              patch.object(create, 'check_crafting_list_status', return_value=['empty'] * 3),
              patch.object(create, 'to_phase1', return_value='create_material-list'),
              patch.object(picture, 'match_img_feature', return_value=False),
              patch.object(create, 'create_phase') as select):
            for phase in (2, 3):
                self.assertFalse(create.implement(worker, create.CraftRun(slot=0, phase=phase)))
            select.assert_not_called()
            worker.config_set.set.assert_not_called()

    def test_limit_and_schedule_from_new_frame(self):
        worker = MagicMock(flag_run=True)
        worker.config.createTime = '1'
        worker.config.alreadyCreateTime = '0'
        worker.config.create_phase = 1
        worker.config.use_acceleration_ticket = False
        after = ['unfinished', 'empty', 'empty']
        with (patch.object(create, 'to_manufacture_store', return_value='create_crafting-list'),
              patch.object(create, 'check_crafting_list_status', side_effect=[['empty']*3, after]),
              patch.object(create, 'to_phase1', return_value='ok'), patch.object(create, 'create_phase', return_value=True),
              patch.object(create, 'confirm_select_node', return_value='create_crafting-list'),
              patch.object(create, 'get_next_execute_time') as schedule):
            self.assertTrue(create.implement(worker))
        schedule.assert_called_once_with(worker, after)
        worker.config_set.set.assert_called_once_with('alreadyCreateTime', 1)

    def test_later_material_stall_or_stop_cannot_increment_count(self):
        phase = create.create_phase
        for number in (2, 3):
            for mode in ('stall', 'stop', 'material', 'empty', 'started'):
                with self.subTest(number=number, mode=mode):
                    worker = MagicMock(flag_run=True)
                    worker.config.createTime = '1'
                    worker.config.alreadyCreateTime = '0'
                    worker.config.create_phase = number
                    worker.config.use_acceleration_ticket = False
                    state = MagicMock(last_check_y=0, exist_item_list=[])
                    state.try_choose_item.return_value = state.item_all_checked.return_value = False

                    def choose(w, current):
                        if current == number:
                            if mode == 'stall':
                                return phase(w, current)
                            if mode == 'stop':
                                w.flag_run = False
                        return True

                    def confirm(w, final):
                        return 'create_crafting-list' if final and mode != 'material' else 'create_material-list'

                    after = ['unfinished', 'empty', 'empty'] if mode == 'started' else ['empty']*3
                    with (patch.object(create, 'get_display_setting', return_value=([], 'basic', 'up')),
                          patch.object(create, 'set_display_setting'),
                          patch.object(create, 'item_order_list_builder', return_value=['item']),
                          patch.object(create, 'CreateItemCheckState', return_value=state),
                          patch.object(create, 'item_recognize'),
                          patch.object(create, 'to_manufacture_store', return_value='create_crafting-list'),
                          patch.object(create, 'check_crafting_list_status', side_effect=[['empty']*3, after]),
                          patch.object(create, 'to_phase1', return_value='create_material-list'),
                          patch.object(create, 'create_phase', side_effect=choose),
                          patch.object(create, 'confirm_select_node', side_effect=confirm) as submit,
                          patch.object(create, 'get_next_execute_time')):
                        result = create.implement(worker)
                    if mode == 'started':
                        self.assertTrue(result)
                        worker.config_set.set.assert_called_once_with('alreadyCreateTime', 1)
                        self.assertEqual(worker.config.alreadyCreateTime, 1)
                    else:
                        self.assertFalse(result)
                        worker.config_set.set.assert_not_called()
                        self.assertEqual(worker.config.alreadyCreateTime, '0')
                    if mode in ('stall', 'stop'):
                        self.assertNotIn(1, [c.args[1] for c in submit.call_args_list])
                    if mode == 'stall':
                        self.assertEqual(state.list_swipe.call_count, 12)

    def test_swipe_missed_and_unsigned_diff(self):
        worker = MagicMock(ratio=1)
        worker.latest_img_array = np.zeros((720, 1280, 3), np.uint8)
        self.assertEqual(create.swipe_item_list_get_y_diff(worker, []), 0)
        worker.swipe.assert_not_called()
        with patch.object(image, 'search_image_in_area', return_value=False):
            for delta, expected in [(1, 0), (10, 455)]:
                worker.update_screenshot_array.side_effect = lambda: worker.latest_img_array.fill(delta)
                self.assertEqual(create.swipe_item_list_get_y_diff(worker, [(455, 2)]), expected)
        self.assertEqual(color.calcTotalRGBMeanABSDiff(np.uint8([0]), np.uint8([1])), 1)

    def test_inventory_preserves_unseen_entries(self):
        worker = MagicMock(flag_run=True)
        worker.config.create_item_holding_quantity = {'keep': 9}
        state = MagicMock(last_check_y=0, current_recorded_y_list=[(300, 1)],
                          current_item_state=[{'detected_position': (800, 300), 'usability': 1}])
        state.next_possible_item_name.return_value = 'found'
        state.pop_checked_item.return_value = ['missing']
        with (patch.object(create, 'get_item_position'), patch.object(image, 'search_in_area', return_value=(True, 1)),
              patch.object(create, 'get_item_holding_quantity', return_value=3)):
            create.item_recognize(worker, state)
        worker.config_set.set.assert_called_once_with('create_item_holding_quantity',
                                                      {'keep': 9, 'found': 3, 'missing': 0})
