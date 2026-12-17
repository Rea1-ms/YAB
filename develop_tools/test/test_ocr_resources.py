"""Use disposable local Git objects and miniature bundles, never a remote."""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from dulwich import porcelain
from dulwich.repo import Repo

from core.ocr.baas_ocr_client import bundle_files
from core.ocr.baas_ocr_client.bundle_files import write_manifest
from core.exception import OcrInternalError
from core.ocr.baas_ocr_client import server_installer as installer
from develop_tools.test_output import new_test_directory
from develop_tools.test.ocr_fixture import EXE, MODEL, miniature_catalog, populate


class ResourceTests(unittest.TestCase):
    def setUp(self):
        self.patch(bundle_files, 'trusted_models', side_effect=miniature_catalog)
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
        link = os.link

        def fail_model(src, dst):
            if Path(dst) == self.root / MODEL and Path(src).read_bytes() == b'model':
                raise PermissionError('locked')
            link(src, dst)

        with patch.object(os, 'link', side_effect=fail_model), self.assertRaises(OcrInternalError):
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
        for name in [EXE, MODEL, 'resource/ocr_models/test_images/en-us.png', 'resource/ocr_models/dict.txt', 'resource/global_setting.json', 'ocr-files.json']:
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

    def install(self, target):
        self.patch(installer, 'SERVER_BIN_DIR', str(target))
        self.patch(installer, 'OCR_SERVER_PREBUILD_URL', str(self.root))
        self.clone.side_effect = self.local_clone
        installer.check_git(self.logger)

    def change_model(self, root, data):
        identity = b'Test <test@example.invalid>'
        with Repo(str(root)) as repo:
            (root / MODEL).write_bytes(data)
            porcelain.add(repo, paths=[str(root / MODEL)])
            return porcelain.commit(repo, message=data, author=identity, committer=identity, sign=False)

    def pending_upgrade(self):
        self.track()
        target = self.folder / 'installed'
        self.install(target)
        (self.root / EXE).write_bytes(b'new executable')
        with Repo(str(self.root)) as repo:
            porcelain.add(repo, paths=[str(self.root / EXE)])
        revision = self.change_model(self.root, b'new model')
        self.remote.side_effect = None
        self.remote.return_value = {b'refs/heads/' + installer.branch.encode(): revision}
        return target, revision

    def assert_revision(self, target, revision):
        with Repo(str(target)) as repo:
            self.assertEqual(repo.head(), revision)
            self.assertFalse(any(repo.open_index().changes_from_tree(repo.object_store, repo[revision].tree)))

    def check_link_failure(self, failure):
        target, revision = self.pending_upgrade()
        index = target / '.git/index'
        original = index.read_bytes()
        link = os.link
        attempts = []

        def fail(source, destination):
            attempts.append(Path(destination))
            if failure is None or Path(destination) == target / failure:
                raise OSError('persistent hard link failure')
            link(source, destination)

        with patch.object(os, 'link', side_effect=fail), patch.object(os, 'replace', wraps=os.replace) as move, \
                self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        if failure is None:
            self.assertFalse(any(Path(call.args[0]) in (target / EXE, target / MODEL, index)
                                 for call in move.call_args_list))
        self.assertEqual((target / EXE).read_bytes(), b'binary')
        self.assertEqual((target / MODEL).read_bytes(), b'model')
        self.assertEqual(index.read_bytes(), original)
        self.assert_revision(target, self.sha)
        if failure:
            self.assertIn(target / failure, attempts)
            self.assertIn(target / EXE, attempts)
            self.assertNotIn(attempts[0], (target / EXE, target / MODEL, index))
        installer.check_git(self.logger)
        self.assert_revision(target, revision)
        self.assertEqual((target / MODEL).read_bytes(), b'new model')
        self.assertEqual((target / EXE).read_bytes(), b'new executable')

    def test_link_unavailable_leaves_files_and_index_retryable(self):
        self.check_link_failure(None)

    def test_model_link_failure_after_probe_restores_earlier_files(self):
        self.check_link_failure(MODEL)

    def test_index_link_failure_after_probe_restores_whole_upgrade(self):
        self.check_link_failure('.git/index')

    def test_rollback_preserves_new_file_in_gap_and_retains_displaced_original(self):
        target, _ = self.pending_upgrade()
        link = os.link
        index = (target / '.git/index').read_bytes()

        def occupy(source, destination):
            if Path(destination) == target / MODEL:
                Path(destination).write_bytes(b'concurrent')
                raise PermissionError('occupied')
            link(source, destination)

        with patch.object(os, 'link', side_effect=occupy), self.assertRaisesRegex(OcrInternalError, '备份'):
            installer.check_git(self.logger)
        self.assertEqual((target / MODEL).read_bytes(), b'concurrent')
        self.assertEqual((target / EXE).read_bytes(), b'binary')
        self.assertEqual((target / '.git/index').read_bytes(), index)
        self.assert_revision(target, self.sha)
        originals = [p.read_bytes() for p in target.glob('.prepare-*-recovery/*') if p.is_file()]
        self.assertIn(b'model', originals)

    def test_remote_lookup_cannot_replace_the_index_on_a_no_op(self):
        self.track()
        index = self.root / '.git/index'
        replacement = self.folder / 'new index'
        replacement.write_bytes(index.read_bytes())

        def replace_index(_url):
            os.replace(replacement, index)
            return {b'refs/heads/' + installer.branch.encode(): self.sha}

        self.remote.side_effect = replace_index
        with self.assertRaisesRegex(OcrInternalError, '暂存区已变化'):
            installer.check_git(self.logger)
        self.assert_revision(self.root, self.sha)

    def test_concurrent_edit_during_remote_lookup_blocks_upgrade(self):
        target, _ = self.pending_upgrade()
        original = (target / '.git/index').read_bytes()

        def edit(_url):
            (target / MODEL).write_bytes(b'concurrent')
            return self.remote.return_value

        self.remote.side_effect = edit
        with self.assertRaisesRegex(OcrInternalError, '变化|修改'):
            installer.check_git(self.logger)
        self.assertEqual((target / MODEL).read_bytes(), b'concurrent')
        self.assertEqual((target / EXE).read_bytes(), b'binary')
        self.assertEqual((target / '.git/index').read_bytes(), original)
        self.assert_revision(target, self.sha)

    def test_first_install_rechecks_earlier_publications_before_start(self):
        from main import Main

        self.track()
        target = self.folder / 'first'
        target.mkdir()
        custom = target / 'custom'
        custom.write_bytes(b'user')
        self.patch(installer, 'SERVER_BIN_DIR', str(target))
        self.patch(installer, 'OCR_SERVER_PREBUILD_URL', str(self.root))
        self.clone.side_effect = self.local_clone
        link = os.link

        def edit(source, destination):
            link(source, destination)
            if Path(destination) == target / MODEL:
                (target / EXE).write_bytes(b'concurrent')

        main = Main.__new__(Main)
        main.logger, main.ocr_needed = self.logger, []
        with patch.object(os, 'link', side_effect=edit), patch('main.ocr.Baas_ocr') as start:
            self.assertFalse(main.init_ocr())
            start.assert_not_called()
        self.assertIn('变化', main.init_error)
        self.assertFalse((target / '.git').exists())
        self.assertFalse((target / MODEL).exists())
        self.assertEqual((target / EXE).read_bytes(), b'concurrent')
        self.assertEqual(custom.read_bytes(), b'user')

    def test_first_install_detects_replacement_even_with_identical_bytes(self):
        self.track()
        target = self.folder / 'first'
        link = os.link
        replacement = self.folder / 'replacement'
        replacement.write_bytes(b'binary')
        identity = replacement.stat().st_ino

        def replace(source, destination):
            link(source, destination)
            if Path(destination) == target / MODEL:
                os.replace(replacement, target / EXE)

        with patch.object(os, 'link', side_effect=replace), self.assertRaisesRegex(OcrInternalError, '变化'):
            self.install(target)
        self.assertFalse((target / '.git').exists())
        self.assertFalse((target / MODEL).exists())
        self.assertEqual((target / EXE).stat().st_ino, identity)

    def test_first_install_has_clean_index(self):
        self.track()
        from core import distribution
        source = self.folder / 'source'
        target = source / 'core/ocr/baas_ocr_client/bin'
        (source / 'webapp').mkdir(parents=True)
        (source / 'webapp/package.json').write_text('{}')
        with patch.object(distribution, 'ROOT', source), patch.object(
                installer, 'is_distribution', distribution.is_distribution):
            self.install(target)
        with Repo(str(target)) as repo:
            self.assertIn(MODEL.encode(), repo.open_index())
            self.assertFalse(any(repo.open_index().changes_from_tree(repo.object_store, repo[repo.head()].tree)))

    def test_never_advance_a_custom_detached_diverged_or_staged_branch(self):
        self.track()
        ref = b'refs/heads/' + installer.branch.encode()
        targets = {}
        for state in ('custom', 'detached', 'diverged', 'staged'):
            target = targets[state] = self.folder / state
            self.local_clone(str(self.root), str(target), branch=installer.branch).close()
        self.patch(installer, 'OCR_SERVER_PREBUILD_URL', str(self.root))
        self.remote.side_effect = None
        self.remote.return_value = {ref: self.change_model(self.root, b'upstream')}
        for state, target in targets.items():
            with self.subTest(state=state), patch.object(installer, 'SERVER_BIN_DIR', str(target)):
                if state == 'diverged':
                    self.change_model(target, b'my fork')
                with Repo(str(target)) as repo:
                    if state == 'custom':
                        repo.refs[b'refs/heads/custom'] = repo.head()
                        repo.refs.set_symbolic_ref(b'HEAD', b'refs/heads/custom')
                    elif state == 'detached':
                        (target / '.git/HEAD').write_bytes(repo.head() + b'\n')
                    elif state == 'staged':
                        (target / MODEL).write_bytes(b'staged')
                        porcelain.add(repo, paths=[str(target / MODEL)])
                    before = repo.head(), repo.refs[ref], repo.open_index()[MODEL.encode()].sha
                    model = (target / MODEL).read_bytes()
                with self.assertRaises(OcrInternalError):
                    installer.check_git(self.logger)
                with Repo(str(target)) as repo:
                    self.assertEqual(before, (repo.head(), repo.refs[ref], repo.open_index()[MODEL.encode()].sha))
                self.assertEqual((target / MODEL).read_bytes(), model)

    def test_concurrent_creation_before_install_is_preserved(self):
        self.track()
        target = self.folder / 'fresh'
        apply = installer._apply

        def create_first(*args, **kwargs):
            (target / EXE).write_bytes(b'user')
            return apply(*args, **kwargs)

        with patch.object(installer, '_apply', side_effect=create_first), self.assertRaises(OcrInternalError):
            self.install(target)
        self.assertEqual((target / EXE).read_bytes(), b'user')
        self.assertFalse((target / '.git').exists())

    def test_new_file_at_publish_is_never_overwritten_and_prior_changes_roll_back(self):
        self.track()
        target = self.folder / 'late'
        link = os.link

        def race(source, destination, *args, **kwargs):
            if Path(destination) == target / MODEL:
                self.assertTrue((target / EXE).is_file())
                Path(destination).write_bytes(b'late')
            return link(source, destination, *args, **kwargs)

        with patch.object(os, 'link', side_effect=race), self.assertRaises(OcrInternalError):
            self.install(target)
        self.assertEqual((target / MODEL).read_bytes(), b'late')
        self.assertFalse((target / EXE).exists())
        self.assertFalse((target / '.git').exists())

    def test_same_version_skips_staged_work_even_when_offline(self):
        self.track()
        model = self.root / MODEL
        model.write_bytes(b'custom')
        with Repo(str(self.root)) as repo:
            porcelain.add(repo, paths=[str(model)])
        with self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        self.assertEqual(model.read_bytes(), b'custom')
        self.remote.assert_not_called()

    def test_concurrent_edit_during_update_preserves_file_and_revision(self):
        self.track()
        target = self.folder / 'existing'
        self.local_clone(str(self.root), str(target), branch=installer.branch).close()
        self.patch(installer, 'SERVER_BIN_DIR', str(target))
        self.patch(installer, 'OCR_SERVER_PREBUILD_URL', str(self.root))
        self.remote.side_effect = None
        self.remote.return_value = {b'refs/heads/' + installer.branch.encode():
                                    self.change_model(self.root, b'upstream')}
        apply = installer._apply

        def edit_first(*args, **kwargs):
            (target / MODEL).write_bytes(b'concurrent')
            return apply(*args, **kwargs)

        with patch.object(installer, '_apply', side_effect=edit_first), self.assertRaises(OcrInternalError):
            installer.check_git(self.logger)
        self.assertEqual((target / MODEL).read_bytes(), b'concurrent')
        with Repo(str(target)) as repo:
            self.assertEqual(repo.head(), self.sha)
            self.assertFalse(any(repo.open_index().changes_from_tree(repo.object_store, repo[self.sha].tree)))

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
            self.assertFalse(any(repo.open_index().changes_from_tree(repo.object_store, repo[revision].tree)))
        self.assertEqual((target / MODEL).read_bytes(), b'updated')
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual((target / 'user.txt').read_bytes(), b'user')

class OfflineDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.folder = new_test_directory(self, 'offline-layout-')

    @patch.object(bundle_files, 'trusted_models', miniature_catalog)
    def test_missing_release_evidence_is_never_a_source_install(self):
        from core import distribution
        from server.frontend import ensure_frontend

        for platform, exe in [('linux', 'BAAS_ocr_server'), ('win32', 'BAAS_ocr_server.exe')]:
            for marker, manifest in [(True, True), (False, True), (True, False), (False, False)]:
                with self.subTest(platform=platform, marker=marker, manifest=manifest):
                    root = self.folder / f'{platform}-{marker}-{manifest}' / 'app'
                    binary = root / 'core/ocr/baas_ocr_client/bin'
                    populate(binary, exe)
                    (root / 'webapp/dist').mkdir(parents=True)
                    (root / 'webapp/dist/index.html').write_text('page')
                    if marker:
                        (root / 'distribution.json').write_text('{"format":1,"version":"0.0.4"}')
                    if manifest:
                        write_manifest(binary, exe)
                    if platform == 'win32':
                        (root.parent / 'bundle.json').write_text('{"format":2}')
                    else:
                        (root / 'deploy/docker').mkdir(parents=True)
                        (root / 'deploy/docker/entrypoint.sh').write_text('exec "$@"')
                    with patch.object(distribution, 'ROOT', root), patch.object(sys, 'platform', platform), \
                            patch.object(installer, 'SERVER_BIN_DIR', str(binary)), \
                            patch.object(porcelain, 'clone', side_effect=AssertionError('download')) as clone, \
                            patch.object(porcelain, 'ls_remote') as remote, patch.object(porcelain, 'fetch') as fetch:
                        if marker and manifest:
                            ensure_frontend(root)
                            installer.check_git(Mock())
                        else:
                            with self.assertRaisesRegex(OcrInternalError, '发行包'):
                                installer.check_git(Mock())
                            if not marker:
                                with self.assertRaisesRegex(RuntimeError, '发行包'):
                                    ensure_frontend(root)
                        clone.assert_not_called()
                        remote.assert_not_called()
                        fetch.assert_not_called()

    @patch.object(bundle_files, 'trusted_models', miniature_catalog)
    def test_manifest_rejects_corruption_before_build(self):
        for exe in ('BAAS_ocr_server', 'BAAS_ocr_server.exe'):
            for name in (MODEL, 'resource/ocr_models/test_images/en-us.png'):
                for missing in (True, False):
                    with self.subTest(exe=exe, name=name, missing=missing):
                        root = self.folder / exe / Path(name).name / str(missing)
                        populate(root, exe)
                        path = root / name
                        if missing:
                            path.rename(root / 'missing')
                        else:
                            path.write_bytes(b'corrupt')
                        with self.assertRaises(ValueError):
                            write_manifest(root, exe)
                        self.assertFalse((root / 'ocr-files.json').exists())

    def test_container_flag_survives_missing_directories(self):
        from core import distribution
        with patch.dict(os.environ, YAB_OFFLINE_DISTRIBUTION='1'), patch.object(distribution, 'ROOT', self.folder), \
                patch.object(porcelain, 'clone') as clone, patch.object(porcelain, 'ls_remote') as remote, \
                patch.object(porcelain, 'fetch') as fetch, patch.object(installer, 'SERVER_BIN_DIR', str(self.folder)):
            with self.assertRaisesRegex(OcrInternalError, '发行包'):
                installer.check_git(Mock())
            clone.assert_not_called()
            remote.assert_not_called()
            fetch.assert_not_called()

    def test_pinned_catalog_includes_all_sample_images(self):
        languages = {'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'zh-cn', 'zh-cn_v3', 'zh-tw'}
        files = bundle_files.trusted_models()
        self.assertEqual({Path(name).stem for name in files if name.endswith('.png')}, languages)
