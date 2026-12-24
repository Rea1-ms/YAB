# 活动 (Activity)

## 简介 (Introduction)

**BAAS**的活动模块代码基于以下事实
1. 各服务器进度不同, 活动不同
2. 活动会复刻, 复刻活动和原始活动内容基本完全相同
3. 每期活动玩家需要推故事(Story), 任务(Mission), 挑战(Task), 扫荡关卡获取每期活动专属货币兑换奖励
4. 不同活动的UI布局不同, 导致点击位置不同
5. 活动可能会附带以下几个玩法, 相同玩法的UI布局和逻辑基本相同
    - 翻牌 
    - 抽奖
    - 新年活动抽签
    - 运动会活动摇骰子
6. 推故事(Story), 任务(Mission), 挑战(Task)时都可能有走格子
7. 挑战关卡非走格子关卡auto无法完成, 需要手操

根据以上规律, 我们可以发现活动有很大相似性, 根据以下活动配置我们可以驱动**BAAS**完成活动

## 活动公告发布时间

2026 年 12 月 3 日核对，以下时间均为北京时间。

- 国际服从 6 月 9 日到 11 月 24 日的 13 次常规更新详情，均在维护前一天的周一 17:00 首发。常规维护预告通常在前一个周五 17:00 发布，临时补丁可能在周四另发。核对时以公告首发时间为准。[国际服更新维护公告](https://forum.nexon.com/bluearchive-en/board_list?board=3217) · [官方转载](https://store.steampowered.com/news/app/3557620)
- 国服维护更新说明多在周三晚发布。剧情活动预告单独发布，例如「为谁而存的艺术」在 11 月 19 日周四 11:00 发布，「Sheside Outside（海边故事活动）」在 11 月 9 日周一 11:00 发布。[为谁而存的艺术](https://bluearchive-cn.com/news/2025) · [海边故事活动](https://bluearchive-cn.com/news/2009)

定时检查安排在每周一 18:00 和周四 15:00。周一可查到国际服常规更新详情，周四继续核对国服预告和临时公告。

### 2026 年 12 月 24 日活动排期与适配依据

以下为北京时间，1 月为 2027 年。关卡、网页任务与兑换期限见[活动使用说明](../../usage_doc/activity.md)。

- 国际服：[维护结束时间](https://forum.nexon.com/bluearchive-en/board_view?board=3217&thread=3606183)从 12 月 22 日 14:00 提前至 13:30。[夏空复刻](https://forum.nexon.com/bluearchive-en/board_view?board=3217&thread=3606189)与[韩文公告](https://forum.nexon.com/bluearchive/board_view?board=1076&thread=3598952)的关卡、兑换截止一致，较 12 月 21 日预告未变。默认活动为 `ThePromiseOfTheSummerSky`。英文客户端已确认大厅轮播、活动日期、Story 01（Tea Party Terrace）和 Quest 01（Nagisa Driveway Entrance）。沿用原版 9 个故事、12 个任务的数据，未逐关实测。未见挑战页，小游戏需手动完成。
- 国服：[魔法少女](https://bluearchive-cn.com/news/2047)排期未变。`JP_2025_10_22` 的 10 个故事、12 个任务和日服素材不能替代国服画面，抽卡小游戏也需单独核实。默认 `ForWhomTheArtIsForTheFateofDecorativePaintingandAesthetics` 已过期。
- [国服维护说明](https://bluearchive-cn.com/news/2048)仅预加载「月华梦骚」。按[日程笔记](https://bluearchive-cn.com/news/2035)，复刻预定 12 月 31 日 14:00 至 1 月 7 日 13:59，「寻找隐藏的遗产」同期加入常驻回顾。1 月 7 日维护后「学漫同人物语」加入回顾，「冬日天空下的文艺复兴」开放至 1 月 21 日 13:59；「Serenade Promenade」复刻预定 1 月 21 日维护后至 2 月 4 日 13:59。

#### 掉落、经验和登录赠礼（非活动图）

- [国际服双倍](https://forum.nexon.com/bluearchive-en/board_view?board=3218&thread=3587150)：账号经验和困难任务分别于 12 月 21 日、22 日 02:59 结束。悬赏通缉为 12 月 22 日 03:00 至 29 日 02:59，特别委托为 12 月 29 日 03:00 至 1 月 5 日 02:59。
- 国际服[频道纪念赠礼](https://forum.nexon.com/bluearchive-en/board_view?board=3218&thread=3604360)登录期至 12 月 24 日 22:59；[圣诞赠礼](https://forum.nexon.com/bluearchive-en/board_view?board=3028&thread=3609681)为 12 月 24 日 09:00 至 31 日 22:59，登录后通过邮件发放 300 青辉石，邮件保留 7 天。
- [国服双倍](https://bluearchive-cn.com/news/2036)：悬赏通缉和日程于 12 月 24 日 03:59 结束，学院交流会为 12 月 24 日 04:00 至 31 日 03:59。日程笔记预告普通任务为 12 月 31 日 04:00 至 1 月 4 日 03:59，困难任务为 1 月 4 日 04:00 至 7 日 03:59。

## 活动配置

### 国际服真琴夏日活动适配记录

2026 年 11 月 12 日，原上游国际服配置仍为高地人铁道爆破事件。本项目单独将国际服切换为 `SetSailPandemoniumShip`（真琴夏日活动），不修改其他服务器的活动选择，也不把这次本地适配记作同步上游基准。

入口图案裁自 `ba-activity-1.png`（用户提供的主页截图）的（1152，164）至（1232，212），不含倒计时或文字，三种国际服素材语言共用相同图案。`ba-activity-2.png`（故事页截图）和 `ba-activity-3.png`（任务页截图）确认活动只有两个标签；英文界面沿用已有通用素材和点击位置，无需复制整套通用界面。

关卡数据按[活动资料页的固定版本](https://bluearchive.wiki/wiki/Set_Sail!_Man-of-Pandemonium:_Chairman_Makoto%27s_Magnificent_Summer_Retreat?oldid=147659)核对：9 个故事、12 个轻装甲任务；使用爆发队伍，1—4 关消耗 10 体力、5—8 关 15 体力、9—12 关 20 体力。没有独立挑战页，活动模块的挑战入口直接返回成功并说明跳过，不进入通用挑战导航。螃蟹小游戏单独存在，本轮未实现。

新增离线组 `activity`（活动），同时覆盖默认活动分派、入口识别、两种标签切换、重复画面及未确认结束画面的失败、9 个故事与 12 个任务的边界和扫荡参数。实际战斗、关卡详情与小游戏尚无实机回放，不将这些模拟结果称为完整实机验证。

同日用户反馈本次活动适配实测正常。

### 新增活动的一般步骤

你可以根据以下步骤完善活动配置
1. 确定活动名
    - 修改`core/config/default_config.py`中, `"current_game_activity"`字段为当期活动名
      - 推荐使用的活动名: 
        1. 直接使用日期`"JP_2025_04_17"`
        2. 活动英文名`"AbydosResortRestorationCommittee"`, 你可以在[BlueArchive Wiki](https://bluearchive.fandom.com/wiki/Event/Event_List)上查询活动英文名
2. 活动配置以`json`文件存放在`src/explore_task_data/activities`下, **文件名必须与活动名相同**
3. 截取进入活动关卡需要的图像
   - 步骤:
        1. 假设你的活动名为
           ```python
           activity_name = "AbydosResortRestorationCommittee"           
           ```
        2. 创建以下文件夹
           ```python
           f"src/images/{server}/activity/{activity_name}"
           ```
        3. 创建以下文件
           ```python
           f"src/images/{server}/x_y_range/activity/{activity_name}.py"
           ```
           - 内容为
               ```python
               prefix = "activity"  
               path = "activity/AbydosResortRestorationCommittee" 
               x_y_range = {
                   'enter1': (1180, 180, 1202, 200),
                   'enter2': (96, 140, 116, 150),
                   'enter3': (176, 519, 265, 564)
               }
               ```
        4. 截取enter1 / 2 / 3 图像并放入 2. 创建的文件夹中, 分别对应以下区域模板
            - enter1
               ![enter1.png](../../assets/activity/enter1.png)
            - enter2
               ![enter2.png](../../assets/activity/enter2.png)
            - enter3
               ![enter3.png](../../assets/activity/enter3.png)

**note**: 
1. 国际服需要同时更新英文, 繁体中文, 韩文的图像
2. 用同服已登录画面核对主页入口、标题、日期和关卡。确认更替后再切换该服的 `current_game_activity`，确认没有接档活动时设为 `null`。预告、预加载、常驻回顾或仅剩兑换均不能证明新关卡已开放。保留历史模块、素材和关卡，运行 `python -B -m develop_tools.run_offline_tests --suite activity`。

## 配置文件字段含义
### `"total_story"`
- **type**: `int`
- **description**: 活动故事总数
- **note**: 如果有走格子, 需要在`"story" + str(i)`添加走格子数据

### `"mission"`
- **type**: `list`
- **description**: 活动任务属性列表
- **note**: 如果有走格子, 需要在`"mission" + str(i)`添加走格子数据

### `"sweep_ap_cost_mission"`
- **type**: `list`
- **description**: 活动扫荡关卡消耗体力列表

### `"grid_tasks_challenge"`
- **type**: `list`
- **description**: 活动挑战走格子需完成任务列表
- **example**:
```json
{
   "grid_tasks_challenge": 
   [
      "challenge2_sss",
      "challenge2_task",
      "challenge4_sss",
      "challenge4_task"
   ]
}
```
表示共需完成四次走格子, 分别为 `挑战2三星`, `挑战2成就任务`, `挑战4三星`, `挑战4成就任务`

同时需要在活动配置中添加这四次走格子的推图数据

### `"has_draw_card"`
- **type**: `bool`
- **description**: 是否有翻牌玩法

### `"has_exchange_reward"`
- **type**: `bool`
- **description**: 是否有抽奖玩法

