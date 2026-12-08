import secrets
import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from .. import pipeline
from ..config import get_settings
from ..db import get_db
from ..drive import Drive, DriveError, parse_folder_id
from ..security import CurrentUser, current_user, hash_password
from ..storage import get_storage
from .common import photo_urls, slugify

router = APIRouter(prefix="/api/events", tags=["events"])

MAX_UPLOAD_BYTES = 60 * 1024 * 1024

_STATS = """
    SELECT count(*) AS total,
           count(*) FILTER (WHERE status = 'done') AS done,
           count(*) FILTER (WHERE status IN ('pending', 'processing')) AS queued,
           count(*) FILTER (WHERE status = 'failed') AS failed,
           coalesce(sum(face_count), 0) AS faces,
           count(*) FILTER (WHERE status = 'done' AND face_count > 0) AS with_faces
    FROM photos WHERE event_id = e.id
"""


class EventIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    drive_url: str | None = Field(default=None, max_length=500)
    event_date: date | None = None
    pin: str | None = Field(default=None, max_length=20)
    expiry_days: int | None = Field(default=None, ge=1, le=365)


class EventPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    drive_url: str | None = Field(default=None, max_length=500)
    pin: str | None = Field(default=None, max_length=20)  # "" removes the PIN
    auto_sync: bool | None = None
    expiry_days: int | None = Field(default=None, ge=1, le=365)


def _serialize(r) -> dict:
    total, done, queued = r["total"], r["done"], r["queued"]
    if r["sync_state"] in ("queued", "listing"):
        phase = "scanning"
    elif r["sync_state"] == "error" and total == 0:
        phase = "error"
    elif queued > 0:
        phase = "indexing"
    elif total == 0:
        phase = "empty"
    else:
        phase = "ready"
    url = f"{get_settings().public_url.rstrip('/')}/e/{r['slug']}"
    return {
        "id": str(r["id"]), "name": r["name"], "slug": r["slug"], "guest_url": url,
        "event_date": r["event_date"].isoformat() if r["event_date"] else None,
        "drive_url": r["source_url"], "sync_state": r["sync_state"], "sync_error": r["sync_error"],
        "last_synced_at": r["last_synced_at"].isoformat() if r["last_synced_at"] else None,
        "auto_sync": r["auto_sync"], "has_pin": r["pin_hash"] is not None,
        "expires_at": r["expires_at"].isoformat(), "created_at": r["created_at"].isoformat(),
        "phase": phase,
        "stats": {"total": total, "done": done, "queued": queued, "failed": r["failed"],
                  "faces": int(r["faces"]), "with_faces": r["with_faces"],
                  "searches": r["searches"]},
    }


def _fetch(db: Session, tenant_id: uuid.UUID, event_id: uuid.UUID | None = None) -> list[dict]:
    where = "e.tenant_id = :t" + (" AND e.id = :id" if event_id else "")
    rows = db.execute(text(f"""
        SELECT e.*, st.*,
               (SELECT count(*) FROM guest_searches g WHERE g.event_id = e.id) AS searches
        FROM events e CROSS JOIN LATERAL ({_STATS}) st
        WHERE {where} ORDER BY e.created_at DESC
    """), {"t": tenant_id, "id": event_id}).mappings().all()
    return [_serialize(r) for r in rows]


def _get_one(db, user, event_id) -> dict:
    rows = _fetch(db, user.tenant_id, event_id)
    if not rows:
        raise HTTPException(404, "Event not found")
    return rows[0]


def _check_folder(url: str) -> str:
    folder_id = parse_folder_id(url)
    if not folder_id:
        raise HTTPException(422, "Paste a Google Drive folder link (drive.google.com/drive/folders/...)")
    try:
        Drive().folder_name(folder_id)
    except DriveError as e:
        raise HTTPException(422, str(e))
    return folder_id


