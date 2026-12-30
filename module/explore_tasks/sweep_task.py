from __future__ import annotations

import re
from typing import TYPE_CHECKING

from core import picture, image
from core.color import check_sweep_availability
from core.config.config_io import ConfigFileError
from core.exception import FunctionCallTimeout, GameUnderMaintenance, PackageIncorrect, RequestHumanTakeOver
from module.explore_tasks.task_utils import to_hard_event, to_mission_info, to_region, to_normal_event

if TYPE_CHECKING:
    from core.Baas_thread import Baas_thread


def print_task_list(self: Baas_thread, tasklist: list[list], title: str, isNormal: bool) -> None:
    current_ap = self.get_ap(True)
    self.logger.info(title + " {")
    ap_required = 0
    for task in tasklist:
        base_ap = 10 if isNormal else 20

        taskName = f"{task[0]}-{task[1]}" if isNormal else f"H{task[0]}-{task[1]}"
        required_count = task[2]
        if required_count == "max":
            required_count = (current_ap - ap_required) // base_ap if isNormal else (
                min(3, (current_ap - ap_required) // base_ap))
        ap_required += required_count * base_ap
        self.logger.info(f"\t - {taskName} * {task[2]} time(s),using {required_count * base_ap} AP.")
    self.logger.info("},requiring " + str(ap_required) + " AP.")


def sweep_limit(static, normal):
    bounds = static.explore_normal_task_region_range if normal else static.explore_hard_task_region_range
    return bounds[1]


def validate_row(row, normal, maximum):
    if not isinstance(row, (tuple, list)) or len(row) != 3:
        raise ValueError(f"无效的扫荡记录：{row}")
    region, mission, count = row
    if (type(region) is not int or not 1 <= region <= maximum
            or type(mission) is not int or not 1 <= mission <= (5 if normal else 3)
            or (count != 'max' and (type(count) is not int or count <= 0))):
        raise ValueError(f"扫荡区域、关卡或次数无效：{row}")
    return row


def read_task(task_string: str, is_normal: bool, maximum: int) -> tuple:
    match = re.fullmatch(r'([1-9][0-9]?)-([1-5])-([1-9][0-9]*|max)', task_string.strip()) if isinstance(task_string, str) else None
    if not match:
        raise ValueError(f"无效的扫荡配置：{task_string}")
    count = 'max' if match[3] == 'max' else int(match[3])
    return validate_row((int(match[1]), int(match[2]), count), is_normal, maximum)


def build_queue(self, normal):
    priority = self.config.mainlinePriority if normal else self.config.hardPriority
    entries = priority.split(',') if isinstance(priority, str) else priority
    queue = []
    if not isinstance(entries, (tuple, list)):
        raise ValueError("无效的扫荡清单")
    maximum = sweep_limit(self.static_config, normal)
    for entry in entries:
        if isinstance(entry, str) and not entry.strip():
            continue
        try:
            queue.append(read_task(entry, normal, maximum))
        except ValueError as error:
            self.logger.error(str(error))
    return queue


def refresh_queue(self, normal, *, reset=True):
    key = 'unfinished_normal_tasks' if normal else 'unfinished_hard_tasks'
    queue = build_queue(self, normal)
    if queue or reset:
        self.config_set.set(key, queue)
        setattr(self.config, key, queue)


def rebuild_normal_queue(self: Baas_thread):
    refresh_queue(self, True, reset=False)


def _pending(self, normal):
    source = self.config.unfinished_normal_tasks if normal else self.config.unfinished_hard_tasks
    tasks = []
    maximum = sweep_limit(self.static_config, normal)
    for row in source:
        try:
            tasks.append(validate_row(row, normal, maximum))
        except ValueError as error:
            self.logger.error(str(error))
    return tasks


def _record_completed(self, key, remaining):
    # A sweep cannot be undone. Retry only persistence, before returning to the list.
    try:
        self.config_set.set(key, remaining)
    except (ConfigFileError, OSError):
        self.logger.warning("扫荡已完成，正在重试保存待办。若仍失败，请先核对剩余关卡。")
        self.config_set.set(key, remaining)
    setattr(self.config, key, remaining)


def sweep_hard_task(self: Baas_thread):
    tasklist = _pending(self, False)
    if not tasklist:
        return True
    skipped = []
    self.to_main_page(skip_first_screenshot=True)
    current_ap = self.get_ap(True)
    base_ap = 20
    print_task_list(self, tasklist, "Sweeping HARD task list", False)
    for i in range(len(tasklist)):
        task = tasklist[i]
        # task[0] : target region
        # task[1] : target mission
        # task[2] : sweep times (if it's "max",it means maximum possible,which is 3 for hard task)

        region, mission, required_counts = task[0], task[1], task[2]
        self.logger.info(f"--- Start sweeping H{region}-{mission} * {required_counts} time(s)---")

        # Check if the AP is enough for sweeping
        # As for "max" task, it will always bypass check
        if current_ap < base_ap or (isinstance(required_counts, int) and required_counts * base_ap > current_ap):
            self.logger.warning(f"Exiting sweeping since AP is insufficient.")
            print_task_list(self, tasklist[i:], "Remain HARD tasks list", False)
            return True

        # Check if the task is available for sweeping
        to_hard_event(self, True)
        mission_los = [249, 363, 476]
        if not (to_region(self, region, False) and to_mission_info(self, mission_los[mission - 1])
                and check_sweep_availability(self, True) == "sss"):
            self.logger.error(f"Skipping task {region}-{mission} since it's not available.")
            skipped.append(task)
            continue

        button_y_coord = 328
        if required_counts == "max":
            self.click(1085, button_y_coord, rate=1, wait_over=True)
        else:
            duration = 0 if required_counts <= 4 else 1
            self.click(1014, button_y_coord, count=required_counts - 1, duration=duration, wait_over=True)
        result = start_sweep(self, True)
        if result == "unconfirmed":
            return False
        if result == "inadequate_ap":
            self.logger.warning("Current AP Insufficient")
            return True
        if result == "charge_challenge_counts":
            self.logger.warning("Current Task Challenge Counts Insufficient")
        else:
            current_ap -= base_ap * (required_counts if required_counts != "max" else 3)
        _record_completed(self, 'unfinished_hard_tasks', skipped + tasklist[i+1:])
        to_hard_event(self, True)
    return True


def sweep_normal_task(self: Baas_thread):
    tasklist = _pending(self, True)
    if not tasklist:
        return True
    skipped = []
    self.to_main_page(skip_first_screenshot=True)
    current_ap = self.get_ap(True)
    print_task_list(self, tasklist, "Sweeping NORMAL task list", True)
    for i in range(len(tasklist)):
        task = tasklist[i]
        # task[0] : target region
        # task[1] : target mission
        # task[2] : sweep times (if it's "max",it means maximum possible,which is 3 for hard task)

        region, mission, required_counts = task[0], task[1], task[2]
        base_ap = 10
        self.logger.info(f"--- Start sweeping {region}-{mission} * {required_counts} time(s)---")

        # Check if the AP is enough for sweeping
        # As for "max" task, it will always bypass check
        if current_ap < base_ap or (isinstance(required_counts, int) and required_counts * base_ap > current_ap):
            self.logger.warning(f"Exiting sweeping since AP is insufficient.")
            print_task_list(self, tasklist[i:], "Remain NORMAL task list", False)
            return True

        # Check if the task is available for sweeping
        to_normal_event(self, True)

        if not to_region(self, region, True):
            self.logger.error(f"Skipping task {region}-{mission} since it's not available.")
            skipped.append(task)
            continue
        fullMissionList = []
        for j in range(1, 6):
            fullMissionList.append(f"{region}-{j}")
        if region % 3 == 0:
            fullMissionList.append(f"{region}-A")
        missionButtonPos = image.swipe_search_target_str(
            self=self,
            name="normal_task_enter-task-button",
            search_area=(1055, 191, 1201, 632),
            threshold=0.8,
            possible_strs=fullMissionList,
            target_str_index=mission - 1,
            swipe_params=(917, 552, 917, 220, 0.2, 1.0),
            ocr_language='en-us',
            ocr_region_offsets=(-396, -7, 60, 33),
            ocr_str_replace_func=None,
            max_swipe_times=3,
            ocr_candidates="0123456789-",
            ocr_filter_score=0.2,
        )
        if not to_mission_info(self, missionButtonPos[1]):
            self.logger.error(f"Skipping task {region}-{mission} since it's not available.")
            skipped.append(task)
            continue

        button_y_coord = 328
        if required_counts == "max":
            self.click(1085, button_y_coord, rate=1, wait_over=True)
        else:
            duration = 0 if required_counts <= 4 else 1
            self.click(1014, button_y_coord, count=required_counts - 1, duration=duration, wait_over=True)
        result = start_sweep(self, True)
        if result == "unconfirmed":
            return False
        if result == "inadequate_ap":
            self.logger.warning("Current AP Insufficient")
            return True
        if result != "sweep_complete":
            skipped.append(task)
            continue
        _record_completed(self, 'unfinished_normal_tasks', skipped + tasklist[i+1:])
        if required_counts == "max":
            self.logger.info("Exit task sweep since \"max\" uses up all ap.")
            return True
        current_ap -= required_counts * base_ap
        to_normal_event(self, True)
    return True


def start_sweep(self: Baas_thread, skip_first_screenshot: bool = False) -> str:
    img_ends = [
        "purchase_ap_notice",
        "purchase_ap_notice-localized",
        "normal_task_hard-start-sweep-notice",
        "normal_task_charge-challenge-counts",
    ]
    img_possibles = {"normal_task_task-info": (941, 411)}
    res = picture.co_detect(self, None, None, img_ends, img_possibles, skip_first_screenshot)
    if res == "purchase_ap_notice-localized" or res == "purchase_ap_notice":
        return "inadequate_ap"
    if res == "normal_task_charge-challenge-counts":
        return "charge_challenge_counts"
    rgb_possibles = {"level_up": (640, 200)}
    img_ends = [
        "normal_task_skip-sweep-complete",
        "normal_task_sweep-complete",
    ]
    img_possibles = {
        "normal_task_start-sweep-notice": (765, 501),
        # issue 397
        "main_page_full-notice": (887, 165)
    }
    sent = False

    def mark_sent(feature, _position):
        nonlocal sent
        if feature == "normal_task_start-sweep-notice":
            # Arm before dispatch: even the click itself may time out after reaching the game.
            sent = True
            img_possibles[feature] = (-1, -1)

    try:
        outcome = picture.co_detect(self, None, rgb_possibles, img_ends, img_possibles, skip_first_screenshot,
                                    before_reaction=mark_sent)
    except (FunctionCallTimeout, PackageIncorrect, GameUnderMaintenance, RequestHumanTakeOver):
        if not sent:
            raise
    else:
        if sent and outcome in img_ends:
            return "sweep_complete"
    self.logger.warning("扫荡结果未确认，已停止并保留待办，请手动核对关卡和剩余体力。")
    return "unconfirmed"
