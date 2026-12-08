"""Smoke test for the real OpenCV face engine.

Uses scikit-image's public-domain NASA 'astronaut' photo: the face must be found, and a
resized + brightened copy of it must match itself above the match threshold.
Run: MODELS_DIR=./models python scripts/smoke_faces.py
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("FACE_ENGINE", "opencv")

try:
    from skimage import data
except ImportError:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "scikit-image"])
    from skimage import data

import cv2
import numpy as np

from app.config import get_settings
from app.faces import get_engine

eng = get_engine()
img = cv2.cvtColor(data.astronaut(), cv2.COLOR_RGB2BGR)
faces = eng.detect(img)
assert len(faces) == 1, f"expected 1 face, got {len(faces)}"

variant = cv2.convertScaleAbs(cv2.resize(img, None, fx=0.7, fy=0.7), alpha=1.15, beta=15)
faces2 = eng.detect(variant)
assert len(faces2) == 1, "face not found in the variant"
sim = float(np.dot(faces[0].embedding, faces2[0].embedding))
print(f"self-similarity: {sim:.3f} (threshold {get_settings().match_threshold})")
assert sim > get_settings().match_threshold

blank = np.full((480, 640, 3), 200, np.uint8)
assert eng.detect(blank) == [], "found a face in a blank image"
print("face engine OK")
