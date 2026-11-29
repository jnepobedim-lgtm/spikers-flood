CREATE TABLE IF NOT EXISTS hubs (
    code       TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    admin_id   TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
    id         TEXT PRIMARY KEY,
    hub        TEXT NOT NULL,
    kind       TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS items_hub_kind_updated ON items (hub, kind, updated_at);

CREATE TABLE IF NOT EXISTS members (
    hub       TEXT NOT NULL,
    id        TEXT NOT NULL,
    nickname  TEXT NOT NULL,
    last_seen INTEGER NOT NULL,
    PRIMARY KEY (hub, id)
);

CREATE INDEX IF NOT EXISTS members_seen ON members (hub, last_seen);
