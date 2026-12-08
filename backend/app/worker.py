"""Background worker: Drive listing, face indexing, auto-sync and expiry.

Run as many copies as you like (`python -m app.worker`); they coordinate through Postgres.
"""
import logging
import os
import signal
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

from .config import get_settings
from .db import migrate
from .drive import Drive
from .faces import get_engine
from . import pipeline

log = logging.getLogger("worker")
stop = threading.Event()


def listing_loop():
    while not stop.is_set():
        try:
            ev = pipeline.claim_listing()
            if ev:
                pipeline.run_listing(ev.id, ev.tenant_id, ev.source_folder_id)
                continue
        except Exception:
            log.exception("listing loop error")
        stop.wait(3)


def maintenance_loop():
    while not stop.is_set():
        try:
            pipeline.queue_auto_sync()
            n = pipeline.purge_expired()
            if n:
                log.info("purged %d expired events", n)
        except Exception:
            log.exception("maintenance error")
        stop.wait(60)


def processing_loop(concurrency: int):
    drive = Drive()
    get_engine()  # fail fast if models are missing
    inflight = set()
    done_count, t0 = 0, time.time()
    with ThreadPoolExecutor(max_workers=concurrency, thread_name_prefix="face") as pool:
        while not stop.is_set():
            room = concurrency * 2 - len(inflight)
            if room > 0:
                try:
                    jobs = pipeline.claim_photos(min(room, get_settings().worker_batch_size))
                except Exception:
                    log.exception("claim failed")
                    jobs = []
                for j in jobs:
                    inflight.add(pool.submit(pipeline.process_photo, j, drive))
            if not inflight:
                stop.wait(1.0)
                continue
            finished, inflight = wait(inflight, timeout=1.0, return_when=FIRST_COMPLETED)
            inflight = set(inflight)
            done_count += len(finished)
            if done_count and done_count % 200 < len(finished):
                rate = done_count / max(time.time() - t0, 1e-6)
                log.info("processed %d photos (%.1f/s)", done_count, rate)
        wait(inflight)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    migrate()
    s = get_settings()
    concurrency = s.worker_concurrency or min(len(os.sched_getaffinity(0)) * 2, 8)
    log.info("worker starting, concurrency=%d", concurrency)

    def _term(*_):
        log.info("shutting down")
        stop.set()

    signal.signal(signal.SIGTERM, _term)
    signal.signal(signal.SIGINT, _term)
    threading.Thread(target=listing_loop, daemon=True).start()
    threading.Thread(target=maintenance_loop, daemon=True).start()
    processing_loop(concurrency)


if __name__ == "__main__":
    main()
