from __future__ import annotations

import time
import typing
from typing import TYPE_CHECKING

from requests.exceptions import RequestException

from core import color, image, position
from core.color import match_rgb_feature
from core.exception import GameUnderMaintenance, FunctionCallTimeout, OcrInternalError, PackageIncorrect, RequestHumanTakeOver

if TYPE_CHECKING:
    from core.Baas_thread import Baas_thread

_BLACK_SCREEN_TIMEOUT = 60
AUTH_TIMEOUT_NOTICE_FEATURE = 'main_page_auth-timeout-notice'
AUTH_TIMEOUT_NOTICE_CLICK = (640, 504)


def co_detect(
    self: Baas_thread,
    rgb_ends: typing.Union[list[str], str] = None,
    rgb_reactions: dict = None,
    img_ends: typing.Union[list, str, tuple] = None,
    img_reactions: dict = None,
    skip_first_screenshot=False,
    tentative_click=False,
    tentative_x=1238,
    tentative_y=45,
    max_fail_cnt=10,
    pop_ups_rgb_reactions: dict = None,
    pop_ups_img_reactions: dict = None,
    time_out=600,
    check_pkg_interval=20,
    img_errors: dict = None,
    before_reaction: typing.Callable = None,
    recover_on_auth_timeout=True,
):
    """
        Detects specific RGB or image features on the screen and performs actions based on the detection.

        Args:
            self: The BAAS thread.
            rgb_ends (list, optional): RGB features that indicate the end of detection.
            rgb_reactions (dict, optional): Possible RGB features and their corresponding click positions.
            img_ends (list or str or tuple, optional): Image features that indicate the end of detection.
            img_reactions (dict, optional): Possible image features and their corresponding click positions.
            skip_first_screenshot (bool, optional): Whether to skip the first screenshot to save time.
            tentative_click (bool, optional): Whether to perform tentative clicks if detection fails.
            tentative_x (int, optional): X-coordinate for tentative clicks.
            tentative_y (int, optional): Y-coordinate for tentative clicks.
            max_fail_cnt (int, optional): The count of recognition failures before performing a tentative click.
            pop_ups_rgb_reactions (dict, optional): Map RGB features to click positions or callbacks taking the worker.
            pop_ups_img_reactions (dict, optional): Possible image features for pop-ups and their corresponding click positions.
            time_out (int, optional): Timeout(second(s)) for the detection process.
            check_pkg_interval (int, optional): Interval(second(s)) for checking the current package.
            img_errors (dict, optional): Image features that stop the task with an explanatory message.
            before_reaction (callable, optional): Called with the feature and click position before
                a stage reaction or main-page overlay click is dispatched.
            recover_on_auth_timeout (bool): Restart the task on CN session expiry. Lobby
                navigation dismisses the notice in place and continues through login.

        Raises:
            FunctionCallTimeout: If the detection process times out.
            PackageIncorrect: If the current package is incorrect.
            RequestHumanTakeOver: If the detection process is stopped manually.

        Returns:
            str: The name of the detected end feature.
    """

    # Loading the task package also imports tasks that need this module's constants.
    from module import google_play_update

    # Initialize variables
    fail_cnt = 0
    black_since = None
    self.last_click_time = 0
    self.last_click_position = (0, 0)
    self.last_click_name = ""
    start_time = time.time()
    feature_last_appear_time = start_time
    last_check_pkg_time = start_time

    # Convert single RGB or image features to lists
    if type(rgb_ends) is not list:
        rgb_ends = [rgb_ends]
    if type(img_ends) is not list:
        img_ends = [img_ends]

    play_handled = False
    while self.flag_run:
        current_time = time.time()
        if skip_first_screenshot:
            skip_first_screenshot = False
        else:
            self.update_screenshot_array()
        # time out check
        if current_time - start_time > time_out:
            raise FunctionCallTimeout("Co_detect function timeout reached.")

        if google_play_update.supported(self):
            if google_play_update.dialog(self, 'client-maintenance'):
                raise GameUnderMaintenance('游戏正在维护')
            if (google_play_update.dialog(self, 'client-update-notice')
                    or google_play_update.listing(self)):
                if play_handled:
                    raise RequestHumanTakeOver('返回游戏后仍要求商店更新，请检查客户端版本。')
                google_play_update.handle(self)
                black_since = None
                fail_cnt = 0
                skip_first_screenshot = True
                play_handled = True
                feature_last_appear_time = time.time()
                continue

        # package check
        if self.is_android_device:
            if (current_time - feature_last_appear_time > check_pkg_interval
                and current_time - last_check_pkg_time > check_pkg_interval):
                last_check_pkg_time = current_time
                pkgName = self.connection.get_current_package()
                self.logger.info(f"Current package name: {pkgName}")
                if pkgName != self.package_name:
                    raise PackageIncorrect(pkgName)

        # loading check
        color.wait_loading(self)

        # A transition can be black. Never probe it, but keep checking the
        # foreground package and let a persistent black screen trigger recovery.
        if tentative_click and not self.latest_img_array.any():
            fail_cnt = 0
            now = time.monotonic()
            if black_since is None:
                black_since = now
            elif now - black_since >= _BLACK_SCREEN_TIMEOUT:
                message = f"画面连续全黑 {int(now - black_since)} 秒，停止试探点击并请求恢复游戏"
                self.logger.warning(message)
                raise FunctionCallTimeout(message)
            continue
        black_since = None

        # A blocking store error must not be dismissed by generic popup handling.
        if img_errors:
            for feature, message in img_errors.items():
                if match_img_feature(self, feature):
                    raise RequestHumanTakeOver(message)

        if (recover_on_auth_timeout and self.server == 'CN'
                and AUTH_TIMEOUT_NOTICE_FEATURE in position.image_dic.get(getattr(self, 'identifier', None), {})
                and match_img_feature(self, AUTH_TIMEOUT_NOTICE_FEATURE)):
            self.logger.warning('国服登录已超时，确认后请求恢复任务。')
            self.click(*AUTH_TIMEOUT_NOTICE_CLICK)
            raise FunctionCallTimeout('国服登录已超时。')

        # These overlays can cover a screen whose normal end/reaction features
        # are still visible. Close them before accepting the underlying screen.
        if handle_global_main_page_overlay(self, before_reaction):
            fail_cnt = 0
            feature_last_appear_time = current_time
            continue

        # exit the stage if any end feature is matched
        for rgb_feature in rgb_ends:
            if rgb_feature is None:
                continue
            if color.match_rgb_feature(self, rgb_feature):
                self.logger.info("Stage ended with matched RGB feature: " + rgb_feature)
                return rgb_feature
        for img_feature in img_ends:
            if img_feature is None:
                continue
            if match_img_feature(self, img_feature):
                self.logger.info('Stage ended with matched img feature: ' + str(img_feature))
                return img_feature

        # click if match reaction rules
        matched = False
        if rgb_reactions is not None:
            for rgb_feature, click in rgb_reactions.items():
                if match_rgb_feature(self, rgb_feature):
                    matched = True
                    feature_last_appear_time = current_time
                    if (current_time - self.last_click_time <= 2
                        and self.last_click_position[0] == click[0] and self.last_click_position[1] == click[1]
                        and self.last_click_name == rgb_feature):
                        # avoid duplicated clicks

                        break
                    self.logger.info(f"RGB feature: {rgb_feature} -> Click @ ({click[0]},{click[1]})")
                    if click[0] >= 0 and click[1] >= 0:
                        if before_reaction is not None:
                            before_reaction(rgb_feature, (click[0], click[1]))
                        self.last_click_time = current_time
                        self.click(click[0], click[1])
                        self.last_click_position = (click[0], click[1])
                        self.last_click_name = rgb_feature
                    break
        if not matched and img_reactions is not None:
            for img_feature, click in img_reactions.items():
                threshold = 0.8 if len(click) < 3 else click[2]
                rgb_diff = 20 if len(click) < 4 else click[3]
                if match_img_feature(self, img_feature, threshold, rgb_diff):
                    matched = True
                    feature_last_appear_time = current_time
                    if (time.time() - self.last_click_time <= 2
                        and self.last_click_position[0] == click[0] and self.last_click_position[1] == click[1]
                        and self.last_click_name == img_feature):
                        break
                    self.logger.info(f"Image feature: {img_feature} -> Click @ ({click[0]},{click[1]})")
                    if click[0] >= 0 and click[1] >= 0:
                        if before_reaction is not None:
                            before_reaction(img_feature, (click[0], click[1]))
                        self.last_click_time = feature_last_appear_time
                        self.click(click[0], click[1])
                        self.last_click_position = (click[0], click[1])
                        self.last_click_name = img_feature
                    break
        if matched or deal_with_pop_ups(self, pop_ups_rgb_reactions, pop_ups_img_reactions):
            fail_cnt = 0
        elif tentative_click:
            fail_cnt += 1
            if fail_cnt > max_fail_cnt:
                self.logger.info(
                    f"Performing tentative click @ ({tentative_x},{tentative_y}) due to recognition failure.")
                self.click(tentative_x, tentative_y)
                fail_cnt = 0
                time.sleep(self.screenshot_interval * 5)

    if not self.flag_run:
        raise RequestHumanTakeOver("Request Human Take Over.")


