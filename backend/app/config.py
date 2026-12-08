"""Application settings, read from environment variables (see .env.example)."""
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Core
    database_url: str = "postgresql+psycopg://selfiefind:selfiefind@localhost:5432/selfiefind"
    db_pool_size: int = 5  # keep small on Supabase free tier (limited pooler connections)
    db_max_overflow: int = 5
    secret_key: str = "change-me-in-production"
    public_url: str = "http://localhost:3000"  # where guests open the site (used in QR codes)
    allow_signup: bool = True
    cors_origins: str = ""  # comma separated, only needed if web and API are on different domains

    # Google Drive (public "Anyone with the link" folders)
    google_api_key: str = ""
    ingest_size: int = 2048  # px, size fetched from Drive for indexing / web view
    drive_max_retries: int = 7

    # Storage for direct uploads only. Drive photos are never copied: guests see them
    # straight from Google's image CDN. "none" disables uploads (zero-cost setup),
    # "local" = disk volume served at /media, "s3" = S3 / Cloudflare R2 / Supabase Storage.
    storage_backend: str = "none"
    media_root: str = "/data/media"
    s3_bucket: str = ""
    s3_endpoint_url: str = ""  # e.g. https://<account>.r2.cloudflarestorage.com
    s3_region: str = "auto"
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    s3_public_base_url: str = ""  # optional public bucket / CDN domain; else presigned URLs

    # Renditions
    web_size: int = 1600
    thumb_size: int = 480

    # Face engine: "opencv" (YuNet + SFace, MIT/Apache licensed) or "fake" (tests only)
    face_engine: str = "opencv"
    models_dir: str = "/models"
    det_score_threshold: float = 0.75
    min_face_px: int = 36
    match_threshold: float = 0.40  # cosine similarity; SFace paper threshold is 0.363
    strong_match_threshold: float = 0.55  # used for query expansion
    expansion_floor: float = 0.30  # expanded matches must still be this similar to the selfie

    # Worker
    worker_concurrency: int = 0  # 0 = number of CPUs
    worker_batch_size: int = 32
    max_attempts: int = 4
    auto_sync_minutes: int = 30  # re-scan Drive folders for new photos; 0 disables

    # Guests
    default_expiry_days: int = 90
    search_rate_limit: int = 20  # searches per IP per 10 minutes
    max_results: int = 1000

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
