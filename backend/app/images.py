"""Image decoding (JPEG/PNG/WebP/HEIC, EXIF rotation) and resizing."""
import io

import cv2
import numpy as np
from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:  # pragma: no cover
    pass

Image.MAX_IMAGE_PIXELS = 200_000_000


def decode(data: bytes, max_side: int) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    img.draft("RGB", (max_side, max_side))  # fast JPEG downscale while decoding
    img = ImageOps.exif_transpose(img)
    if img.mode != "RGB":
        img = img.convert("RGB")
    if max(img.size) > max_side:
        img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return img


def to_bgr(img: Image.Image) -> np.ndarray:
    return cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)


def jpeg(img: Image.Image, max_side: int, quality: int = 82) -> bytes:
    if max(img.size) > max_side:
        img = img.copy()
        img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
    return buf.getvalue()
