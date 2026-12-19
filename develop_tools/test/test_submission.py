"""Exercise the real solver and detection loop. Simulate only screens and the device boundary."""

import json
import unittest
from contextlib import ExitStack
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock, patch

from core import picture
from core.config.config_io import ConfigFileError
from core.config.default_config import STATIC_DEFAULT_CONFIG
from core.exception import FunctionCallTimeout
from module import create, google_play_update


def isolated_worker(stack, store=None):
    from develop_tools.test.test_task_errors import TaskErrorTests

    w = TaskErrorTests().worker()
    w.server = 'CN'
    w.static_config = SimpleNamespace(**json.loads(STATIC_DEFAULT_CONFIG))
    w.config_set = store or Mock()
    w.to_main_page = Mock()
    w.is_android_device = False
    w.push_and_log_error_msg = Mock()
    w.update_screenshot_array = Mock()
    w.get_ap = Mock(return_value=300)
    w.deal_with_func_call_timeout = Mock(return_value=True)
    clock = stack.enter_context(patch.object(picture, 'time'))
    clock.time.side_effect = iter(range(30, 300000, 4))
    for obj, key in [(google_play_update, 'supported'), (picture, 'handle_global_main_page_overlay'),
                     (picture, 'deal_with_pop_ups'), (picture.color, 'wait_loading'),
                     (picture, 'match_rgb_feature'), (picture.color, 'match_rgb_feature')]:
        stack.enter_context(patch.object(obj, key, return_value=False))
    return w


def craft_attempt(stack, phase, mode, store=None):
    w = isolated_worker(stack, store)
    w.config = SimpleNamespace(createTime='1', alreadyCreateTime='0', create_phase=phase,
                               use_acceleration_ticket=False)
    # Keep an occupied first slot to catch accidental verification of the wrong slot.
    slots = ['unfinished', 'empty', 'empty']
    starts = []
    state = SimpleNamespace(scene='create_crafting-list', shown=False, slot=None, phase=0)

    def enter(worker, slot, *_):
        state.slot = slot
        return 'create_material-list'

    def choose(worker, step):
        state.phase = step
        state.scene = 'create_start-crafting'
        return True

    def click(x, y, **kwargs):
        if (x, y) == (854, 654):
            state.scene = 'create_material-list'
        elif (x, y) == (1116, 648):
            starts.append(state.slot)
            if mode != 'empty':
                slots[2 if mode == 'other' else state.slot] = 'unfinished'
            if mode != 'stale' or len(starts) > 1:
                state.scene = 'create_crafting-list'
            if mode == 'during' and len(starts) == 1:
                state.scene = 'lost'

    def match(worker, feature, *_):
        if mode == 'before' and state.phase == phase and not w.deal_with_func_call_timeout.called:
            raise FunctionCallTimeout()
        return feature == state.scene

    def frame():
        if starts and state.scene == 'create_crafting-list' and not w.deal_with_func_call_timeout.called:
            if state.shown and mode in ('timeout', 'unverified'):
                state.scene = 'lost'
            state.shown = True

    def recover():
        state.scene = 'lost' if mode == 'unverified' else 'create_crafting-list'
        return True

    w.deal_with_func_call_timeout.side_effect = recover
    w.click = Mock(side_effect=click)
    w.update_screenshot_array.side_effect = frame
    stack.enter_context(patch.object(picture, 'match_img_feature', side_effect=match))
    stack.enter_context(patch.object(create, 'to_phase1', side_effect=enter))
    stack.enter_context(patch.object(create, 'create_phase', side_effect=choose))
    stack.enter_context(patch.object(create, 'check_crafting_list_status', side_effect=lambda _: slots.copy()))
    stack.enter_context(patch.object(create, 'get_next_execute_time'))
    if mode == 'denied':
        stack.enter_context(patch.object(w.config_set, 'set', side_effect=ConfigFileError('busy')))
    return w, starts


class SubmissionTests(unittest.TestCase):
    def test_manufacture_verifies_only_original_slot_after_interruption(self):
        for phase in (2, 3):
            for mode in ('before', 'during', 'timeout', 'unverified', 'stale', 'empty', 'other', 'denied', 'ok'):
                with self.subTest(phase=phase, mode=mode), ExitStack() as stack:
                    w, starts = craft_attempt(stack, phase, mode)
                    ok = w.solve('create')
                    self.assertEqual(starts, [1])
                    self.assertLessEqual(w.deal_with_func_call_timeout.call_count, 1)
                    if mode in ('before', 'during', 'timeout'):
                        w.deal_with_func_call_timeout.assert_called_once()
                    if mode in ('empty', 'other', 'unverified', 'denied'):
                        self.assertFalse(ok)
                        self.assertEqual(int(w.config.alreadyCreateTime), 0)
                        self.assertTrue(any('核对' in str(c) for c in w.logger.mock_calls))
                    else:
                        self.assertTrue(ok)
                        self.assertEqual(w.config.alreadyCreateTime, 1)
                        w.config_set.set.assert_called_once_with('alreadyCreateTime', 1)
