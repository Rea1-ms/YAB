"""Tiny, deterministic OCR inputs for isolated packaging and installer tests."""
import hashlib
import sys

EXE = 'BAAS_ocr_server.exe' if sys.platform == 'win32' else 'BAAS_ocr_server'
MODEL = 'resource/ocr_models/rec.onnx'


def model_files():
    return {MODEL: b'model', 'resource/ocr_models/dict.txt': b'dict',
            'resource/ocr_models/configs.txt': b'English\nrec.onnx\nrec.onnx\nrec.onnx\ndict.txt\n',
            'resource/ocr_models/test_images/en-us.png': b'image'}


def miniature_catalog():
    return {name: hashlib.sha256(value).hexdigest() for name, value in model_files().items()}


def populate(root, executable=EXE):
    for name, data in {
        executable: b'binary', 'resource/global_setting.json': b'{}', 'resource/static.json': b'{}',
        **model_files(),
    }.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
