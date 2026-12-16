"""Use disposable local Git objects and miniature bundles, never a remote."""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from dulwich import porcelain
from dulwich.repo import Repo

from core.ocr.baas_ocr_client.bundle_files import write_manifest
from core.exception import OcrInternalError
from core.ocr.baas_ocr_client import server_installer as installer
from develop_tools.test_output import new_test_directory

EXE = 'BAAS_ocr_server.exe' if sys.platform == 'win32' else 'BAAS_ocr_server'
MODEL = 'resource/ocr_models/rec.onnx'


def populate(root, executable=EXE):
    for name, data in {
        executable: b'binary', 'resource/global_setting.json': b'{}', 'resource/static.json': b'{}',
        MODEL: b'model', 'resource/ocr_models/dict.txt': b'dict',
        'resource/ocr_models/configs.txt': b'English\nrec.onnx\nrec.onnx\nrec.onnx\ndict.txt\n',
        'resource/ocr_models/test_images/en-us.png': b'image',
    }.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


class ResourceTests(unittest.TestCase):
    def setUp(self):
        self.folder = new_test_directory(self, 'ocr-resources-')
        self.root = self.folder / 'bin'
        populate(self.root)
        self.logger = Mock()
        self.patch(installer, 'SERVER_BIN_DIR', str(self.root))
        self.distribution = self.patch(installer, 'is_distribution', return_value=False)
        self.remote = self.patch(porcelain, 'ls_remote', side_effect=OSError('offline'))
        self.local_clone = porcelain.clone
        self.clone = self.patch(porcelain, 'clone', side_effect=AssertionError('no download'))
        self.fetch = self.patch(porcelain, 'fetch', wraps=porcelain.fetch)

    def patch(self, *args, **kwargs):
        context = patch.object(*args, **kwargs)
        self.addCleanup(context.stop)
        return context.start()

    def track(self):
        (self.root / 'README.md').write_bytes(b'original')
        with Repo.init(str(self.root), default_branch=installer.branch.encode()) as repo:
            porcelain.add(repo, paths=[str(p) for p in self.root.rglob('*')
                                       if p.is_file() and '.git' not in p.parts])
            identity = b'Test <test@example.invalid>'
            self.sha = porcelain.commit(repo, message=b'test', author=identity, committer=identity, sign=False)
        for name in ['README.md', 'config/custom.json', 'output/log', 'resource/user.onnx']:
            path = self.root / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b'user')

    def test_same_revision_restores_only_managed_files(self):
        self.track()
        self.remote.side_effect = None
        self.remote.return_value = {b'refs/heads/' + installer.branch.encode(): self.sha}
        configs = self.root / 'resource/ocr_models/configs.txt'
        windows = configs.read_bytes().replace(b'\n', b'\r\n')
        configs.write_bytes(windows)
        (self.root / MODEL).rename(self.folder / 'missing')
        (self.root / EXE).write_bytes(b'broken')
        installer.check_git(self.logger)
        self.assertEqual(configs.read_bytes(), windows)
        self.assertEqual((self.root / MODEL).read_bytes(), b'model')
        self.assertEqual((self.root / EXE).read_bytes(), b'binary')
        for name in ['README.md', 'config/custom.json', 'output/log', 'resource/user.onnx']:
            self.assertEqual((self.root / name).read_bytes(), b'user')
        with patch.object(os, 'replace', side_effect=AssertionError('healthy files must not change')):
            installer.check_git(self.logger)
        self.clone.assert_not_called()

    def test_offline_repair_rolls_back_and_retries(self):
        self.track()
        (self.root / EXE).write_bytes(b'broken')
        (self.root / MODEL).write_bytes(b'wrong')
        replace = os.replace

        def fail_model(src, dst):
            if Path(dst) == self.root / MODEL and Path(src).read_bytes() == b'model':
                raise PermissionError('locked')
            replace(src, dst)

        with patch.object(os, 'replace', side_effect=fail_model), self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        self.assertEqual((self.root / EXE).read_bytes(), b'broken')
        self.assertEqual((self.root / MODEL).read_bytes(), b'wrong')
        installer.check_git(self.logger)
        self.assertEqual((self.root / MODEL).read_bytes(), b'model')
        self.assertEqual((self.root / EXE).read_bytes(), b'binary')
        self.clone.assert_not_called()

    def test_corrupt_repository_does_not_destroy_custom_files(self):
        (self.root / '.git').mkdir()
        (self.root / '.git/custom').write_bytes(b'user')
        with self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        self.assertEqual((self.root / '.git/custom').read_bytes(), b'user')
        self.clone.assert_not_called()

    def test_distribution_missing_model_never_starts_or_downloads(self):
        from main import Main
        write_manifest(self.root)
        self.distribution.return_value = True
        (self.root / MODEL).rename(self.folder / 'missing')
        main = Main.__new__(Main)
        main.logger, main.ocr_needed = self.logger, []
        with patch('main.ocr.Baas_ocr') as start:
            self.assertFalse(main.init_ocr())
            start.assert_not_called()
        self.assertIn('发行包', main.init_error)
        self.remote.assert_not_called()
        self.fetch.assert_not_called()
        self.clone.assert_not_called()

    def test_distribution_rejects_corrupt_files_and_missing_manifest_without_network(self):
        self.distribution.return_value = True
        write_manifest(self.root)
        installer.check_git(self.logger)
        for name in [EXE, MODEL, 'resource/ocr_models/dict.txt', 'resource/global_setting.json', 'ocr-files.json']:
            with self.subTest(name=name):
                path = self.root / name
                original = path.read_bytes()
                path.write_bytes(b'x' * len(original))
                with self.assertRaisesRegex(OcrInternalError, '发行包'):
                    installer.check_git(self.logger)
                path.write_bytes(original)
        (self.root / 'ocr-files.json').rename(self.folder / 'missing')
        with self.assertRaisesRegex(OcrInternalError, '发行包'):
            installer.check_git(self.logger)
        self.remote.assert_not_called()
        self.fetch.assert_not_called()
        self.clone.assert_not_called()

    def test_build_rejects_missing_referenced_dictionary(self):
        (self.root / 'resource/ocr_models/dict.txt').rename(self.folder / 'missing')
        with self.assertRaises(ValueError):
            write_manifest(self.root)

    def test_install_and_update_from_local_repository_only(self):
        self.track()
        target = self.folder / 'target'
        target.mkdir()
        self.patch(installer, 'SERVER_BIN_DIR', str(target))
        self.patch(installer, 'OCR_SERVER_PREBUILD_URL', str(self.root))
        self.clone.side_effect = self.local_clone
        (target / EXE).write_bytes(b'custom')
        with self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        self.assertEqual((target / EXE).read_bytes(), b'custom')
        (target / EXE).rename(self.folder / 'custom')
        installer.check_git(self.logger)
        self.assertEqual((target / MODEL).read_bytes(), b'model')
        (target / 'user.txt').write_bytes(b'user')
        identity = b'Test <test@example.invalid>'
        with Repo(str(self.root)) as repo:
            (self.root / MODEL).write_bytes(b'updated')
            porcelain.add(repo, paths=[str(self.root / MODEL)])
            revision = porcelain.commit(repo, message=b'next', author=identity, committer=identity, sign=False)
        self.remote.side_effect = None
        self.remote.return_value = {b'refs/heads/' + installer.branch.encode(): revision}
        from dulwich.refs import DiskRefsContainer
        with patch.object(DiskRefsContainer, 'set_if_equals', return_value=False), self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        self.assertEqual((target / MODEL).read_bytes(), b'model')
        installer.check_git(self.logger)
        with Repo(str(target)) as repo:
            self.assertEqual(repo.head(), revision)
        self.assertEqual((target / MODEL).read_bytes(), b'updated')
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual((target / 'user.txt').read_bytes(), b'user')
