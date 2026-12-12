"""Best-effort handling of the English Global client's Google Play update."""
import time

from core import image
from core.exception import GameUnderMaintenance, RequestHumanTakeOver

STORE = 'com.android.vending'


def supported(worker):
    return worker.is_android_device and worker.server == 'Global' and worker.identifier == 'Global_en-us'


def dialog(worker, name):
    return (image.compare_image(worker, 'main_page_' + name, threshold=0.91)
            and image.compare_image(worker, 'main_page_client-confirm', threshold=0.91))


def listing(worker):
    return image.compare_image(worker, 'main_page_play-listing', threshold=0.92, rgb_diff=85)


def handle(worker):
    """Consume update screens until the game is in the foreground again."""
    deadline = time.monotonic() + 300
    last_action = {}
    launched = False
    while worker.flag_run:
        if time.monotonic() >= deadline:
            raise RequestHumanTakeOver('谷歌商店更新等待超时，请检查下载状态后重新运行。')
        package = worker.connection.get_current_package()
        action = None
        if package == worker.package_name:
            if launched and not listing(worker):
                return
            if dialog(worker, 'client-maintenance'):
                raise GameUnderMaintenance('游戏正在维护')
            if not launched and dialog(worker, 'client-update-notice'):
                action, point = '前往谷歌商店', (640, 505)
        elif package == STORE and listing(worker):
            if not launched and image.compare_image(worker, 'main_page_play-ready', threshold=0.94):
                worker.logger.info('谷歌商店显示游戏可启动，返回蔚蓝档案')
                worker.u2.app_start(worker.package_name, worker.activity_name)
                launched = True
            elif not launched and image.compare_image(worker, 'main_page_play-update', threshold=0.94):
                action, point = '更新蔚蓝档案', (174, 439)

        now = time.monotonic()
        if action and now - last_action.get(action, float('-inf')) >= 5:
            worker.logger.info(action)
            worker.click(*point, wait_over=True)
            last_action[action] = now
        time.sleep(1)
        worker.update_screenshot_array()
    raise RequestHumanTakeOver()
