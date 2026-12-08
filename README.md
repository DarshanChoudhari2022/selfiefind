# SelfieFind

Guests scan a QR code at the event, take one selfie, and instantly see every photo they appear in.
The photographer just pastes a public Google Drive folder link.

- **Photographer:** sign up, create an event, paste a Drive folder link, print the QR poster.
- **Guest:** scan QR, accept the consent notice, take a selfie, view / download / share their photos.
- **Scale:** built for 50,000+ photos per event and many photographers (multi-tenant).

## How it works

```
Drive folder ──list (1,000/page)──► photos table (= job queue) ──► workers (N processes × M threads)
                                                                      │ fetch 2048px rendition from Google CDN
                                                                      │ YuNet face detection + SFace 128-d embedding
                                                                      ▼
Guest selfie ──► API: detect + embed ──► pgvector cosine search (this event only) ──► photo URLs (Google CDN)
```

| Part | Choice | Why |
|---|---|---|
| Web app | Next.js 16 (React 19) | Guest page + photographer dashboard, mobile-first, no app install |
| API | FastAPI (Python 3.12) | Same language as the face pipeline |
| Queue | Postgres `FOR UPDATE SKIP LOCKED` + leases | No Redis needed; crash-safe and resumable; add workers to go faster |
| Database | Postgres + pgvector (`halfvec(128)`) | ~75 MB per 50k-photo event; exact per-event search ~50 ms for 150k faces |
| Face AI | OpenCV YuNet (MIT) + SFace (Apache 2.0) | Free, commercial use allowed, runs on CPU |
| Photos | Served from Google's image CDN | Nothing copied, zero storage and bandwidth cost |

Why it is fast at 50k photos:
- Indexing downloads a ~0.5 MB 2048 px rendition instead of 10-25 MB originals.
- Every worker claims photos in batches and processes them in parallel threads; run more workers to go faster.
- The queue index only covers unfinished rows, so claiming stays instant at any size.
- If a worker crashes, its leases expire and other workers continue. Failed photos retry with backoff (4 attempts).
- Guest search is one SQL query on one event's faces, plus a "query expansion" pass that finds side-profile shots.

Measured locally: 50,000 photos / 150,000 faces, search **40-50 ms**; queue claims 5,000 photos in 0.6 s.
Indexing speed on CPU is roughly 3-5 photos per second per vCPU (network-bound on Drive).

## Privacy (DPDP-ready)

- Consent screen before the camera opens; every search logs consent version + time (`guest_searches`).
- The selfie is processed in memory and **never stored**; IP addresses are stored only as a keyed hash.
- Search is limited to one event. No cross-event matching. Results need the guest's own selfie.
- Optional event PIN. Events and all face data auto-delete on expiry (default 90 days).
- Rate limit: 20 searches per IP per 10 minutes.

## Free deployment (₹0 to start)

You need: a Supabase account, a Hugging Face account, a Vercel account, and the Google API key.

### 1. Database: Supabase (free)
1. Create a project (region: Mumbai `ap-south-1`).
2. *Project Settings → Database → Connection string*: copy the **Session pooler** URL (works on IPv4 hosts).
   Replace `[YOUR-PASSWORD]`. Tables are created automatically on first start.

### 2. API + face worker: Hugging Face Space (free CPU, 2 vCPU / 16 GB)
1. Create a new Space → SDK **Docker** → blank. Name it e.g. `selfiefind-api`.
2. In the Space *Settings → Variables and secrets*, add secrets:
   `DATABASE_URL`, `SECRET_KEY`, `GOOGLE_API_KEY`, `PUBLIC_URL` (your Vercel URL), `CORS_ORIGINS` (same Vercel URL),
   and `WORKER_CONCURRENCY=4`.
3. Create a HF **write** token. In GitHub repo settings add secret `HF_TOKEN` and variable `HF_SPACE=<user>/selfiefind-api`.
   Every push to `main` now deploys `backend/` to the Space (`.github/workflows/deploy-hf-space.yml`).
4. API URL: `https://<user>-selfiefind-api.hf.space` (check `/api/health`).

Notes: free Spaces sleep after 48 h without visits (first request wakes it). A public Space shows its code;
for a private, always-on and faster free option use an **Oracle Cloud Always Free** VM (4 ARM cores, 24 GB)
with `docker compose` below.

### 3. Website: Vercel (free)
1. Import the GitHub repo, set **Root Directory** = `frontend`.
2. Environment variable: `NEXT_PUBLIC_API_URL=https://<user>-selfiefind-api.hf.space`.
3. Deploy, then put the Vercel URL into the Space's `PUBLIC_URL` and `CORS_ORIGINS`.

### Self-hosted (one VPS, when you outgrow free tiers)
```bash
cp .env.example .env    # set SECRET_KEY, GOOGLE_API_KEY, PUBLIC_URL=https://your.domain, DOMAIN=your.domain
docker compose up -d --build
docker compose up -d --scale worker=3   # more indexing speed
```
Caddy gets HTTPS certificates automatically. Postgres runs locally with pgvector.

## Local development
```bash
# backend (needs Postgres 16 + pgvector)
cd backend && python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
sh scripts/download_models.sh ./models
export DATABASE_URL=postgresql://user:pass@localhost:5432/selfiefind MODELS_DIR=./models GOOGLE_API_KEY=...
pytest -q                                  # tests use a fake face engine
python scripts/smoke_faces.py              # checks the real face models
ROLE=all sh scripts/start.sh               # API on :8000 + worker

# frontend
cd frontend && npm install
API_URL=http://localhost:8000 npm run dev  # proxies /api to the backend
```

## Configuration
See `.env.example`. Most useful knobs: `MATCH_THRESHOLD` (default 0.40; raise for fewer wrong matches),
`WORKER_CONCURRENCY`, `AUTO_SYNC_MINUTES`, `DEFAULT_EXPIRY_DAYS`, `STORAGE_BACKEND` (enable direct uploads with `local` or `s3`).

## Upgrading accuracy later
The face engine is one file (`backend/app/faces.py`). A stronger commercially-licensed 512-d model (or AWS Rekognition)
can be added as another engine. Do not use InsightFace's pretrained weights commercially without buying their licence.
