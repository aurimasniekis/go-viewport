-- The credential a person had remembered for a connection, for that person only.
CREATE TABLE saved_logins (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    credential_id TEXT NOT NULL REFERENCES credentials (id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, connection_id)
) STRICT;
CREATE INDEX saved_logins_credential ON saved_logins (credential_id);
