# 日志 `class Logger`
对应文件路径 : `"core/utils.py"`, 
::: info
Wiki中所有与`logger`有关的变量都是指`Logger`类的实例
:::
## Members
### `self.logger`
**type**: `Logger`

### `self.logger_signal`
**type**: `callable` 或 PyQt 信号风格的 `.emit(level, message)` 对象
**description**: 用于发送日志信号, 使 UI 主界面显示日志（WebUI 后端 `server/service.py` 通过 `_Signal` 适配为普通回调）
**note**: 信号为`None`时日志会打印在终端(main.py)

## 使用须知
### 1.语言
日志的所有**静态字符串(Static String)**请都使用**英文(English)**
### 2.使用方法
- `Baas_thread`的成员`self.logger`是一个Logger对象, module中所有函数的`self`成员变量都是`Baas_thread`实例, 所以可以直接使用以下方法

```python
self.logger.info("Info Message")
self.logger.warning("Warning Message")
self.logger.error("Error Message")
self.logger.critical("Critical Message")
self.logger.line()
```

### 何时使用对应级别日志
#### ```info```
BAAS正常运行日志
#### ```warning```
遇到了一些异常情况但是BAAS可以自行解决的异常
#### ```error```
**BAAS**无法在当前任务模块自行解决的异常, 需要**重启游戏和对应任务**或停止**BAAS**
#### ```critical```
参数设置错误无法启动**BAAS** **|** 无法执行当前任务 的异常, 通常每个独立的任务出先无法解决的错误时会使用[**error**](#error)级别
#### ```line```
分隔上下文时使用, 用于区分不同的任务

## 网页与桌面版的日志

源码从项目目录启动时，日志在 config/logs（配置下的日志目录）。容器默认写入 /app/config/logs（配置卷内的日志目录）。桌面版由主进程指定运行数据目录，后端与桌面共用其中的 logs（日志目录）。路径优先使用 YAB_LOG_ROOT（日志根目录），其次是 YAB_DATA_DIR（运行数据目录）、YAB_CONFIG_DIR（配置目录），最后才用默认值。

| 内容 | 当前文件 | 保留方式 |
| --- | --- | --- |
| 后端系统事件和异常 | yab-system.jsonl（系统日志） | 每份 10 MiB（兆二进制字节），含当前共 5 份 |
| 各配置任务 | yab-tasks.jsonl（任务日志） | 后端每次启动后首次记录任务时轮换，含当前共 10 份，每份最多一亿字节，满时保留最近的完整记录 |
| 桌面事件、异常和后端双流 | yab-desktop.jsonl（桌面日志） | 与系统日志分别轮换，大小和份数相同 |

任务记录包含配置目录、启动编号和可用的运行编号。缓存仍按配置保留最近 500 条，推送和写文件都在缓存锁外进行。网页不会读取任务历史文件。本机的 /api/diagnostics（系统日志接口）沿用访问认证，检查来源并拒绝转发标头和查询参数。从当前系统和桌面文件各取末尾最多 128 KiB（131072 字节），合并后最多返回 500 条，只返回时间、等级和脱敏消息。主页面按当前结果复制或导出。

记录异常时避免附带请求、响应、局部变量和凭据。已知凭据及敏感字段会遮盖，任意业务文本仍需在写入前检查。双流分开按行解码，避免字符或字段拆到两段时分别输出。验证时使用模拟值，同时检查文件、订阅、查询和导出。轮转测试使用缩小的容量，另测无写入权限、链接文件和异常记录。
