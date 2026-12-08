import os
import tempfile

os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://selfiefind:selfiefind@localhost:5432/selfiefind_test")
os.environ["FACE_ENGINE"] = "fake"
os.environ["STORAGE_BACKEND"] = "local"
os.environ["MEDIA_ROOT"] = tempfile.mkdtemp()
os.environ["GOOGLE_API_KEY"] = "test-key"
os.environ["SECRET_KEY"] = "test-secret-0123456789abcdef0123456789"
os.environ["DRIVE_MAX_RETRIES"] = "2"

import pytest  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.db import engine, migrate  # noqa: E402


@pytest.fixture(autouse=True)
def clean_db():
    migrate()
    with engine().begin() as c:
        c.execute(text("TRUNCATE tenants, users, events, photos, faces, guest_searches CASCADE"))
    yield


@pytest.fixture
def client():
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as c:
        yield c
