import numpy as np
from sqlalchemy import text

from app.db import session_scope
from app.matching import find_matches
from app.pipeline import vec_literal


def unit(v):
    v = np.asarray(v, dtype=np.float32)
    return v / np.linalg.norm(v)


def test_threshold_and_query_expansion():
    rng = np.random.default_rng(1)
    me = unit(rng.standard_normal(128))
    other = unit(rng.standard_normal(128))
    drift = unit(rng.standard_normal(128))

    def mix(a, b, w):  # vector with cosine ~w to a
        return unit(w * a + np.sqrt(1 - w * w) * b)

    clear1 = mix(me, drift, 0.80)          # strong matches, share the "drift" direction
    clear2 = mix(me, drift, 0.78)
    profile = unit(0.36 * me + 0.9 * drift)  # weak to selfie, close to the strong ones
    stranger = other
    with session_scope() as s:
        t = s.execute(text("INSERT INTO tenants(name) VALUES('t') RETURNING id")).scalar()
        e = s.execute(text("INSERT INTO events(tenant_id,name,slug,expires_at) VALUES(:t,'e','e',now()+interval '1d') RETURNING id"), {"t": t}).scalar()
        ids = {}
        for name, v in [("clear1", clear1), ("clear2", clear2), ("profile", profile), ("stranger", stranger)]:
            pid = s.execute(text("INSERT INTO photos(event_id,tenant_id,source,source_id,status) VALUES(:e,:t,'drive',:n,'done') RETURNING id"), {"e": e, "t": t, "n": name}).scalar()
            s.execute(text("INSERT INTO faces(photo_id,event_id,bbox,det_score,embedding) VALUES(:p,:e,'{0,0,1,1}',0.9,CAST(:v AS halfvec))"), {"p": pid, "e": e, "v": vec_literal(v)})
            ids[pid] = name
        got = {ids[p] for p, _ in find_matches(s, e, me)}
    assert {"clear1", "clear2"} <= got
    assert "stranger" not in got
    assert "profile" in got  # found only thanks to query expansion
