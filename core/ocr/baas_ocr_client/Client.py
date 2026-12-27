import atexit
import hashlib
import re
import stat
import os
import threading
import psutil
import cv2
import sys
import json
import time
import shutil
import datetime
import requests
import subprocess

from core.ipc_manager import SharedMemory
from core.exception import SharedMemoryError, OcrInternalError


def normalize_shared_memory_name(name: str) -> str:
    if sys.platform != 'darwin':
        return name
    # macOS permits 31 bytes including the leading slash used by shm_open.
    candidate = name.lstrip('/')
    if candidate not in ('.', '..') and re.fullmatch(r'[A-Za-z0-9._-]{1,30}', candidate):
        return candidate
    return 'baas_' + hashlib.sha256(name.encode('utf-8')).hexdigest()[:24]


class ServerConfig:
    def __init__(self):
        self.config = None
        self.config_path = os.path.join(BaasOcrClient.runtime_folder_path(), "config", "global_setting.json")
        self.host = None
        self.port = None
        self.server_is_remote = False
        self.base_url = None
        self.__init_config()
        self.init_url()

    def __init_config(self):
        if not os.path.exists(self.config_path):
            default_config_file_path = os.path.join(BaasOcrClient.server_folder_path, "resource", "global_setting.json")
            if not os.path.exists(default_config_file_path):
                raise FileNotFoundError("Didn't find default config file.")
            os.makedirs(os.path.dirname(self.config_path), exist_ok=True)
            shutil.copy(default_config_file_path, self.config_path)
        with open(self.config_path, "r") as f:
            self.config = json.load(f)

    def init_url(self):
        self.host = self.config["ocr"]["server"]["host"]
        self.port = self.config["ocr"]["server"]["port"]
        self.base_url = f"http://{self.host}:{self.port}"
        # check is remote
        if self.host != "localhost" and self.host != "127.0.0.1":
            self.server_is_remote = True

    def save(self):
        with open(self.config_path, "w") as f:
            json.dump(self.config, f, indent=4)

