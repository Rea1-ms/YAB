"""Lesson migration, confirmation and ticket spending boundaries."""

import json
import logging
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from core.config.config_init import check_config
from core.config.config_set import ConfigSet
from core.config.default_config import STATIC_DEFAULT_CONFIG
from core.config.lesson import LEGACY_CN_REGIONS, LEVELS, refresh_lesson_settings
from develop_tools.test_output import new_test_directory
from module import lesson

REGIONS = json.loads(STATIC_DEFAULT_CONFIG)['lesson_region_name']
CN = REGIONS['CN']
TIERS = 'lesson_each_region_object_priority'


class LessonConfigTests(unittest.TestCase):
    def setUp(self):
        root = new_test_directory(self, 'lesson-config-')
        self.enterContext(patch.dict(os.environ, {'YAB_CONFIG_DIR': str(root)}))
        self.enterContext(patch.object(ConfigSet, 'static_config', None))
        self.path = root / 'profiles/account/config.json'
        self.path.parent.mkdir(parents=True)

    def worker(self, **fields):
        self.path.write_text(json.dumps({'server': '官服', **fields}), encoding='utf-8')
        check_config('account')
        settings = ConfigSet('account')
        return SimpleNamespace(config_set=settings, config=settings.config, static_config=settings.static_config,
                               server=settings.server_mode, identifier=settings.server_mode,
                               logger=logging.getLogger('lesson'))

    def test_new_profiles_only_schedule_six(self):
        for server, key in [('官服', 'CN'), ('B服', 'CN'), ('国际服', 'Global_en-us'), ('日服PC端', 'JP')]:
            with self.subTest(server=server):
                config = self.worker(server=server).config
                size = len(REGIONS[key])
                self.assertEqual(config.lesson_region_catalog, REGIONS[key])
                self.assertEqual(config.lesson_times, [1] * 6 + [0] * (size - 6))
                self.assertEqual(config.lesson_each_region_object_priority, [list(LEVELS)] * size)

    def test_global_ocr_preserves_empty_rows(self):
        counts = [0, 5] + [0] * (len(REGIONS['Global_en-us']) - 2)
        worker = self.worker(server='国际服', lesson_times=counts, lesson_each_region_object_priority=[[], ['normal']])
        for language in ('Global_en-us', 'Global_ko-kr', 'Global_zh-tw'):
            worker.identifier = language
            self.assertTrue(refresh_lesson_settings(worker))
            self.assertEqual(worker.config.lesson_each_region_object_priority[:2], [[], ['normal']])

    def test_old_cn_requires_atomic_confirmation_before_purchase(self):
        for counts in ([1] * 6, [0, 4] + [0] * 8 + [2]):
            tiers = [[], ['normal']] + [list(LEVELS)] * 9
            worker = self.worker(server='B服', lesson_times=counts, lesson_each_region_object_priority=tiers,
                                 purchase_lesson_ticket_times='3')
            check_config('account')
            self.assertEqual(worker.config.lesson_region_catalog, list(LEGACY_CN_REGIONS))
            self.assertTrue(lesson.implement(worker))
            settings = ConfigSet('account')
            with self.assertRaises(ValueError):
                settings.set('lesson_region_catalog', CN)
            self.assertEqual(settings.read_snapshot().lesson_times, counts)
            fields = {'lesson_region_catalog': CN, 'lesson_times': counts + [0] * (len(CN) - len(counts)),
                      TIERS: tiers + [list(LEVELS)]}
            settings.set_fields(fields, expected=settings.revision)
            self.assertTrue(refresh_lesson_settings(worker))
            for key, value in fields.items():
                self.assertEqual(getattr(worker.config, key), value)
                self.assertEqual(getattr(settings.read_snapshot(), key), value)

    def test_bad_data_survives_restart_until_review(self):
        size = len(CN)
        for catalog, counts, rows in [(CN[::-1], [1] * size, [[]] * size), ([], [5, 0], [[], []]),
                                      (CN, [False] * size, [[]] * size), (CN, [100] * size, [[]] * size),
                                      (CN, [0] * size, None), (CN, [0] * size, [['unknown']] * size)]:
            fields = {'lesson_region_catalog': catalog, 'lesson_times': counts, TIERS: rows}
            worker = self.worker(**fields)
            check_config('account')
            saved = worker.config_set.read_snapshot()
            self.assertEqual({key: getattr(saved, key) for key in fields}, fields)
            self.assertTrue(lesson.implement(worker))
            worker.config_set.set_fields({'lesson_region_catalog': CN, 'lesson_times': [0] * size, TIERS: [[]] * size})
            self.assertTrue(refresh_lesson_settings(worker))

    def test_server_change_and_unreadable_profile_skip(self):
        worker = self.worker()
        ConfigSet('account').set('server', '日服')
        self.assertTrue(lesson.implement(worker))
        self.assertEqual(worker.config.server, '官服')
        self.path.write_text('{', encoding='utf-8')
        self.assertTrue(lesson.implement(worker))

    def test_unreachable_regions_never_assume_target(self):
        worker = self.worker()
        worker.flag_run = True
        with patch.object(lesson, 'to_select_location'), patch.object(lesson, 'switch_lesson_region_page',
                                                                    side_effect=[3, 0, 'NOT FOUND']):
            for current, observed in [(1, 3), (1, 0), (1, 'NOT FOUND')]:
                self.assertEqual(lesson.to_lesson_region(worker, 2, current), observed)
