"""Offline regressions for Android device discovery, emulator addresses and connections."""

import os
from contextlib import ExitStack
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from core.device import adb_devices, emulator_manager
from core.device.connection import Connection
from core.device.emulator_manager import mumu_manager_api
from core.exception import RequestHumanTakeOver
from server.app import _autosearch_adb, _connect_adb


def device(serial, state='device'):
    return SimpleNamespace(serial=serial, state=state)


class AdbDeviceTests(unittest.TestCase):
    def test_discovery_lists_remote_and_usb_devices_without_emulator_processes(self):
        devices = [device('10.0.0.11:5555'), device('R58M123456'),
                   device('offline-device', 'offline'), device('pending', 'unauthorized'),
                   device('10.0.0.11:5555')]
        with patch.object(adb_devices.adb, 'list', return_value=devices):
            self.assertEqual(_autosearch_adb(), ['10.0.0.11:5555', 'R58M123456'])

    def test_manual_remote_address_is_connected_before_checking_device_state(self):
        with patch.object(adb_devices.adb, 'connect') as connect, \
                patch.object(adb_devices.adb, 'list', return_value=[device('10.0.0.11:5555')]):
            result = _connect_adb({'host': '10.0.0.11', 'port': '5555'})
        connect.assert_called_once_with('10.0.0.11:5555', timeout=5)
        self.assertEqual(result, {'serial': '10.0.0.11:5555', 'state': 'device'})

    def test_failed_connection_is_not_reported_as_connected(self):
        with patch.object(adb_devices.adb, 'connect', return_value='failed to connect'), \
                patch.object(adb_devices.adb, 'list', return_value=[]), \
                self.assertRaisesRegex(RuntimeError, '无法连接设备'):
            _connect_adb({'host': '10.0.0.11', 'port': 5555})

    def test_unauthorized_device_reports_authorization_required(self):
        with patch.object(adb_devices.adb, 'connect'), \
                patch.object(adb_devices.adb, 'list', return_value=[device('10.0.0.11:5555', 'unauthorized')]), \
                self.assertRaisesRegex(RuntimeError, '尚未授权'):
            _connect_adb({'host': '10.0.0.11', 'port': 5555})

    def test_usb_serial_is_used_without_network_connect(self):
        with patch.object(adb_devices.adb, 'connect') as connect, \
                patch.object(adb_devices.adb, 'list', return_value=[device('R58M123456')]):
            self.assertEqual(_connect_adb({'host': 'R58M123456'})['serial'], 'R58M123456')
        connect.assert_not_called()

    def test_ipv6_address_and_invalid_ports(self):
        with patch.object(adb_devices.adb, 'connect') as connect, \
                patch.object(adb_devices.adb, 'list', return_value=[device('[::1]:5555')]):
            _connect_adb({'host': '::1', 'port': '5555'})
        connect.assert_called_once_with('[::1]:5555', timeout=5)
        for port in ('0', '65536', 'not-a-port'):
            with self.subTest(port=port), self.assertRaises(ValueError):
                _connect_adb({'host': '10.0.0.11', 'port': port})

    def connection(self, host='10.0.0.11', port='5555'):
        connection = Connection.__new__(Connection)
        connection.logger = Mock()
        connection.config_set = Mock()
        connection.adbIP, connection.adbPort = host, port
        connection.serial = adb_devices.device_serial(host, port) if host != 'auto' else 'auto'
        return connection

    def test_remote_ports_do_not_trigger_local_emulator_detection_or_switch(self):
        for port in ('7555', '16384'):
            with self.subTest(port=port):
                connection = self.connection(port=port)
                connection.adb_getprop = Mock()
                connection.list_devices = Mock(return_value=[device('127.0.0.1:16385')])
                connection.detect_device()
                connection.check_mumu_keep_alive()
                self.assertEqual(connection.serial, f'10.0.0.11:{port}')
                connection.config_set.set.assert_not_called()
                connection.adb_getprop.assert_not_called()

    def test_auto_select_preserves_usb_serial_and_handles_empty_device_list(self):
        connection = self.connection('auto', '')
        connection.list_devices = Mock(return_value=[device('R58M123456')])
        connection.detect_device()
        self.assertEqual(connection.serial, 'R58M123456')
        self.assertEqual(connection.adbPort, '')
        connection = self.connection('auto', '')
        connection.list_devices = Mock(return_value=[])
        with self.assertRaises(RequestHumanTakeOver):
            connection.detect_device()

    def test_only_confirmed_serial_is_published(self):
        connection = self.connection()
        signal = connection.device_signal = Mock()
        with patch('core.device.connection.connect_device', return_value={'serial': 'USB123', 'state': 'device'}):
            connection.adb_connect()
        signal.emit.assert_called_with('USB123')
        connection.set_serial('USB456')
        signal.emit.assert_called_with(None)
        signal.reset_mock()
        with patch('core.device.connection.connect_device', side_effect=RuntimeError('offline')), \
                self.assertRaises(RequestHumanTakeOver):
            connection.adb_connect()
        self.assertEqual(signal.emit.call_args_list, [call(None)])

    def test_adb_server_reset_invalidates_confirmed_device(self):
        connection = self.connection()
        signal = connection.device_signal = Mock()
        with patch.object(adb_devices.adb, 'server_kill') as kill:
            connection.kill_adb()
        kill.assert_called_once_with()
        signal.emit.assert_called_once_with(None)

    def test_task_connection_failure_stops_initialization(self):
        connection = self.connection()
        with patch('core.device.connection.connect_device', side_effect=RuntimeError('offline')), \
                self.assertRaises(RequestHumanTakeOver):
            connection.adb_connect()


