import json
import os
import unittest
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock, patch

from core.config.config_init import check_and_update_user_config
from core.config.config_set import ConfigSet
from core.config.default_config import STATIC_DEFAULT_CONFIG
from core.config.generated_static_config import StaticConfig
from develop_tools.test_output import new_test_directory
from module.shop import common_shop, tactical_challenge_shop
from server.service import BaasService


class ShopCatalogTests(unittest.TestCase):
    def setUp(self):
        root = new_test_directory(self, 'catalog-')
        environment = patch.dict(os.environ, {'YAB_CONFIG_DIR': str(root)})
        environment.start()
        self.addCleanup(environment.stop)
        self.static = StaticConfig(**json.loads(STATIC_DEFAULT_CONFIG))
        guard = patch.object(ConfigSet, 'static_config', self.static)
        guard.start()
        self.addCleanup(guard.stop)
        self.path = root / 'profiles/shop/config.json'
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({'server': '国际服'}), encoding='utf8')
        check_and_update_user_config('shop')

    def worker(self):
        saved = ConfigSet('shop')
        return SimpleNamespace(config_set=saved, config=deepcopy(saved.config), server='Global',
                               static_config=self.static, logger=Mock(), to_main_page=Mock(), flag_run=True)

    def test_changed_catalog_keeps_selection_but_blocks_both_shops(self):
        for prefix, task, prices in [
            ('CommonShop', common_shop, self.static.common_shop_price_list),
            ('TacticalChallengeShop', tactical_challenge_shop, self.static.tactical_challenge_shop_price_list),
        ]:
            with self.subTest(shop=prefix):
                rows = prices['Global']
                flags = [1]+[0]*(len(rows)-1)
                ConfigSet('shop').set(prefix+'List', flags)
                worker = self.worker()
                before = deepcopy(rows)
                rows[0], rows[1] = rows[1], rows[0]
                check_and_update_user_config('shop')
                ConfigSet('shop').set('name', prefix)
                data = json.loads(self.path.read_text(encoding='utf8'))
                self.assertEqual(data[prefix+'List'], flags)
                self.assertEqual(data[prefix+'Catalog'], before)
                service = BaasService(Mock())
                with patch.object(service, '_usable_profile'):
                    self.assertTrue(service.provide_config_arg('shop')[prefix+'ListNeedsReview'])
                with patch.object(task, 'buy') as buy:
                    task.implement(worker)
                    worker.to_main_page.assert_not_called()
                    buy.assert_not_called()
                with self.assertRaises(ValueError):
                    ConfigSet('shop').set(prefix+'List', flags)
                ConfigSet('shop').set(prefix+'List', [0]*len(rows))
                ConfigSet('shop').set(prefix+'List', flags)
                self.assertEqual(getattr(ConfigSet('shop').config, prefix+'Catalog'), rows)

    def test_boundary_rereads_selection_and_checks_server(self):
        worker = self.worker()
        ConfigSet('shop').set('CommonShopList', [1]+[0]*23)
        with patch.object(common_shop, 'to_common_shop', side_effect=RuntimeError('opened')):
            with self.assertRaisesRegex(RuntimeError, 'opened'):
                common_shop.implement(worker)
            ConfigSet('shop').set('server', '官服')
            common_shop.implement(worker)
            self.assertEqual(worker.to_main_page.call_count, 1)

    def test_unknown_length_price_change_and_invalid_flags(self):
        flags = [1]+[0]*23
        ConfigSet('shop').set('CommonShopList', flags)
        self.static.common_shop_price_list['Global'][0][1] += 1
        worker = self.worker()
        common_shop.implement(worker)
        worker.to_main_page.assert_not_called()
        for bad in [[1]*16, ['1']*24, [2]*24, [1.0]*24]:
            with self.assertRaises(ValueError):
                ConfigSet('shop').set('CommonShopList', bad)
        with self.assertRaises(ValueError):
            ConfigSet('shop').set('CommonShopCatalog', [])
        self.assertEqual(ConfigSet('shop').config.CommonShopList, flags)

    def test_legacy_unknown_length_and_new_defaults(self):
        from core.config.default_config import DEFAULT_CONFIG
        self.assertEqual(json.loads(DEFAULT_CONFIG)['CommonShopList'], [0]*24)
        self.path.write_text(json.dumps({'server': '国际服', 'CommonShopList': [1]*16}), encoding='utf8')
        check_and_update_user_config('shop')
        worker = self.worker()
        self.assertEqual(worker.config.CommonShopList, [1]*16)
        self.assertTrue(common_shop.implement(worker))
        worker.to_main_page.assert_not_called()
        self.path.write_text('{', encoding='utf8')
        self.assertFalse(common_shop.implement(worker))
        worker.to_main_page.assert_not_called()

    def test_missing_catalog_cannot_authorize_same_length_after_restart(self):
        from core.config import default_config

        for key, table, task in [
            ('CommonShopList', 'common_shop_price_list', common_shop),
            ('TacticalChallengeShopList', 'tactical_challenge_shop_price_list', tactical_challenge_shop),
        ]:
            rows = getattr(self.static, table)['Global']
            flags = [1] + [0] * (len(rows) - 1)
            self.path.write_text(json.dumps({'server': '国际服', key: flags}), encoding='utf8')
            old = rows[0]
            rows[0], rows[1] = rows[1], rows[0]
            static = json.loads(STATIC_DEFAULT_CONFIG)
            static[table]['Global'] = rows
            svc = BaasService(Mock())
            with self.subTest(shop=key), patch.object(default_config, 'STATIC_DEFAULT_CONFIG', json.dumps(static)), \
                    patch.object(svc, '_usable_profile'), patch.object(task, 'buy') as buy, \
                    patch.object(task, 'to_common_shop') as enter, patch.object(task, 'goto_shop_by_name', create=True), \
                    patch.object(task, 'get_tactical_challenge_assets', return_value=9999, create=True), \
                    patch.object(task, 'to_shop_menu', create=True), patch.object(task.picture, 'co_detect') as confirm, \
                    patch.object(task, 'get_purchase_state', return_value='shop_purchase-available'):
                check_and_update_user_config('shop')
                ConfigSet('shop').set('name', 'other')
                check_and_update_user_config('shop')
                self.assertTrue(svc.provide_config_arg('shop')[key+'NeedsReview'])
                self.assertEqual(json.loads(self.path.read_text(encoding='utf8'))[key], flags)
                with self.assertRaises(ValueError):
                    ConfigSet('shop').set(key, flags)
                if task is tactical_challenge_shop:
                    with self.assertRaises(ValueError):
                        ConfigSet('shop').set('server', '官服')
                else:
                    ConfigSet('shop').set('server', '官服')
                    ConfigSet('shop').set('server', '国际服')
                w = self.worker()
                w.get_creditpoints = w.get_pyroxene = Mock(return_value=999999)
                w.get_screenshot_array = Mock()
                self.assertTrue(task.implement(w))
                enter.assert_not_called()
                buy.assert_not_called()
                confirm.assert_not_called()
                for value in ([0]*len(rows), [0, 1]+[0]*(len(rows)-2)):
                    result = svc.config_set('shop', {'key': key, 'value': value,
                                                     'revision': svc.provide_config_arg('shop')['_revision']})
                    self.assertEqual(result['type'], 'ack')
                self.assertFalse(svc.provide_config_arg('shop').get(key+'NeedsReview', False))
                self.assertTrue(task.implement(w))
                self.assertEqual([row for row, flag in zip(rows, buy.call_args.args[1]) if flag], [old])
                self.assertEqual(confirm.call_args.args[4]['shop_purchase-notice1'], (754, 581))

    def test_only_pending_review_allows_scheduled_post_and_next_tick(self):
        from core import Baas_thread as bt
        from develop_tools.test.test_task_errors import TaskErrorTests

        for status in ('review', 'server', 'read_error', 'stop'):
            with self.subTest(status=status):
                self.path.write_text(json.dumps({'server': '国际服'}), encoding='utf8')
                ConfigSet('shop').set('CommonShopList', [1]+[0]*23)
                rows = self.static.common_shop_price_list['Global']
                rows[0], rows[1] = rows[1], rows[0]
                w = TaskErrorTests().worker()
                w.config_set = ConfigSet('shop')
                w.config, w.static_config, w.server = deepcopy(w.config_set.config), self.static, 'Global'
                w.daily_config_refresh, w.to_main_page, w.scheduler = Mock(), Mock(), Mock()
                w._game_closed, w.last_refresh_u2_time = False, 10**11
                if status == 'server':
                    ConfigSet('shop').set('server', '官服')
                elif status == 'read_error':
                    self.path.write_text('{', encoding='utf8')
                elif status == 'stop':
                    w.daily_config_refresh.side_effect = w.signal_stop
                w.scheduler.heartbeat.return_value = {'current_task': 'common_shop', 'pre_task': [], 'post_task': ['mail']}
                w.scheduler.systole.side_effect = lambda *_: w.signal_stop()
                with patch.dict(bt.func_dict, mail=Mock(return_value=True)), patch.object(bt, 'push'), \
                        patch.object(common_shop, 'to_common_shop') as enter:
                    w._run_schedule(0)
                    enter.assert_not_called()
                    self.assertEqual(bt.func_dict['mail'].call_count, int(status == 'review'))
                    self.assertEqual(w.scheduler.systole.call_count, int(status == 'review'))
