import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

from core import coupon_news, coupons
from develop_tools.test_output import new_test_directory
from module import redeem_code


class NoticeTests(unittest.TestCase):
    def setUp(self):
        self.entry = {'threadId': '123', 'communityId': '314', 'boardId': '3218', 'title': 'Special Gift!',
                      'release': 'ON', 'isDelete': False, 'isWebHide': False, 'user': {'isAdmin': True}}
        self.post = {**self.entry, 'createDate': 1798160400, 'content': (
            '<p>Event Period</p><p>- 12/31 (Thu) 12:00 PM &ndash; 1/1 (Fri) 12:59 AM (UTC)</p>'
            '<table><tr><td>Celebration Coupon Code</td></tr><tr><td><b>NEW</b>YEAR26</td></tr></table>'
            '<p>Event Gift</p><table><tr><td>Celebration Gift</td></tr><tr><td>Pyroxene&nbsp;x300</td></tr></table>')}

    def fetch(self):
        boards = [{'threads': [{**self.entry, 'boardId': '3028', 'title': 'Maintenance'}]},
                  {'threads': [self.entry]}, self.post]
        with patch.object(coupon_news, '_get', side_effect=boards):
            return coupon_news.fetch()

    def test_gift_title_and_inclusive_end_across_new_year(self):
        item = self.fetch()['NEWYEAR26']
        self.assertEqual(item['start'], datetime(2026, 12, 31, 12, tzinfo=timezone.utc).timestamp() * 1000)
        self.assertEqual(item['end'], datetime(2027, 1, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
        self.assertEqual(item['reward'], 300)
        self.assertEqual(item['source'], 'https://forum.nexon.com/bluearchive-en/board_view?board=3218&thread=123')

    def test_mismatched_or_untrusted_announcements_are_excluded(self):
        for change in [{'boardId': '3028'}, {'threadId': '124'}, {'communityId': '9'}, {'isDelete': True},
                       {'user': {'isAdmin': False}}, {'release': 'OFF'}, {'title': 'Other'}]:
            with self.subTest(change=change), patch.dict(self.post, change):
                self.assertEqual(self.fetch(), {})

    def test_ambiguous_and_malformed_details_are_excluded(self):
        for old, new in [('UTC', 'JST'), ('Thu', 'Wed'), ('12/31', '12/32'), ('YEAR26', ' YEAR26'),
                         ('x300', 'x?'), ('</table>', '<tr><td>Pyroxene x600</td></tr></table>')]:
            with self.subTest(new=new), patch.dict(self.post, content=self.post['content'].replace(old, new)):
                self.assertEqual(self.fetch(), {})


class CouponTests(unittest.TestCase):
    def setUp(self):
        self.folder = new_test_directory(self, 'redeem-')
        self.item = coupons.COUPONS[0]
        catalog = patch.object(coupons, 'catalog', coupons.Catalog())
        catalog.start()
        self.addCleanup(catalog.stop)
        source = patch.object(coupon_news, 'fetch', return_value={item['code']: item for item in coupons.COUPONS})
        self.fetch = source.start()
        self.addCleanup(source.stop)
        self.code = self.item['code']
        self.worker = Mock(is_android_device=True, identifier='Global_en-us', server='Global',
                           package_name='com.nexon.bluearchive', config_path=self.folder, flag_run=True)
        self.worker.connection.get_current_package.return_value = self.worker.package_name
        clock = patch('core.coupons.time')
        self.clock = clock.start()
        self.addCleanup(clock.stop)
        self.clock.time.return_value = self.item['start'] / 1000

    def test_skips_expired_future_and_wrong_client(self):
        for instant in (self.item['start'] - 1, self.item['end']):
            self.clock.time.return_value = instant / 1000
            self.assertTrue(redeem_code.implement(self.worker))
        self.clock.time.return_value = self.item['start'] / 1000
        for self.worker.identifier in ['CN', 'JP', 'Global_zh-tw', 'Global_ko-kr']:
            self.assertTrue(redeem_code.implement(self.worker))
        self.worker.identifier = 'Global_en-us'
        self.worker.is_android_device = False
        self.assertTrue(redeem_code.implement(self.worker))
        self.worker.to_main_page.assert_not_called()

    def test_online_code_is_shared_with_scheduler_and_manual_marks(self):
        item = {**self.item, 'code': 'NEWYEAR26'}
        self.fetch.return_value = {item['code']: item}
        with patch.object(redeem_code, '_open', return_value=True), \
                patch.object(redeem_code, '_submit', return_value=True) as submit, \
                patch.object(redeem_code, '_close', return_value=True):
            self.assertTrue(redeem_code.implement(self.worker))
            submit.assert_called_once_with(self.worker, item, '')
            coupons.mark(self.folder, item['code'], True)
            self.assertTrue(redeem_code.implement(self.worker))
            submit.assert_called_once()
        with self.assertRaises(ValueError):
            coupons.mark(self.folder, self.code, True)

    def test_refresh_failure_preserves_last_snapshot_then_accepts_withdrawal(self):
        item = {**self.item, 'code': 'NEWYEAR26'}
        self.fetch.side_effect = [TimeoutError(), {item['code']: item}, ValueError(), {}]
        with patch.object(coupons, 'monotonic', return_value=0) as clock:
            first = coupons.catalog.refresh()
            self.assertTrue(first['stale'])
            self.assertIn(self.item, first['rows'])
            clock.return_value = 61
            fresh = coupons.catalog.refresh()
            self.assertFalse(fresh['stale'])
            self.assertIn(item, fresh['rows'])
            clock.return_value = 110
            self.assertEqual(coupons.catalog.refresh(), fresh)
            clock.return_value = 122
            self.assertEqual(coupons.catalog.refresh(), {**fresh, 'stale': True})
            clock.return_value = 183
            self.assertNotIn(item, coupons.catalog.refresh()['rows'])

    def test_manual_skip_is_profile_local(self):
        coupons.mark(self.folder, self.code, True)
        self.assertTrue(redeem_code.implement(self.worker))
        self.worker.to_main_page.assert_not_called()
        self.assertEqual(coupons.receipts(self.folder / 'other'), {})
        coupons.mark(self.folder, self.code, False)
        self.assertEqual(coupons.receipts(self.folder), {})

    def submit(self, *, value=None, receipt=True):
        field = Mock(count=1)
        field.get_text.side_effect = ['', self.code, self.code, value or self.code]
        confirm = Mock(count=1)
        use = Mock(count=1)
        prompt = Mock(count=1)
        success = Mock(count=0)
        controls = {None: field, 'Redeem': use, 'OK': confirm,
                    'Do you want to use the coupon?': prompt,
                    'The coupon has been redeemed.\nPlease check your item in the game.': success}
        self.worker.u2.side_effect = lambda **selector: controls[selector.get('text')]
        self.worker.connection.adb_shell_bytes.return_value = 'mInputShown=true'

        def click(**_kwargs):
            self.assertIn(self.code, coupons.receipts(self.folder))
            success.count = int(receipt and confirm.click.call_count == 1)

        confirm.click.side_effect = click
        with patch.object(redeem_code, '_wait', side_effect=lambda _worker, predicate, **_: predicate()):
            completed = redeem_code._submit(self.worker, self.item)
        return completed, confirm.click.call_count

    def test_replace_only_our_previous_code(self):
        field = Mock(count=1)
        field.get_text.side_effect = ['USERINPUT', 'LASTCODE', self.code, self.code]
        self.worker.u2.side_effect = lambda **s: field if s['className'].endswith('EditText') else Mock(count=1)
        self.worker.connection.adb_shell_bytes.return_value = 'mInputShown=true'
        self.assertFalse(redeem_code._fill(self.worker, self.code, 'LASTCODE'))
        field.set_text.assert_not_called()
        self.assertTrue(redeem_code._fill(self.worker, self.code, 'LASTCODE'))
        field.set_text.assert_called_once_with(self.code)

    def test_changed_field_never_confirms(self):
        self.assertEqual(self.submit(value='OTHER'), (False, 0))
        self.assertEqual(coupons.receipts(self.folder), {})

    def test_lost_result_never_reconfirms(self):
        self.assertEqual(self.submit(receipt=False), (False, 1))
        self.assertEqual(coupons.receipts(self.folder), {self.code: 'pending'})
        self.assertTrue(redeem_code.implement(self.worker))
        self.worker.to_main_page.assert_not_called()

    def test_success_requires_receipt_and_cannot_be_unmarked(self):
        self.assertEqual(self.submit(), (True, 2))
        self.assertEqual(coupons.receipts(self.folder), {self.code: 'success'})
        with self.assertRaises(ValueError):
            coupons.mark(self.folder, self.code, False)
        self.assertTrue(redeem_code.implement(self.worker))
        self.worker.to_main_page.assert_not_called()
