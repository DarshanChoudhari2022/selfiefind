"""Import + indexing pipeline.

The `photos` table *is* the job queue: workers claim rows with FOR UPDATE SKIP LOCKED and a
lease. If a worker dies, its lease expires and another worker picks the photo up, so imports
are resumable and you scale simply by running more worker processes.
"""
import logging
import secrets
import time
import uuid

import numpy as np
from sqlalchemy import text

from . import images
from .config import get_settings
from .db import session_scope
from .drive import Drive, DriveError
from .faces import get_engine
from .storage import get_storage

log = logging.getLogger(__name__)

PHOTO_LEASE = "5 minutes"
LIST_LEASE = "10 minutes"


def vec_literal(v: np.ndarray) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v.tolist()) + "]"


# --------------------------------------------------------------------------------------------
# Listing (Drive folder -> photo rows)
# --------------------------------------------------------------------------------------------
def claim_listing():
    with session_scope() as s:
        row = s.execute(text(f"""
            UPDATE events SET sync_state = 'listing', list_lease_until = now() + interval '{LIST_LEASE}',
                   sync_error = NULL, updated_at = now()
            WHERE id = (
                SELECT id FROM events
                WHERE sync_state = 'queued' OR (sync_state = 'listing' AND list_lease_until < now())
                ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING id, tenant_id, source_folder_id
        """)).first()
        return row


def run_listing(event_id: uuid.UUID, tenant_id: uuid.UUID, folder_id: str, drive: Drive | None = None) -> int:
    drive = drive or Drive()
    seen: set[str] = set()
    batch: list[dict] = []

    def flush():
        if not batch:
            return
        with session_scope() as s:
            s.execute(text("""
                INSERT INTO photos (event_id, tenant_id, source, source_id, name, mime, size_bytes,
                                    source_md5, thumb_hint, taken_at)
                VALUES (:event_id, :tenant_id, 'drive', :source_id, :name, :mime, :size, :md5, :thumb,
                        CAST(:taken_at AS timestamptz))
                ON CONFLICT (event_id, source_id) DO UPDATE SET
                    thumb_hint = EXCLUDED.thumb_hint,
                    name = EXCLUDED.name,
                    source_md5 = EXCLUDED.source_md5,
                    status = CASE WHEN photos.source_md5 IS DISTINCT FROM EXCLUDED.source_md5
                                  THEN 'pending' ELSE photos.status END,
                    attempts = CASE WHEN photos.source_md5 IS DISTINCT FROM EXCLUDED.source_md5
                                    THEN 0 ELSE photos.attempts END
            """), batch)
        batch.clear()

    def renew():
        with session_scope() as s:
            s.execute(text(f"UPDATE events SET list_lease_until = now() + interval '{LIST_LEASE}' WHERE id = :id"),
                      {"id": event_id})

    try:
        for f in drive.iter_images(folder_id, on_page=renew):
            if f.id in seen:
                continue
            seen.add(f.id)
            batch.append({
                "event_id": event_id, "tenant_id": tenant_id, "source_id": f.id, "name": f.name[:300],
                "mime": f.mime, "size": f.size, "md5": f.md5, "thumb": f.thumb,
                "taken_at": _exif_time(f.taken_at),
            })
            if len(batch) >= 500:
                flush()
        flush()
        with session_scope() as s:
            # Photos removed from the Drive folder disappear from search too.
            s.execute(text("""
                DELETE FROM photos WHERE event_id = :e AND source = 'drive' AND NOT (source_id = ANY(:ids))
            """), {"e": event_id, "ids": list(seen)})
            s.execute(text("""
                UPDATE events SET sync_state = 'idle', list_lease_until = NULL, last_synced_at = now(),
                       updated_at = now() WHERE id = :id
            """), {"id": event_id})
        log.info("listed event %s: %d photos", event_id, len(seen))
        return len(seen)
    except DriveError as e:
        flush()
        with session_scope() as s:
            s.execute(text("""
                UPDATE events SET sync_state = 'error', sync_error = :err, list_lease_until = NULL,
                       updated_at = now() WHERE id = :id
            """), {"id": event_id, "err": str(e)[:500]})
        log.warning("listing failed for %s: %s", event_id, e)
        return -1


def _exif_time(t: str | None) -> str | None:
    # Drive gives "2024:11:23 18:04:11"
    if not t or len(t) < 19:
        return None
    try:
        return t[:10].replace(":", "-") + "T" + t[11:19]
    except Exception:
        return None


