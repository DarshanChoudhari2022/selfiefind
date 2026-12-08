import json

import httpx

from app import pipeline
from app.db import session_scope
from app.drive import Drive, parse_folder_id
from sqlalchemy import text

from .helpers import make_image


def test_parse_folder_id():
    fid = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
    assert parse_folder_id(f"https://drive.google.com/drive/folders/{fid}?usp=sharing") == fid
    assert parse_folder_id(f"https://drive.google.com/drive/u/1/folders/{fid}") == fid
    assert parse_folder_id(f"https://drive.google.com/open?id={fid}") == fid
    assert parse_folder_id(fid) == fid
    assert parse_folder_id("https://example.com/nothing") is None


def fake_drive(tree: dict) -> Drive:
    """tree: folder_id -> list of files (dicts). Paginates 2 per page."""
    def handler(req: httpx.Request):
        url = str(req.url)
        if "lh3.googleusercontent.com" in url:
            fid = url.split("/d/")[1].split("=")[0]
            return httpx.Response(200, content=make_image(hash(fid) % 1000), headers={"content-type": "image/jpeg"})
        q = req.url.params.get("q", "")
        parent = q.split("'")[1]
        files = tree.get(parent, [])
        start = int(req.url.params.get("pageToken", "0"))
        page = files[start:start + 2]
        body = {"files": page}
        if start + 2 < len(files):
            body["nextPageToken"] = str(start + 2)
        return httpx.Response(200, content=json.dumps(body))
    return Drive(api_key="k", client=httpx.Client(transport=httpx.MockTransport(handler)))


def img(i):
    return {"id": f"file{i:04d}xxxxxxxx", "name": f"IMG_{i}.jpg", "mimeType": "image/jpeg", "md5Checksum": f"m{i}"}


def test_listing_recursive_paginated_and_removal(client):
    from .helpers import signup
    h = signup(client)
    ev = client.post("/api/events", json={"name": "Sharma Wedding"}, headers=h).json()
    tree = {
        "root": [img(1), img(2), {"id": "sub1xxxxxxxxxx", "mimeType": "application/vnd.google-apps.folder"},
                 img(3), {"id": "vid", "mimeType": "video/mp4"}],
        "sub1xxxxxxxxxx": [img(4), img(5), img(6)],
    }
    with session_scope() as s:
        tid = s.execute(text("SELECT tenant_id FROM events WHERE id=:i"), {"i": ev["id"]}).scalar()
    n = pipeline.run_listing(ev["id"], tid, "root", drive=fake_drive(tree))
    assert n == 6
    # re-listing is idempotent; removed files are deleted
    tree["root"] = [img(1), img(2), {"id": "sub1xxxxxxxxxx", "mimeType": "application/vnd.google-apps.folder"}]
    n = pipeline.run_listing(ev["id"], tid, "root", drive=fake_drive(tree))
    assert n == 5
    with session_scope() as s:
        assert s.execute(text("SELECT count(*) FROM photos WHERE event_id=:i"), {"i": ev["id"]}).scalar() == 5
    # processing drive photos through the CDN path
    d = fake_drive(tree)
    for j in pipeline.claim_photos(10):
        pipeline.process_photo(j, d)
    data = client.get(f"/api/events/{ev['id']}", headers=h).json()
    assert data["stats"]["done"] == 5 and data["phase"] == "ready"