_UPDATE_NOTICE_SCHEDULE = 'main_page_update-notice-schedule'
_UPDATE_NOTICE_TIME_AREA = (317, 355, 763, 388)


def handle_global_main_page_overlay(self, before_reaction=None):
    if self.server != 'Global':
        return False
    # This dialog's close icon also matches the generic task unlock notice.
    if (image.compare_image(self, 'main_page_request-failed-10010')
            and image.compare_image(self, 'main_page_request-failed-confirm')):
        feature, click = 'main_page_request-failed-10010', (640, 505)
    elif image.compare_image(self, _UPDATE_NOTICE_SCHEDULE):
        feature, click = _UPDATE_NOTICE_SCHEDULE, (1173, 75)
    # Recognize startup promotions by the footer icon and click the fixed close
    # position. The close icon can vary with the banner artwork.
    elif (image.compare_image(self, 'main_page_startup-promo-dismiss')
            or image.compare_image(self, 'main_page_startup-promo-dismiss-2')
            or image.compare_image(self, 'main_page_startup-promo-dismiss-light')
            or image.compare_image(self, 'main_page_startup-promo-dismiss-dark')):
        feature, click = 'main_page_startup-promo-dismiss', (1173, 75)
    # The news list and article view select different toolbar icons.
    elif ((image.compare_image(self, 'main_page_news-webview')
            or image.compare_image(self, 'main_page_news-webview-detail')
            or match_img_feature(self, 'main_page_news'))
            and image.compare_image(self, 'main_page_news-webview-close')):
        feature, click = 'main_page_news-webview', (1214, 43)
    # Single-product notice: require the price tag and both button edges, not just a generic X.
    elif (image.compare_image(self, 'main_page_new-product-close')
            and image.compare_image(self, 'main_page_new-product-card')
            and image.compare_image(self, 'main_page_new-product-buttons')):
        feature, click = 'main_page_new-product-close', (936, 96)
    elif image.compare_image(self, 'main_page_login-store'):
        if image.compare_image(self, 'main_page_login-store-session-unchecked', threshold=0.95):
            feature, click = 'main_page_login-store-session-unchecked', (572, 610)
        else:
            feature, click = 'main_page_login-store', (886, 165)
    else:
        return False
    if (self.last_click_name == feature and self.last_click_position == click
            and time.time() - self.last_click_time <= 2):
        return True
    if before_reaction is not None:
        before_reaction(feature, click)
    if feature == _UPDATE_NOTICE_SCHEDULE:
        try:
            schedule = self.ocr.get_region_res(
                self, _UPDATE_NOTICE_TIME_AREA, language='en-us', log_info='维护时段'
            )
            if not schedule.strip():
                self.logger.warning('更新预告的维护时段未识别到文字')
        except (OcrInternalError, RequestException) as error:
            self.logger.warning(f'更新预告的维护时段识别失败：{error}')
    self.logger.info(f'Found overlay: {feature} -> Click @ {click}')
    self.click(*click, wait_over=True)
    self.last_click_time = time.time()
    self.last_click_position = click
    self.last_click_name = feature
    return True


