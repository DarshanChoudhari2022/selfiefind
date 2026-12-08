"""Google Drive access for public ("Anyone with the link") folders, using only an API key.

Listing uses Drive API v3 files.list (1,000 files per page, recursive over subfolders).
For indexing we fetch a resized rendition from Google's image CDN instead of the original:
a 2048 px JPEG is ~0.5 MB versus 10-25 MB originals, which makes 50k-photo folders fast.
"""
import logging
import random
import re
import time
from dataclasses import dataclass
from typing import Callable, Iterator

import httpx

from .config import get_settings

log = logging.getLogger(__name__)

API = "https://www.googleapis.com/drive/v3/files"
FOLDER_MIME = "application/vnd.google-apps.folder"
IMAGE_MIMES = {
    "image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif",
}
_FOLDER_PATTERNS = [
    re.compile(r"/folders/([A-Za-z0-9_-]{10,})"),
    re.compile(r"[?&]id=([A-Za-z0-9_-]{10,})"),
    re.compile(r"^([A-Za-z0-9_-]{20,})$"),
]


class DriveError(Exception):
    pass


def parse_folder_id(url: str) -> str | None:
    url = (url or "").strip()
    for pat in _FOLDER_PATTERNS:
        m = pat.search(url)
        if m:
            return m.group(1)
    return None


@dataclass
class DriveFile:
    id: str
    name: str
    mime: str
    size: int | None
    md5: str | None
    thumb: str | None
    taken_at: str | None


def web_url(file_id: str, size: int = 1600) -> str:
    """Public image URL served by Google's CDN (works for 'anyone with the link' files)."""
    return f"https://lh3.googleusercontent.com/d/{file_id}=w{size}"


def fallback_url(file_id: str, size: int = 1600) -> str:
    return f"https://drive.google.com/thumbnail?id={file_id}&sz=w{size}"


def download_url(file_id: str) -> str:
    return f"https://drive.google.com/uc?export=download&id={file_id}"


def _client() -> httpx.Client:
    return httpx.Client(
        timeout=httpx.Timeout(60.0, connect=15.0),
        follow_redirects=True,
        limits=httpx.Limits(max_connections=64, max_keepalive_connections=32),
        headers={"User-Agent": "selfiefind/1.0"},
    )


class Drive:
    def __init__(self, api_key: str | None = None, client: httpx.Client | None = None):
        s = get_settings()
        self.key = api_key if api_key is not None else s.google_api_key
        self.http = client or _client()
        self.max_retries = s.drive_max_retries

    # -- low level --------------------------------------------------------------------------
    def _get(self, url: str, params: dict | None = None) -> httpx.Response:
        """GET with exponential backoff on rate limits and transient errors."""
        delay = 1.0
        last = None
        for attempt in range(self.max_retries):
            try:
                r = self.http.get(url, params=params)
            except httpx.TransportError as e:
                last = str(e)
            else:
                if r.status_code < 400:
                    return r
                retryable = r.status_code in (429, 500, 502, 503, 504) or (
                    r.status_code == 403 and "rateLimit" in r.text
                )
                if not retryable:
                    raise DriveError(_explain(r))
                last = f"HTTP {r.status_code}"
            time.sleep(delay + random.random() * delay)
            delay = min(delay * 2, 60)
        raise DriveError(f"Google Drive kept failing ({last}); will retry later")

    # -- listing ----------------------------------------------------------------------------
    def folder_name(self, folder_id: str) -> str:
        r = self._get(f"{API}/{folder_id}", {
            "key": self.key, "fields": "id,name,mimeType", "supportsAllDrives": "true",
        })
        data = r.json()
        if data.get("mimeType") != FOLDER_MIME:
            raise DriveError("That link is not a Google Drive folder")
        return data.get("name", "")

    def iter_images(self, folder_id: str, on_page: Callable[[], None] | None = None) -> Iterator[DriveFile]:
        """Yield every image in the folder tree (breadth first)."""
        if not self.key:
            raise DriveError("GOOGLE_API_KEY is not configured on the server")
        queue, seen = [folder_id], {folder_id}
        fields = ("nextPageToken,files(id,name,mimeType,size,md5Checksum,thumbnailLink,"
                  "imageMediaMetadata(time),shortcutDetails)")
        while queue:
            parent = queue.pop(0)
            token = None
            while True:
                params = {
                    "key": self.key,
                    "q": f"'{parent}' in parents and trashed = false",
                    "fields": fields,
                    "pageSize": 1000,
                    "supportsAllDrives": "true",
                    "includeItemsFromAllDrives": "true",
                }
                if token:
                    params["pageToken"] = token
                data = self._get(API, params).json()
                for f in data.get("files", []):
                    mime = f.get("mimeType", "")
                    if mime == FOLDER_MIME:
                        if f["id"] not in seen:
                            seen.add(f["id"])
                            queue.append(f["id"])
                    elif mime in IMAGE_MIMES:
                        meta = f.get("imageMediaMetadata") or {}
                        yield DriveFile(
                            id=f["id"], name=f.get("name", ""), mime=mime,
                            size=int(f["size"]) if f.get("size") else None,
                            md5=f.get("md5Checksum"), thumb=f.get("thumbnailLink"),
                            taken_at=meta.get("time"),
                        )
                if on_page:
                    on_page()
                token = data.get("nextPageToken")
                if not token:
                    break

    # -- downloading ------------------------------------------------------------------------
    def fetch_for_indexing(self, file_id: str, thumb_hint: str | None, size: int) -> bytes:
        """Get a ~size px rendition. Falls back to the full original if the CDN refuses."""
        candidates = []
        if thumb_hint:
            candidates.append(re.sub(r"=s\d+(-[a-z]+)?$", f"=s{size}", thumb_hint))
        candidates.append(web_url(file_id, size))
        for url in candidates:
            try:
                r = self.http.get(url)
                if r.status_code == 200 and r.headers.get("content-type", "").startswith("image/"):
                    return r.content
                if r.status_code == 429:
                    time.sleep(2 + random.random() * 3)
            except httpx.TransportError:
                pass
        r = self._get(f"{API}/{file_id}", {"key": self.key, "alt": "media", "supportsAllDrives": "true"})
        return r.content


def _explain(r: httpx.Response) -> str:
    try:
        reason = r.json()["error"]["message"]
    except Exception:
        reason = r.text[:200]
    if r.status_code == 404:
        return ("Folder not found. Share it as 'Anyone with the link: Viewer' and check the link")
    if r.status_code == 403 and "API key" in reason:
        return "The server's Google API key is invalid or the Drive API is not enabled"
    return f"Google Drive error {r.status_code}: {reason}"
