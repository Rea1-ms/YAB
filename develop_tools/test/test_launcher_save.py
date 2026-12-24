import unittest
from unittest.mock import patch

from deploy.installer.toml_config import TOML_Config
from develop_tools.test_output import new_test_directory


class LauncherSaveTest(unittest.TestCase):
    def setUp(self):
        self.path = new_test_directory(self, 'launcher-save-') / 'setup.toml'
        self.original = b'[General]\nkeep = true\n'
        self.path.write_bytes(self.original)
        self.config = TOML_Config(self.path)

    def test_serialization_failure_preserves_previous_file(self):
        with self.assertRaises(TypeError):
            self.config.set_and_save('General.new', object())
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_replace_failure_then_retry(self):
        with patch('deploy.installer.toml_config.os.replace', side_effect=PermissionError('busy')):
            with self.assertRaises(PermissionError):
                self.config.set_and_save('General.new', '测试')
        self.assertEqual(self.path.read_bytes(), self.original)
        self.config.save()
        self.assertTrue(TOML_Config(self.path).get('General.keep'))
        self.assertEqual(TOML_Config(self.path).get('General.new'), '测试')