@router.get("")
def list_events(user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    return _fetch(db, user.tenant_id)


@router.post("")
def create_event(body: EventIn, user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    folder_id = _check_folder(body.drive_url) if body.drive_url else None
    days = body.expiry_days or get_settings().default_expiry_days
    eid = db.execute(text("""
        INSERT INTO events (tenant_id, name, slug, event_date, source_url, source_folder_id, sync_state,
                            pin_hash, expires_at)
        VALUES (:t, :n, :s, :d, :u, :f, :st, :pin, :exp) RETURNING id
    """), {
        "t": user.tenant_id, "n": body.name, "s": slugify(body.name), "d": body.event_date,
        "u": body.drive_url, "f": folder_id, "st": "queued" if folder_id else "idle",
        "pin": hash_password(body.pin) if body.pin else None,
        "exp": datetime.now(timezone.utc) + timedelta(days=days),
    }).scalar()
    db.commit()
    return _get_one(db, user, eid)


@router.get("/{event_id}")
def get_event(event_id: uuid.UUID, user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    return _get_one(db, user, event_id)


@router.patch("/{event_id}")
def update_event(event_id: uuid.UUID, body: EventPatch, user: CurrentUser = Depends(current_user),
                 db: Session = Depends(get_db)):
    _get_one(db, user, event_id)
    sets, params = [], {"id": event_id, "t": user.tenant_id}
    if body.name is not None:
        sets.append("name = :name"); params["name"] = body.name
    if body.drive_url is not None:
        params["f"] = _check_folder(body.drive_url) if body.drive_url else None
        params["u"] = body.drive_url or None
        sets += ["source_url = :u", "source_folder_id = :f",
                 "sync_state = CASE WHEN :f IS NULL THEN 'idle' ELSE 'queued' END"]
    if body.pin is not None:
        sets.append("pin_hash = :pin"); params["pin"] = hash_password(body.pin) if body.pin else None
    if body.auto_sync is not None:
        sets.append("auto_sync = :as"); params["as"] = body.auto_sync
    if body.expiry_days is not None:
        sets.append("expires_at = created_at + make_interval(days => :days)"); params["days"] = body.expiry_days
    if sets:
        db.execute(text(f"UPDATE events SET {', '.join(sets)}, updated_at = now() WHERE id = :id AND tenant_id = :t"),
                   params)
        db.commit()
    return _get_one(db, user, event_id)


@router.post("/{event_id}/sync")
def sync_event(event_id: uuid.UUID, user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    ev = _get_one(db, user, event_id)
    if not ev["drive_url"]:
        raise HTTPException(422, "This event has no Drive folder")
    db.execute(text("""
        UPDATE events SET sync_state = 'queued', updated_at = now()
        WHERE id = :id AND tenant_id = :t AND sync_state <> 'listing'
    """), {"id": event_id, "t": user.tenant_id})
    db.commit()
    return _get_one(db, user, event_id)


@router.post("/{event_id}/retry-failed")
def retry_failed(event_id: uuid.UUID, user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    _get_one(db, user, event_id)
    n = db.execute(text("""
        UPDATE photos SET status = 'pending', attempts = 0, lease_until = NULL
        WHERE event_id = :id AND status = 'failed'
    """), {"id": event_id}).rowcount
    db.commit()
    return {"retried": n}


@router.delete("/{event_id}")
def delete_event(event_id: uuid.UUID, user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    _get_one(db, user, event_id)
    db.close()
    pipeline.delete_event(event_id)
    return {"deleted": True}


@router.get("/{event_id}/photos")
def list_photos(event_id: uuid.UUID, status: str | None = None, limit: int = 60, offset: int = 0,
                user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    _get_one(db, user, event_id)
    rows = db.execute(text("""
        SELECT id, source, source_id, name, status, error, face_count, web_key, thumb_key
        FROM photos WHERE event_id = :e AND (CAST(:st AS text) IS NULL OR status = :st)
        ORDER BY id LIMIT :l OFFSET :o
    """), {"e": event_id, "st": status, "l": min(limit, 200), "o": offset}).mappings().all()
    return [{"id": r["id"], "name": r["name"], "status": r["status"], "error": r["error"],
             "faces": r["face_count"], **photo_urls(r["source"], r["source_id"], r["web_key"], r["thumb_key"])}
            for r in rows]


@router.post("/{event_id}/upload")
async def upload(event_id: uuid.UUID, files: list[UploadFile] = File(...),
                 user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    """Direct upload fallback (when photos are not on Drive). Needs STORAGE_BACKEND local/s3."""
    _get_one(db, user, event_id)
    st = get_storage()
    if not st.enabled:
        raise HTTPException(422, "Direct upload is turned off on this server. Use a Google Drive link.")
    added = 0
    for f in files[:50]:
        data = await f.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES or not (f.content_type or "").startswith("image/"):
            continue
        key = f"events/{event_id}/o/{secrets.token_urlsafe(16)}"
        st.put(key, data, f.content_type)
        db.execute(text("""
            INSERT INTO photos (event_id, tenant_id, source, source_id, name, mime, size_bytes)
            VALUES (:e, :t, 'upload', :k, :n, :m, :s) ON CONFLICT DO NOTHING
        """), {"e": event_id, "t": user.tenant_id, "k": key, "n": (f.filename or "")[:300],
               "m": f.content_type, "s": len(data)})
        added += 1
    db.commit()
    return {"added": added}
