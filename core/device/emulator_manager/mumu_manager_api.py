import json
import os
import subprocess
import re

ANDROID_PATH = {
    "android12": "12.0",
    "android15": "15.0"
}
NEMU_CLIENT_PATH = ["shell", "sdk", "external_renderer_ipc.dll"]


def _query_adb_address(exe_path, instance):
    command = [exe_path, "adb", "-v", str(instance)]
    result = subprocess.run(command, capture_output=True, encoding="utf-8")
    info = json.loads(result.stdout)
    try:
        return f"{info['adb_host']}:{info['adb_port']}"
    except (KeyError, TypeError):
        return f"127.0.0.1:{int(instance) * 32 + 16384}"


def _mumu_layout(simulator_type):
    import winreg

    family = 'MuMuPlayer' if simulator_type == 'mumu' else 'MuMuPlayerGlobal'
    for suffix in ('-12.0', ''):
        path = rf'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{family}{suffix}'
        try:
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path)
        except OSError:
            continue
        try:
            version = winreg.QueryValueEx(key, 'DisplayVersion')[0]
            match = re.match(r'^(\d+)\.', str(version).strip())
            if not match or int(match[1]) < 4:
                continue
            major = int(match[1])
            if major >= 5:
                try:
                    location = winreg.QueryValueEx(key, 'InstallLocation')[0]
                except OSError:
                    location = None
                if isinstance(location, str):
                    install = location.strip().strip('"').strip()
                    if os.path.isabs(install):
                        return major, install, os.path.join(install, 'nx_main')
            icon = winreg.QueryValueEx(key, 'DisplayIcon')[0]
            if isinstance(icon, str):
                icon = re.sub(r',\s*-?\d+$', '', icon.strip()).strip().strip('"')
                home = os.path.dirname(icon)
                if os.path.isabs(home):
                    return major, os.path.dirname(home) if major >= 5 else home, home
        except OSError:
            continue
        finally:
            winreg.CloseKey(key)
    return None


def mumu_control_api_backend(simulator_type, multi_instance_number=0, operation="start"):
    if operation in ("start", "get_adb_address"):
        if multi_instance_number is None:
            multi_instance_number = 0
        if int(multi_instance_number) > 1536:
            raise ValueError("INVALID_INPUT")

    if os.name == 'nt':
        layout = _mumu_layout(simulator_type)
        if layout is None:
            return None
        major_version_number, install_path, nx_main_path = layout
        exe_path = os.path.join(nx_main_path, 'MuMuManager.exe')
        def fetch_info(target_key: str) -> str:
            cmd = [exe_path, "info", "-v", str(multi_instance_number)]
            proc = subprocess.run(cmd, universal_newlines=True, capture_output=True, encoding="utf-8")
            info = json.loads(proc.stdout)
            try:
                return info[target_key]
            except FileNotFoundError:
                raise FileNotFoundError
            except:
                return f"{info['errcode']}, {info['errmsg']}"

        if operation in ("start", "get_adb_address"):
            if operation == "start":
                subprocess.run([exe_path, "control", "-v", str(multi_instance_number), "launch"])
            return _query_adb_address(exe_path, multi_instance_number)
        elif operation == "stop":
            command = [exe_path, "control", "-v", str(multi_instance_number), "shutdown"]
            subprocess.run(command)
        elif operation == "get_path":# 获取MuMuManager所在目录
            return nx_main_path
        elif operation == "get_device_path":# 获取MuMuNxDevice.exe所在的目录
            if major_version_number >= 5:
                return os.path.join(os.path.abspath(install_path), "nx_device", fetch_info("android_version"), "shell")
            else:
                return install_path
        elif operation == "get_manager_path": # 获取MuMuManager.exe所在的路径
            return exe_path
        elif operation == "get_nemu_client_path":# 获取external_renderer_ipc.dll所在的路径
            if major_version_number >= 5:
                path =  os.path.join(os.path.abspath(install_path), "nx_device", fetch_info("android_version"), "shell", "sdk", "external_renderer_ipc.dll")
            else:
                path =  os.path.join(os.path.abspath(install_path), "sdk", "external_renderer_ipc.dll")
            if os.path.exists(path):
                return path
            else: # fallback with nx_main included nemu_client dll
                return os.path.join(os.path.dirname(exe_path), "sdk", "external_renderer_ipc.dll")
        elif operation == "disable_app_keptlive": # 关闭后台保活
            command = f""" "{exe_path}" setting -v {multi_instance_number} -k app_keptlive -val false"""
            subprocess.run(command, universal_newlines=True, capture_output=True)
        elif operation == "enable_app_keptlive": # 开启保活
            command = f""" "{exe_path}" setting -v {multi_instance_number} -k app_keptlive -val true"""
            subprocess.run(command, universal_newlines=True, capture_output=True)
        elif operation == "get_launch_status": #获取启动状态
            try:
                return fetch_info("player_state")
            except:
                return "not_launched"
        elif operation == "get_android_version":
            return str(fetch_info("android_version"))
        else:
            return None
if __name__ == "__main__":
    simulator_type = "mumu"
    test_results = []
    test_results.append(mumu_control_api_backend(simulator_type, multi_instance_number=0, operation="get_android_version"))
    test_results.append(mumu_control_api_backend(simulator_type, multi_instance_number=0, operation="get_nemu_client_path"))
    test_results.append(mumu_control_api_backend(simulator_type, multi_instance_number=0, operation="get_manager_path"))
    test_results.append(mumu_control_api_backend(simulator_type, multi_instance_number=0, operation="get_path"))
    test_results.append(mumu_control_api_backend(simulator_type, multi_instance_number=0, operation="get_launch_status"))
    print(test_results)
