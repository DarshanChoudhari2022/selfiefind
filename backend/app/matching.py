"""Selfie -> matching photos, within one event only."""
import uuid

import numpy as np
from sqlalchemy import text
from sqlalchemy.orm import Session

from .config import get_settings
from .pipeline import vec_literal

# Exact (brute-force) cosine search per event. An event has at most a few hundred thousand
# faces, which Postgres scans in well under a second using the event_id index, and exact
# search never misses results the way a filtered ANN index can.
_SQL = text("""
    SELECT photo_id, max(1 - (embedding <=> CAST(:q AS halfvec))) AS sim
    FROM faces
    WHERE event_id = :e AND (embedding <=> CAST(:q AS halfvec)) < :maxdist
    GROUP BY photo_id
""")

_STRONG_SQL = text("""
    SELECT embedding::text FROM faces
    WHERE event_id = :e AND (embedding <=> CAST(:q AS halfvec)) < :maxdist
    ORDER BY embedding <=> CAST(:q AS halfvec) LIMIT 20
""")


def find_matches(db: Session, event_id: uuid.UUID, emb: np.ndarray) -> list[tuple[int, float]]:
    s = get_settings()
    q = vec_literal(emb)
    scores: dict[int, float] = {}
    for pid, sim in db.execute(_SQL, {"q": q, "e": event_id, "maxdist": 1 - s.match_threshold}):
        scores[pid] = float(sim)

    # Query expansion: average the selfie with its strongest matches (same person, real
    # wedding lighting) and search again. This finds side-profile and low-light shots the
    # phone selfie alone misses, while the floor keeps results tied to the selfie.
    strong = [np.array(r[0].strip("[]").split(","), dtype=np.float32)
              for r in db.execute(_STRONG_SQL, {"q": q, "e": event_id, "maxdist": 1 - s.strong_match_threshold})]
    if len(strong) >= 2:
        centroid = emb + np.mean(strong, axis=0)
        centroid /= np.linalg.norm(centroid)
        extra = {pid: float(sim) for pid, sim in db.execute(
            _SQL, {"q": vec_literal(centroid), "e": event_id, "maxdist": 1 - s.match_threshold})
            if pid not in scores}
        if extra:
            # one query for all candidates: their best similarity to the selfie itself
            direct = dict(db.execute(text("""
                SELECT photo_id, max(1 - (embedding <=> CAST(:q AS halfvec)))
                FROM faces WHERE photo_id = ANY(:ids) GROUP BY photo_id
            """), {"q": q, "ids": list(extra)}).all())
            for pid, sim in extra.items():
                d = float(direct.get(pid) or 0)
                if d >= s.expansion_floor:
                    scores[pid] = min(sim, d + 0.1)

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    return ranked[: s.max_results]

