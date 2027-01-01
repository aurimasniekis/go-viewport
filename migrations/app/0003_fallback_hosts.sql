-- Further addresses of the same machine, as a JSON list in the order they are tried.
ALTER TABLE connections ADD COLUMN fallback_hosts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(fallback_hosts));
