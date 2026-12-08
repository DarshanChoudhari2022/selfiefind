import io

import numpy as np
from PIL import Image


def make_image(seed: int, size=(640, 480)) -> bytes:
    rng = np.random.default_rng(seed)
    arr = rng.integers(0, 255, (size[1] // 8, size[0] // 8, 3), dtype=np.uint8)
    img = Image.fromarray(arr).resize(size, Image.NEAREST)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=95)
    return buf.getvalue()


def signup(client, email="a@studio.in", studio="Raj Studio"):
    r = client.post("/api/auth/signup", json={"email": email, "password": "secret123", "studio": studio})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def run_worker_once():
    from app import pipeline
    from app.drive import Drive
    d = Drive()
    while True:
        jobs = pipeline.claim_photos(50)
        if not jobs:
            return
        for j in jobs:
            pipeline.process_photo(j, d)