def deal_with_pop_ups(self, pop_ups_rgb_reactions: dict = None, pop_ups_img_reactions: dict = None):
    common_pop_ups = {
        "reward_acquired": (640, 100),
        "relationship_rank_up": (640, 100),
        "level_up": (640, 200)
    }
    if pop_ups_rgb_reactions is not None:
        common_pop_ups.update(pop_ups_rgb_reactions)
    for rgb_feature, reaction in common_pop_ups.items():
        if color.match_rgb_feature(self, rgb_feature):
            self.logger.info("Found pop-ups RGB feature: " + rgb_feature)
            if callable(reaction):
                reaction(self)
                return True, rgb_feature
            click = reaction
            if click[0] >= 0 and click[1] >= 0:
                self.click(click[0], click[1])
                self.last_click_time = time.time()
                self.last_click_position = (click[0], click[1])
                self.last_click_name = rgb_feature
                return True, rgb_feature
    common_task_img_reactions = {
        'CN': {
            'main_page_net-work-unstable': (767, 501),
        },
        'JP': {
            'main_page_net-work-unstable': (767, 501),
        },
        'Global': {
            'main_page_net-work-unstable': (767, 501),
            'main_page_store-service-unavailable': (640, 500),
            'main_page_request-failed-notice': (640, 513),
        }
    }
    common_task_img_reactions = common_task_img_reactions[self.server]
    if pop_ups_img_reactions is not None:
        common_task_img_reactions.update(pop_ups_img_reactions)
    for rgb_feature, click in common_task_img_reactions.items():
        if match_img_feature(self, rgb_feature):
            if (rgb_feature == 'main_page_net-work-unstable' and self.last_click_name == rgb_feature
                    and time.time() - self.last_click_time < 2):
                return True, rgb_feature
            self.logger.info("find " + rgb_feature)
            if rgb_feature == "activity_choose-buff":
                choose_buff(self)
            if click[0] >= 0 and click[1] >= 0:
                self.click(click[0], click[1])
                self.last_click_time = time.time()
                self.last_click_position = (click[0], click[1])
                self.last_click_name = rgb_feature
                return True, rgb_feature
    return False


