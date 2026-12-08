import re
import secrets
import unicodedata

from .. import drive
from ..storage import get_storage


def slugify(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-zA-Z0-9]+", "-", s).strip("-").lower()[:40] or "event"
    return f"{s}-{secrets.token_hex(3)}"


def photo_urls(source: str, source_id: str, web_key: str | None, thumb_key: str | None) -> dict:
    if source == "drive":
        return {
            "thumb": drive.web_url(source_id, 480),
            "web": drive.web_url(source_id, 1600),
            "thumb_fallback": drive.fallback_url(source_id, 480),
            "web_fallback": drive.fallback_url(source_id, 1600),
            "download": drive.download_url(source_id),
        }
    st = get_storage()
    web = st.url(web_key) if web_key else ""
    thumb = st.url(thumb_key) if thumb_key else web
    return {"thumb": thumb, "web": web, "thumb_fallback": thumb, "web_fallback": web, "download": web}
