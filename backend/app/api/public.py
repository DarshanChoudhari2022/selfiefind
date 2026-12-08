"""Guest-facing endpoints: event info, QR codes, selfie search, ZIP download."""
import io
import threading
import time
import uuid
from collections import defaultdict, deque

import httpx
import segno
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from zipstream import ZIP_STORED, ZipStream

from .. import images
from ..config import get_settings
from ..db import get_db
from ..faces import get_engine
from ..matching import find_matches
from ..security import ip_hash, verify_password
from ..storage import get_storage
from .common import photo_urls

router = APIRouter(prefix="/api/public", tags=["public"])

CONSENT_VERSION = "2026-12-v1"
MAX_SELFIE_BYTES = 15 * 1024 * 1024
MAX_ZIP_PHOTOS = 300


class RateLimiter:
    def __init__(self, limit: int, window: float):
        self.limit, self.window = limit, window
        self.hits: dict[str, deque] = defaultdict(deque)
        self.lock = threading.Lock()

    def check(self, key: str) -> bool:
        now = time.monotonic()
        with self.lock:
            q = self.hits[key]
            while q and q[0] < now - self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            if len(self.hits) > 50_000:
                self.hits.clear()
            return True


_limiter = RateLimiter(get_settings().search_rate_limit, 600)


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _event(db: Session, slug: str):
    ev = db.execute(text("""
        SELECT e.id, e.name, e.slug, e.event_date, e.pin_hash, e.sync_state, t.name AS studio,
               (SELECT count(*) FROM photos p WHERE p.event_id = e.id AND p.status = 'done') AS indexed,
               (SELECT count(*) FROM photos p WHERE p.event_id = e.id) AS total
        FROM events e JOIN tenants t ON t.id = e.tenant_id
        WHERE e.slug = :s AND e.expires_at > now()
    """), {"s": slug}).mappings().first()
    if not ev:
        raise HTTPException(404, "This event link is not valid or has expired")
    return ev


@router.get("/events/{slug}")
def event_info(slug: str, db: Session = Depends(get_db)):
    ev = _event(db, slug)
    return {
        "name": ev["name"], "studio": ev["studio"], "slug": ev["slug"],
        "event_date": ev["event_date"].isoformat() if ev["event_date"] else None,
        "needs_pin": ev["pin_hash"] is not None,
        "indexed": ev["indexed"], "total": ev["total"],
        "ready": ev["indexed"] > 0,
        "consent_version": CONSENT_VERSION,
    }


@router.get("/events/{slug}/qr.{fmt}")
def event_qr(slug: str, fmt: str, scale: int = 12, db: Session = Depends(get_db)):
    _event(db, slug)
    url = f"{get_settings().public_url.rstrip('/')}/e/{slug}"
    qr = segno.make(url, error="h")
    buf = io.BytesIO()
    if fmt == "svg":
        qr.save(buf, kind="svg", scale=scale, border=2, dark="#111111")
        media = "image/svg+xml"
    elif fmt == "png":
        qr.save(buf, kind="png", scale=max(2, min(scale, 40)), border=2)
        media = "image/png"
    else:
        raise HTTPException(404, "Use qr.svg or qr.png")
    return Response(buf.getvalue(), media_type=media, headers={
        "Cache-Control": "public, max-age=86400",
        "Content-Disposition": f'inline; filename="selfiefind-{slug}.{fmt}"',
    })


