import contextlib
import json
import os
import sys
from pathlib import Path

os.environ.pop('SSLKEYLOGFILE', None)

with contextlib.redirect_stdout(sys.stderr):
    import cv2
    import rapidocr
    from rapidocr import ModelType, OCRVersion, RapidOCR
    from rapidocr.utils.download_file import DownloadFile


def offline_only(*_args, **_options):
    raise RuntimeError('The packaged OCR model files are incomplete')


def load_engine(model_root, config):
    # All model files must be supplied by the application bundle.
    DownloadFile.run = offline_only
    library_models = Path(rapidocr.__file__).parent / 'models'
    options = {
        'Global.log_level': 'error',
        'Global.use_cls': True,
        'Global.max_side_len': 3200,
        # Keep narrow screenshots at their native scale instead of enlarging
        # them to the detector's default minimum short edge.
        'Det.limit_type': 'max',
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


def read_text(engine, pixels):
    result = engine(pixels)
    # Retry very small images at a higher scale only when the first pass is empty.
    if not result.txts:
        height, width = pixels.shape[:2]
        scale = min(2.0, 1920 / max(height, width))
        if min(height, width) < 480 and scale >= 1.2:
            result = engine(cv2.resize(pixels, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC))
    return '\n'.join(result.txts or ())


class OcrPipeline:
    def __init__(self, model_root):
        self.model_root = model_root
        self.config = json.loads((model_root / 'models.json').read_text(encoding='utf-8'))
        self.fast = None
        self.standard = None
        if 'fast' in self.config:
            try:
                self.fast = load_engine(model_root, self.config['fast'])
            except Exception:
                print('Lightweight PP-OCRv5 could not start; using the standard model', file=sys.stderr)
        if self.fast is None:
            self.standard = load_engine(model_root, self.config)

    def recognize(self, image, high_quality=False):
        with contextlib.redirect_stdout(sys.stderr):
            initial = self.fast if self.fast is not None else self.standard
            pixels = initial.load_img(str(image))
            if self.fast is not None and not high_quality:
                try:
                    text = read_text(self.fast, pixels)
                except Exception:
                    print('Lightweight PP-OCRv5 inference failed; trying the standard model', file=sys.stderr)
                else:
                    if text:
                        return {'text': text, 'profile': 'fast'}
            if self.standard is None:
                self.standard = load_engine(self.model_root, self.config)
            return {'text': read_text(self.standard, pixels), 'profile': 'standard'}


def send(message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def run_worker(pipeline):
    # stdin/stdout are private pipes opened by Min, never a network service.
    sys.stdin.reconfigure(encoding='utf-8')
    send({'ready': True})
    for line in sys.stdin:
        request = json.loads(line)
        request_id = request['id']
        try:
            result = pipeline.recognize(Path(request['file']), request.get('highQuality') is True)
            send({'id': request_id, **result})
        except Exception:
            send({'id': request_id, 'error': True})


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    model_root, source = sys.argv[1:]
    pipeline = OcrPipeline(Path(model_root))
    if source == '--worker':
        run_worker(pipeline)
    else:
        send(pipeline.recognize(Path(source)))


if __name__ == '__main__':
    main()
