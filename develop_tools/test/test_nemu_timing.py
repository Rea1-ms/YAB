import unittest
from unittest.mock import Mock, call, patch

from core.device.control import nemu


class SwipeTests(unittest.TestCase):
    def setUp(self):
        self.device = object.__new__(nemu.NemuControl)
        self.device.nemu_client = Mock()
        for attr, replacement in [('time', Mock()), ('insert_swipe', Mock(return_value=[(0, 0), (5, 5)]))]:
            guard = patch.object(nemu, attr, replacement)
            guard.start()
            self.addCleanup(guard.stop)
        self.now = 0
        nemu.time.monotonic.side_effect = lambda: self.now
        nemu.time.sleep.side_effect = self.advance

    def advance(self, seconds):
        self.now += seconds

    def test_explicit_duration_floor_and_target(self):
        client = self.device.nemu_client
        for duration, expected in [(0, 0), (.05, .1), (.5, .5)]:
            self.now = 0
            client.reset_mock()
            self.device.swipe(0, 0, 9, 9, duration)
            self.assertAlmostEqual(self.now, expected + .05)
            self.assertEqual(client.method_calls, [call.down(0, 0), call.down(5, 5), call.down(9, 9), call.up()])

    def test_default_timing_and_invalid_values(self):
        self.device.swipe(0, 0, 5, 5, None)
        self.assertAlmostEqual(self.now, .07)
        self.device.nemu_client.reset_mock()
        for duration in [-1, float('inf'), float('nan')]:
            with self.assertRaises(ValueError):
                self.device.swipe(0, 0, 5, 5, duration)
        self.device.nemu_client.down.assert_not_called()

    def test_failed_move_releases_touch(self):
        for duration in [None, .3]:
            client = self.device.nemu_client
            client.reset_mock()
            client.down.side_effect = [None, RuntimeError('interrupted')]
            with self.assertRaises(RuntimeError):
                self.device.swipe(0, 0, 5, 5, duration)
            client.up.assert_called_once()
