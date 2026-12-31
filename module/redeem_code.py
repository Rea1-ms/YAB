"""Redeem official coupons on the English Android Global client."""

import time

from core import color, coupons, image
from core.exception import RequestHumanTakeOver

CONFIRM = 'Do you want to use the coupon?'
SUCCESS = 'The coupon has been redeemed.\nPlease check your item in the game.'


def _check(worker):
    if not worker.flag_run or worker.connection.get_current_package() != worker.package_name:
        raise RequestHumanTakeOver('兑换中止，请确认游戏仍在前台')


def _wait(worker, predicate, timeout=8):
    deadline = time.monotonic() + timeout
    while worker.flag_run and time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.3)
    return False


def _screen(worker, *names):
    worker.latest_img_array = worker.get_screenshot_array()
    return all(image.compare_image(worker, 'main_page_coupon-' + name) for name in names)


def _tap(worker, x, y):
    _check(worker)
    worker.click(x, y, wait_over=True)


def _row(worker):
    if not _screen(worker, 'heading'):
        return None
    label = image.search_in_area(worker, 'main_page_coupon-label', (310, 181, 464, 570), threshold=0.9)
    if not label:
        return None
    y = label[1] + 21
    button = image.search_in_area(worker, 'main_page_coupon-button', (819, y-27, 971, y+27), threshold=0.9)
    return y if button else None


def _open(worker):
    worker.to_main_page()
    if not _screen(worker, 'menu') or not color.match_rgb_feature(worker, 'main_page'):
        return False
    _tap(worker, 1226, 37)
    if not _wait(worker, lambda: _screen(worker, 'menu-title', 'account')):
        return False
    _tap(worker, 765, 257)
    if not _wait(worker, lambda: _screen(worker, 'heading')):
        return False
    for step in range(5):
        y = _row(worker)
        if y and _row(worker) == y:
            _tap(worker, 889, y)
            return _wait(worker, lambda: _screen(worker, 'web', 'close'), timeout=12)
        if step == 4 or not image.compare_image(worker, 'main_page_coupon-heading'):
            break
        _check(worker)
        worker.swipe(654, 515, 654, 290, 0.65, post_sleep_time=1)
    return False


def _close(worker):
    for _ in range(5):
        if _screen(worker, 'web', 'close'):
            _tap(worker, 1178, 117)
        elif image.compare_image(worker, 'main_page_coupon-heading'):
            _tap(worker, 957, 134)
        elif image.compare_image(worker, 'main_page_coupon-menu-title'):
            _tap(worker, 850, 183)
        elif color.match_rgb_feature(worker, 'main_page'):
            return True
        time.sleep(1.2)
    return False


def _control(worker, kind, text=None):
    selector = {'packageName': worker.package_name, 'className': 'android.widget.' + kind}
    if text is not None:
        selector['text'] = text
    return worker.u2(**selector)


def _fill(worker, code, previous=''):
    field = _control(worker, 'EditText')
    button = _control(worker, 'Button', 'Redeem')
    if not _wait(worker, lambda: field.count == button.count == 1):
        return False
    # The webview retains the last successful code when its receipt is dismissed.
    if field.get_text() not in ('', code, previous):
        return False
    _check(worker)
    field.set_text(code)
    if not _wait(worker, lambda: field.get_text() == code):
        return False
    if _wait(worker, lambda: 'mInputShown=true' in worker.connection.adb_shell_bytes(
            ['dumpsys', 'input_method']), timeout=1.5):
        _check(worker)
        worker.u2.press('back')
    return _wait(worker, lambda: button.count == field.count == 1 and field.get_text() == code)


def _submit(worker, coupon, previous=''):
    code = coupon['code']
    if not _fill(worker, code, previous):
        return False
    _check(worker)
    if not coupons.available(coupon):
        return False
    _control(worker, 'Button', 'Redeem').click(timeout=0)
    prompt = _control(worker, 'TextView', CONFIRM)
    ok = _control(worker, 'Button', 'OK')
    if not _wait(worker, lambda: prompt.count == ok.count == 1):
        return False
    if _control(worker, 'EditText').get_text() != code or not coupons.available(coupon):
        return False
    # A lost result or interrupted process must not trigger another confirmation.
    _record(worker, code, 'pending')
    _check(worker)
    ok.click(timeout=0)
    success = _control(worker, 'TextView', SUCCESS)
    if not _wait(worker, lambda: success.count == 1, timeout=12):
        worker.logger.warning('兑换回执未确认，请手动核对，自动任务不会重试')
        return False
    _record(worker, code, 'success')
    worker.logger.info(f'{code} 兑换成功，请在游戏邮箱查看奖励')
    _check(worker)
    ok.click(timeout=0)
    return _wait(worker, lambda: success.count == 0)


def _record(worker, code, status):
    coupons.record(worker.config_path, code, status)
    if worker.coupon_signal is not None:
        worker.coupon_signal.emit()


def implement(worker):
    if not worker.is_android_device or worker.identifier != 'Global_en-us':
        worker.logger.warning('自动兑换仅支持安卓国际服英文界面，已跳过')
        return True
    feed = coupons.catalog.refresh()
    if not worker.flag_run:
        return False
    if feed['stale']:
        worker.logger.warning('国际服兑换码公告更新失败，使用已有资料')
    records = coupons.receipts(worker.config_path)
    codes = [item for item in feed['rows'] if item['region'] == worker.server
             and item['code'] not in records and coupons.available(item)]
    if not codes:
        worker.logger.info('暂无待自动兑换的有效兑换码')
        return True
    if not _open(worker):
        worker.logger.warning('未识别到兑换入口，已停止操作')
        return False
    previous = ''
    for coupon in codes:
        if not coupons.available(coupon):
            continue
        if not _submit(worker, coupon, previous):
            worker.logger.warning('未完成兑换，请查看游戏画面')
            return False
        previous = coupon['code']
    return _close(worker)