# --------------------------------------------------------------------------------------------
# Photo processing (download -> detect -> embed -> store)
# --------------------------------------------------------------------------------------------
def claim_photos(n: int) -> list[dict]:
    with session_scope() as s:
        rows = s.execute(text(f"""
            UPDATE photos SET status = 'processing', attempts = attempts + 1,
                   lease_until = now() + interval '{PHOTO_LEASE}'
            WHERE id IN (
                SELECT id FROM photos
                WHERE status IN ('pending', 'processing')
                  AND (lease_until IS NULL OR lease_until < now())
                ORDER BY id LIMIT :n FOR UPDATE SKIP LOCKED)
            RETURNING id, event_id, tenant_id, source, source_id, thumb_hint, attempts
        """), {"n": n}).mappings().all()
        return [dict(r) for r in rows]


def process_photo(job: dict, drive: Drive) -> None:
    s = get_settings()
    try:
        if job["source"] == "drive":
            data = drive.fetch_for_indexing(job["source_id"], job["thumb_hint"], s.ingest_size)
        else:
            data = get_storage().get(job["source_id"])
        img = images.decode(data, s.ingest_size)
        faces = get_engine().detect(images.to_bgr(img))
        web_key = thumb_key = None
        if job["source"] == "upload":
            st = get_storage()
            token = secrets.token_urlsafe(12)
            base = f"events/{job['event_id']}/r/{job['id']}-{token}"
            web_key, thumb_key = f"{base}-w.jpg", f"{base}-t.jpg"
            st.put(web_key, images.jpeg(img, s.web_size, 85))
            st.put(thumb_key, images.jpeg(img, s.thumb_size, 75))
    except Exception as e:  # noqa: BLE001 - any failure is retried, then marked failed
        _fail(job, e)
        return

    with session_scope() as db:
        db.execute(text("DELETE FROM faces WHERE photo_id = :p"), {"p": job["id"]})
        if faces:
            db.execute(text("""
                INSERT INTO faces (photo_id, event_id, bbox, det_score, embedding)
                VALUES (:p, :e, :bbox, :score, CAST(:emb AS halfvec))
            """), [{
                "p": job["id"], "e": job["event_id"], "bbox": list(f.bbox), "score": f.score,
                "emb": vec_literal(f.embedding),
            } for f in faces])
        db.execute(text("""
            UPDATE photos SET status = 'done', lease_until = NULL, error = NULL, width = :w, height = :h,
                   face_count = :fc, web_key = COALESCE(:wk, web_key), thumb_key = COALESCE(:tk, thumb_key),
                   processed_at = now()
            WHERE id = :p
        """), {"p": job["id"], "w": img.width, "h": img.height, "fc": len(faces),
               "wk": web_key, "tk": thumb_key})


def _fail(job: dict, e: Exception) -> None:
    max_attempts = get_settings().max_attempts
    final = job["attempts"] >= max_attempts
    log.warning("photo %s failed (attempt %s): %s", job["id"], job["attempts"], e)
    with session_scope() as db:
        db.execute(text("""
            UPDATE photos SET status = :st, error = :err,
                   lease_until = CASE WHEN :final THEN NULL
                                      ELSE now() + make_interval(secs => :delay) END
            WHERE id = :p
        """), {"st": "failed" if final else "pending", "err": str(e)[:300], "final": final,
               "delay": 30 * job["attempts"], "p": job["id"]})


# --------------------------------------------------------------------------------------------
# Maintenance
# --------------------------------------------------------------------------------------------
def queue_auto_sync() -> None:
    minutes = get_settings().auto_sync_minutes
    if minutes <= 0:
        return
    with session_scope() as s:
        s.execute(text("""
            UPDATE events SET sync_state = 'queued', updated_at = now()
            WHERE auto_sync AND source_folder_id IS NOT NULL AND sync_state IN ('idle', 'error')
              AND expires_at > now()
              AND (last_synced_at IS NULL OR last_synced_at < now() - make_interval(mins => :m))
        """), {"m": minutes})


def purge_expired() -> int:
    with session_scope() as s:
        ids = [r[0] for r in s.execute(text("SELECT id FROM events WHERE expires_at < now() LIMIT 50"))]
    for eid in ids:
        delete_event(eid)
    return len(ids)


def delete_event(event_id: uuid.UUID) -> None:
    get_storage().delete_prefix(f"events/{event_id}/")
    with session_scope() as s:
        # faces/photos/searches cascade
        s.execute(text("DELETE FROM events WHERE id = :id"), {"id": event_id})


def wait_idle(timeout: float = 60) -> None:
    """Test helper: block until no queued work remains."""
    end = time.time() + timeout
    while time.time() < end:
        with session_scope() as s:
            n = s.execute(text("SELECT count(*) FROM photos WHERE status IN ('pending','processing')")).scalar()
        if not n:
            return
        time.sleep(0.2)
