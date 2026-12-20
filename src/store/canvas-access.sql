CREATE TABLE IF NOT EXISTS board_audiences (
    board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
    org_role TEXT NOT NULL CHECK(org_role IN ('viewer','commenter'))
);
CREATE TABLE IF NOT EXISTS board_review_shares (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    review TEXT NOT NULL REFERENCES artifact_access(review) ON DELETE CASCADE,
    PRIMARY KEY(board_id,review)
);
CREATE INDEX IF NOT EXISTS board_review_shares_review ON board_review_shares(review);
CREATE VIEW IF NOT EXISTS board_account_grants AS
 SELECT board_id,user_id,role,manage FROM board_grants
 UNION ALL
 SELECT b.id,m.user_id,a.org_role,0
 FROM boards b JOIN board_audiences a ON a.board_id=b.id
 JOIN hosted_memberships m ON m.org_id=b.org_id;
CREATE VIEW IF NOT EXISTS board_artifact_grants AS
 SELECT s.review,g.user_id,CASE WHEN g.role='editor' THEN 'commenter' ELSE g.role END AS role,0 AS manage,s.board_id
 FROM board_review_shares s JOIN board_account_grants g ON g.board_id=s.board_id;
CREATE VIEW IF NOT EXISTS artifact_effective_grants AS
 SELECT review,user_id,role,manage FROM artifact_account_grants
 UNION ALL
 SELECT review,user_id,role,manage FROM board_artifact_grants;
-- The request and invitation schemas match the artifact tables so both
-- resources share the same request and invitation operations.
CREATE TABLE IF NOT EXISTS board_access_requests (
 id TEXT PRIMARY KEY, review TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES hosted_users(id),
 status TEXT NOT NULL CHECK(status IN ('pending','approved','declined','revoked')), message TEXT NOT NULL,
 UNIQUE(review,user_id)
);
CREATE TABLE IF NOT EXISTS board_access_invitations (
 id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, review TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 email TEXT NOT NULL, bound_user TEXT REFERENCES hosted_users(id), role TEXT NOT NULL,
 expires_at BIGINT NOT NULL, claimant TEXT REFERENCES hosted_users(id), redeemed_at BIGINT, revoked BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS board_access_invites_board ON board_access_invitations(review);
