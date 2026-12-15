CREATE TABLE IF NOT EXISTS hosted_memberships (
 org_id TEXT NOT NULL REFERENCES hosted_organizations(id), user_id TEXT NOT NULL REFERENCES hosted_users(id),
 role TEXT NOT NULL CHECK(role IN ('member','admin','owner')), PRIMARY KEY(org_id,user_id)
);
CREATE TABLE IF NOT EXISTS artifact_access (
 review TEXT PRIMARY KEY REFERENCES registrations(review), org_id TEXT NOT NULL REFERENCES hosted_organizations(id),
 org_role TEXT CHECK(org_role IN ('viewer','commenter'))
);
INSERT OR IGNORE INTO artifact_access(review,org_id)
 SELECT r.review,m.organization_id FROM hosted_migrated_artifacts m JOIN registrations r USING(artifact);
CREATE TABLE IF NOT EXISTS artifact_grants (
 review TEXT NOT NULL REFERENCES artifact_access(review), user_id TEXT NOT NULL REFERENCES hosted_users(id),
 role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor')), manage INTEGER NOT NULL CHECK(manage IN (0,1)),
 PRIMARY KEY(review,user_id)
);
CREATE VIEW IF NOT EXISTS artifact_account_grants AS
 SELECT review,user_id,role,manage FROM artifact_grants
 UNION ALL
 SELECT a.review,m.user_id,a.org_role,0
 FROM artifact_access a JOIN hosted_memberships m ON m.org_id=a.org_id
 WHERE a.org_role IS NOT NULL;
CREATE TABLE IF NOT EXISTS access_requests (
 id TEXT PRIMARY KEY, review TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES hosted_users(id),
 status TEXT NOT NULL CHECK(status IN ('pending','approved','declined','revoked')), message TEXT NOT NULL,
 UNIQUE(review,user_id)
);
CREATE TABLE IF NOT EXISTS access_invitations (
 id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, review TEXT NOT NULL REFERENCES artifact_access(review),
 email TEXT NOT NULL COLLATE NOCASE, bound_user TEXT REFERENCES hosted_users(id), role TEXT NOT NULL,
 expires_at INTEGER NOT NULL, claimant TEXT REFERENCES hosted_users(id), redeemed_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS access_audit (
 id INTEGER PRIMARY KEY, at INTEGER NOT NULL DEFAULT(unixepoch()), actor TEXT NOT NULL, credential TEXT NOT NULL,
 resource TEXT NOT NULL, event TEXT NOT NULL, subject TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_scopes (
 credential_id TEXT PRIMARY KEY REFERENCES hosted_credentials(id), review TEXT NOT NULL REFERENCES artifact_access(review),
 role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor'))
);
CREATE TABLE IF NOT EXISTS access_preview_tickets (
 digest TEXT PRIMARY KEY, credential TEXT NOT NULL REFERENCES hosted_credentials(id), review TEXT NOT NULL REFERENCES artifact_access(review),
 revision TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS access_observations (
 id TEXT PRIMARY KEY, credential TEXT NOT NULL REFERENCES hosted_credentials(id), review TEXT NOT NULL REFERENCES artifact_access(review),
 thread TEXT NOT NULL, revision TEXT NOT NULL, version INTEGER NOT NULL, expires_at INTEGER NOT NULL, result TEXT,
 FOREIGN KEY(review,thread) REFERENCES threads(review,thread)
);
CREATE INDEX IF NOT EXISTS access_org_members ON hosted_memberships(user_id,org_id);
CREATE INDEX IF NOT EXISTS access_invites_review ON access_invitations(review);
CREATE INDEX IF NOT EXISTS access_preview_expiration ON access_preview_tickets(expires_at);
CREATE INDEX IF NOT EXISTS access_observation_expiration ON access_observations(expires_at);
CREATE INDEX IF NOT EXISTS access_observation_review ON access_observations(review);
CREATE TABLE IF NOT EXISTS access_observation_clients (
 request TEXT NOT NULL REFERENCES access_observations(id) ON DELETE CASCADE,
 credential TEXT NOT NULL REFERENCES hosted_credentials(id), PRIMARY KEY(request,credential)
);

-- A superseded access decision also invalidates unused tickets when access returns later.
CREATE TRIGGER IF NOT EXISTS grant_change_tickets AFTER UPDATE OF role,manage ON artifact_grants
WHEN NEW.role != OLD.role OR NEW.manage != OLD.manage BEGIN
 DELETE FROM access_preview_tickets WHERE review=OLD.review AND credential IN
  (SELECT id FROM hosted_credentials WHERE user_id=OLD.user_id);
END;
CREATE TRIGGER IF NOT EXISTS grant_remove_tickets AFTER DELETE ON artifact_grants BEGIN
 DELETE FROM access_preview_tickets WHERE review=OLD.review AND credential IN
  (SELECT id FROM hosted_credentials WHERE user_id=OLD.user_id);
END;
CREATE TRIGGER IF NOT EXISTS audience_change_tickets AFTER UPDATE OF org_role ON artifact_access
WHEN NEW.org_role IS NOT OLD.org_role BEGIN
 DELETE FROM access_preview_tickets WHERE review=OLD.review;
END;
CREATE TRIGGER IF NOT EXISTS membership_remove_tickets AFTER DELETE ON hosted_memberships BEGIN
 DELETE FROM access_preview_tickets WHERE credential IN (SELECT id FROM hosted_credentials WHERE user_id=OLD.user_id)
  AND review IN (SELECT review FROM artifact_access WHERE org_id=OLD.org_id);
END;

CREATE TRIGGER IF NOT EXISTS thread_remove_observations BEFORE DELETE ON threads BEGIN
 DELETE FROM access_observations WHERE review=OLD.review AND thread=OLD.thread;
END;
