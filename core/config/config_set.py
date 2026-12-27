import json
import os
from copy import copy, deepcopy
from dataclasses import asdict, fields
from pathlib import Path

from core.config.config_io import (
    PROFILE_SCHEMA_VERSION,
    ConfigFileError,
    backup_migration,
    config_lock,
    check_revision,
    revision,
    RevisionConflict,
    read_main_config,
    replace_json,
    schema_version,
)
from core.config.default_config import DEFAULT_CONFIG
from core.config.generated_static_config import StaticConfig
from core.config.generated_user_config import Config
from core.config.lesson import LESSON_FIELDS, initialize_lesson_catalog, lesson_catalog, lesson_needs_review
from core.config.shop_config import (
    SHOPS, needs_review, prepare_shop, validate_selection,
    remap_tactical_shop_list,
)
from core.paths import profiles_dir

CONFIG_FIELDS = {field.name for field in fields(Config)}
CONFIG_DEFAULTS = json.loads(DEFAULT_CONFIG)
CREATE_PRIORITY_FIELDS = ('createPriority_phase1', 'createPriority_phase2', 'createPriority_phase3')


def fill_defaults(data, defaults):
    for key, value in defaults.items():
        if key not in data:
            data[key] = deepcopy(value)
        elif isinstance(data[key], dict) and isinstance(value, dict):
            fill_defaults(data[key], value)


def migrate_v0_to_v1(data):
    from core.push_config import legacy_channels

    channels = data['push_onepush'] if 'push_onepush' in data else legacy_channels(data)
    return {**data, 'push_onepush': channels, 'schemaVersion': 1}


MIGRATIONS = (migrate_v0_to_v1,)


def prepare_config(path, original, prices, common_prices, regions):
    version = schema_version(path, original)
    data = deepcopy(original)
    for migrate in MIGRATIONS[version:PROFILE_SCHEMA_VERSION]:
        data = migrate(data)

    # Older templates used strings while the task and web editor saved lists.
    for key in CREATE_PRIORITY_FIELDS:
        value = data.get(key)
        if isinstance(value, str):
            data[key] = [value] if value else []
    fill_defaults(data, CONFIG_DEFAULTS)
    for key, default in CONFIG_DEFAULTS.items():
        if key in LESSON_FIELDS:  # Keep incomplete rows available for explicit review in the editor.
            continue
        value = data[key]
        if (isinstance(default, (list, dict)) or isinstance(value, (list, dict))) and type(value) is not type(default):
            raise ConfigFileError(f'配置字段 {key} 的结构不兼容：{path}。请检查文件，或从备份恢复。')

    server = ConfigSet.get_server_mode(data['server'])
    if server is None:
        raise ConfigFileError(f'无法识别配置中的游戏服务器：{path}。请检查文件，或使用支持该服务器的版本。')
    initialize_lesson_catalog(data, lesson_catalog(regions, server))
    prepare_shop(data, 'TacticalChallengeShopList', server, prices[server])
    prepare_shop(data, 'CommonShopList', server, common_prices[server])
    return data


def _count_types_changed(before, after):
    # Python considers False == 0 and 1.0 == 1, but only integer counts are valid.
    old, new = before.get('lesson_times'), after.get('lesson_times')
    return isinstance(old, list) and isinstance(new, list) and any(
        type(a) is not type(b) for a, b in zip(old, new)
    )


def _apply_edits(data, before, after):
    for key, value in after.items():
        previous = before.get(key)
        if isinstance(previous, dict) and isinstance(value, dict) and isinstance(data.get(key), dict):
            _apply_edits(data[key], previous, value)
        elif key not in before or value != previous or type(value) is not type(previous):
            data[key] = value