@router.post("/events/{slug}/search")
def search(slug: str, request: Request, selfie: UploadFile = File(...), consent: bool = Form(...),
           pin: str | None = Form(default=None), db: Session = Depends(get_db)):
    t0 = time.monotonic()
    if not consent:
        raise HTTPException(422, "Please accept the consent notice first")
    ip = client_ip(request)
    if not _limiter.check(ip):
        raise HTTPException(429, "Too many searches. Please wait a few minutes and try again.")
    ev = _event(db, slug)
    if ev["pin_hash"] and not (pin and verify_password(pin, ev["pin_hash"])):
        raise HTTPException(403, "Wrong event PIN")

    data = selfie.file.read(MAX_SELFIE_BYTES + 1)
    if len(data) > MAX_SELFIE_BYTES:
        raise HTTPException(413, "Selfie is too large")
    try:
        img = images.decode(data, 1280)
    except Exception:
        raise HTTPException(422, "Could not read that image. Please take the selfie again.")
    faces = get_engine().detect(images.to_bgr(img))
    del data, img  # the selfie is never stored
    if not faces:
        raise HTTPException(422, "No face found. Face the camera in good light and try again.")
    faces.sort(key=lambda f: f.area_px, reverse=True)
    if len(faces) > 1 and faces[1].area_px > 0.6 * faces[0].area_px:
        raise HTTPException(422, "More than one face found. Please take a selfie with only you in it.")

    matches = find_matches(db, ev["id"], faces[0].embedding)
    ids = [m[0] for m in matches]
    rows = {}
    if ids:
        for r in db.execute(text("""
            SELECT id, source, source_id, name, width, height, web_key, thumb_key, taken_at
            FROM photos WHERE id = ANY(:ids)
        """), {"ids": ids}).mappings():
            rows[r["id"]] = r
    photos = []
    for pid, score in matches:
        r = rows.get(pid)
        if not r:
            continue
        photos.append({
            "id": pid, "name": r["name"], "score": round(score, 3), "width": r["width"], "height": r["height"],
            **photo_urls(r["source"], r["source_id"], r["web_key"], r["thumb_key"]),
        })
    search_id = db.execute(text("""
        INSERT INTO guest_searches (event_id, consent_version, ip_hash, match_count, result_photo_ids, duration_ms)
        VALUES (:e, :cv, :ip, :n, :ids, :ms) RETURNING id
    """), {"e": ev["id"], "cv": CONSENT_VERSION, "ip": ip_hash(ip), "n": len(photos),
           "ids": [p["id"] for p in photos], "ms": int((time.monotonic() - t0) * 1000)}).scalar()
    return {"search_id": str(search_id), "count": len(photos), "photos": photos,
            "took_ms": int((time.monotonic() - t0) * 1000)}


@router.get("/searches/{search_id}/zip")
def download_zip(search_id: uuid.UUID, db: Session = Depends(get_db)):
    row = db.execute(text("""
        SELECT g.result_photo_ids, e.slug FROM guest_searches g JOIN events e ON e.id = g.event_id
        WHERE g.id = :id AND g.created_at > now() - interval '24 hours' AND e.expires_at > now()
    """), {"id": search_id}).first()
    if not row or not row[0]:
        raise HTTPException(404, "This download link has expired. Please search again.")
    photos = db.execute(text("""
        SELECT id, source, source_id, name, web_key FROM photos WHERE id = ANY(:ids) ORDER BY id
    """), {"ids": list(row[0])[:MAX_ZIP_PHOTOS]}).mappings().all()
    slug = row[1]

    def fetch(p) -> bytes:
        if p["source"] == "drive":
            with httpx.Client(timeout=60, follow_redirects=True) as c:
                r = c.get(f"https://lh3.googleusercontent.com/d/{p['source_id']}=s0")
                r.raise_for_status()
                return r.content
        return get_storage().get(p["web_key"])

    zs = ZipStream(compress_type=ZIP_STORED, sized=False)
    used = set()
    for i, p in enumerate(photos):
        base = (p["name"] or f"photo-{i + 1}").rsplit(".", 1)[0][:80] or f"photo-{i + 1}"
        name = f"{base}.jpg"
        if name in used:
            name = f"{base}-{i + 1}.jpg"
        used.add(name)
        zs.add(_lazy(fetch, p), arcname=name)
    return StreamingResponse(iter(zs), media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="my-photos-{slug}.zip"',
    })


def _lazy(fn, arg):
    def gen():
        try:
            yield fn(arg)
        except Exception:
            yield b""
    return gen()
