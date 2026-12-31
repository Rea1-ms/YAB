import unittest
from unittest.mock import Mock, patch

from core import coupons
from develop_tools.test_output import new_test_directory
from module import redeem_code


class CouponTests(unittest.TestCase):
    def setUp(self):
        self.folder = new_test_directory(self, 'redeem-')
        self.item = coupons.COUPONS[0]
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
