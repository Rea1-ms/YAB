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
        self.assertFalse(common_shop.implement(worker))
        worker.to_main_page.assert_not_called()
        self.path.write_text('{', encoding='utf8')
        self.assertFalse(common_shop.implement(worker))
        worker.to_main_page.assert_not_called()
