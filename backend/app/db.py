"""Database engine, sessions and a tiny SQL-file migrator."""
import logging
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings

log = logging.getLogger(__name__)

_engine = None
_Session = None

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"


def engine():
    global _engine, _Session
    if _engine is None:
        st = get_settings()
        _engine = create_engine(
            normalize_url(st.database_url),
            pool_size=st.db_pool_size,
            max_overflow=st.db_max_overflow,
            pool_pre_ping=True,
            pool_recycle=1800,
        )
        _Session = sessionmaker(bind=_engine, expire_on_commit=False)
    return _engine


def normalize_url(url: str) -> str:
    """Accept the plain postgres:// URLs that Supabase / Neon / Render show."""
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


@contextmanager
def session_scope() -> Session:
    engine()
    s = _Session()
    try:
        yield s
        s.commit()
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()


def get_db():
    """FastAPI dependency."""
    with session_scope() as s:
        yield s


def migrate() -> None:
    """Apply migrations/*.sql in order, once each. Safe to run from many processes."""
    eng = engine()
    with eng.begin() as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(727274)"))
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())"
        ))
        done = {r[0] for r in conn.execute(text("SELECT name FROM schema_migrations"))}
        for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
            if f.name in done:
                continue
            log.info("applying migration %s", f.name)
            conn.exec_driver_sql(f.read_text())
            conn.execute(text("INSERT INTO schema_migrations (name) VALUES (:n)"), {"n": f.name})
