ALTER TABLE hosted_users ADD COLUMN admission_source TEXT NOT NULL DEFAULT 'member';
ALTER TABLE hosted_users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hosted_oidc_login ADD COLUMN admission TEXT;
CREATE TABLE hosted_admission_policy (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    mode TEXT NOT NULL CHECK(mode IN ('invite', 'domain', 'open')),
    domain TEXT
);
INSERT INTO hosted_admission_policy VALUES (1, 'invite', NULL);
CREATE TABLE hosted_admission_invites (
    id TEXT PRIMARY KEY,
    digest TEXT UNIQUE NOT NULL,
    email TEXT NOT NULL,
    provider TEXT NOT NULL,
    issuer TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    used_at BIGINT,
    revoked_at BIGINT,
    review_invitation TEXT,
    review TEXT
);
