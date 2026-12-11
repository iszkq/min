import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parent.parent
ORIGIN = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.4.0/onnx/PP-OCRv5/'
MODELS = {
    'Det': {
        'server': ('ch_PP-OCRv5_server_det.onnx', '0f8846b1d4bba223a2a2f9d9b44022fbc22cc019051a602b41a7fda9667e4cad'),
        'mobile': ('ch_PP-OCRv5_mobile_det.onnx', '4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae'),
    },
    'Rec': {
        'server': ('ch_PP-OCRv5_rec_server_infer.onnx', 'e09385400eaaaef34ceff54aeb7c4f0f1fe014c27fa8b9905d4709b65746562a'),
        'mobile': ('ch_PP-OCRv5_rec_mobile_infer.onnx', '5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5'),
    },
}
LIGHTWEIGHT = ('mobile', 'mobile')
PROFILES = {
    ('win32', 'amd64'): ('server', 'server'),
    ('darwin', 'arm64'): ('mobile', 'server'),
    ('darwin', 'x86_64'): LIGHTWEIGHT,
}


def copy_model(source, destination, expected):
    digest = hashlib.sha256()
    with source as contents, destination.open('wb') as output:
        while chunk := contents.read(1024 * 1024):
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != expected:
        raise ValueError(f'Model checksum is invalid: {destination.name}')


def prepare_profile(profile, resources, cache, prepared):
    entries = {}
    for task, size in zip(('Det', 'Rec'), profile):
        name, checksum = MODELS[task][size]
        if name not in prepared:
            cached = Path(cache) / name if cache else None
            source = cached.open('rb') if cached and cached.is_file() else urlopen(ORIGIN + task.lower() + '/' + name, timeout=90)
            copy_model(source, resources / name, checksum)
            prepared.add(name)
        entries[task] = {'name': name, 'size': size}
    return entries


def main():
    profile = PROFILES[(sys.platform, platform.machine().lower())]
    output = Path(sys.argv[1]).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    prepare_only = '--models-only' in sys.argv[2:]
    cache = os.environ.get('MXCHAT_OCR_MODEL_CACHE')
    if output.exists():
        raise FileExistsError(output)
    with tempfile.TemporaryDirectory(prefix='mxchat-ocr-build-', dir=output.parent) as folder:
        stage = Path(folder)
        resources = stage / 'resources'
        resources.mkdir()
        machine = platform.machine().lower()
        config = {'platform': sys.platform, 'arch': 'arm64' if machine == 'arm64' else 'x64'}
        prepared = set()
        config.update(prepare_profile(profile, resources, cache, prepared))
        if profile != LIGHTWEIGHT:
            config['fast'] = prepare_profile(LIGHTWEIGHT, resources, cache, prepared)
        (resources / 'models.json').write_text(json.dumps(config), encoding='utf-8')
        if prepare_only:
            resources.rename(output)
            return
        build_engine(stage, resources, output)


def build_engine(stage, resources, output):
    subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--onedir', '--name', 'mxchat-ocr',
                    '--workpath', str(stage / 'build'), '--distpath', str(stage / 'dist'),
                    '--specpath', str(stage), '--collect-data', 'rapidocr', '--collect-binaries', 'onnxruntime',
                    '--hidden-import', 'rapidocr.inference_engine.onnxruntime',
                    '--hidden-import', 'numpy._core._exceptions',
                    str(ROOT / 'mxchat-runtime' / 'paddle_ocr.py')], check=True)
    engine = stage / 'dist' / 'mxchat-ocr'
    shutil.move(resources, engine / 'models')
    engine.rename(output)


if __name__ == '__main__':
    main()
