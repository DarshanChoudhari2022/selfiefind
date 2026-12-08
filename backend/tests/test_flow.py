from sqlalchemy import text

from app import pipeline
from app.db import session_scope

from .helpers import make_image, run_worker_once, signup


def upload_photos(client, h, eid, seeds):
    files = [("files", (f"p{s}.jpg", make_image(s), "image/jpeg")) for s in seeds]
    r = client.post(f"/api/events/{eid}/upload", files=files, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["added"]


def test_full_guest_flow(client):
    h = signup(client)
    ev = client.post("/api/events", json={"name": "Patel & Shah Wedding"}, headers=h).json()
    assert upload_photos(client, h, ev["id"], range(1, 9)) == 8
    assert client.get(f"/api/events/{ev['id']}", headers=h).json()["phase"] == "indexing"
    run_worker_once()
    data = client.get(f"/api/events/{ev['id']}", headers=h).json()
    assert data["stats"]["done"] == 8 and data["stats"]["faces"] == 8 and data["phase"] == "ready"

    info = client.get(f"/api/public/events/{ev['slug']}").json()
    assert info["ready"] and not info["needs_pin"] and info["studio"] == "Raj Studio"

    # consent is mandatory
    r = client.post(f"/api/public/events/{ev['slug']}/search",
                    files={"selfie": ("s.jpg", make_image(3), "image/jpeg")}, data={"consent": "false"})
    assert r.status_code == 422

    r = client.post(f"/api/public/events/{ev['slug']}/search",
                    files={"selfie": ("s.jpg", make_image(3), "image/jpeg")}, data={"consent": "true"})
    assert r.status_code == 200, r.text
    res = r.json()
    assert res["count"] == 1 and res["photos"][0]["name"] == "p3.jpg"
    assert res["photos"][0]["web"].startswith("http")

    z = client.get(f"/api/public/searches/{res['search_id']}/zip")
    assert z.status_code == 200 and z.content[:2] == b"PK"

    # selfie is not stored: only the consent log row
    with session_scope() as s:
        row = s.execute(text("SELECT consent_version, match_count FROM guest_searches")).first()
        assert row[1] == 1

    qr = client.get(f"/api/public/events/{ev['slug']}/qr.png")
    assert qr.status_code == 200 and qr.content[:4] == b"\x89PNG"


def test_no_face_and_pin(client):
    h = signup(client)
    ev = client.post("/api/events", json={"name": "Private", "pin": "4321"}, headers=h).json()
    upload_photos(client, h, ev["id"], [1])
    run_worker_once()
    blank = make_image(0, size=(64, 64))
    from PIL import Image
    import io
    b = io.BytesIO(); Image.new("RGB", (100, 100), "white").save(b, "JPEG"); blank = b.getvalue()
    r = client.post(f"/api/public/events/{ev['slug']}/search",
                    files={"selfie": ("s.jpg", make_image(1), "image/jpeg")}, data={"consent": "true"})
    assert r.status_code == 403
    r = client.post(f"/api/public/events/{ev['slug']}/search",
                    files={"selfie": ("s.jpg", blank, "image/jpeg")}, data={"consent": "true", "pin": "4321"})
    assert r.status_code == 422
    r = client.post(f"/api/public/events/{ev['slug']}/search",
                    files={"selfie": ("s.jpg", make_image(1), "image/jpeg")}, data={"consent": "true", "pin": "4321"})
    assert r.status_code == 200 and r.json()["count"] == 1


def test_tenant_isolation(client):
    h1 = signup(client, "one@x.in", "One")
    h2 = signup(client, "two@x.in", "Two")
    ev = client.post("/api/events", json={"name": "E1"}, headers=h1).json()
    assert client.get(f"/api/events/{ev['id']}", headers=h2).status_code == 404
    assert client.delete(f"/api/events/{ev['id']}", headers=h2).status_code == 404
    assert client.get("/api/events", headers=h2).json() == []
    assert client.get("/api/events").status_code == 401


def test_failed_photo_retries_then_fails(client):
    h = signup(client)
    ev = client.post("/api/events", json={"name": "Broken"}, headers=h).json()
    with session_scope() as s:
        tid = s.execute(text("SELECT tenant_id FROM events WHERE id=:i"), {"i": ev["id"]}).scalar()
        s.execute(text("""INSERT INTO photos (event_id, tenant_id, source, source_id)
                          VALUES (:e, :t, 'upload', 'events/missing/key')"""), {"e": ev["id"], "t": tid})
    from app.drive import Drive
    for _ in range(4):
        with session_scope() as s:
            s.execute(text("UPDATE photos SET lease_until = NULL"))
        for j in pipeline.claim_photos(5):
            pipeline.process_photo(j, Drive())
    data = client.get(f"/api/events/{ev['id']}", headers=h).json()
    assert data["stats"]["failed"] == 1
    assert client.post(f"/api/events/{ev['id']}/retry-failed", headers=h).json()["retried"] == 1


def test_delete_and_expiry(client):
    h = signup(client)
    ev = client.post("/api/events", json={"name": "Old"}, headers=h).json()
    upload_photos(client, h, ev["id"], [1, 2])
    run_worker_once()
    with session_scope() as s:
        s.execute(text("UPDATE events SET expires_at = now() - interval '1 day'"))
    assert pipeline.purge_expired() == 1
    with session_scope() as s:
        assert s.execute(text("SELECT count(*) FROM faces")).scalar() == 0
    assert client.get(f"/api/public/events/{ev['slug']}").status_code == 404
