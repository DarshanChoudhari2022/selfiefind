CREATE EXTENSION IF NOT EXISTS vector;


CREATE TABLE tenants (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email          text NOT NULL,
    name           text NOT NULL DEFAULT '',
    password_hash  text NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE events (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name              text NOT NULL,
    slug              text NOT NULL UNIQUE,
    event_date        date,
    source_url        text,
    source_folder_id  text,
    -- idle | queued | listing | error
    sync_state        text NOT NULL DEFAULT 'idle',
    sync_error        text,
    list_lease_until  timestamptz,
    last_synced_at    timestamptz,
    auto_sync         boolean NOT NULL DEFAULT true,
    pin_hash          text,
    expires_at        timestamptz NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_tenant_idx ON events (tenant_id, created_at DESC);
CREATE INDEX events_sync_idx ON events (sync_state) WHERE sync_state IN ('queued', 'listing');

CREATE TABLE photos (
    id            bigserial PRIMARY KEY,
    event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    tenant_id     uuid NOT NULL,
    -- drive | upload
    source        text NOT NULL,
    source_id     text NOT NULL,          -- Drive file id, or storage key of the uploaded original
    name          text NOT NULL DEFAULT '',
    mime          text,
    size_bytes    bigint,
    source_md5    text,
    thumb_hint    text,                   -- Drive thumbnailLink, used for fast resized download
    -- pending | processing | done | failed
    status        text NOT NULL DEFAULT 'pending',
    attempts      int NOT NULL DEFAULT 0,
    lease_until   timestamptz,
    error         text,
    width         int,
    height        int,
    face_count    int,
    web_key       text,
    thumb_key     text,
    taken_at      timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    processed_at  timestamptz,
    UNIQUE (event_id, source_id)
);
-- The work queue: only unfinished rows are indexed, so claiming stays fast at any size.
CREATE INDEX photos_queue_idx ON photos (id) WHERE status IN ('pending', 'processing');
CREATE INDEX photos_event_status_idx ON photos (event_id, status);

CREATE TABLE faces (
    id          bigserial PRIMARY KEY,
    photo_id    bigint NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    bbox        real[] NOT NULL,          -- x, y, w, h relative to the web rendition (0..1)
    det_score   real NOT NULL,
    embedding   halfvec(128) NOT NULL  -- 16-bit floats: half the storage, same accuracy
);
CREATE INDEX faces_event_idx ON faces (event_id);
CREATE INDEX faces_photo_idx ON faces (photo_id);

-- Consent log for every guest search. No selfie image or selfie embedding is stored.
CREATE TABLE guest_searches (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    consent_version  text NOT NULL,
    ip_hash          text,
    match_count      int NOT NULL DEFAULT 0,
    result_photo_ids bigint[] NOT NULL DEFAULT '{}',
    duration_ms      int,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guest_searches_event_idx ON guest_searches (event_id, created_at DESC);
