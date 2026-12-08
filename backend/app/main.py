import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from .api import auth, events, public
from .config import get_settings
from .db import migrate, session_scope
from .storage import LocalStorage, get_storage

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    migrate()
    yield


app = FastAPI(title="SelfieFind API", version="1.0.0", lifespan=lifespan,
              docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(GZipMiddleware, minimum_size=1000)
if get_settings().cors_origin_list:
    app.add_middleware(
        CORSMiddleware, allow_origins=get_settings().cors_origin_list, allow_credentials=False,
        allow_methods=["*"], allow_headers=["*"],
    )

app.include_router(auth.router)
app.include_router(events.router)
app.include_router(public.router)

_st = get_storage()
if isinstance(_st, LocalStorage):
    app.mount("/media", StaticFiles(directory=str(_st.root)), name="media")


@app.get("/api/health")
def health():
    with session_scope() as s:
        s.execute(text("SELECT 1"))
    return {"ok": True}
