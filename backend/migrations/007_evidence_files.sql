-- Keep binary payloads out of list, coverage and verification queries.
CREATE TABLE evidence_file (
    evidence_id text PRIMARY KEY REFERENCES evidence(id) ON DELETE CASCADE,
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 20971520)
);
