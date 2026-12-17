"""Build and verify OCR payloads without importing any download machinery."""
import hashlib
import json
import sys
from pathlib import Path


def _executable():
    return "BAAS_ocr_server.exe" if sys.platform == "win32" else "BAAS_ocr_server"


def managed(name, executable=None):
    # Only shipped runtime inputs, never config/, output/ or repository metadata.
    return (name == (executable or _executable()) or name.startswith('resource/') or
            ('/' not in name and (name.lower().endswith(('.dll', '.dylib', '.so')) or '.so.' in name)))


def validate_names(names, executable=None):
    required = {executable or _executable(), 'resource/global_setting.json', 'resource/static.json',
                'resource/ocr_models/configs.txt'}
    if not required.issubset(names) or not any(
            name.startswith('resource/ocr_models/') and name.endswith('.onnx') for name in names):
        raise ValueError('缺少识别程序、默认设置或模型')


def trusted_models():
    # Pinned independently of the build input. Both release platforms share
    # these models, dictionaries and test images (see the OCR developer guide).
    return json.loads(Path(__file__).with_name('trusted_models.json').read_text(encoding='utf-8'))


def _validate_pins(root, names):
    expected = trusted_models()
    models = {name for name in names if name.startswith('resource/ocr_models/')}
    if models != set(expected):
        raise ValueError(f'模型、字典或试识别图清单不一致：{sorted(models ^ set(expected))}')
    for name, digest in expected.items():
        path = root / name
        if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError(f'缺少内置识别资源 {name}')
        data = path.read_bytes()
        if name.endswith('.txt'):
            data = data.replace(b'\r\n', b'\n')
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f'内置识别资源与已核实版本不符 {name}')


def _validate_models(root, names):
    _validate_pins(root, names)
    directory = 'resource/ocr_models/'
    configs = (root / directory / 'configs.txt').read_text(encoding='utf-8-sig')
    models = {directory + line.strip() for line in configs.splitlines()
              if line.strip().endswith(('.onnx', '.txt'))}
    if not models or not models.issubset(names):
        raise ValueError('识别模型或字典不全')


def write_manifest(root, executable=None):
    files = {}
    for path in sorted(root.rglob('*')):
        name = path.relative_to(root).as_posix()
        if managed(name, executable) and path.is_file():
            if not path.stat().st_size or not path.resolve().is_relative_to(root.resolve()):
                raise ValueError(f'识别资源无效 {name}')
            files[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    validate_names(files, executable)
    _validate_models(root, files)
    (root / 'ocr-files.json').write_text(json.dumps(files, indent=2), encoding='utf-8')


def verify_bundle(root):
    manifest = json.loads((root / 'ocr-files.json').read_text(encoding='utf-8'))
    validate_names(manifest)
    _validate_models(root, manifest)
    for name, digest in manifest.items():
        path = root / name
        # Linux packages may contain versioned shared library links.
        if (not managed(name) or not path.resolve().is_relative_to(root.resolve())
                or not path.is_file() or not path.stat().st_size
                or hashlib.sha256(path.read_bytes()).hexdigest() != digest):
            raise ValueError(f'识别资源缺失或损坏 {name}')


if __name__ == '__main__':
    write_manifest(Path(__file__).resolve().parent / 'bin')
