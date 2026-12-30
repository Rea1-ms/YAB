import io
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory

from develop_tools.generate_webapp_types import generate, main, value_type


class WebappTypesTest(unittest.TestCase):
    def test_mixed_and_nested_arrays_keep_element_types(self):
        self.assertEqual(value_type([[1, 1.5], [2]]), 'number[][]')
        self.assertEqual(value_type([1, False, '1']), '(boolean | number | string)[]')
        self.assertEqual(value_type([]), 'unknown[]')

    def test_sources_are_read_without_executing_backend_code(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = root / 'core/config/default_config.py'
            config.parent.mkdir(parents=True)
            config.write_text('''
raise RuntimeError('backend should not start')
DEFAULT_CONFIG = '{"amount": 1, "flags": [true], "extra": {}}'
EVENT_DEFAULT_CONFIG = '[{"func_name":"job", "enabled":false, "pre_task":[]}]'
''', encoding='utf-8')
            server = root / 'server'
            server.mkdir()
            (server / 'panels.py').write_text('''
PANELS = [{'page': 'schedule', 'groups': [_group('', _field('amount', 'Amount', 'number', coerce='int'))]}]
''', encoding='utf-8')
            (server / 'app.py').write_text('''
def register_topics(hub, service):
    def register_write(topic, method, handler):
        hub.register_rpc(topic, method, handler)
    hub.register_rpc('Meta', 'get', service.get)
    register_write('Meta', 'save', service.save)
''', encoding='utf-8')
            contract = generate(root)
            self.assertIn('amount: string | number;', contract)
            self.assertIn("amount: 'string | number',", contract)
            self.assertIn("flags: 'boolean[]',", contract)
            self.assertIn("pre_task: 'string[]',", contract)
            self.assertIn('_revision?: string;', contract)
            self.assertIn('flags: boolean[];', contract)
            self.assertIn('extra: Record<string, unknown>;', contract)
            self.assertIn("EventName = 'job';", contract)
            self.assertIn('pre_task: string[];', contract)
            self.assertIn("PanelPage = 'schedule';", contract)
            self.assertIn("CurrentPanelFieldType = 'number';", contract)
            self.assertIn("Meta: 'get' | 'save';", contract)

    def test_check_never_repairs_missing_or_stale_output(self):
        with TemporaryDirectory() as tmp, redirect_stderr(io.StringIO()):
            output = Path(tmp) / 'generated.ts'
            self.assertEqual(main(['--check'], output), 1)
            self.assertFalse(output.exists())
            self.assertEqual(main([], output), 0)
            self.assertEqual(main(['--check'], output), 0)
            output.write_text('old contract', encoding='utf-8')
            self.assertEqual(main(['--check'], output), 1)
            self.assertEqual(output.read_text(encoding='utf-8'), 'old contract')

    def test_checked_in_contract_matches_backend(self):
        self.assertEqual(main(['--check']), 0)
