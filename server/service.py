import asyncio
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import threading
import time
from dataclasses import asdict, dataclass
from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from core import coupons
from core.config.config_io import (
    EVENT_SETTINGS,
    KNOWN_EVENTS,
    ConfigFileError,
    RevisionConflict,
    config_lock,
    read_events,
    read_main_config,
    update_events,
    validate_event_settings,
)
from core.redact import redact
from core.paths import profiles_dir
from server.hub import Hub


def config_path(name, require_exists=True, *, base=None):
    if (not isinstance(name, str) or not name or name != name.strip()
            or name in ('.', '..') or name.endswith('.')
            or any(c in name for c in '/\\:') or any(ord(c) < 32 for c in name)):
        raise ValueError('配置目录名称不合法')
    base = (base if base is not None else profiles_dir()).resolve()
    path = (base / name).resolve()
    if path.parent != base:
        raise ValueError('配置目录必须位于配置根目录内')
    if require_exists and (not (path / 'config.json').is_file() or name not in os.listdir(base)):
        raise ValueError(f'Config not found: {name}')
    return path


class _Signal:
    """Adapter so core code can call signal.emit(...) with plain functions."""

    def __init__(self, fn):
        self._fn = fn

    def emit(self, *args):
        self._fn(*args)


def scan_configs():
    res = []
    base = profiles_dir()
    if not os.path.exists(base):
        return res
    for name in sorted(os.listdir(base)):
        path = os.path.join(base, name)
        if os.path.isdir(path) and os.path.exists(os.path.join(path, 'config.json')):
            try:
                with open(os.path.join(path, 'config.json'), encoding='utf-8') as f:
                    display = json.load(f).get('name', name)
            except Exception:
                display = name
            res.append({'dir': name, 'name': display})
    return res


def get_version():
    from core.distribution import distribution_version, project_metadata
    bundled = distribution_version()
    if bundled:
        return bundled
    return str(project_metadata().get('project', {}).get('version', 'dev'))


@dataclass
class _ShortcutRun:
    config: str
    run_id: str
    keys: set[str]
    stopping: bool = False
    finished: bool = False


@lru_cache(maxsize=256)
def _content_revision(path, mtime_ns, size):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _revision_of(path):
    try:
        info = path.stat()
        return _content_revision(path, info.st_mtime_ns, info.st_size)
    except OSError:
        return None