class MuMuAddressTests(unittest.TestCase):
    def setUp(self):
        install = os.path.abspath('MuMu Player')
        self.exe = os.path.join(install, 'nx_main', 'MuMuManager.exe')
        self.registry = Mock()
        values = {'InstallLocation': install, 'DisplayVersion': '6.0.0'}
        self.registry.QueryValueEx.side_effect = lambda key, name: (values[name], 1)
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.dict('sys.modules', winreg=self.registry))
        stack.enter_context(patch.object(mumu_manager_api, 'os', SimpleNamespace(name='nt', path=os.path)))
        self.run = stack.enter_context(patch.object(mumu_manager_api.subprocess, 'run'))

    def test_address_lookup_defaults_to_instance_zero_without_launching(self):
        self.run.return_value.stdout = '{"adb_host": "127.0.0.1", "adb_port": 16401}'
        self.assertEqual(emulator_manager.get_adb_address('mumu'), '127.0.0.1:16401')
        self.run.assert_called_once()
        self.assertEqual(self.run.call_args.args[0], [self.exe, 'adb', '-v', '0'])

    def test_global_launch_uses_the_same_manager_and_queries_address_once(self):
        self.run.side_effect = [
            Mock(), Mock(stdout='{"adb_host": "127.0.0.1", "adb_port": 17777}'),
            Mock(stdout='{"player_state": "start_finished"}'),
        ]
        result = emulator_manager.start_simulator_classic('mumu_global', '2', return_status=True)
        self.assertEqual(result, ['start_finished', '127.0.0.1:17777'])
        self.assertEqual([c.args[0] for c in self.run.call_args_list], [
            [self.exe, 'control', '-v', '2', 'launch'],
            [self.exe, 'adb', '-v', '2'],
            [self.exe, 'info', '-v', '2'],
        ])
        for lookup in self.registry.OpenKey.call_args_list:
            self.assertIn('MuMuPlayerGlobal', lookup.args[1])

    def test_launch_falls_back_to_instance_port_when_address_is_missing(self):
        self.run.return_value.stdout = '{}'
        self.assertEqual(emulator_manager.start_simulator_classic('mumu', 3), '127.0.0.1:16480')
        self.assertEqual(self.run.call_count, 2)
        self.assertEqual(self.run.call_args_list[0], call([self.exe, 'control', '-v', '3', 'launch']))

    def test_legacy_manager_is_beside_the_display_icon(self):
        home = os.path.abspath('MuMu Player')
        icon = os.path.join(home, 'player.exe')
        values = {'DisplayVersion': '4.0', 'DisplayIcon': f'"{icon}",-1'}
        self.registry.QueryValueEx.side_effect = lambda key, name: (values[name], 1)
        self.assertEqual(emulator_manager.mumu_api_backend('mumu', operation='get_path'), home)
        self.assertEqual(emulator_manager.mumu_api_backend('mumu', operation='get_manager_path'),
                         os.path.join(home, 'MuMuManager.exe'))
        self.run.assert_not_called()

    def test_invalid_registry_entry_falls_back_to_quoted_newer_install(self):
        install = os.path.abspath('MuMu Player')
        self.registry.QueryValueEx.side_effect = [('bad', 1), ('7.0', 1), (f'"{install}"', 1)]
        self.assertEqual(emulator_manager.mumu_api_backend('mumu', operation='get_manager_path'), self.exe)
        self.assertEqual(self.registry.CloseKey.call_count, 2)
        self.run.assert_not_called()

    def test_missing_install_and_invalid_instance_do_not_run_manager(self):
        self.registry.OpenKey.side_effect = FileNotFoundError
        self.assertIsNone(emulator_manager.get_adb_address('mumu_global', 1))
        with self.assertRaisesRegex(ValueError, 'INVALID_INPUT'):
            emulator_manager.get_adb_address('mumu', 1537)
        self.run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
