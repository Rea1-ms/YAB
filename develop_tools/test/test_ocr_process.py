"""Exercise only isolated children, never the configured OCR port."""
import http.server
import os
import threading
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
        detect = patch.object(Baas_ocr, '_detect_usable_port')
        detect.start()
        self.addCleanup(detect.stop)
        self.client.START_TIMEOUT = 0.25
        self.client.runtime_folder_path = lambda: self.folder

    def launch(self, source):
        spawn = subprocess.Popen

        def start(*args, **kwargs):
            # Windows venv launchers delegate to a grandchild, which must not pass ownership.
            child = spawn([sys._base_executable, '-c', source], **kwargs)
            self.addCleanup(self.reap, child)
            self.addCleanup(self.client.stop_server)
            return child
        return patch.object(Client.subprocess, 'Popen', side_effect=start)

    @staticmethod
    def reap(child):
        if child.poll() is None:
            child.kill()
        child.wait(3)
        child.stdin.close()

    def fake_server(self, mode='', redirect=''):
        self.client.START_TIMEOUT = 5
        self.client.stop_server()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.client.config.port = sock.getsockname()[1]
            self.client.config.base_url = f'http://127.0.0.1:{self.client.config.port}'
        self.client.REQUEST_TIMEOUT = (0.2, 0.2)
        return self.launch(f"""
import http.server, json, pathlib, sys, threading, time
mode = {mode!r}
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(404)
        self.end_headers()
    def do_POST(self):
        self.rfile.read(int(self.headers['Content-Length']))
        with open('requests.txt', 'a') as log:
            print(self.path, file=log)
        if mode == 'slow' + self.path:
            time.sleep(0.8)
        if mode == 'redirect' + self.path:
            self.send_response(307)
            self.send_header('Location', {redirect!r})
        else:
            self.send_response(500 if mode == 'error' + self.path else 200)
        if mode == 'lost' + self.path:
            self.server.server_close()
        self.end_headers()
        self.wfile.write(json.dumps(dict(time=1, text='' if mode == 'empty' else 'A',
                                         char_scores=[] if mode == 'empty' else [0.9])).encode())
server = http.server.HTTPServer(('127.0.0.1', {self.client.config.port}), Handler)
def serve():
    server.timeout = 0.02
    while server.fileno() != -1:
        server.handle_request()
        if mode == 'drop' and pathlib.Path('drop').exists():
            server.server_close()
            pathlib.Path('dropped').touch()
threading.Thread(target=serve, daemon=True).start()
sys.stdin.readline()
""")

    def initialize(self):
        with patch.object(Client, 'BaasOcrClient', return_value=self.client), patch.dict(
                os.environ, {'NO_PROXY': '127.0.0.1', 'no_proxy': '127.0.0.1'}):
            return Baas_ocr(Mock(), ['en-us'])

    def test_initialization_rejects_every_redirect_and_bypasses_proxy(self):
        received = []

        class Other(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                received.append(self.path)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"time":1,"text":"X","char_scores":[1]}')

        with http.server.HTTPServer(('127.0.0.1', 0), Other) as other:
            thread = threading.Thread(target=other.serve_forever, daemon=True)
            thread.start()
            url = f'http://127.0.0.1:{other.server_port}'
            try:
                for path in ('/enable_thread_pool', '/init_model', '/ocr_for_single_line'):
                    with self.subTest(path=path), self.fake_server('redirect' + path, url):
                        with self.assertRaises(Client.OcrInternalError):
                            self.initialize()
                        self.assertIsNone(self.client.server_process)
                        self.assertEqual(received, [])
                with self.fake_server(), patch.dict(os.environ, {
                        'http_proxy': url, 'HTTP_PROXY': url, 'no_proxy': '', 'NO_PROXY': ''}), patch.object(
                            Client, 'BaasOcrClient', return_value=self.client):
                    Baas_ocr(Mock(), ['en-us'])
                    self.client.stop_server()
                self.assertEqual(received, [])
                self.assertEqual((self.folder / 'requests.txt').read_text().splitlines()[-3:],
                                 ['/enable_thread_pool', '/init_model', '/ocr_for_single_line'])
            finally:
                other.shutdown()
                thread.join()

    def test_actual_model_initialization_failures(self):
        for mode in ('slow/enable_thread_pool', 'slow/init_model', 'slow/ocr_for_single_line',
                     'error/init_model', 'error/ocr_for_single_line', 'lost/ocr_for_single_line', 'empty'):
            with self.subTest(mode=mode), self.fake_server(mode):
                with self.assertRaises((RuntimeError, Client.OcrInternalError, Client.requests.Timeout)):
                    self.initialize()
                self.assertIsNone(self.client.server_process)
                self.assertFalse(self.client._ready)

    def test_repeat_after_listener_loss(self):
        with self.fake_server('drop'):
            self.drop_listener()
            with self.assertRaises(RuntimeError):
                self.client.start_server()
            self.assertIsNone(self.client.server_process)

    def drop_listener(self):
        self.client.start_server()
        (self.folder / 'drop').touch()
        for _ in range(200):
            if (self.folder / 'dropped').exists():
                break
            time.sleep(0.01)
        self.assertFalse(self.client._owns_listener())

    def test_repeat_after_listener_takeover(self):
        with self.fake_server('drop') as spawn:
            self.drop_listener()
            with socket.socket() as other:
                other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                other.bind(('127.0.0.1', self.client.config.port))
                other.listen()
                other.settimeout(0.05)
                with self.assertRaises(RuntimeError):
                    self.client.start_server()
                self.assertIsNone(self.client.server_process)
                self.assertEqual(spawn.call_count, 1)
                with self.assertRaises(socket.timeout):
                    other.accept()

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
