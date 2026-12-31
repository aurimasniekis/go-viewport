-- The library, what may be connected to, and what happened.
-- Times are INTEGER Unix milliseconds in UTC. An owner of '' means shared.

CREATE TABLE folders (
    id         TEXT PRIMARY KEY,
    parent_id  TEXT REFERENCES folders (id) ON DELETE RESTRICT,
    name       TEXT NOT NULL,
    owner_id   TEXT NOT NULL DEFAULT '',
    access     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(access)),
    options    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE UNIQUE INDEX folders_name ON folders (owner_id, coalesce(parent_id, ''), name COLLATE NOCASE);

CREATE TABLE profiles (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    options     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options)),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1
) STRICT;

-- The secret is sealed with the row's ID as its context, so it opens nowhere else.
CREATE TABLE credentials (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    owner_id     TEXT NOT NULL DEFAULT '',
    kind         TEXT NOT NULL CHECK (kind IN ('password', 'external')),
    username     TEXT NOT NULL DEFAULT '',
    domain       TEXT NOT NULL DEFAULT '',
    sealed       BLOB,
    reference    TEXT NOT NULL DEFAULT '',
    hosts        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(hosts)),
    last_used_at INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    version      INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE UNIQUE INDEX credentials_name ON credentials (owner_id, name COLLATE NOCASE);

CREATE TABLE connections (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    host          TEXT NOT NULL,
    port          INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    owner_id      TEXT NOT NULL DEFAULT '',
    folder_id     TEXT REFERENCES folders (id) ON DELETE RESTRICT,
    profile_id    TEXT REFERENCES profiles (id) ON DELETE RESTRICT,
    credential_id TEXT REFERENCES credentials (id) ON DELETE RESTRICT,
    username      TEXT NOT NULL DEFAULT '',
    domain        TEXT NOT NULL DEFAULT '',
    tags          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
    access        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(access)),
    options       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options)),
    archived      INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    version       INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX connections_folder ON connections (folder_id);
CREATE INDEX connections_owner ON connections (owner_id);

CREATE TABLE favorites (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    PRIMARY KEY (user_id, connection_id)
) STRICT;

-- What a user prefers for every connection.
CREATE TABLE user_options (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    options    TEXT NOT NULL CHECK (json_valid(options)),
    updated_at INTEGER NOT NULL
) STRICT;

-- Certificates servers showed. Only trusted ones let a session start.
CREATE TABLE certificates (
    id         TEXT PRIMARY KEY,
    host       TEXT NOT NULL COLLATE NOCASE,
    port       INTEGER NOT NULL,
    sha256     TEXT NOT NULL,
    subject    TEXT NOT NULL DEFAULT '',
    issuer     TEXT NOT NULL DEFAULT '',
    not_before INTEGER NOT NULL DEFAULT 0,
    not_after  INTEGER NOT NULL DEFAULT 0,
    trusted    INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0, 1)),
    trusted_by TEXT NOT NULL DEFAULT '',
    trusted_at INTEGER NOT NULL DEFAULT 0,
    seen_at    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    UNIQUE (host, port, sha256)
) STRICT;

-- One row for each session. Its row stays as history when it ended.
CREATE TABLE rdp_sessions (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    username        TEXT NOT NULL,
    connection_id   TEXT NOT NULL DEFAULT '',
    connection_name TEXT NOT NULL,
    host            TEXT NOT NULL,
    port            INTEGER NOT NULL,
    remote_user     TEXT NOT NULL DEFAULT '',
    state           TEXT NOT NULL,
    client_ip       TEXT NOT NULL DEFAULT '',
    created_at      INTEGER NOT NULL,
    connected_at    INTEGER NOT NULL DEFAULT 0,
    ended_at        INTEGER NOT NULL DEFAULT 0,
    end_reason      TEXT NOT NULL DEFAULT '',
    end_message     TEXT NOT NULL DEFAULT '',
    reconnects      INTEGER NOT NULL DEFAULT 0,
    bytes_sent      INTEGER NOT NULL DEFAULT 0,
    version         INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX rdp_sessions_user ON rdp_sessions (user_id, created_at);
CREATE INDEX rdp_sessions_connection ON rdp_sessions (connection_id, created_at);
CREATE INDEX rdp_sessions_created ON rdp_sessions (created_at);

-- Names, sizes and outcome of transferred files. Never their contents.
CREATE TABLE transfers (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES rdp_sessions (id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL,
    direction  TEXT NOT NULL CHECK (direction IN ('upload', 'download')),
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0,
    state      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    ended_at   INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX transfers_session ON transfers (session_id);
CREATE INDEX transfers_created ON transfers (created_at);
