import contextlib
import json
import os
import sys
from pathlib import Path

os.environ.pop('SSLKEYLOGFILE', None)

with contextlib.redirect_stdout(sys.stderr):
    import rapidocr
    from rapidocr import ModelType, OCRVersion, RapidOCR
    from rapidocr.utils.download_file import DownloadFile


def offline_only(*_args, **_options):
    raise RuntimeError('The packaged OCR model files are incomplete')


def load_engine(model_root):
    # All model files must be supplied by the application bundle.
    DownloadFile.run = offline_only
    config = json.loads((model_root / 'models.json').read_text(encoding='utf-8'))
    library_models = Path(rapidocr.__file__).parent / 'models'
    options = {
        'Global.log_level': 'error',
        'Global.use_cls': True,
        'Global.max_side_len': 3200,
        'EngineConfig.onnxruntime.intra_op_num_threads': 4,
        'EngineConfig.onnxruntime.inter_op_num_threads': 1,
        'Cls.model_path': str(library_models / 'ch_ppocr_mobile_v2.0_cls_infer.onnx'),
        'Rec.rec_keys_path': str(library_models / 'ppocrv5_dict.txt'),
    }
    for task in ('Det', 'Rec'):
        entry = config[task]
        options[task + '.model_path'] = str(model_root / entry['name'])
        options[task + '.ocr_version'] = OCRVersion.PPOCRV5
        options[task + '.model_type'] = ModelType(entry['size'])
    with contextlib.redirect_stdout(sys.stderr):
        return RapidOCR(params=options)


def recognize(engine, image):
    with contextlib.redirect_stdout(sys.stderr):
        result = engine(str(image))
    return '\n'.join(result.txts or ())


def send(message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def run_worker(engine):
    # stdin/stdout are private pipes opened by Min, never a network service.
    sys.stdin.reconfigure(encoding='utf-8')
    send({'ready': True})
    for line in sys.stdin:
        request = json.loads(line)
        request_id = request['id']
        try:
            send({'id': request_id, 'text': recognize(engine, Path(request['file']))})
        except Exception:
            send({'id': request_id, 'error': True})
        finally:
            del request


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    model_root, source = sys.argv[1:]
    engine = load_engine(Path(model_root))
    if source == '--worker':
        run_worker(engine)
    else:
        send({'text': recognize(engine, Path(source))})


if __name__ == '__main__':
    main()
