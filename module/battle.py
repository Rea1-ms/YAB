"""Battle entry, speed selection and automatic combat shared by tasks."""

from core import color, picture
from core.exception import FunctionCallTimeout

FIGHT_BATTLE_RGB_FEATURES = {
    "fight_acc_phase1": [[[1180, 621]], [[195, 245, 195, 245, 195, 255]]],
    "fight_acc_phase2": [[[1180, 621]], [[100, 150, 200, 255, 200, 255]]],
    "fight_acc_phase3": [[[1180, 621]], [[200, 255, 180, 255, 0, 80]]],
    "fight_auto_off": [[[1170, 677]], [[195, 255, 195, 255, 195, 234]]],
    "fight_auto_on": [[[1170, 677]], [[200, 255, 180, 255, 0, 150]]],
}
DEFAULT_FIGHT_END_IMGS = ["normal_task_fight-confirm", "normal_task_fail-confirm"]


def _ensure_fight_rgb_features(self):
    if not hasattr(self, "rgb_feature") or self.rgb_feature is None:
        self.rgb_feature = {}
    for name, feature in FIGHT_BATTLE_RGB_FEATURES.items():
        self.rgb_feature.setdefault(name, feature)


def get_acceleration(self) -> int:
    """
    Determine the current acceleration phase based on the RGB value at (1180, 621),
    aligned with BAAS_Cpp fight_acc_phase1..3 (R/G capped at 245 for 1x to reject
    battle-intro pure-white flashes).

    Returns:
    int: 1, 2, 3 for acceleration phases, or -1 if unable to determine.
    """
    if color.rgb_in_range(self, 1180, 621, 195, 245, 195, 245, 195, 255):
        return 1
    elif color.rgb_in_range(self, 1180, 621, 100, 150, 200, 255, 200, 255):
        return 2
    elif color.rgb_in_range(self, 1180, 621, 200, 255, 180, 255, 0, 80):
        return 3
    return -1  # Unable to determine acceleration phase


def get_auto(self) -> int:
    """
    Determine the current auto mode status aligned with BAAS_Cpp fight_auto_off/on
    and off->on white flash at (1170, 677) / (1250, 677).

    Returns:
    int: 0 if Auto is off, 1 if Auto is on (or transitioning off->on), -1 if unknown.
    """
    if color.rgb_in_range(self, 1170, 677, 195, 255, 195, 255, 195, 234):
        return 0
    elif color.rgb_in_range(self, 1170, 677, 200, 255, 180, 255, 0, 150):
        return 1
    elif color.rgb_in_range(self, 1250, 677, 235, 255, 235, 255, 235, 255) or \
            color.rgb_in_range(self, 1170, 677, 235, 255, 235, 255, 235, 255):
        return 1
    return -1


def set_acc(self, target=3, img_ends=None, time_out=5):
    if target not in (1, 2, 3):
        raise ValueError(f"Unsupported acceleration phase target: {target}")
    _ensure_fight_rgb_features(self)
    end_imgs = DEFAULT_FIGHT_END_IMGS if img_ends is None else img_ends
    rgb_ends = f"fight_acc_phase{target}"
    rgb_reactions = {
        f"fight_acc_phase{phase}": (1254, 610)
        for phase in (1, 2, 3)
        if phase != target
    }
    try:
        return picture.co_detect(
            self,
            rgb_ends=rgb_ends,
            rgb_reactions=rgb_reactions,
            img_ends=end_imgs,
            skip_first_screenshot=True,
            time_out=time_out,
        )
    except FunctionCallTimeout:
        self.logger.warning(f"Timed out setting battle acceleration phase to {target} after {time_out}s.")
        return None


def set_auto(self, on=True, img_ends=None, time_out=5):
    _ensure_fight_rgb_features(self)
    end_imgs = DEFAULT_FIGHT_END_IMGS if img_ends is None else img_ends
    rgb_ends = "fight_auto_on" if on else "fight_auto_off"
    rgb_reactions = {"fight_auto_off": (1249, 689)} if on else {"fight_auto_on": (1249, 689)}
    try:
        return picture.co_detect(
            self,
            rgb_ends=rgb_ends,
            rgb_reactions=rgb_reactions,
            img_ends=end_imgs,
            skip_first_screenshot=True,
            time_out=time_out,
        )
    except FunctionCallTimeout:
        self.logger.warning(f"Timed out setting battle auto mode to {'on' if on else 'off'} after {time_out}s.")
        return None


def set_acc_and_auto(self, img_ends=None, time_out=5):
    end_imgs = DEFAULT_FIGHT_END_IMGS if img_ends is None else img_ends
    res = set_acc(self, target=3, img_ends=end_imgs, time_out=time_out)
    end_list = list(end_imgs) if isinstance(end_imgs, (list, tuple)) else [end_imgs]
    if res in end_list:
        return res
    return set_auto(self, on=True, img_ends=end_imgs, time_out=time_out)


def enter_battle(self):
    self.logger.info("Entering battle.")
    img_possibles = {
        'normal_task_present': (640, 519),
        'normal_task_teleport-notice': (886, 165),
        'plot_formation': (1157, 651),
        'plot_self-formation': (1157, 651)
    }
    img_ends = [
        "normal_task_fight-confirm",
        "normal_task_fail-confirm"
    ]
    rgb_ends = "fighting_feature"
    img_pop_ups = {
        "activity_choose-buff": (644, 570)
    }
    ret = picture.co_detect(self, rgb_ends, None, img_ends, img_possibles, True, pop_ups_img_reactions=img_pop_ups)
    if ret != "fighting_feature":
        self.logger.info("Fight Ended.")
    return ret


def auto_fight(self, need_change_acc=True):
    ret = enter_battle(self)
    if need_change_acc and ret == "fighting_feature":
        self.update_screenshot_array()
        set_acc_and_auto(self)
