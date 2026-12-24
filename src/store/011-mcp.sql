CREATE TABLE IF NOT EXISTS mcp_clients (
    id TEXT PRIMARY KEY,
    redirects TEXT NOT NULL,
    scope TEXT NOT NULL,
    approved BIGINT NOT NULL DEFAULT 0,
    method TEXT NOT NULL CHECK (method IN ('none','client_secret_basic','client_secret_post')),
    secret_digest TEXT,
    created_at BIGINT NOT NULL DEFAULT (unixepoch()),
    CHECK ((method='none') = (secret_digest IS NULL))
);

-- Each stable credential tracks revocation and the current access token's
-- lifetime. The grant has a separate absolute deadline for offline renewal.
CREATE TABLE IF NOT EXISTS mcp_grants (
    credential_id TEXT PRIMARY KEY REFERENCES hosted_credentials(id),
    client_id TEXT NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
    resource TEXT NOT NULL,
    redirect TEXT NOT NULL,
    scope TEXT NOT NULL,
    access_digest TEXT NOT NULL UNIQUE,
    expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_client_grants ON mcp_grants(client_id);

-- Keep spent token digests until the grant ends so any replay revokes it.
CREATE TABLE IF NOT EXISTS mcp_refresh_tokens (
    digest TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL REFERENCES mcp_grants(credential_id) ON DELETE CASCADE,
    spent BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS mcp_grant_tokens ON mcp_refresh_tokens(credential_id);
