"""Face detection + embedding.

Default engine: OpenCV YuNet detector (MIT) + SFace recogniser (Apache 2.0). Both are free
for commercial use and run fast on CPU, so no GPU or paid API is needed to start.
Embeddings are 128-d, L2-normalised, compared with cosine similarity in pgvector.
"""
import hashlib
import threading
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from .config import get_settings

cv2.setNumThreads(1)  # we parallelise across photos instead

YUNET_FILE = "face_detection_yunet_2023mar.onnx"
SFACE_FILE = "face_recognition_sface_2021dec.onnx"
EMBED_DIM = 128


@dataclass
class Face:
    bbox: tuple[float, float, float, float]  # x, y, w, h relative (0..1)
    score: float
    embedding: np.ndarray  # (128,) float32, unit length
    area_px: float


class OpenCVEngine:
    """Thread-safe via one detector/recogniser pair per thread."""

    def __init__(self):
        s = get_settings()
        d = Path(s.models_dir)
        self.det_path = str(d / YUNET_FILE)
        self.rec_path = str(d / SFACE_FILE)
        for p in (self.det_path, self.rec_path):
            if not Path(p).exists():
                raise RuntimeError(f"Face model missing: {p} (run scripts/download_models.sh)")
        self.score_threshold = s.det_score_threshold
        self.min_face = s.min_face_px
        self._local = threading.local()

    def _models(self):
        if not hasattr(self._local, "det"):
            self._local.det = cv2.FaceDetectorYN.create(
                self.det_path, "", (320, 320), self.score_threshold, 0.3, 5000
            )
            self._local.rec = cv2.FaceRecognizerSF.create(self.rec_path, "")
        return self._local.det, self._local.rec

    def detect(self, bgr: np.ndarray) -> list[Face]:
        det, rec = self._models()
        h, w = bgr.shape[:2]
        det.setInputSize((w, h))
        _, raw = det.detect(bgr)
        if raw is None:
            return []
        out = []
        for row in raw:
            x, y, fw, fh = row[:4]
            if min(fw, fh) < self.min_face:
                continue
            aligned = rec.alignCrop(bgr, row)
            emb = rec.feature(aligned).reshape(-1).astype(np.float32)
            n = np.linalg.norm(emb)
            if n == 0:
                continue
            out.append(Face(
                bbox=(max(0.0, x / w), max(0.0, y / h), fw / w, fh / h),
                score=float(row[14]),
                embedding=emb / n,
                area_px=float(fw * fh),
            ))
        return out


class FakeEngine:
    """Deterministic stand-in for tests: one 'face' per image, embedding from pixel content."""

    def detect(self, bgr: np.ndarray) -> list[Face]:
        if bgr.std() < 1:  # blank image = no face
            return []
        small = cv2.resize(bgr, (8, 8), interpolation=cv2.INTER_AREA).astype(np.float32).reshape(-1)
        seed = int(hashlib.sha256(small.round(-1).tobytes()).hexdigest()[:8], 16)
        v = np.random.default_rng(seed).standard_normal(EMBED_DIM).astype(np.float32)
        v /= np.linalg.norm(v)
        return [Face(bbox=(0.25, 0.25, 0.5, 0.5), score=0.99, embedding=v, area_px=10000)]


_engine = None
_lock = threading.Lock()


def get_engine():
    global _engine
    with _lock:
        if _engine is None:
            _engine = FakeEngine() if get_settings().face_engine == "fake" else OpenCVEngine()
    return _engine
