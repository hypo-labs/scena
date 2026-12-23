-- Shared by SQLite and PostgreSQL. Existing accounts, invitations and grants
-- keep their scope. Only an explicit owner decision enables automatic joins.
CREATE TABLE IF NOT EXISTS hosted_memberships (
 org_id TEXT NOT NULL REFERENCES hosted_organizations(id), user_id TEXT NOT NULL REFERENCES hosted_users(id),
 role TEXT NOT NULL CHECK(role IN ('member','admin','owner')), PRIMARY KEY(org_id,user_id)
);
ALTER TABLE hosted_admission_policy ADD COLUMN default_organization_id TEXT REFERENCES hosted_organizations(id);
ALTER TABLE hosted_admission_invites ADD COLUMN inviter_id TEXT REFERENCES hosted_users(id);
ALTER TABLE hosted_admission_invites ADD COLUMN organization_id TEXT REFERENCES hosted_organizations(id)
    CHECK(organization_id IS NULL OR (inviter_id IS NOT NULL AND review_invitation IS NULL));
ALTER TABLE hosted_cli_login ADD COLUMN hosted_domain TEXT;
ALTER TABLE hosted_memberships ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'
    CHECK(source IN ('manual','invitation','workspace'));
ALTER TABLE hosted_memberships ADD COLUMN source_domain TEXT
    CHECK((source='workspace' AND source_domain IS NOT NULL AND role='member')
       OR (source!='workspace' AND source_domain IS NULL));
CREATE TABLE hosted_membership_rules (
    org_id TEXT PRIMARY KEY REFERENCES hosted_organizations(id),
    domain TEXT NOT NULL
);
CREATE INDEX membership_rules_domain ON hosted_membership_rules(domain);
CREATE TABLE hosted_membership_exclusions (
    org_id TEXT NOT NULL REFERENCES hosted_organizations(id),
    user_id TEXT NOT NULL REFERENCES hosted_users(id),
    PRIMARY KEY(org_id,user_id)
);

-- Older hosts recorded removals only in the audit log. Keep a subsequent
-- explicit restoration and ignore audit subjects that no longer exist.
INSERT INTO hosted_membership_exclusions(org_id,user_id)
SELECT DISTINCT o.id,u.id
FROM access_audit a
JOIN hosted_organizations o ON o.id=a.resource
JOIN hosted_users u ON u.id=a.subject
WHERE a.event='remove_member' AND NOT EXISTS (
    SELECT 1 FROM hosted_memberships m WHERE m.org_id=o.id AND m.user_id=u.id
);