class ConfigSet:
    static_config: StaticConfig = None

    def __init__(self, config_dir):
        # change happens in self.config ( dataclass )
        # save change : dataclass --> dict --> json_str
        super().__init__()
        if ConfigSet.static_config is None:
            ConfigSet._init_static_config()
        self.config: Config
        self.config_dir = None
        if os.path.exists(profiles_dir() / config_dir / 'config.json'):
            self.config_dir = os.path.abspath(profiles_dir() / config_dir)
        elif os.path.exists(f'{config_dir}/config.json'):  # absolute path
            self.config_dir = config_dir
        else:
            raise FileNotFoundError(f'{profiles_dir() / config_dir / "config.json"} not found')
        self._path = Path(self.config_dir) / 'config.json'
        self._init_config()
        self.window = None
        self.main_thread = None
        self.signals = {}

    @staticmethod
    def _init_static_config():
        with open(profiles_dir() / 'static.json', 'r', encoding='utf-8') as f:
            data = json.load(f)
            ConfigSet.static_config = StaticConfig(**data)

    def _init_config(self):
        with config_lock:
            original, raw, _ = read_main_config(self._path)
            self.revision = revision(self._path, raw, self._path.stat())
        data = prepare_config(self._path, original, self.static_config.tactical_challenge_shop_price_list,
                              self.static_config.common_shop_price_list, self.static_config.lesson_region_name)
        self.config = Config(**{key: data[key] for key in CONFIG_FIELDS})
        self._loaded = asdict(self.config)
        self.server_mode = self.get_server_mode(self.config.server)

    @staticmethod
    def get_server_mode(server):
        if server in ['官服', 'B服']:
            return 'CN'
        if server in ['国际服', '国际服青少年', '韩国ONE', 'Steam国际服']:
            return 'Global'
        if server in ['日服', '日服PC端']:
            return 'JP'

    def read_snapshot(self):
        snapshot = copy(self)
        snapshot._init_config()
        return snapshot.config

    def get(self, key, default=None):
        self._init_config()
        return getattr(self.config, key, default)

    def has(self, key):
        self._init_config()
        return hasattr(self.config, key)

    def set(self, key, value):
        self.set_fields({key: value})

    def set_fields(self, values, *, expected=None):
        with config_lock:
            # Publish the edited snapshot only after replacement and revision checks succeed.
            candidate = copy(self)
            candidate._init_config()
            if expected is not None and candidate.revision != expected:
                raise RevisionConflict()
            for key, value in values.items():
                if key not in CONFIG_FIELDS:
                    raise ValueError(f'未知的配置字段：{key}')
                candidate._set(key, deepcopy(value))
            if LESSON_FIELDS.intersection(values):
                current = lesson_catalog(self.static_config.lesson_region_name, candidate.server_mode)
                if not LESSON_FIELDS.issubset(values) or lesson_needs_review(
                    values['lesson_region_catalog'], values['lesson_times'],
                    values['lesson_each_region_object_priority'], current,
                ):
                    raise ValueError('请核对日程区域、次数和等级后一起保存。')
            written = candidate.save(expected=expected)
            self.config = candidate.config
            self.server_mode = candidate.server_mode
            self._loaded = candidate._loaded
            self.revision = written
            return written

    def _set(self, key, value):
        prices = self.static_config.tactical_challenge_shop_price_list
        if key == 'push_onepush':
            from core.push_config import validate_channels
            value = validate_channels(value)
        elif key in SHOPS:
            catalog, table = SHOPS[key]
            rows = getattr(self.static_config, table)[self.server_mode]
            validate_selection(value, rows)
            if any(value) and needs_review(self.config, key, rows):
                raise ValueError('商品目录已变化，请先清空旧勾选，再重新选择。')
            setattr(self.config, catalog, deepcopy(rows) if any(value) else [])
        elif key in {catalog for catalog, _ in SHOPS.values()}:
            raise ValueError('商品目录随勾选保存，不能单独修改。')
        elif key == 'server':
            server = self.get_server_mode(value)
            if server is None:
                raise ValueError('未知的游戏服务器')
            if server != self.server_mode:
                if needs_review(self.config, 'TacticalChallengeShopList', prices[self.server_mode]):
                    raise ValueError('切换区服前请先清空竞技场商店旧勾选。')
                self.config.TacticalChallengeShopList = remap_tactical_shop_list(
                    self.config.TacticalChallengeShopList, prices[self.server_mode], prices[server]
                )
                self.config.TacticalChallengeShopCatalog = (
                    deepcopy(prices[server]) if any(self.config.TacticalChallengeShopList) else []
                )
                self.server_mode = server
        setattr(self.config, key, value)

    def update(self, key, value):
        self.set(key, value)

    def save(self, *, expected=None):
        with config_lock:
            original, raw, version = read_main_config(self._path)
            if expected is not None and revision(self._path, raw, self._path.stat()) != expected:
                raise RevisionConflict()
            prices = self.static_config.tactical_challenge_shop_price_list
            regions = self.static_config.lesson_region_name
            data = prepare_config(self._path, original, prices, self.static_config.common_shop_price_list, regions)
            edited = asdict(self.config)
            migrated = data != original
            _apply_edits(data, self._loaded, edited)
            if _count_types_changed(self._loaded, edited):
                data['lesson_times'] = edited['lesson_times']
            # Check the result before copying or replacing any file.
            data = prepare_config(self._path, data, prices, self.static_config.common_shop_price_list, regions)
            if data != original or _count_types_changed(original, data):
                if migrated:
                    backup_migration(self._path, raw, version)
                expected = replace_json(self._path, data, indent=4, expected=expected)
            check_revision(self._path, expected)
            self._loaded = edited
            return expected

    def __getitem__(self, item: str):
        return self.get(item)

    def add_signal(self, key, signal):
        self.signals[key] = signal

    def get_signal(self, key):
        return self.signals.get(key)

    def get_signals(self):
        return self.signals

    def set_window(self, window):
        self.window = window

    def get_window(self):
        return self.window

    def set_main_thread(self, thread):
        self.main_thread = thread

    def get_main_thread(self):
        return self.main_thread
