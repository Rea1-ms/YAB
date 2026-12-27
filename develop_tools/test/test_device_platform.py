"""Offline tests for Android language selection and macOS device support."""

import os
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np

from core.device import adb_path
from core.device.scrcpy.core import Client as StreamClient
from core.device.scrcpy_client import ScrcpyClient, ScrcpyError
from core.exception import OcrInternalError
from core.ocr.baas_ocr_client import Client
from core.ocr.language import android_global_language
from core.ocr.ocr import Baas_ocr


class ScrcpyFrameTests(unittest.TestCase):
    def setUp(self):
        self.stream = StreamClient(device=Mock())
        self.stream.alive = True
        self.stream._publish_frame(np.zeros((1, 1, 3), dtype=np.uint8))
        client = ScrcpyClient.__new__(ScrcpyClient)
        client.connection = self.stream
        client._scrcpy_control_socket_lock = threading.Lock()
        waiting = threading.Event()
        condition = self.stream._frame_cond
        wait = condition.wait

        def signal_wait(timeout=None):
            waiting.set()
            return wait(timeout)

        condition.wait = signal_wait
        self.result = None

        def capture():
            try:
                self.result = client.screenshot()
            except ScrcpyError as error:
                self.result = error

        self.capture = threading.Thread(target=capture, daemon=True)
        self.capture.start()
        self.addCleanup(self.stream.stop)
        self.assertTrue(waiting.wait(2))

    def test_waits_for_fresh_frame_and_returns_private_copy(self):
        frame = np.ones((2, 3, 3), dtype=np.uint8)
        self.stream._publish_frame(frame)
        self.capture.join(2)
        np.testing.assert_array_equal(self.result, frame)
        self.assertFalse(np.shares_memory(self.result, frame))

    def test_stop_wakes_capture(self):
        self.stream.stop()
        self.capture.join(2)
        self.assertIsInstance(self.result, ScrcpyError)

    def test_decoder_error_wakes_capture(self):
        with patch.object(self.stream, '_decode_stream', side_effect=ValueError), self.assertRaises(ValueError):
            self.stream._Client__stream_loop()
        self.capture.join(2)
        self.assertIsInstance(self.result, ScrcpyError)


class GlobalLanguageTests(unittest.TestCase):
    def setUp(self):
        self.baas = SimpleNamespace(config=SimpleNamespace(android_global_ocr_language='auto'),
                                    u2=Mock(), package_name='game.global')
        self.device = self.baas.u2._adb_device
        self.device.shell.return_value = '/storage/emulated/0\n'
        environment = patch.dict(os.environ, BAAS_ANDROID_GLOBAL_OCR_LANGUAGE='')
        environment.start()
        self.addCleanup(environment.stop)

    def test_profile_precedes_environment_and_both_skip_device_access(self):
        os.environ['BAAS_ANDROID_GLOBAL_OCR_LANGUAGE'] = ' KO-KR '
        self.baas.config.android_global_ocr_language = 'zh-tw'
        self.assertEqual(android_global_language(self.baas), 'zh-tw')
        self.baas.config.android_global_ocr_language = 'auto'
        self.assertEqual(android_global_language(self.baas), 'ko-kr')
        self.device.shell.assert_not_called()

    def test_auto_reads_bom_and_rejects_unsupported_options_without_leaking_data(self):
        self.device.sync.read_bytes.return_value = b'\xef\xbb\xbf{"Language":"Tw"}'
        self.assertEqual(android_global_language(self.baas), 'zh-tw')
        self.device.sync.read_bytes.assert_called_once_with(
            '/storage/emulated/0/Android/data/game.global/files/DeviceOption')
        for content in (b'{"Language":["private"]}', b'private', b'null'):
            self.device.sync.read_bytes.return_value = content
            with self.assertRaises(ValueError) as error:
                android_global_language(self.baas)
            self.assertNotIn('private', str(error.exception))


class PlatformTests(unittest.TestCase):
    @patch.object(adb_path.sys, 'platform', 'darwin')
    @patch.dict(os.environ, ADBUTILS_ADB_PATH='', ANDROID_HOME='/sdk')
    def test_adb_prefers_path_and_skips_non_executable_candidates(self):
        with patch.object(adb_path.shutil, 'which', return_value='/custom/adb') as which, \
                patch.object(os.path, 'isfile', return_value=True), \
                patch.object(os, 'access', side_effect=lambda path, mode: path.startswith('/sdk/')):
            adb_path.ensure_adb_path()
            self.assertEqual(os.environ['ADBUTILS_ADB_PATH'], '')
            which.return_value = None
            adb_path.ensure_adb_path()
            self.assertEqual(os.environ['ADBUTILS_ADB_PATH'], '/sdk/platform-tools/adb')
            os.environ['ADBUTILS_ADB_PATH'] = '/explicit/adb'
            adb_path.ensure_adb_path()
            self.assertEqual(os.environ['ADBUTILS_ADB_PATH'], '/explicit/adb')

    @patch.object(Client.sys, 'platform', 'darwin')
    def test_shared_memory_uses_same_short_name_for_entire_lifecycle(self):
        name = '配置/长名称' * 8
        key = Client.normalize_shared_memory_name(name)
        self.assertLessEqual(len(key.encode()), 30)
        self.assertNotEqual(key, Client.normalize_shared_memory_name(name + '2'))
        self.assertEqual(Client.normalize_shared_memory_name('/profile'), 'profile')
        client = Client.BaasOcrClient.__new__(Client.BaasOcrClient)
        client.config = SimpleNamespace(base_url='http://localhost')
        data = {'image': {}}
        with patch.object(Client, 'SharedMemory') as memory, patch.object(Client.requests, 'post') as post:
            post.return_value.status_code = 200
            client.create_shared_memory(name, 3)
            self.assertEqual(post.call_args.kwargs['json']['shared_memory_name'], '/' + key)
            client.get_request_data(data, 0, np.zeros((1, 1, 3), dtype=np.uint8), '', name)
            self.assertEqual(data['image']['shared_memory_name'], '/' + key)
            client.release_shared_memory(name)
            self.assertEqual(post.call_args.kwargs['json']['name'], '/' + key)
            memory.get.assert_called_once_with(key)
            memory.set_data.assert_called_once_with(key, bytes(3), 3)
            memory.release.assert_called_once_with(key)

    def test_ocr_rejects_failed_memory_creation_immediately(self):
        ocr = Baas_ocr.__new__(Baas_ocr)
        ocr.client = Mock()
        ocr.client.create_shared_memory.return_value.status_code = 503
        with self.assertRaisesRegex(OcrInternalError, '503'):
            ocr.create_shared_memory(SimpleNamespace(shared_memory_name='test', logger=Mock()), 3)