class BaasOcrClient:
    server_folder_path = os.path.join(os.path.dirname(__file__), "bin")
    executable_name = "BAAS_ocr_server"
    if sys.platform == "win32":
        executable_name += ".exe"

    @classmethod
    def runtime_folder_path(cls):
        return os.environ.get('YAB_OCR_DATA_DIR') or cls.server_folder_path

    def __init__(self):
        self.exe_path = os.path.join(self.server_folder_path, self.executable_name)
        if not os.path.exists(self.exe_path):
            raise FileNotFoundError("Didn't find ocr server executable.")
        self.config = ServerConfig()
        self._child = None
        self._lock = threading.RLock()
        self._ready = False
        self.clear_log()

    # clear log since time_distance days ago
    def clear_log(self, time_distance=7):
        log_folder_path = os.path.join(self.runtime_folder_path(), "output")
        if not os.path.exists(log_folder_path):
            return
        for name in os.listdir(log_folder_path):
            path = os.path.join(log_folder_path, name)
            if os.path.isdir(path):
                # name is yyyy-mm-dd_hh.mm.ss
                name = name.split("_")[0]
                year, month, day = map(int, name.split("-"))
                time_dis = (datetime.datetime.now() - datetime.datetime(year, month, day)).days
                if time_dis >= time_distance:
                    shutil.rmtree(path)

    def create_shared_memory(self, name, size):
        name = normalize_shared_memory_name(name)
        url = self.config.base_url + "/create_shared_memory"
        pass_name = "/" + name if sys.platform != "win32" else name
        data = {
            "shared_memory_name": pass_name,
            "size": size
        }
        ret = requests.post(url, json=data)
        if ret.status_code == 200:
            SharedMemory.get(name)
        return ret

    def release_shared_memory(self, name):
        name = normalize_shared_memory_name(name)
        url = self.config.base_url + "/release_shared_memory"
        pass_name = "/" + name if sys.platform != "win32" else name
        data = {
            "name": pass_name
        }
        SharedMemory.release(name)
        return requests.post(url, json=data)

    def enable_thread_pool(self, count=4):
        data = {
            "thread_count": count
        }
        return self._local_post("/enable_thread_pool", data)

    def disable_thread_pool(self):
        url = self.config.base_url + "/disable_thread_pool"
        return requests.post(url)

    START_TIMEOUT = 30
    REQUEST_TIMEOUT = (1, 30)

    def check_listener(self):
        with self._lock:
            if (self._child is None or self._child.poll() is not None
                    or not self._owns_listener() or self._child.poll() is not None):
                raise RuntimeError("识别子进程已退出或不再监听原端口")

    def _local_post(self, path, data):
        with self._lock, requests.Session() as session:
            self.check_listener()
            session.trust_env = False
            response = session.post(self._endpoint + path, json=data, timeout=self.REQUEST_TIMEOUT,
                                    allow_redirects=False)
            self.check_listener()
            return response

    @property
    def server_process(self):
        return self._child

    def start_server(self):
        with self._lock:
            if self._child is not None:
                if self._child.poll() is None:
                    if self._ready:
                        try:
                            self.check_listener()
                        except Exception:
                            self.stop_server(timeout=0.5)
                            raise
                        return
                    raise RuntimeError("上次识别子进程尚未退出")
                self.stop_server()
            if self.config.host not in ('localhost', '127.0.0.1'):
                raise RuntimeError("托管识别服务仅支持本机回环地址")
            if sys.platform != 'win32' and not os.access(self.exe_path, os.X_OK):
                os.chmod(self.exe_path, os.stat(self.exe_path).st_mode | stat.S_IXUSR)
            self._port = int(self.config.port)
            self._endpoint = f'http://127.0.0.1:{self._port}'
            self._child = subprocess.Popen(
                self.exe_path, cwd=self.runtime_folder_path(),
                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                text=True,
            )
            atexit.register(self.stop_server)
            try:
                self._wait_for_server()
                self._ready = True
            except BaseException:
                self.stop_server(timeout=0.5)
                raise

    def _owns_listener(self):
        # The free-port check before spawn cannot rule out a competing listener.
        try:
            process = psutil.Process(self._child.pid)
            connections = getattr(process, 'net_connections', None) or process.connections
            return any(c.status == psutil.CONN_LISTEN and c.laddr.port == self._port
                       and c.laddr.ip in ('127.0.0.1', '0.0.0.0') for c in connections('tcp4'))
        except psutil.NoSuchProcess:
            return False

    def _wait_for_server(self):
        deadline = time.monotonic() + self.START_TIMEOUT
        with requests.Session() as session:
            session.trust_env = False
            while time.monotonic() < deadline:
                code = self._child.poll()
                if code is not None:
                    raise RuntimeError(f"识别子进程提前退出，退出码 {code}")
                if self._owns_listener():
                    try:
                        with session.get(self._endpoint, timeout=(0.2, 0.3), allow_redirects=False, stream=True) as response:
                            # The bundled native server has no GET / route. Models are tested next.
                            if (response.status_code in (200, 404) and self._owns_listener()
                                    and self._child.poll() is None):
                                return
                    except requests.RequestException:
                        pass
                time.sleep(0.05)
        raise RuntimeError(f"等待识别子进程监听端口 {self.config.port} 并就绪超时")

    def stop_server(self, timeout=10):
        with self._lock:
            child = self._child
            if child is None:
                return
            self._ready = False
            if child.poll() is None:
                try:
                    child.stdin.write("exit\n")
                    child.stdin.flush()
                except (OSError, ValueError):
                    timeout = 0
                for action, delay in ((None, timeout), (child.terminate, 2), (child.kill, 2)):
                    try:
                        if action and child.poll() is None:
                            action()
                        child.wait(timeout=delay)
                        break
                    except (subprocess.TimeoutExpired, OSError):
                        continue
                if child.poll() is None:
                    raise RuntimeError(f"识别子进程 {child.pid} 未退出，保留进程以便重试")
            try:
                child.stdin.close()
            except (OSError, ValueError):
                pass
            self._child = None
            atexit.unregister(self.stop_server)

    def init_model(self, language: list[str], gpu_id=-1, num_thread=4, EnableCpuMemoryArena=False):
        data = {
            "language": language,
            "gpu_id": gpu_id,
            "num_thread": num_thread,
            "EnableCpuMemoryArena": EnableCpuMemoryArena
        }
        return self._local_post("/init_model", data)

    def release_model(self, language: list[str]):
        url = self.config.base_url + "/release_model"
        data = {
            "language": language
        }
        return requests.post(url, json=data)

    def release_all(self):
        url = self.config.base_url + "/release_all"
        return requests.get(url)

    def ocr(self,
            language: str,
            origin_image=None,
            candidates: str = "",
            pass_method: int = 0,
            local_path: str = "",
            ret_options: int = 0b100,
            shared_memory_name: str = ""
            ):
        url = self.config.base_url + "/ocr"
        data = {
            "language": language,
            "candidates": candidates,
            "image": {
                "pass_method": pass_method,
            },
            "ret_options": ret_options
        }
        self.get_request_data(data, pass_method, origin_image, local_path, shared_memory_name)
        if pass_method in [0, 2]:
            return requests.post(url, json=data)
        elif pass_method == 1:
            image_bytes = self.get_image_bytes(origin_image)
            files = {
                "data": (None, json.dumps(data), "application/json"),
                "image": ("image.png", image_bytes, "image/png")
            }
            return requests.post(url, files=files)

    def get_text_boxes(
            self,
            language: str,
            origin_image=None,
            pass_method: int = 0,
            local_path: str = "",
            shared_memory_name: str = ""
    ):
        url = self.config.base_url + "/get_text_boxes"
        data = {
            "language": language,
            "image": {
                "pass_method": pass_method,
            },
        }
        self.get_request_data(data, pass_method, origin_image, local_path, shared_memory_name)
        if pass_method in [0, 2]:
            return requests.post(url, json=data)
        elif pass_method == 1:
            image_bytes = self.get_image_bytes(origin_image)
            files = {
                "data": (None, json.dumps(data), "application/json"),
                "image": ("image.png", image_bytes, "image/png")
            }
            return requests.post(url, files=files)

    @staticmethod
    def get_request_data(
            data,
            pass_method,
            origin_image=None,
            local_path: str = "",
            shared_memory_name: str = ""
    ):
        if pass_method == 0:
            col = origin_image.shape[1]
            row = origin_image.shape[0]
            size = col * row * 3
            shared_memory_name = normalize_shared_memory_name(shared_memory_name)
            SharedMemory.set_data(shared_memory_name, origin_image.tobytes(), size)
            data["image"]["shared_memory_name"] = "/" + shared_memory_name if sys.platform != "win32" \
                else shared_memory_name
            data["image"]["resolution"] = [col, row]
        elif pass_method == 1:
            pass
        elif pass_method == 2:
            data["image"]["local_path"] = local_path
        else:
            raise OcrInternalError(f"Invalid pass_method {pass_method}")

    def ocr_for_single_line(self,
                            language: str,
                            origin_image=None,
                            candidates: str = "",
                            pass_method: int = 0,
                            local_path: str = "",
                            shared_memory_name: str = ""
                            ):
        url = self.config.base_url + "/ocr_for_single_line"
        data = {
            "language": language,
            "candidates": candidates,
            "image": {
                "pass_method": pass_method,
            },
        }
        self.get_request_data(data, pass_method, origin_image, local_path, shared_memory_name)
        if pass_method == 2:
            return self._local_post("/ocr_for_single_line", data)
        if pass_method == 0:
            return requests.post(url, json=data)
        elif pass_method == 1:
            image_bytes = self.get_image_bytes(origin_image)
            files = {
                "data": (None, json.dumps(data), "application/json"),
                "image": ("image.png", image_bytes, "image/png")
            }
            return requests.post(url, files=files)

    @staticmethod
    def get_image_bytes(image):
        _, encoded_image = cv2.imencode('.png', image)
        return encoded_image.tobytes()

    def get_text_box(self):
        pass


if __name__ == "__main__":
    client = BaasOcrClient()
    client.start_server()
    # time.sleep(500)

    client.init_model(["zh-cn"])
    time.sleep(5)
