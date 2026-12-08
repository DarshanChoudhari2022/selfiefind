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
Indexing speed on CPU is roughly 3-5 photos per second per core, so a 50k-photo folder takes about 1-2 hours on the free 4-core VM.

## Privacy (DPDP-ready)

- Consent screen before the camera opens; every search logs consent version + time (`guest_searches`).
- The selfie is processed in memory and **never stored**; IP addresses are stored only as a keyed hash.
- Search is limited to one event. No cross-event matching. Results need the guest's own selfie.
- Optional event PIN. Events and all face data auto-delete on expiry (default 90 days).
- Rate limit: 20 searches per IP per 10 minutes.

## Free deployment (₹0): Oracle Cloud Always Free

One free ARM VM (up to 4 cores / 24 GB RAM, never sleeps) runs everything: database, API, face workers,
website and HTTPS. Free platforms like Render or Koyeb give ~0.1 CPU and sleep, which cannot index 50k photos;
Hugging Face Docker Spaces now need a paid plan.

1. Sign up at cloud.oracle.com (home region **India West (Mumbai)**). A card is asked only to verify; Always Free resources are never charged.
2. *Compute → Instances → Create instance*:
   - Image: **Canonical Ubuntu 24.04**. Shape: **Ampere VM.Standard.A1.Flex**, 4 OCPU, 24 GB (or 2 / 12 if that is what is offered).
   - Networking: keep "Assign a public IPv4 address". Download the SSH private key.
   - If you see "Out of capacity", try another availability domain or try again later.
3. *Networking → Virtual cloud networks → your VCN → Security → Default security list → Add ingress rules*:
   source `0.0.0.0/0`, TCP, destination ports `80,443`.
4. Connect: `ssh -i <key-file> ubuntu@<public-ip>`, then run:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/DarshanChoudhari2022/selfiefind/main/deploy/oracle-setup.sh | bash
   ```
   It installs Docker, opens the firewall, asks for the Google API key, and starts everything.
   Your site is `https://<ip-with-dashes>.sslip.io` (free HTTPS, no domain needed). Run the same command again to update.

Optional: own domain (point an A record to the IP, set `DOMAIN` and `PUBLIC_URL` in `~/selfiefind/.env`, re-run);
Supabase instead of the local database (set `DATABASE_URL` to the Supabase **Session pooler** URL, with `@` in the password written as `%40`).

### Any other VPS
```bash
cp .env.example .env    # set SECRET_KEY, GOOGLE_API_KEY, PUBLIC_URL=https://your.domain, DOMAIN=your.domain
docker compose up -d --build
docker compose up -d --scale worker=3   # more indexing speed
```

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