class BaasService:
    """
    Glue between the web server and BAAS core: holds the OCR `Main` singleton
    and one Baas_thread per running config, wiring their signals into hub
    topics (Log / State).
    """

    def __init__(self, hub: Hub):
        self.hub = hub
        self.main = None
        self.ocr_ready = False
        self.ocr_error = None
        self.threads = {}  # config -> Baas_thread
        self.workers = {}  # config -> threading.Thread
        self.states = {}  # config -> dict(running, button, current, waiting, runtime_device)
        self._control_lock = threading.RLock()
        self._shortcut_sequences = {}  # Main-process request numbers, scoped by profile.
        self._shortcut_runs = {}  # worker -> launch and stop accelerators, under _control_lock
        self._stop_events = {}
        self._exit_codes = {}
        self._desktop_update_pending = False
        self.config_errors = {}
        self.listener = None
        from core.paths import data_path
        from server.plugins.manager import PluginManager
        self.plugins = PluginManager(data_path('plugins').parent, self, profile_root=profiles_dir())

    def report_config_error(self, config, error):
        self.config_errors[config] = redact(error)
        self.hub.log(config, 3, error)

    def provide_config_scan(self):
        configs = scan_configs()
        for item in configs:
            if error := self.config_errors.get(item['dir']):
                item['error'] = error
        return configs

    def _usable_profile(self, config):
        path = config_path(config)
        if error := self.config_errors.get(config):
            raise ConfigFileError(error)
        return path

    def guard_write(self, handler):
        def guarded(*args):
            with self._control_lock:
                if self._desktop_update_pending:
                    raise RuntimeError('正在准备桌面更新，暂时不能修改配置或启动任务')
                return handler(*args)
        return guarded

    def desktop_update(self, action):
        with self._control_lock:
            if action == 'prepare':
                self._desktop_update_pending = True
                for config in list(self.threads):
                    self.stop(config)
            elif action == 'cancel':
                self._desktop_update_pending = False
            elif action != 'status':
                raise ValueError('更新操作不合法')
            running = [config for config in self.workers if self._busy(config)]
            return {'pending': self._desktop_update_pending, 'running': running,
                    'ready': self._desktop_update_pending and not running}

    def webui_get(self):
        from server.webui_settings import load_settings
        return {'saved': load_settings(), 'active': self.listener,
                'port_override': bool(os.environ.get('YAB_DESKTOP_PORT_OVERRIDE'))}

    def webui_save(self, params):
        from server.webui_settings import save_settings
        save_settings(params)
        return self.webui_get()

    # ---------- state helpers ----------

    def get_state(self, config):
        config_path(config, require_exists=False)
        with self._control_lock:
            return self.states.setdefault(config, {
                'running': False, 'button': '启动', 'current': '', 'waiting': [], 'runtime_device': None,
                'mode': None, 'run_id': None, 'started_at': None, 'ended_at': None, 'exit_code': None,
            }).copy()

    def _set_state(self, config, **patch):
        with self._control_lock:
            state = self.get_state(config)
            state.update(patch)
            self.states[config] = state
            self.hub.push(f'State:{config}', 'full', dict(state))

    def _busy(self, config):
        worker = self.workers.get(config)
        return (worker is not None and worker.is_alive()) or self.get_state(config)['running']

    # ---------- ocr ----------

    def init_ocr(self, ocr_needed):
        def _init():
            try:
                from main import Main
                self.main = Main(ocr_needed=ocr_needed)
                if not self.main.ready:
                    raise RuntimeError(self.main.init_error or '识别服务初始化失败')
                self.ocr_ready = True
                self.ocr_error = None
                self.hub.push('Meta', 'set', {'ocr_ready': True, 'ocr_error': None})
                self.hub.push_full('ConfigScan')
                if os.environ.get('YAB_DESKTOP_RECOVERY') != '1':
                    self._autostart()
            except Exception as e:
                self.ocr_ready = False
                self.ocr_error = redact(e)
                self.hub.log(None, 3, f'OCR init failed: {e}')
                self.hub.push('Meta', 'set', {'ocr_ready': False, 'ocr_error': self.ocr_error})

        threading.Thread(target=_init, daemon=True, name='baas-ocr-init').start()

    def _autostart(self):
        for item in scan_configs():
            try:
                from core.config.config_set import ConfigSet
                self._usable_profile(item['dir'])
                if ConfigSet(item['dir']).get('autostart'):
                    self.start(item['dir'])
            except Exception as e:
                self.hub.log(None, 3, f'autostart {item["dir"]} failed: {e}')

    # ---------- log / signal callbacks ----------

    def _on_log(self, config, level, message):
        self.hub.log(config, level, message)

    def _on_button(self, config, state):
        with self._control_lock:
            worker = self.workers.get(config)
            if state == '启动' and worker is not None and worker.is_alive():
                self._set_state(config, running=True, button='停止', current='正在停止', runtime_device=None)
            elif state == '停止':
                self._set_state(config, button=state, running=True)
            else:
                self._set_state(config, button=state, running=False, runtime_device=None)

    def _on_update(self, config, tasks):
        if config in self._exit_codes:
            return
        tasks = list(tasks)
        if tasks == ['暂无任务']:
            self._set_state(config, current='暂无任务', waiting=[])
        else:
            self._set_state(config, current=tasks[0] if tasks else '', waiting=tasks[1:])

    def _on_exit(self, config, code):
        with self._control_lock:
            if type(code) is not int or config not in self._stop_events or config in self._exit_codes:
                return
            self._exit_codes[config] = code
            self._on_button(config, '启动')
            self.hub.log(config, 1, '-- YAB Exited --')

    # ---------- script control ----------

    def _create_thread(self, config):
        from core.config.config_set import ConfigSet
        # a fresh Baas_thread per start, same as the old GUI (unique hash name)
        name = f'{config}-{time.time_ns()}'
        task = None

        def owned(handler):
            def emit(*args):
                with self._control_lock:
                    if task is not None and self.threads.get(config) is task:
                        handler(config, *args)
            return _Signal(emit)

        task = self.main.get_thread(
            ConfigSet(config), name=name,
            logger_signal=owned(self._on_log),
            button_signal=owned(self._on_button),
            update_signal=owned(self._on_update),
            exit_signal=owned(self._on_exit),
        )
        task.coupon_signal = owned(lambda name: self.hub.push_full(f'Panels:{name}'))
        return task

    def control(self, config, action, params):
        # Legacy UI commands are unconditional. Maintenance names the run under the launch lock.
        if not params:
            return self.start(config) if action == 'start' else self.stop(config)
        with self._control_lock:
            state = self.get_state(config)
            if (not state['run_id'] or state['run_id'] != params.get('run_id')
                    or state['mode'] != 'scheduler' or state['current'] == '正在停止'
                    or state['running'] != (action == 'stop')):
                raise ValueError('运行已变化')
            if action == 'stop':
                self.stop(config)
                return state['run_id']
            if self._busy(config) or state['exit_code'] != 130:
                raise ValueError('不能恢复此运行')
            self.start(config)
            return self.get_state(config)['run_id']

    def _finish(self, config, code):
        self._exit_codes.pop(config, None)
        self.threads.pop(config, None)
        self._stop_events.pop(config, None)
        self._set_state(config, running=False, button='启动', current='', waiting=[],
                        runtime_device=None, ended_at=time.time(), exit_code=code)
        run = self._shortcut_runs.get(threading.current_thread())
        if run and run.config == config and run.run_id == self.states[config]['run_id']:
            run.finished = True

    @staticmethod
    def shortcut_id(config):
        # A recreated directory must not inherit the old binding, even after a restart.
        path = config_path(config)
        if path != profiles_dir().resolve() / config or path.name != config:
            raise ValueError('无效的配置目录')
        info = path.stat()
        if not info.st_ino:
            raise ValueError('无法确定配置目录')
        birth = getattr(info, 'st_birthtime_ns', info.st_ctime_ns if os.name == 'nt' else 0)
        return f'{info.st_dev:x}.{info.st_ino:x}.{birth:x}'

    def shortcut_profiles(self):
        profiles = {}
        for name in os.listdir(profiles_dir()):
            try:
                if (profiles_dir() / name).is_file():
                    continue
                profiles[name] = self.shortcut_id(name)
            except (OSError, ValueError):
                # Presence without a verified identity suspends a binding. Only
                # absence from a successful listing confirms directory removal.
                profiles[name] = None
        return profiles

    def settle_shortcut(self, config, sequence):
        # Waiting for this lock also waits for any accepted start/stop to finish.
        # If a timed-out request arrives later, its sequence is already consumed.
        with self._control_lock:
            self._shortcut_sequences[config] = max(sequence, self._shortcut_sequences.get(config, 0))

    def toggle_shortcut(self, config, identity, sequence=None, key=None):
        with self._control_lock:
            if sequence is not None:
                if sequence <= self._shortcut_sequences.get(config, 0):
                    raise ValueError('快捷键请求已失效')
                self._shortcut_sequences[config] = sequence
            if not identity or self.shortcut_id(config) != identity or self._desktop_update_pending:
                raise ValueError('配置已变更')
            # A stop acknowledgement is not proof of exit. Only the original
            # worker can mark its run finished; it must also have returned.
            for worker, run in list(self._shortcut_runs.items()):
                if run.finished and not worker.is_alive():
                    del self._shortcut_runs[worker]
                elif key in run.keys and (run.stopping or run.finished or not worker.is_alive()
                                          or self.get_state(run.config)['run_id'] != run.run_id):
                    return False
            state = self.get_state(config)
            if self._busy(config):
                if (not state['running'] or state['mode'] != 'scheduler'
                        or state['current'] == '正在停止' or config in self._exit_codes):
                    raise ValueError('配置正在执行单次任务或退出')
                if key:
                    worker = self.workers.get(config)
                    if not worker or not state['run_id'] or not worker.is_alive():
                        raise ValueError('无法确认运行状态')
                    run = self._shortcut_runs.setdefault(worker, _ShortcutRun(config, state['run_id'], set()))
                    run.keys.add(key)
                self.stop(config)
            else:
                self.start(config)
                if key:
                    # The launch lock also prevents the worker finishing before
                    # its identity has been recorded for other stop entry points.
                    self._shortcut_runs[self.workers[config]] = _ShortcutRun(
                        config, self.get_state(config)['run_id'], {key})

    def start(self, config):
        return self._launch(config)

    def _launch(self, config, task=None, *, plugin=None):
        self._usable_profile(config)
        if not self.ocr_ready:
            raise RuntimeError('OCR 尚未初始化完成，请稍候')
        with self._control_lock:
            if self._desktop_update_pending:
                raise RuntimeError('正在准备桌面更新，暂时不能启动任务')
            if self._busy(config):
                if task is not None:
                    raise ValueError('配置正在运行，请先停止')
                return
            self._set_state(config, running=True, button='停止', current='初始化', waiting=[],
                            runtime_device=None, mode='scheduler' if task is None else 'single',
                            run_id=uuid4().hex, started_at=time.time(), ended_at=None, exit_code=None)
            try:
                t = self._create_thread(config)
                cancelled = threading.Event()
                args = (config, t, task, cancelled)
                if plugin is not None:
                    args += (plugin,)
                worker = threading.Thread(target=self._run, args=args,
                                          daemon=True, name=f'baas-{config}')
                self.threads[config] = t
                self.workers[config] = worker
                self._stop_events[config] = cancelled
                worker.start()
            except Exception:
                self._finish(config, 1)
                self.workers.pop(config, None)
                raise

            if plugin is not None:
                return worker

    def _run(self, config, t, task, cancelled, plugin=None):
        result = error = None
        initialized = False
        confirmed = None

        def record_failure(exc):
            nonlocal error
            error = exc
            with self._control_lock:
                if self.threads.get(config) is t:
                    self._exit_codes.setdefault(config, 1)

        def report_device(serial):
            nonlocal confirmed
            with self._control_lock:
                if self.threads.get(config) is not t or cancelled.is_set():
                    return
                state = self.get_state(config)
                if state['current'] == '正在停止' or not state['running']:
                    return
                confirmed = serial
                if initialized and state['runtime_device'] != serial:
                    self._set_state(config, runtime_device=serial)

        try:
            t.device_signal = _Signal(report_device)
            if cancelled.is_set():
                return
            if not t.init_all_data():
                record_failure(RuntimeError('设备初始化失败'))
                self.hub.log(config, 3, 'Initialization Failed')
                return
            with self._control_lock:
                if self.threads.get(config) is not t:
                    return
                initialized = True
                report_device(confirmed)
                if task is not None and not cancelled.is_set():
                    self._set_state(config, current=task)
            if cancelled.is_set():
                t.send('stop')
                return
            if plugin is not None:
                handler, _ = plugin
                result = handler(t)
            elif task is None:
                self.hub.log(config, 1, 'Starting YAB...')
                t.send('start')
            else:
                self.hub.log(config, 1, f'Run task: {task}')
                if t.send('solve', task) is False:
                    record_failure(RuntimeError('单次任务未完成'))
        except Exception as e:
            record_failure(e)
            self.hub.log(config, 3, f'Script error: {e}')
        finally:
            with self._control_lock:
                if self.threads.get(config) is t:
                    # Preserve the first exit or stop result until the worker has finished.
                    self._finish(config, self._exit_codes.get(config, 0))
            if plugin is not None:
                _, outcome = plugin
                if cancelled.is_set():
                    outcome.cancel()
                elif error is not None:
                    outcome.set_exception(error)
                else:
                    outcome.set_result(result)

    def stop(self, config):
        config_path(config)
        with self._control_lock:
            # Panel, numbered control and shortcut stops share this path.
            # Protect both the launch key and any distinct stop key, even if
            # notifying the worker raises or its public status is incomplete.
            run = self._shortcut_runs.get(self.workers.get(config))
            if run:
                run.stopping = True
            t = self.threads.get(config)
            cancelled = self._stop_events.get(config)
            if cancelled is not None:
                self._exit_codes.setdefault(config, 130)
                cancelled.set()
            if t is not None:
                self._set_state(config, running=True, button='停止', current='正在停止', runtime_device=None)
                t.send('stop')
                self.hub.log(config, 1, 'Stop requested by user')

    def run_task(self, config, task):
        if not isinstance(task, str) or not task.strip():
            raise ValueError('单次任务名称不能为空')
        return self._launch(config, task)

    # ---------- plugin actions ----------

    async def run_plugin_device_task(self, config_id: str, task_name: str, set_log=None):
        """Run an allowed task and follow the exact owned thread until it exits."""
        from server.plugins.errors import PluginError
        from server.plugins.schema import DEVICE_TASKS

        if task_name not in DEVICE_TASKS:
            raise PluginError("UNSUPPORTED_TASK", "Device task is not supported by the plugin host.")
        return await self._run_plugin_owned_task(config_id, task_name, handler=lambda worker: worker.send("solve", task_name))

    async def run_plugin_automation(self, config_id: str, plugin_id: str, action_id: str, settings: dict, set_log=None, *, inputs=None):
        from server.plugins.automation import (
            AUTO_PUSH_STAGE_KEYS, HOST_ACTIONS, run_auto_push, run_hoard, scan_hoard_mail, validate_auto_settings,
        )
        from server.plugins.hoard_plan import build_hoard_plan, public_hoard_plan
        from server.plugins.errors import require
        require(action_id in HOST_ACTIONS.get(plugin_id, ()), "UNSUPPORTED_AUTOMATION", "Host automation is not supported.")
        if plugin_id == "baas.hoard-ap":
            if action_id == "plan":
                return public_hoard_plan(build_hoard_plan(settings, mailbox_snapshot=(inputs or {}).get("mailbox_snapshot")))
            if action_id == "scan_mail":
                # Scanning has no target-time prerequisite, but is a real device
                # operation and acquires precisely the same ownership gate.
                handler = lambda baas: scan_hoard_mail(baas, settings)
            else:
                plan = build_hoard_plan({**settings, "mail": []})
                require(plan["executable"], "MANUAL_STEP_REQUIRED", "Complete the explicitly manual premium purchases before starting.")
                # Client snapshots are forecasts only. The executor scans again.
                handler = lambda baas: run_hoard(baas, settings)
        else:
            stage_key = AUTO_PUSH_STAGE_KEYS.get(action_id)
            if stage_key is not None and inputs and stage_key in inputs:
                settings = {**settings, stage_key: inputs[stage_key]}
            validate_auto_settings(settings, action_id)
            handler = lambda baas: run_auto_push(baas, action_id, settings)
        return await self._run_plugin_owned_task(config_id, plugin_id + ":" + action_id, handler=handler)


    async def _run_plugin_owned_task(self, config_id, task_name, *, handler):
        from server.plugins.errors import PluginError
        outcome = concurrent.futures.Future()
        with self._control_lock:
            if self._busy(config_id):
                raise PluginError('DEVICE_BUSY', '配置正在运行，请先停止')
            owner = self._launch(config_id, task_name, plugin=(handler, outcome))
        future = asyncio.wrap_future(outcome)
        try:
            result = await asyncio.shield(future)
        except asyncio.CancelledError:
            with self._control_lock:
                if self.workers.get(config_id) is owner and owner.is_alive():
                    self.stop(config_id)
            await asyncio.gather(future, return_exceptions=True)
            raise
        if result is False or result is None:
            raise PluginError('DEVICE_TASK_FAILED', '设备任务未完成')
        return result if isinstance(result, dict) else {'task': task_name, 'completed': True}

    # ---------- config management ----------

    def push_test(self, config, params):
        from core.push_config import validate_channels
        from core.push_onepush import send_channel
        self._usable_profile(config)
        channel = params.get('channel')
        validate_channels([channel], require_complete=True)
        return send_channel(channel, 'YAB 通知测试', '收到这条消息，说明推送渠道配置成功。')

    def config_set(self, config, params):
        if params['key'] == 'name':
            return self.config_rename(config, params['value'], params.get('revision'))
        return self.config_set_fields(config, {'revision': params.get('revision'), 'values': {params['key']: params['value']}})

    def config_set_fields(self, config, params):
        values = params.get('values')
        if not isinstance(values, dict) or not values or 'name' in values:
            raise ValueError('无效的配置修改')
        if {'unfinished_normal_tasks', 'unfinished_hard_tasks'} & values.keys():
            raise ValueError('扫荡待办由任务维护，请修改扫荡配置。')
        for key in ('mainlinePriority', 'hardPriority'):
            if key in values:
                if len(values) != 1:
                    raise ValueError('请单独保存扫荡配置。')
                return self.set_sweep(config, {'key': key, 'value': values[key], 'revision': params.get('revision')})
        return self._write_fields(config, values, params.get('revision'))

    def _write_fields(self, config, values, expected):
        from core.config.config_set import ConfigSet
        with self._control_lock, config_lock:
            self._usable_profile(config)
            try:
                if not isinstance(expected, str) or not expected:
                    raise RevisionConflict()
                written = ConfigSet(config).set_fields(values, expected=expected)
                snapshot = self.provide_config_arg(config)
                if snapshot['_revision'] != written:
                    raise RevisionConflict()
            except RevisionConflict:
                return {'type': 'conflict', 'snapshot': self.provide_config_arg(config)}
            if 'name' in values:
                self.hub.push_full('ConfigScan')
            self.hub.push_full(f'ConfigArg:{config}')
            if 'server' in values:
                self.hub.push_full(f'Panels:{config}')
            return {'type': 'ack', 'snapshot': snapshot}

    @staticmethod
    def _preserve_legacy_logs(path):
        # Older source builds wrote logs inside the profile named "logs".
        if path.name.casefold() != 'logs' or path.parent != Path('config').resolve():
            return
        archive = Path('logs/legacy') / uuid4().hex
        for file in path.iterdir():
            if not re.fullmatch(r'yab-(?:system|desktop|tasks)(?:\.[1-9])?\.jsonl', file.name):
                continue
            if (archive.parent.resolve() != Path.cwd() / 'logs/legacy' or file.is_symlink()
                    or not file.is_file() or file.stat().st_nlink != 1):
                raise ValueError('历史日志归档目录不可用')
            archive.mkdir(mode=0o700, parents=True, exist_ok=True)
            file.rename(archive / file.name)

    def config_add(self, name):
        from core.config.config_init import check_config
        from core.config.config_set import ConfigSet
        path = config_path(name, require_exists=False)
        if path.exists():
            if (not path.is_dir() or name.casefold() != 'logs' or path.name != name
                    or path.parent != Path('config').resolve() or (path / 'config.json').exists()):
                raise ValueError(f'Config already exists: {name}')
            self._preserve_legacy_logs(path)
            if any(path.iterdir()):
                raise ValueError(f'Config already exists: {name}')
        check_config([name])
        ConfigSet(name).set('name', name)
        self.hub.push_full('ConfigScan')

    def config_delete(self, name):
        path = self._usable_profile(name)
        with self._control_lock:
            if name.casefold() == 'default_config':
                raise ValueError('default_config 不允许删除')
            if self._busy(name) or self.plugins.active_jobs(name):
                raise ValueError('配置正在运行，请先停止')
            self._preserve_legacy_logs(path)
            shutil.rmtree(path)
            self.hub.push_full('ConfigScan')

    def config_rename(self, config, new_name, revision=None):
        self._usable_profile(config)
        if not isinstance(new_name, str) or not new_name.strip():
            raise ValueError('名称不能为空')
        return self._write_fields(config, {'name': new_name.strip()}, revision)

    # ---------- topic providers ----------

    ASSET_KEYS = ['ap', 'creditpoints', 'pyroxene', 'tactical_challenge_coin', 'bounty_coin', '_pass']

    def provide_assets(self, config):
        from core.config.config_set import ConfigSet
        self._usable_profile(config)
        cs = ConfigSet(config)
        res = {key: cs.get(key) for key in self.ASSET_KEYS}
        holding = cs.get('create_item_holding_quantity') or {}
        res['Keystone-Piece'] = holding.get('Keystone-Piece')
        res['Keystone'] = holding.get('Keystone')
        return res

    def set_sweep(self, config, params):
        """Set mainlinePriority / hardPriority and refresh the companion
        unfinished task lists, replicating the old GUI panel logic."""
        from module.explore_tasks.sweep_task import read_task, sweep_limit
        self._usable_profile(config)
        key = params.get('key')
        if key not in ('mainlinePriority', 'hardPriority'):
            raise ValueError('invalid sweep key')
        is_normal = key == 'mainlinePriority'
        raw = str(params.get('value', ''))
        content = raw.replace(' ', '').replace('，', ',')
        companion = 'unfinished_normal_tasks' if is_normal else 'unfinished_hard_tasks'
        from core.config.config_set import ConfigSet
        cs = ConfigSet(config)
        maximum = sweep_limit(cs.static_config, is_normal)
        tasks = [list(read_task(item, is_normal, maximum)) for item in content.split(',')] if content else []
        return self._write_fields(config, {key: content, companion: tasks}, params.get('revision'))

    def provide_config_arg(self, config):
        from core.config.config_set import ConfigSet
        self._usable_profile(config)
        cs = ConfigSet(config)
        from core.config.shop_config import SHOPS, needs_review
        data = {**asdict(cs.config), '_revision': cs.revision}
        for key, (_, table) in SHOPS.items():
            if needs_review(cs.config, key, getattr(cs.static_config, table)[cs.server_mode]):
                data[key + 'NeedsReview'] = True
        return data

    def provide_event_config(self, config):
        folder = self._usable_profile(config)
        with config_lock:
            read_main_config(folder / 'config.json')
            events, _ = read_events(folder / 'event.json')
        return [dict(event, _revision=self._event_revision(config, event))
                for event in events if event['func_name'] in KNOWN_EVENTS]

    @staticmethod
    def _event_revision(config, event):
        payload = json.dumps([config, event], sort_keys=True, separators=(',', ':'))
        return hashlib.sha256(payload.encode()).hexdigest()

    def _write_events(self, config, edit):
        path = self._usable_profile(config) / 'event.json'
        try:
            update_events(path, lambda events: edit(path, events), guard_file=True)
        except RevisionConflict:
            result = {'conflict': self.provide_event_config(config)}
        else:
            result = None
        self.hub.push_full(f'EventConfig:{config}')
        return result

    # ---------- event rpcs ----------

    def event_set(self, config, params):
        func_name = params['func_name']
        patch = params.get('patch', {})
        if (not isinstance(func_name, str) or func_name not in KNOWN_EVENTS
                or not isinstance(patch, dict) or patch.keys() - EVENT_SETTINGS):
            raise ValueError('调度任务或设置字段不合法')

        def edit(path, events):
            for event in events:
                if event['func_name'] == func_name:
                    if params.get('revision') != self._event_revision(config, event):
                        raise RevisionConflict('调度任务已变化')
                    updated = {**event, **patch}
                    validate_event_settings(path, updated)
                    if updated == event:
                        return False
                    event.update(patch)
                    return True
            raise ValueError('调度任务不存在')

        return self._write_events(config, edit)

    def event_enable_all(self, config, params):
        enabled = params.get('enabled', True)
        if type(enabled) is not bool:
            raise ValueError('调度任务启用状态不合法')
        return self._set_all_events(config, params, 'enabled', enabled)

    def event_refresh_all(self, config, params):
        return self._set_all_events(config, params, 'next_tick', int(time.time()))

    def _set_all_events(self, config, params, key, value):
        def edit(_path, events):
            current = {event['func_name']: self._event_revision(config, event)
                       for event in events if event['func_name'] in KNOWN_EVENTS}
            if params.get('revisions') != current:
                raise RevisionConflict('调度任务已变化')
            changed = False
            for event in events:
                if event['func_name'] in current and event[key] != value:
                    event[key] = value
                    changed = True
            return changed

        return self._write_events(config, edit)

    # ---------- panels / assets ----------

    def mark_coupon(self, config, params):
        folder = self._usable_profile(config)
        if self._busy(config):
            raise ValueError('配置正在运行，请先停止')
        coupons.mark(folder, params.get('code'), params.get('redeemed'))
        self.hub.push_full(f'Panels:{config}')

    def provide_panels(self, config):
        from server.panels import resolve_schema, switch_cards
        from core.config.config_set import ConfigSet
        self._usable_profile(config)
        cs = ConfigSet(config)
        result = {'panels': resolve_schema(cs), 'cards': switch_cards()}
        result['couponReceipts'] = coupons.receipts(cs.config_dir)
        result['couponAndroid'] = cs.server_mode == 'Global' and cs.config.server != 'Steam国际服'
        activity = cs.static_config.current_game_activity.get(cs.server_mode)
        if activity:
            stages = Path('src/explore_task_data/activities') / f'{activity}.json'
            result['activity'] = {'server': cs.server_mode, 'id': activity, 'revision': _revision_of(stages)}
        return result

    # ---------- update settings (setup.toml) ----------

    UPDATE_KEYS = {
        'repo_url_http': 'URLs.REPO_URL_HTTP',
        'get_remote_sha_method': 'General.get_remote_sha_method',
    }

    REPO_URL_CHECK_UPDATE_METHOD = {
        'https://github.com/pur1fying/blue_archive_auto_script.git': 'github',
        'https://gitee.com/pur1fy/blue_archive_auto_script.git': 'gitee',
        'https://gitcode.com/m0_74686738/blue_archive_auto_script.git': 'gitcode',
        'https://e.coding.net/g-jbio0266/baas/blue_archive_auto_script.git': 'tencent_c_coding',
    }

    UPDATE_SHA_METHODS = frozenset(('', *REPO_URL_CHECK_UPDATE_METHOD.values()))

    def _toml_config(self):
        path = './setup.toml'
        if not os.path.exists(path):
            return None
        from deploy.installer.toml_config import TOML_Config
        return TOML_Config(path)

    def update_get(self, _params):
        from core.distribution import project_metadata

        cfg = self._toml_config()
        info = {
            'has_setup_toml': cfg is not None,
            'current_version': get_version(),
            'upstream': project_metadata().get('tool', {}).get('yab', {}).get('upstream'),
        }
        if cfg is not None:
            info.update({
                'repo_url_http': cfg.get('URLs.REPO_URL_HTTP', ''),
                'get_remote_sha_method': cfg.get('General.get_remote_sha_method', ''),
            })
            if info['get_remote_sha_method'] not in self.UPDATE_SHA_METHODS:
                info['get_remote_sha_method'] = ''
        return info

    def update_save(self, params):
        cfg = self._toml_config()
        if cfg is None:
            raise ValueError('未找到 setup.toml（非完整发行包环境，更新设置不可用）')
        patch = params.get('patch', {})
        if not isinstance(patch, dict):
            raise ValueError('更新设置必须是对象')
        for name, value in patch.items():
            if name not in self.UPDATE_KEYS:
                raise ValueError(f'不允许修改: {name}')
            if not isinstance(value, str):
                raise ValueError(f'更新设置必须是字符串: {name}')
            if name == 'get_remote_sha_method' and value not in self.UPDATE_SHA_METHODS:
                raise ValueError('不支持的提交查询方式')
        for name, value in patch.items():
            cfg.set_and_save(self.UPDATE_KEYS[name], value)
        return self.update_get({})

    def sha_test(self, params):
        url = params.get('repo_url_http', '')
        method_name = self.REPO_URL_CHECK_UPDATE_METHOD.get(url)
        if not method_name:
            raise ValueError('未知仓库地址，请先选择 Git 更新仓库')
        from deploy.installer.const import get_remote_sha_methods, GetShaMethod
        conf = next((c for c in get_remote_sha_methods if c['name'] == method_name), None)
        if conf is None:
            raise ValueError(f'未找到更新方式配置: {method_name}')
        t0 = time.time()
        if conf['method'] == GetShaMethod.GITHUB_API:
            ok, sha = self._github_api_get_latest_sha(conf)
        else:
            ok, sha = self._dulwich_get_latest_sha(conf)
        return {'ok': ok, 'sha': sha, 'elapsed': round(time.time() - t0, 2)}

    @staticmethod
    def _github_api_get_latest_sha(conf):
        try:
            import requests
            url = f"https://api.github.com/repos/{conf['owner']}/{conf['repo']}/branches/{conf['branch']}"
            resp = requests.get(url, timeout=3.0)
            resp.raise_for_status()
            return True, resp.json().get('commit', {}).get('sha')
        except Exception as e:
            return False, str(e)

    @staticmethod
    def _dulwich_get_latest_sha(conf):
        try:
            import binascii
            import dulwich.porcelain
            remote_refs = dulwich.porcelain.ls_remote(conf['url'])
            for ref_name, sha in remote_refs.items():
                name = ref_name.decode('utf-8') if isinstance(ref_name, bytes) else ref_name
                if name.endswith('refs/heads/' + str(conf['branch'])) or name == str(conf['branch']):
                    raw = sha[:20] if len(sha) > 20 else sha
                    return True, binascii.hexlify(raw).decode('utf-8')
            return False, f'branch not found: {conf["branch"]}'
        except Exception as e:
            return False, str(e)

    # ---------- help documents ----------

    def help_list(self, _params):
        base = Path('src/descriptions')
        if not base.is_dir():
            return []
        res = []
        for lang in sorted(os.listdir(base)):
            lang_dir = base / lang
            if lang_dir.is_dir() and not lang_dir.is_symlink():
                revisions = {file.name: revision for file in sorted(lang_dir.glob('*.html'))
                             if file.is_file() and not file.is_symlink() and (revision := _revision_of(file))}
                res.append({'lang': lang, 'files': list(revisions), 'revisions': revisions})
        return res

    def help_content(self, params):
        base = Path('src/descriptions').resolve()
        lang = str(params.get('lang', ''))
        name = str(params.get('name', ''))
        if not lang or not name or '/' in name or '\\' in name or '..' in name or not name.endswith('.html'):
            raise ValueError('非法的文档路径')
        path = (base / lang / name).resolve()
        if path.parent != (base / lang).resolve() or not path.is_file():
            raise ValueError('文档不存在')
        return {'lang': lang, 'name': name, 'html': path.read_text(encoding='utf-8', errors='replace')}
