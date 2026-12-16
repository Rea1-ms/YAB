"""Exercise only isolated children, never the configured OCR port."""
import os
import socket
import subprocess
import sys
import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from core.ocr.baas_ocr_client import Client
from core.ocr.ocr import Baas_ocr
from develop_tools.test_output import new_test_directory


class OcrProcessTests(unittest.TestCase):
    def setUp(self):
        self.folder = new_test_directory(self, 'ocr-process-')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        config = SimpleNamespace(host='127.0.0.1', port=port, base_url=f'http://127.0.0.1:{port}')
        with patch.object(Client.BaasOcrClient, 'server_folder_path', str(self.folder)), \
                patch.object(Client.BaasOcrClient, 'executable_name', sys.executable), \
                patch.object(Client, 'ServerConfig', return_value=config), \
                patch.dict(os.environ, YAB_OCR_DATA_DIR=str(self.folder)):
            self.client = Client.BaasOcrClient()
        self.client.START_TIMEOUT = 0.25
        self.client.runtime_folder_path = lambda: self.folder

    def launch(self, source):
        spawn = subprocess.Popen

        def start(*args, **kwargs):
            # Windows venv launchers delegate to a grandchild, which must not pass ownership.
            child = spawn([sys._base_executable, '-c', source], **kwargs)
            self.addCleanup(self.reap, child)
            return child
        return patch.object(Client.subprocess, 'Popen', side_effect=start)

    @staticmethod
    def reap(child):
        if child.poll() is None:
            child.kill()
        child.wait(3)
        child.stdin.close()

    def test_early_exit(self):
        self.client.START_TIMEOUT = 10
        start = time.monotonic()
        with self.launch('raise SystemExit(17)'), self.assertRaisesRegex(RuntimeError, '17'):
            self.client.start_server()
        self.assertLess(time.monotonic() - start, 5)
        self.assertIsNone(self.client.server_process)

    def test_foreign_listener_is_never_probed_or_stopped(self):
        with socket.socket() as other:
            other.bind(('127.0.0.1', self.client.config.port))
            other.listen()
            other.settimeout(0.05)
            with self.launch('import sys; sys.stdin.readline()'), \
                    patch.object(Client.requests, 'get', return_value=Mock(status_code=200)), \
                    self.assertRaises(RuntimeError):
                self.client.start_server()
            self.assertIsNone(self.client.server_process)
            with self.assertRaises(socket.timeout):
                other.accept()

    def test_real_repeated_start_and_graceful_stop(self):
        self.client.START_TIMEOUT = 5
        source = """
import http.server, sys, threading
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
server = http.server.HTTPServer(('127.0.0.1', %d), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
sys.exit(0 if sys.stdin.readline().strip() == 'exit' else 1)
""" % self.client.config.port
        self.client.START_TIMEOUT = 0.6
        with self.launch(source.replace('response(200)', 'response(503)')), self.assertRaises(RuntimeError):
            self.client.start_server()
        self.assertIsNone(self.client.server_process)
        self.client.START_TIMEOUT = 5
        with self.launch(source.replace('response(200)', 'response(404)')) as spawn:
            for _ in range(2):
                self.client.start_server()
                child = self.client.server_process
                self.client.start_server()
                self.client.stop_server()
                self.client.stop_server()
                self.assertEqual(child.poll(), 0)
                self.assertTrue(child.stdin.closed)
            self.assertEqual(spawn.call_count, 2)

    def test_stop_escalates_only_owned_child_and_retains_on_failure(self):
        child = Mock()
        child.poll.return_value = None
        child.stdin.write.side_effect = BrokenPipeError
        child.wait.side_effect = subprocess.TimeoutExpired('child', 1)
        with patch.object(Client.subprocess, 'Popen', return_value=child), \
                patch.object(self.client, '_wait_for_server'):
            self.client.start_server()
        with self.assertRaises(RuntimeError):
            self.client.stop_server()
        child.terminate.assert_called_once()
        child.kill.assert_called_once()
        self.assertIs(self.client.server_process, child)
        child.poll.return_value = -9
        self.client.stop_server()
        self.assertIsNone(self.client.server_process)
        child.stdin.close.assert_called_once()

    def test_unresponsive_child_is_terminated(self):
        with self.launch('import time; time.sleep(60)'), patch.object(self.client, '_wait_for_server'):
            self.client.start_server()
        child = self.client.server_process
        self.client.stop_server(timeout=0.05)
        self.assertIsNotNone(child.poll())
        self.assertIsNone(self.client.server_process)

    def test_dead_child_replaced_without_signalling_it(self):
        with self.launch('pass'), patch.object(self.client, '_wait_for_server'):
            self.client.start_server()
            child = self.client.server_process
            child.wait(5)
            self.client.start_server()
            self.assertIsNot(self.client.server_process, child)
            self.assertTrue(child.stdin.closed)
            self.client.stop_server()

    def test_model_failure_stops_child(self):
        with patch.object(Client, 'BaasOcrClient') as factory, \
                patch.object(Baas_ocr, '_detect_usable_port'), \
                patch.object(Baas_ocr, 'enable_thread_pool', side_effect=RuntimeError), \
                self.assertRaises(RuntimeError):
            Baas_ocr(Mock(), ['en-us'])
        factory.return_value.stop_server.assert_called_once()
