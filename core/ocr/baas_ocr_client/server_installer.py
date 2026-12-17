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
import shutil
import stat
import tempfile
from pathlib import Path
from dulwich.object_store import iter_tree_contents
from dulwich.graph import can_fast_forward
from dulwich.index import Index, IndexEntry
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


def _state(path):
    if path.is_symlink() or path.resolve() != path.absolute():
        raise ValueError(f'识别资源路径已改变 {path}')
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f'保留已有非文件路径 {path}')
    return info.st_dev, info.st_ino, info.st_mtime_ns, _blob_id(path.read_bytes())


def _stage(repo, root, staging, files, baseline):
    changes = []
    for name, entry in files.items():
        target = _path(root, name)
        before = baseline.get(name)
        if name not in baseline and _state(target) is not None:
            raise ValueError(f'保留已有非托管文件，无法安装 {name}')
        if before is not None:
            if before[-1] == entry.sha or (target.suffix in ('.txt', '.json') and _matches(target, entry.sha)):
                continue
        data = repo[entry.sha].data
        if not data or _blob_id(data) != entry.sha:
            raise ValueError(f'识别资源对象损坏 {name}')
        staged = staging / name
        staged.parent.mkdir(parents=True, exist_ok=True)
        staged.write_bytes(data)
        if entry.mode & 0o111:
            staged.chmod(0o755)
        changes.append((staged, target, before))
    return changes


def _restore_exclusive(original, target):
    # Rollback cannot depend on hard links. Windows rename refuses to replace
    # an existing target. POSIX rename does not, so create exclusively there.
    if os.name == 'nt':
        os.rename(original, target)
    else:
        with original.open('rb') as src, target.open('xb') as dst:
            shutil.copyfileobj(src, dst)
            os.fchmod(dst.fileno(), stat.S_IMODE(os.fstat(src.fileno()).st_mode))


def _rollback(applied, backup):
    failures = []
    for target, old, published in reversed(applied):
        try:
            if published is not None and _state(target) == published:
                rejected = old.with_suffix('.rejected')
                os.replace(target, rejected)
                if _state(rejected) != published:
                    _restore_exclusive(rejected, target)
            if old.exists():
                _restore_exclusive(old, target)
        except (OSError, ValueError):
            failures.append(str(target))
    if failures:
        recovery = backup.parent / (backup.name + '-recovery')
        backup.rename(recovery)
        raise OcrInternalError(f'还原失败 {failures}，备份保存在 {recovery}')


def _apply(changes, backup, advance_revision):
    # Probe in the same filesystem before displacing any original. A specific
    # destination (e.g. the index) may still reject publication after this.
    probe = backup / 'link-test'
    probe.touch(exist_ok=False)
    os.link(probe, backup / 'link-check')
    applied = []
    try:
        for index, (source, target, before) in enumerate(changes):
            target.parent.mkdir(parents=True, exist_ok=True)
            old = backup / str(index)
            if _state(target) != before:
                raise ValueError(f'识别资源已被修改 {target}')
            if before is not None:
                os.replace(target, old)
            applied.append((target, old, None))
            if before is not None and _state(old) != before:
                raise ValueError(f'替换时识别资源已被修改 {target}')
            published = _state(source)
            os.link(source, target)
            applied[-1] = (target, old, published)
        for target, _, published in applied:
            if _state(target) != published:
                raise ValueError(f'识别资源在发布期间发生变化 {target}')
        if not advance_revision():
            raise ValueError('识别资源版本已变化，请重试')
    except BaseException:
        _rollback(applied, backup)
        raise


def _write_index(repo, revision, path):
    # Include the entire commit, even files outside the managed payload. Empty
    # stat cache forces the next status check to inspect the actual files.
    index = Index(str(path), read=False)
    for entry in iter_tree_contents(repo.object_store, repo[revision].tree):
        index[entry.path] = IndexEntry(0, 0, 0, 0, entry.mode, 0, 0, 0, entry.sha)
    index.write()


def _require_branch(repo, ref, revision):
    chain, current = repo.refs.follow(b'HEAD')
    if chain != [b'HEAD', ref] or current != revision:
        raise ValueError('识别仓库未处于预期的平台分支或版本')


def _require_clean_index(repo, revision):
    if any(repo.open_index().changes_from_tree(repo.object_store, repo[revision].tree)):
        raise ValueError('识别仓库存在暂存改动，已保留原文件')


def clone_repo(logger, root, stage):
    logger.info('正在准备识别程序和模型')
    checkout = stage / 'checkout'
    with porcelain.clone(OCR_SERVER_PREBUILD_URL, str(checkout), branch=branch, checkout=False) as repo:
        revision = repo.head()
        _require_branch(repo, b'refs/heads/' + branch.encode('ascii'), revision)
        changes = _stage(repo, root, stage / 'files', _tracked(repo, revision), {})
        _write_index(repo, revision, checkout / '.git/index')

    def publish_repository():
        if (root / '.git').exists():
            raise ValueError('安装期间识别仓库已出现')
        os.rename(checkout / '.git', root / '.git')
        return True

    _apply(changes, stage, publish_repository)


def _remote_revision(repo, ref, local, logger):
    try:
        refs = porcelain.ls_remote(OCR_SERVER_PREBUILD_URL)
        remote = getattr(refs, 'refs', refs).get(ref)
        if not remote or local == remote:
            return local
        fetched = porcelain.fetch(repo, OCR_SERVER_PREBUILD_URL)
        if fetched.refs.get(ref) != remote:
            raise ValueError('远端版本已变化')
    except Exception as exc:
        logger.warning(f'识别资源更新检查失败，使用已校验的本地版本：{exc}')
        return local
    if not can_fast_forward(repo, local, remote):
        raise ValueError('识别仓库已分叉，已保留本地版本')
    return remote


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
        ref = b'refs/heads/' + branch.encode('ascii')
        local = repo.head()
        _require_branch(repo, ref, local)
        index = git_dir / 'index'
        before = _state(index)
        _require_clean_index(repo, local)
        owned = _tracked(repo, local)
        baseline = {name: _state(_path(root, name)) for name in owned}
        remote = _remote_revision(repo, ref, local, logger)
        _require_branch(repo, ref, local)
        if _state(index) != before:
            raise ValueError('查询期间识别仓库暂存区已变化')
        for name, initial in baseline.items():
            if _state(_path(root, name)) != initial:
                raise ValueError(f'查询期间识别资源已被修改 {name}')
        files = owned if remote == local else _tracked(repo, remote)
        with tempfile.TemporaryDirectory(dir=root, prefix='.prepare-') as folder:
            stage = Path(folder)
            changes = _stage(repo, root, stage / 'files', files, baseline)
            if remote != local:
                _write_index(repo, remote, stage / 'index')
                changes.append((stage / 'index', index, before))
            if not changes:
                return

            def finish():
                _require_branch(repo, ref, local)
                _require_clean_index(repo, remote)
                if not all(_matches(_path(root, name), entry.sha) for name, entry in files.items()):
                    raise ValueError('识别文件在写入时发生变化')
                return remote == local or repo.refs.set_if_equals(ref, local, remote)

            _require_branch(repo, ref, local)
            if _state(index) != before:
                raise ValueError('识别仓库暂存区已变化')
            logger.info('正在校验并恢复托管识别资源')
            _apply(changes, stage, finish)


def check_git(logger):
    root = Path(SERVER_BIN_DIR)
    try:
        bundled = is_distribution()
    except RuntimeError as exc:
        raise OcrInternalError(str(exc)) from exc
    if bundled:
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
