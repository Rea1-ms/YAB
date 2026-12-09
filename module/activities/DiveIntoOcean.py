"""潜入海洋的故事、任务与三星扫荡。"""

from module.activities.activity_utils import (
    activity_sweep as sweep,
    explore_activity_mission as explore_mission,
    explore_activity_story as explore_story,
)

__all__ = ['sweep', 'explore_mission', 'explore_story', 'explore_challenge']


def explore_challenge(self):
    self.logger.info("本期挑战关需要手动完成。")
    return True
