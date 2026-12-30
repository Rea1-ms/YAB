import json
import os


_GLOBAL_LANGUAGES = {'Kr': 'ko-kr', 'En': 'en-us', 'Tw': 'zh-tw'}


def _device_option_language(content: bytes) -> str:
    try:
        options = json.loads(content)
    except ValueError:
        raise ValueError('Invalid Global DeviceOption JSON') from None
    code = options.get('Language') if isinstance(options, dict) else None
    if isinstance(code, str) and code in _GLOBAL_LANGUAGES:
        return _GLOBAL_LANGUAGES[code]
    raise ValueError('Missing or unsupported Global DeviceOption language')


def read_device_option_language(path) -> str:
    with open(path, 'rb') as file:
        return _device_option_language(file.read())


def android_global_language(baas) -> str:
    language = baas.config.android_global_ocr_language
    if language in _GLOBAL_LANGUAGES.values():
        return language
    override = os.getenv('BAAS_ANDROID_GLOBAL_OCR_LANGUAGE', '').strip().lower()
    if override in _GLOBAL_LANGUAGES.values():
        return override

    device = baas.u2._adb_device
    storage = device.shell('echo $EXTERNAL_STORAGE', timeout=5).strip() or '/sdcard'
    path = f'{storage}/Android/data/{baas.package_name}/files/DeviceOption'
    return _device_option_language(device.sync.read_bytes(path))
