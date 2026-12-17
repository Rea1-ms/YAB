"""Identify source distributions without relying on a frozen executable."""

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def project_metadata():
    try:
        import tomllib
    except ImportError:
        import tomli as tomllib
    try:
        with (ROOT / 'pyproject.toml').open('rb') as stream:
            return tomllib.load(stream)
    except (OSError, ValueError):
        return {}


def is_distribution(root=None):
    root = Path(root) if root is not None else ROOT
    if getattr(sys, 'frozen', False) or (root / 'distribution.json').is_file():
        return True
    # A missing marker must not turn an installed application into a source
    # checkout. Also cover a direct backend launch without its desktop shell.
    ocr = root / 'core/ocr/baas_ocr_client/bin'
    if (os.environ.get('YAB_OFFLINE_DISTRIBUTION') == '1'
            or (root.parent / 'bundle.json').is_file()
            or (ocr / 'ocr-files.json').is_file()
            or ((root / 'webapp/dist/index.html').is_file() and ocr.is_dir()
                and not (root / 'webapp/package.json').is_file())):
        raise RuntimeError('发行包缺少发行标记，请重新获取完整发行包')
    return False


def distribution_version():
    try:
        return str(json.loads((ROOT / 'distribution.json').read_text(encoding='utf-8'))['version'])
    except (OSError, ValueError, KeyError, TypeError):
        return None
