import logging
from pathlib import Path

try:
    import winreg
    from win11toast import notify as _notify
    from win11toast import toast as _toast
except ImportError:
    winreg = None
    _notify = None
    _toast = None

app_id = 'org.baas.desktop'
_icon_path = str(Path(__file__).absolute().parents[1] / 'assets' / 'logo.png')


def _register_notification_source():
    # Windows reads the header icon from the sender, separately from appLogoOverride.
    if winreg is None:
        return
    try:
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, rf'Software\Classes\AppUserModelId\{app_id}',
                                0, winreg.KEY_SET_VALUE) as key:
            winreg.SetValueEx(key, 'DisplayName', 0, winreg.REG_EXPAND_SZ, 'YAB')
            winreg.SetValueEx(key, 'IconUri', 0, winreg.REG_EXPAND_SZ, _icon_path)
    except OSError as error:
        logging.getLogger(__name__).warning('无法注册本机通知图标，继续发送通知：%s', error)


def notify(title=None, body=None):
    if _notify is None:
        return False

    _register_notification_source()
    _notify(
        title=title,
        body=body,
        app_id=app_id,
        icon=_icon_path,
    )
    return True


def toast(title=None, body=None, button=None, duration=None):
    _register_notification_source()
    return _toast(
        title=title,
        body=body,
        app_id=app_id,
        icon=_icon_path,
        button=button,
        duration=duration
    )
