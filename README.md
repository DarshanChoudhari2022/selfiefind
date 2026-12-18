# SelfieFind

Guests scan a QR code at the event, take one selfie, and instantly see every photo they appear in.
The photographer just pastes a public Google Drive folder link.

Runs entirely on **free tiers with no credit card**: Vercel (website) + Supabase (database).
There is no server to manage: the face AI runs in the browser.

- **Photographer:** sign up, create an event, paste a Drive folder link, keep the tab open while the
  laptop scans the faces, then print the QR poster.
- **Guest:** scan QR, accept the consent notice, take a selfie, view / download / share their photos.

## How it works

```
Photographer's browser                                   Supabase (Postgres + pgvector)
  Drive folder ─► /api/drive/list (Vercel, hides API key) ─► photos table (= work queue)
  claim photos ◄──────────────────────────────────────────── claim_photos()
  fetch 2048px copy from Google ─► YuNet + SFace (Web Workers, ONNX Runtime WASM)
  128-number face codes ───────────────────────────────────► save_photo() ─► faces table

Guest's phone
  selfie ─► YuNet + SFace on the phone (selfie never uploaded)
  face code ─► /api/search (Vercel: PIN, rate limit, consent log) ─► guest_search() ─► photo ids
  photos shown straight from Google's image servers (nothing copied)
```

| Part | Choice | Why |
|---|---|---|
| Website | Next.js 16 on Vercel (Hobby, free) | Guest page + dashboard + 3 small API routes |
| Database | Supabase free (Postgres + pgvector `halfvec(128)`) | ~300 bytes per face, so 500 MB holds 1M+ faces |
| Login | Supabase Auth (email + password) | Free, no extra service |
| Face AI | OpenCV YuNet (MIT) + SFace (Apache 2.0) via ONNX Runtime Web | Free for commercial use, runs on any laptop / phone |
| Photos | Served from Google Drive's image CDN | Zero storage cost |

Face matching gives the same results as the earlier OpenCV server version (cosine > 0.999 on the
OpenCV sample faces, see `scripts/face-parity`). The search is exact (no approximate index) and uses
"query expansion" to also find side-profile and low-light photos.

**Speed:** a normal laptop scans roughly 40 to 120 photos per minute (3,000 photos in about 30 to 60 minutes).
Open the event on a second computer and press *Start scanning* there too to go faster; both share the work.
Closing the tab is safe: scanning continues where it left off.

## Privacy (DPDP-ready)

- Consent screen before the camera opens; every search logs consent version + time (`guest_searches`).
- The selfie is analysed **on the guest's phone** and never uploaded. IP addresses are stored only as a hash.
- Search is limited to one event. Optional event PIN. 20 searches per IP per 10 minutes.
- Events and all face data are deleted automatically after 90 days (nightly `pg_cron` job).

## Deploy (free, about 15 minutes)

1. **Supabase database:** Supabase dashboard → your project → *SQL Editor* → *New query* → paste all of
   [`supabase/schema.sql`](supabase/schema.sql) → *Run*. (Safe to run again after updates.)
2. **Supabase login settings:** *Authentication → Sign In / Providers → Email*: turn **Confirm email** off
   (simplest; the free email sender only allows a few emails per hour). *Authentication → URL Configuration*:
   set **Site URL** to your Vercel address once you have it.
3. **Keys:** *Project Settings → API Keys*: copy the **Publishable key** and the **Secret key**.
4. **Vercel:** sign up at vercel.com with GitHub → *Add New → Project* → import this repository →
   open *Environment Variables* and add:

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Publishable key (`sb_publishable_...`) |
   | `SUPABASE_SECRET_KEY` | Secret key (`sb_secret_...`), never share it |
   | `GOOGLE_API_KEY` | Google Cloud API key with the Google Drive API enabled |

   → *Deploy*. Your site is `https://<name>.vercel.app`.

Legacy Supabase keys also work (`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).

Free-tier notes: Supabase pauses a project after 7 days without any activity (open the dashboard to wake it).
Vercel Hobby is for non-commercial use; move to Vercel Pro when you start charging photographers.

## Local development

```bash
cp .env.example .env.local   # fill in the values
npm install
npm run dev                  # http://localhost:3000
```

`npm run dev` / `npm run build` copy the ONNX Runtime files into `public/ort/` first.
`public/models/` holds the face models (see `scripts/prepare-models.py` for how they were made from the
official OpenCV Zoo files).
