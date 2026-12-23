# ADR 0015 — Organization membership on authenticated hosts

**Status** Accepted. Extends [ADR 0011](0011-organization-artifact-access.md). See [issue #109](https://github.com/hypo-labs/scena/issues/109).

An employee signs in with a company Google account and opens a review shared with the organization. In v0.16.1, Administration lists the employee as a member even when they belong to no organization. The review correctly denies access.

## Who gets access?

An instance admits accounts. Organizations own reviews and canvases. A person can belong to several organizations. Reserve the word "member" for an organization and show its name when sharing. Teams within a company are out of scope.

An instance administrator can select a default organization. Preselect it in the invitation form only when the sender can add members there. The sender can choose another organization or invite someone to the instance alone.

The default applies to invitations. If an account joins a second organization, publishing a new review from the CLI requires `--organization`. Warn managers about scripts that rely on a single membership before they enable automatic joins. Never silently redirect a publication.

| Action | Result |
| --- | --- |
| Admit an account through open sign-in or a Workspace sign-in policy | The account can sign in. Evaluate any independent membership rules. |
| Accept an invitation with an explicit organization | Add the verified recipient to that organization as a member. |
| Accept a review invitation | Apply the review grant or approval process in ADR 0011. The invitation itself grants no membership. |
| Sign in with a verified Google Workspace domain matching an enabled organization rule | Join that organization as a member unless a manager previously removed the account. |

To invite someone to both the instance and an organization, the sender must administer the instance and own or administer the organization. Check both permissions when the sender creates the invitation and when the recipient accepts it. Store the target organization on the invitation. Changing the default cannot redirect an outstanding invitation.

Organization owners and administrators can add existing accounts individually or in one transaction. Preserve existing roles. Only instance administrators can browse all accounts. Other managers can look up an exact verified email address and select an account by ID. Two identities with the same address remain separate.

## How does automatic membership work?

An organization owner can opt in for an exact Workspace domain. Before saving, show which organization will gain members and explain that they can publish and access existing organization-shared reviews and canvases, including artifacts shared through canvases.

After admission succeeds, evaluate the validated Google `hd` claim on each browser or CLI sign-in, including for existing accounts. An email suffix or the account's admission source cannot establish a domain match. Record the membership, its source, and the audit event in the transaction that issues the credential. Preserve existing roles and manual memberships.

For CLI sign-in, keep the verified domain with the pending login. Evaluate current rules and exclusions when the CLI exchanges the code for a credential. Abandoning the login grants no membership.

Removing a member through the CLI or browser blocks future automatic joins for that account and organization. Revoke pending invitations to that organization for the account's issuer and verified address. A manager can add the account again or send a new invitation with the required permissions. Preserve independent grants. Disabling an account still prevents sign-in.

Changing or disabling a membership rule stops future joins. Show the affected automatic members and let a manager explicitly remove them. Cancel the whole removal if any selected account changed roles, became a manual member, or joined through a different domain. Keep the existing account suspension policy when an instance administrator changes the sign-in domain.

## What happens when an existing host upgrades?

Ship versioned SQL in the repository and embed it in the server. Apply the changes once in the existing database initialization transaction on SQLite and PostgreSQL. A failed migration must leave the previous schema intact and prevent startup. Keep the PostgreSQL schema checks in the server, artifact verifier, and [restore script](../../../deploy/postgres/after-restore.sql) in sync.

Start with no default organization and no automatic joins, even on a host with one organization and a configured sign-in domain. Treat existing memberships as manual. Use earlier `remove_member` audit events to block automatic joins for accounts that still exist and remain outside that organization. A later restoration takes precedence. Preserve account status, roles, direct grants, audiences, and pending invitation scope. Older clients that omit the organization keep the original invitation behavior. Never infer membership from `hosted_users.admission_source = 'member'`.

An upgrade alone must leave effective access unchanged. Verify this against a v0.16.1 database on both backends, including a second startup and redemption of an old invitation. Test restore, PostgreSQL reconnects, and artifact verification with the new schema.

Follow [ADR 0014](0014-hosted-postgresql.md) for recovery. Stop writes before taking the rollback snapshot. Keep the previous image and matching artifact bytes. If rollback is necessary after migration, restore the pre-upgrade snapshot into separate storage and run the previous release there. Changes after the snapshot require reconciliation.
