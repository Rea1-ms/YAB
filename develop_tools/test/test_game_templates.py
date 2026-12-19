import importlib
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import cv2
import numpy as np

from core import image, picture, position
from module import joint_firing_drill
from module.activities import activity_utils

GLOBAL = ('Global_en-us', 'Global_zh-tw', 'Global_ko-kr')


class GameTemplateTests(unittest.TestCase):
    def worker(self, identifier, module, keys):
        data = importlib.import_module(f'src.images.{identifier}.x_y_range.{module}')
        templates = {}
        for key in keys:
            path = Path('src/images') / identifier / data.path / f'{key}.png'
            self.assertIn(path.name, [p.name for p in path.parent.iterdir()])
            templates[data.prefix + '_' + key] = cv2.imread(str(path))
        for target, value in [(position.image_dic, templates),
                              (position.image_x_y_range, {data.prefix: data.x_y_range})]:
            guard = patch.dict(target, {identifier: value})
            guard.start()
            self.addCleanup(guard.stop)
        return SimpleNamespace(identifier=identifier, server=identifier.split('_')[0], is_android_device=True,
                               ratio=1, latest_img_array=np.zeros((720, 1280, 3), np.uint8), logger=MagicMock())

    def test_cn_drill_layout(self):
        worker = self.worker('CN', 'joint_firing_drill', ['Assault-open', 'Shooting-lock', 'Shooting-next'])
        self.assertEqual(position.get_area('CN', 'drill_Shooting-lock'), (1046, 238, 1180, 282))
        self.assertFalse(image.compare_image(worker, 'drill_Assault-open'))
        worker.latest_img_array[234:257, 73:150] = position.image_dic['CN']['drill_Assault-open']
        self.assertEqual(joint_firing_drill.check_drill_state(worker), ('Assault', 'open'))
        for server, point in [('CN', (166, 440)), ('Global', (166, 440)), ('JP', (182, 363))]:
            worker.server = server
            with patch.object(picture, 'co_detect') as detect:
                joint_firing_drill.to_drill(worker, 'Assault')
                self.assertEqual(detect.call_args.args[4]['drill_select-drill-menu'], point)

    def test_jp_skip_notice_compatibility(self):
        worker = self.worker('JP', 'main_page', ['skip-notice', 'skip-notice-alt'])
        for key, template in position.image_dic['JP'].items():
            worker.latest_img_array.fill(0)
            self.assertFalse(image.compare_image(worker, key))
            x, y, r, b = position.get_area('JP', key)
            worker.latest_img_array[y:b, x:r] = template
            self.assertTrue(image.compare_image(worker, key))

    def test_cn_ap_and_activity(self):
        for module, key, rect in [
            ('purchase_ap', 'notice', (500, 159, 800, 190)),
            ('purchase_ap', 'notice-localized', (500, 159, 800, 190)),
            ('activity_common', 'unit-formation', (105, 7, 199, 38)),
            ('activity_common', 'reward-acquired', (494, 129, 786, 193)),
        ]:
            worker = self.worker('CN', module, [key])
            name, template = next(iter(position.image_dic['CN'].items()))
            self.assertFalse(image.compare_image(worker, name))
            x, y, r, b = rect
            worker.latest_img_array[y:b, x:r] = cv2.resize(template, (r-x, b-y))
            self.assertTrue(image.compare_image(worker, name))

    def test_cn_reward_fallback_only(self):
        for server in ['CN', 'JP', 'Global']:
            worker = SimpleNamespace(server=server)
            def detect(obj, rgb, reactions, ends, *args, **kwargs):
                self.assertIn('reward_acquired', rgb)
                self.assertEqual('activity_reward-acquired' in ends, server == 'CN')
                return 'activity_reward-acquired' if server == 'CN' else 'reward_acquired'
            with patch.object(picture, 'co_detect', side_effect=detect):
                self.assertEqual(activity_utils.start_story(worker), 'reward_acquired')
                self.assertEqual(activity_utils.start_mission(worker, 'test'), 'reward_acquired')

    def test_news_needs_close_even_at_non_native_density(self):
        for identifier in GLOBAL:
            worker = self.worker(identifier, 'main_page', ['news', 'news-webview-close'])
            templates = position.image_dic[identifier]
            for scale in (1, 1.30, 1.14, .88, 1.48, 1.70):
                with self.subTest(identifier=identifier, scale=scale):
                    frame = worker.latest_img_array
                    frame.fill(0)
                    icon = cv2.resize(templates['main_page_news'], None, fx=scale, fy=scale)
                    h, w = icon.shape[:2]
                    frame[97:97+h, 43:43+w] = icon
                    self.assertFalse(picture.match_img_feature(worker, 'main_page_news'))
                    frame[22:64, 1194:1235] = templates['main_page_news-webview-close']
                    self.assertTrue(picture.match_img_feature(worker, 'main_page_news'))
                    worker.is_android_device = False
                    self.assertFalse(picture.match_img_feature(worker, 'main_page_news'))
                    worker.is_android_device = True
                    frame[50:200, :160] = 0
                    self.assertFalse(picture.match_img_feature(worker, 'main_page_news'))
