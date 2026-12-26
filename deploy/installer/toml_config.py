import os
import stat
from pathlib import Path
from tempfile import NamedTemporaryFile

import tomli_w

try:
    import tomllib
except ModuleNotFoundError:
    import tomli as tomllib


class TOML_Config:
    def __init__(self, config_path):
        if os.path.exists(config_path):
            self.config_path = config_path
        else:
            raise FileNotFoundError(f"TOML File [ '{config_path}' ] does not exist.")
        self.config = None
        self._init_config()
        self.signals = None

    def _init_config(self):
        with open(self.config_path, 'rb') as f:
            self.config = tomllib.load(f)

    def get(self, key, default=None):
        keys = key.split('.')
        current = self.config
        for key in keys:
            if isinstance(current, dict) and key in current:
                current = current[key]
            else:
                return default
        return current

    def set(self, key, value):
        keys = key.split('.')
        current = self.config
        for key in keys[:-1]:
            if key not in current:
                current[key] = {}
            current = current[key]
        current[keys[-1]] = value

    def contains(self, key):
        keys = key.split('.')
        current = self.config
        for key in keys:
            if isinstance(current, dict) and key in current:
                current = current[key]
            else:
                return False
        return True

    def set_and_save(self, key, value):
        self.set(key, value)
        self.save()

    def delete(self, key):
        keys = key.split('.')
        current = self.config

        for key in keys[:-1]:
            if key in current:
                current = current[key]
            else:
                return False

        final_key = keys[-1]
        if final_key in current:
            del current[final_key]
        return True

    def save(self):
        # Serialize before opening anything. On write/replace failure keep the original.
        content = tomli_w.dumps(self.config).encode("utf-8")
        path = Path(self.config_path).resolve()
        mode = stat.S_IMODE(path.stat().st_mode)
        with NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False) as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(stream.name, mode)
        os.replace(stream.name, path)

    def add_signal(self, key, signal):
        self.signals[key] = signal

    def get_signal(self, key):
        return self.signals.get(key)

    def get_signals(self):
        return self.signals

    def set_signals(self, signals):
        self.signals = signals