def choose_buff(self):
    self.logger.info("Choose Buff")
    img_possibles = {
        "activity_buff-one-of-three": (628, 467),
        "activity_buff-two-of-three": (628, 467),
    }
    img_ends = "activity_buff-three-of-three"
    co_detect(self, None, None, img_ends, img_possibles, True)


def match_img_feature(
    self: Baas_thread,
    img_feature: typing.Union[tuple, str],
    threshold: float = 0.8,
    rgb_diff: int = 20
) -> bool:
    if type(img_feature) is tuple:
        image_name = img_feature[0]
        length = len(img_feature)
        if length >= 2:
            threshold = img_feature[1]
        if length >= 3:
            rgb_diff = img_feature[2]
    else:
        image_name = img_feature
    if image_name == "main_page_news" and self.server == "Global":
        # A lone house icon is not enough to dismiss an overlay.
        if not image.compare_image(self, "main_page_news-webview-close"):
            return False
        if getattr(self, "is_android_device", True):
            return image.match_scaled_icon(self, image_name, (0, 50, 160, 200),
                                           (1.0, 1.30, 1.14, 0.88, 1.48, 1.70),
                                           max(threshold, 0.85), rgb_diff)
    return image.compare_image(self, image_name, threshold, rgb_diff)


def match_any_img_feature(self: Baas_thread, featureList: list[typing.Union[tuple, str]]) -> bool:
    for img_feature in featureList:
        if match_img_feature(self, img_feature):
            return True
    return False


MAIN_PAGE_BUS_BUTTON = {
    'CN': (1195, 576),
    'JP': (1200, 640),
    'Global': (1200, 640),
}


# pop-ups that only appear once
GAME_ONE_TIME_POP_UPS = {
    'CN': {
        'main_page_news': (1142, 104),
        'main_page_news2': (1142, 104),
        'main_page_item-expire': (925, 119),
        'main_page_event-ending-notice': (925, 119),
        'main_page_renewal-month-card': (927, 109),
        'main_page_draw-card-point-exchange-to-stone-piece-notice': (933, 155)
    },
    'JP': {
        'main_page_news': (1142, 104),
        'main_page_account-transfer-notice': (1006, 138),
        'main_page_fieldwork-notice': (1117, 190),
        'main_page_draw-card-point-exchange-to-stone-piece-notice': (933, 155)
    },
    'Global': {
        'main_page_news': (1214, 43),
        'main_page_notice2': (936, 96),
        'main_page_welcome-reward': (640, 548),
        'main_page_item-expired-notice': (922, 159),
        'main_page_item-expiring-notice': (931, 132),
        'main_page_Failed-to-convert-errorResponse': (641, 511),
        'main_page_Failed-to-receive-Platform-Steam-GetEntitlementsAsJsonArray': (641, 511),
        'main_page_Failed-to-request-prices': (641, 511),
        'main_page_draw-card-point-exchange-to-stone-piece-notice': (933, 155)
    }
}
