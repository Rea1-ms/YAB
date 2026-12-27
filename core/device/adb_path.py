"""Locate adb for macOS apps launched with a minimal PATH."""

import os
import posixpath
import shutil
import sys


def _macos_adb_candidates():
    yield '/opt/homebrew/bin/adb'
    yield '/usr/local/bin/adb'
    for key in ('ANDROID_HOME', 'ANDROID_SDK_ROOT'):
        sdk = os.getenv(key)
        if sdk:
            yield posixpath.join(posixpath.expanduser(sdk), 'platform-tools/adb')
    home = posixpath.expanduser('~')
    yield posixpath.join(home, 'Library/Android/sdk/platform-tools/adb')
    for root in ('/Applications', posixpath.join(home, 'Applications')):
        for app in ('MuMuPlayer.app', 'MuMuPlayerPro.app'):
            base = posixpath.join(root, app, 'Contents/MacOS')
            yield posixpath.join(base, 'MuMuEmulator.app/Contents/MacOS/tools/adb')
            yield posixpath.join(base, 'tools/adb')


def ensure_adb_path():
    if sys.platform != 'darwin' or os.getenv('ADBUTILS_ADB_PATH') or shutil.which('adb'):
        return
    for path in _macos_adb_candidates():
        if os.path.isfile(path) and os.access(path, os.X_OK):
            os.environ['ADBUTILS_ADB_PATH'] = path
            return
