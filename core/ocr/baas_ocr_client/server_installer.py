import sys, io

# ================================
# Check the std::in and std::out Status before
# dulwich-related crashes, for dulwich will
# connect to the io, while the io is unset
# by the built window app.

if sys.stdin is None:
    sys.stdin = io.TextIOWrapper(io.BytesIO())
    sys.stdout = io.TextIOWrapper(io.BytesIO())
# ================================

import hashlib
import stat
import tempfile
from pathlib import Path
from dulwich.object_store import iter_tree_contents
import os
from core.ocr.baas_ocr_client.bundle_files import managed, validate_names, verify_bundle
from core.exception import OcrInternalError
from core.distribution import is_distribution
from dulwich import porcelain
from dulwich.repo import Repo
import platform

if sys.platform not in ['win32', 'linux', 'darwin']:
    raise Exception("Ocr Unsupported platform " + sys.platform)

OCR_SERVER_PREBUILD_URL = "https://gitee.com/pur1fy/baas_-cpp_prebuild.git"

SERVER_INSTALLER_DIR_PATH = os.path.dirname(os.path.abspath(__file__))
SERVER_BIN_DIR = os.path.join(SERVER_INSTALLER_DIR_PATH, 'bin')

branch = {
    'win32': {
        'amd64': 'windows-x64',
    },
    'linux': {
        'x86_64': 'linux-x64',
    },
    'darwin': {
        'arm64': 'macos-arm64',
    },
}
branch = branch[sys.platform]
arch = platform.machine().lower()
if arch not in branch:
    raise Exception("Unsupported machine architecture " + arch)
branch = branch[arch]


def _path(root, name):
    path = root / name
    if ('\\' in name or ':' in name or any(x in ('', '.', '..', '.git') for x in name.split('/'))
            or path.resolve() != path.absolute() or not path.is_relative_to(root)):
        raise ValueError(f'不安全的识别资源路径 {name}')
    return path


def _tracked(repo, revision):
    files = {}
    for entry in iter_tree_contents(repo.object_store, repo[revision].tree):
        name = entry.path.decode('utf-8')
        if managed(name):
            if not stat.S_ISREG(entry.mode):
                raise ValueError(f'不支持的识别资源类型 {name}')
            files[name] = entry
    validate_names(files)
    return files


def _blob_id(data):
    return hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest().encode()


def _matches(target, expected):
    if not target.is_file() or not target.stat().st_size:
        return False
    data = target.read_bytes()
    if _blob_id(data) == expected:
        return True
    # Git may have converted LF to CRLF on Windows. Never normalize binary data.
    return target.suffix in ('.json', '.txt') and _blob_id(data.replace(b'\r\n', b'\n')) == expected


def _stage(repo, root, staging, files, owned):
    changes = []
    for name, entry in files.items():
        target = _path(root, name)
        if _matches(target, entry.sha):
            continue
        if target.exists() and (name not in owned or not target.is_file()):
            raise ValueError(f'保留已有非托管文件，无法安装 {name}')
        data = repo[entry.sha].data
        if not data or _blob_id(data) != entry.sha:
            raise ValueError(f'识别资源对象损坏 {name}')
        staged = staging / name
        staged.parent.mkdir(parents=True, exist_ok=True)
        staged.write_bytes(data)
        if entry.mode & 0o111:
            staged.chmod(0o755)
        changes.append((staged, target))
    return changes


def _apply(changes, backup, advance_revision=None):
    # Stage every blob first. Keep originals until all replacements (including
    # the revision marker) have succeeded.
    applied = []
    try:
        for index, (source, target) in enumerate(changes):
            target.parent.mkdir(parents=True, exist_ok=True)
            old = backup / str(index)
            if target.exists():
                os.replace(target, old)
            applied.append((source, target, old))
            os.replace(source, target)
        if advance_revision and not advance_revision():
            raise ValueError('识别资源版本已变化，请重试')
    except BaseException:
        failures = []
        for source, target, old in reversed(applied):
            try:
                if target.exists():
                    os.replace(target, source)
                if old.exists():
                    os.replace(old, target)
            except OSError:
                failures.append(str(target))
        if failures:
            # Do not let temporary-directory cleanup discard the originals.
            recovery = backup.parent / (backup.name + '-recovery')
            backup.rename(recovery)
            raise OcrInternalError(f'还原失败 {failures}，备份保存在 {recovery}')
        raise


def clone_repo(logger, root, stage):
    logger.info('正在准备识别程序和模型')
    checkout = stage / 'checkout'
    with porcelain.clone(OCR_SERVER_PREBUILD_URL, str(checkout), branch=branch, checkout=False) as repo:
        changes = _stage(repo, root, stage / 'files', _tracked(repo, repo.head()), set())
    changes.append((checkout / '.git', root / '.git'))
    _apply(changes, stage)


def _source(logger, root):
    git_dir = root / '.git'
    if root.resolve() != root.absolute() or git_dir.resolve() != git_dir.absolute():
        raise ValueError('识别资源目录不能指向其他位置')
    root.mkdir(parents=True, exist_ok=True)
    if not git_dir.exists():
        with tempfile.TemporaryDirectory(dir=root, prefix='.prepare-') as folder:
            clone_repo(logger, root, Path(folder))
        return
    if not git_dir.is_dir():
        raise ValueError('识别仓库元数据异常')
    with Repo(str(root)) as repo:
        local = repo.head()
        owned = _tracked(repo, local)
        with tempfile.TemporaryDirectory(dir=root, prefix='.repair-') as folder:
            stage = Path(folder)
            changes = _stage(repo, root, stage / 'local', owned, owned)
            if changes:
                logger.warning(f'正在从本地版本恢复 {len(changes)} 个识别文件')
                _apply(changes, stage)
        ref = b'refs/heads/' + branch.encode('ascii')
        try:
            refs = porcelain.ls_remote(OCR_SERVER_PREBUILD_URL)
            remote = getattr(refs, 'refs', refs).get(ref)
            if not remote or local == remote:
                return
            fetched = porcelain.fetch(repo, OCR_SERVER_PREBUILD_URL)
            if fetched.refs.get(ref) != remote:
                raise ValueError('远端版本已变化')
        except Exception as exc:
            logger.warning(f'识别资源更新检查失败，使用已校验的本地版本：{exc}')
            return
        with tempfile.TemporaryDirectory(dir=root, prefix='.update-') as folder:
            stage = Path(folder)
            changes = _stage(repo, root, stage / 'files', _tracked(repo, remote), owned)
            _apply(changes, stage, lambda: repo.refs.set_if_equals(b'HEAD', local, remote))


def check_git(logger):
    root = Path(SERVER_BIN_DIR)
    if is_distribution():
        try:
            verify_bundle(root)
        except Exception as exc:
            raise OcrInternalError(f'发行包识别资源校验失败，请重新获取完整发行包：{exc}') from exc
        logger.info('Using bundled OCR server.')
        return
    try:
        _source(logger, root)
    except Exception as exc:
        raise OcrInternalError(f'识别资源准备失败：{exc}') from exc
