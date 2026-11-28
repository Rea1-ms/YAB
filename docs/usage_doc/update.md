# 更新(Update)

## 当前桌面安装版

打开“更新与帮助”检查版本，下载后点击“重启并更新”。个人版装在可写目录时可直接更新，全用户版按需请求管理员授权。安装器会先检查目录能否写入，检查失败时提示具体目录并保留旧版。覆盖更新保留配置、运行数据和数据归属。

解压版请下载新版后另行解压使用。以下说明适用于原 BAAS（旧版程序）。

## 如何查询当前版本

### 方法1
- GUI界面, 点击更新设置 --> BAAS更新设置
![query_version_1.png](/assets/update/query_version_1.png)

### 方法2
- 点击GUI右上角时钟按钮, 如果最新记录与github版本一致, 则表示你当前版本是最新的
![query_version_2.png](/assets/update/query_version_2.png)
![query_version_3.png](/assets/update/query_version_3.png)

## 自动更新
1. 当你点击**BlueArchiveAutoScript可执行程序**并成功启动UI后, 恭喜你, 你的BAAS版本已经是最新的了,因为BAAS在每次启动时都会从远程仓库拉取最新的源码
2. 可执行程序由pyinstaller打包**installer.py**而来

所以运行可执行程序等效于以下shell命令

```shell
"env/Script/python.exe" installer.py
```
**related issue:** [#217](https://github.com/pur1fying/blue_archive_auto_script/issues/217)

## 如何跳过更新直接启动BAAS
在BAAS目录下, 打开cmd, 输入以下命令
```shell
"env/Script/python.exe" webui.py
```
