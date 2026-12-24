use super::{
    Store, StoreError, backend,
    hosted_access::{self, AccessResult},
    hosted_auth::{CredentialKind, Identity, Principal, digest, random_token},
};
use serde::{Deserialize, Serialize};
use sqlx::{Any, FromRow, Transaction};
use uuid::Uuid;

pub(super) const SCHEMA: &str = include_str!("admission.sql");

pub(super) const MEMBERSHIP_SCHEMA: &str = include_str!("010-organization-membership.sql");

pub(super) async fn migrate_sqlite(tx: &mut Transaction<'_, Any>) -> Result<(), sqlx::Error> {
    let installed = sqlx::query_scalar::<_, backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_admission_policy')"
    ).fetch_one(&mut **tx).await?.0;
    if !installed {
        sqlx::raw_sql(SCHEMA).execute(&mut **tx).await?;
    }
    // Authenticated init, conversion and bootstrap can run before init_access.
    let memberships = sqlx::query_scalar::<_, backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_membership_rules')"
    ).fetch_one(&mut **tx).await?.0;
    if !memberships {
        // Migration 010 reads earlier removals, even when access has never run.
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS access_audit (
                id INTEGER PRIMARY KEY, at INTEGER NOT NULL DEFAULT(unixepoch()),
                actor TEXT NOT NULL, credential TEXT NOT NULL, resource TEXT NOT NULL,
                event TEXT NOT NULL, subject TEXT NOT NULL
            );",
        )
        .execute(&mut **tx)
        .await?;
        sqlx::raw_sql(MEMBERSHIP_SCHEMA).execute(&mut **tx).await?;
    }
    sqlx::raw_sql(super::mcp::SCHEMA).execute(&mut **tx).await?;
    // A table with the same name as the rules table can predate migration
    // 010. Resolve every required column before startup without reading rows.
    sqlx::query(
        "SELECT p.default_organization_id, i.inviter_id, i.organization_id, c.hosted_domain,
                m.org_id, m.user_id, m.role, m.source, m.source_domain,
                r.org_id, r.domain, e.org_id, e.user_id,
                a.actor, a.credential, a.resource, a.event, a.subject
         FROM hosted_admission_policy p, hosted_admission_invites i, hosted_cli_login c,
              hosted_memberships m, hosted_membership_rules r, hosted_membership_exclusions e,
              access_audit a
         WHERE 0",
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(crate) fn bootstrap_proof(token: &str) -> String {
    format!("bootstrap:{}", digest("bootstrap", token))
}

pub(crate) fn invite_proof(token: &str) -> String {
    format!("invite:{}", digest("admission-invite", token))
}

#[derive(FromRow, Serialize, Deserialize)]
pub(crate) struct Policy {
    pub mode: String,
    pub domain: Option<String>,
}

#[derive(Deserialize, PartialEq)]
pub(crate) struct MemberStatus {
    pub admin: bool,
    pub disabled: bool,
}

#[derive(FromRow, Serialize)]
pub(crate) struct Member {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
    pub issuer: String,
    #[sqlx(try_from = "backend::Flag")]
    pub admin: bool,
    #[sqlx(try_from = "backend::Flag")]
    pub disabled: bool,
    pub admission_source: String,
}

#[derive(FromRow, Serialize)]
pub(crate) struct Invitation {
    pub id: String,
    pub email: String,
    pub provider: String,
    pub expires_at: i64,
    pub used_at: Option<i64>,
    pub revoked_at: Option<i64>,
    pub organization_id: Option<String>,
    pub organization_name: Option<String>,
    #[sqlx(try_from = "backend::Flag")]
    pub review_invitation: bool,
}

#[derive(FromRow, Serialize)]
pub(crate) struct Organization {
    pub id: String,
    pub name: String,
    pub role: Option<String>,
    #[sqlx(try_from = "backend::Flag")]
    pub can_invite: bool,
}

#[derive(FromRow, Serialize)]
pub(crate) struct Membership {
    pub user_id: String,
    pub organization_id: String,
    pub role: String,
    pub source: String,
    pub source_domain: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Overview {
    pub policy: Policy,
    pub impact: String,
    pub people: Vec<Member>,
    pub invitations: Vec<Invitation>,
    pub default_organization_id: Option<String>,
    pub organizations: Vec<Organization>,
    pub memberships: Vec<Membership>,
}

async fn domain_users(tx: &mut Transaction<'_, Any>) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT id FROM hosted_users WHERE admission_source='domain' AND disabled=0 ORDER BY id",
    )
    .fetch_all(&mut **tx)
    .await
}

fn impact(policy: &Policy, users: &[String]) -> String {
    digest(
        "admission-impact",
        &serde_json::json!([policy, users]).to_string(),
    )
}

async fn policy(tx: &mut Transaction<'_, Any>) -> Result<Policy, sqlx::Error> {
    sqlx::query_as("SELECT mode,domain FROM hosted_admission_policy WHERE id=1")
        .fetch_one(&mut **tx)
        .await
}

pub(crate) fn valid_domain(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

pub(crate) fn valid_email(value: &str) -> bool {
    value.len() <= 254
        && !value.chars().any(|c| c.is_whitespace() || c.is_control())
        && value
            .split_once('@')
            .is_some_and(|(name, domain)| !name.is_empty() && valid_domain(domain))
}

pub(super) struct Admission {
    pub user_id: String,
    pub review_claim: Option<(String, String)>,
    pub organization_id: Option<String>,
    pub workspace: Option<String>,
}

// Admission and credential creation share the writer transaction. The provider
// supplies a verified email and a Google Workspace claim only after token validation.
pub(super) async fn admit(
    tx: &mut Transaction<'_, Any>,
    identity: Identity,
    provider: &str,
    proof: Option<&str>,
    cli: bool,
) -> Result<Option<Admission>, sqlx::Error> {
    let existing: Option<(String, String, i32)> = sqlx::query_as(
        "SELECT id,admission_source,disabled FROM hosted_users WHERE issuer=$1 AND subject=$2",
    )
    .bind(&identity.issuer)
    .bind(&identity.subject)
    .fetch_optional(&mut **tx)
    .await?;
    if existing
        .as_ref()
        .is_some_and(|(_, _, disabled)| *disabled != 0)
    {
        return Ok(None);
    }
    let has_admin = sqlx::query_scalar::<_, backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM hosted_users WHERE instance_admin=1 AND disabled=0)",
    )
    .fetch_one(&mut **tx)
    .await?
    .0;
    let mut admin = false;
    let mut invited = false;
    let mut organization_id = None;
    let mut review_invitation: Option<String> = None;
    if let Some(proof) = proof {
        if let Some(digest) = proof.strip_prefix("bootstrap:") {
            if cli || has_admin {
                return Ok(None);
            }
            let deleted = sqlx::query(
                "DELETE FROM hosted_bootstrap WHERE id=1 AND digest=$1 AND expires_at>unixepoch()",
            )
            .bind(digest)
            .execute(&mut **tx)
            .await?;
            if deleted.rows_affected() != 1 {
                return Ok(None);
            }
            admin = true;
        } else if let Some(digest) = proof.strip_prefix("invite:") {
            if cli || !has_admin {
                return Ok(None);
            }
            let consumed: Option<(Option<String>, Option<String>)> = sqlx::query_as(
                "UPDATE hosted_admission_invites SET used_at=unixepoch()
                WHERE digest=$1 AND provider=$2 AND issuer=$3 AND email=$4 AND used_at IS NULL
                AND revoked_at IS NULL AND expires_at>unixepoch()
                AND (organization_id IS NULL OR EXISTS (
                  SELECT 1 FROM hosted_memberships m JOIN hosted_users u ON u.id=m.user_id
                  WHERE m.org_id=hosted_admission_invites.organization_id
                    AND u.id=hosted_admission_invites.inviter_id AND u.disabled=0
                    AND u.instance_admin=1 AND m.role IN ('owner','admin')))
                RETURNING review_invitation,organization_id",
            )
            .bind(digest)
            .bind(provider)
            .bind(&identity.issuer)
            .bind(
                identity
                    .email
                    .as_ref()
                    .map(|email| email.to_ascii_lowercase()),
            )
            .fetch_optional(&mut **tx)
            .await?;
            let Some((linked, target)) = consumed else {
                return Ok(None);
            };
            review_invitation = linked;
            organization_id = target;
            invited = true;
        } else {
            return Ok(None);
        }
    }
    let policy = policy(tx).await?;
    let workspace = identity
        .hosted_domain
        .filter(|hd| {
            identity.issuer == "https://accounts.google.com"
                && identity.email.is_some()
                && valid_domain(hd)
        })
        .map(|hd| hd.to_ascii_lowercase());
    let matches_domain =
        policy.mode == "domain" && workspace.is_some() && workspace == policy.domain;
    let source = match existing.as_ref() {
        _ if admin || invited => "member",
        Some((_, source, _)) if source != "domain" || matches_domain => source,
        Some(_) => return Ok(None),
        None if has_admin && matches_domain => "domain",
        None if has_admin && policy.mode == "open" => "member",
        None => return Ok(None),
    };
    let user_id: String = sqlx::query_scalar("INSERT INTO hosted_users(id,issuer,subject,email,display_name,instance_admin,admission_source)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(issuer,subject) DO UPDATE SET
        email=excluded.email,display_name=excluded.display_name,admission_source=excluded.admission_source,
        instance_admin=CASE WHEN excluded.instance_admin=1 THEN 1 ELSE hosted_users.instance_admin END RETURNING id")
        .bind(Uuid::new_v4().to_string()).bind(identity.issuer).bind(identity.subject)
        .bind(identity.email).bind(identity.display_name).bind(i32::from(admin)).bind(source)
        .fetch_one(&mut **tx).await?;
    let claim = if let Some(invitation) = review_invitation {
        // The separate review invitation remains subject to its own revocation
        // and expiry. Only the administrator who also manages the review can
        // create this linked permission.
        let claimed: Option<(String, String)> = sqlx::query_as(
            "UPDATE access_invitations
            SET claimant=$1,redeemed_at=unixepoch() WHERE id=$2 AND revoked=0
            AND claimant IS NULL AND expires_at>unixepoch() RETURNING review,role",
        )
        .bind(&user_id)
        .bind(&invitation)
        .fetch_optional(&mut **tx)
        .await?;
        let Some((review, role)) = claimed else {
            return Ok(None);
        };
        let role = super::hosted_access::ArtifactRole::parse(&role)
            .map_err(|_| sqlx::Error::Protocol("invalid stored review invitation".into()))?;
        super::hosted_access::grant_at_least(
            super::hosted_access::AccessKind::Review,
            &mut **tx,
            &review,
            &user_id,
            role,
        )
        .await
        .map_err(|_| sqlx::Error::Protocol("could not grant invited review".into()))?;
        sqlx::query("UPDATE access_requests SET status='approved' WHERE review=$1 AND user_id=$2")
            .bind(&review)
            .bind(&user_id)
            .execute(&mut **tx)
            .await?;
        Some((review, invitation))
    } else {
        None
    };
    Ok(Some(Admission {
        user_id,
        review_claim: claim,
        organization_id,
        workspace,
    }))
}

async fn authorized(tx: &mut Transaction<'_, Any>, principal: &Principal) -> AccessResult<()> {
    if principal.kind != CredentialKind::Browser {
        return Err(StoreError::Forbidden);
    }
    let admin = sqlx::query_scalar::<_, backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM hosted_users u JOIN hosted_credentials c ON c.user_id=u.id
         WHERE u.id=$1 AND u.instance_admin=1 AND u.disabled=0 AND c.id=$2 AND c.kind='browser'
         AND c.revoked_at IS NULL AND c.expires_at>unixepoch())",
    )
    .bind(&principal.user_id)
    .bind(&principal.credential_id)
    .fetch_one(&mut **tx)
    .await?
    .0;
    if !admin {
        return Err(StoreError::Forbidden);
    }
    Ok(())
}

async fn revoke(tx: &mut Transaction<'_, Any>, user: &str) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE user_id=$1 AND revoked_at IS NULL")
        .bind(user).execute(&mut **tx).await?;
    sqlx::query("DELETE FROM hosted_cli_login WHERE user_id=$1")
        .bind(user)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

impl Store {
    pub(crate) async fn admission_overview(&self, principal: &Principal) -> AccessResult<Overview> {
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        let policy = policy(&mut tx).await?;
        let impact = impact(&policy, &domain_users(&mut tx).await?);
        let overview = Overview {
            policy,
            impact,
            people: sqlx::query_as("SELECT id,display_name AS name,email,issuer,instance_admin AS admin,disabled,admission_source FROM hosted_users ORDER BY lower(display_name),id")
                .fetch_all(&mut *tx).await?,
            default_organization_id: sqlx::query_scalar("SELECT default_organization_id FROM hosted_admission_policy WHERE id=1")
                .fetch_one(&mut *tx).await?,
            organizations: sqlx::query_as("SELECT o.id,o.name,m.role,COALESCE(m.role IN ('owner','admin'),false) AS can_invite
                FROM hosted_organizations o LEFT JOIN hosted_memberships m ON m.org_id=o.id AND m.user_id=$1
                ORDER BY lower(o.name),o.id")
                .bind(&principal.user_id).fetch_all(&mut *tx).await?,
            memberships: sqlx::query_as("SELECT user_id,org_id AS organization_id,role,source,source_domain FROM hosted_memberships ORDER BY user_id,org_id")
                .fetch_all(&mut *tx).await?,
            invitations: sqlx::query_as("SELECT i.id,i.email,i.provider,i.expires_at,i.used_at,i.revoked_at,
                i.organization_id,o.name AS organization_name,i.review_invitation IS NOT NULL AS review_invitation
                FROM hosted_admission_invites i LEFT JOIN hosted_organizations o ON i.organization_id=o.id ORDER BY i.expires_at DESC,i.id")
                .fetch_all(&mut *tx).await?,
        };
        tx.commit().await?;
        Ok(overview)
    }

    pub(crate) async fn default_organization(
        &self,
        principal: &Principal,
        organization_id: Option<&str>,
    ) -> AccessResult<()> {
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        if let Some(org) = organization_id {
            sqlx::query("SELECT id FROM hosted_organizations WHERE id=$1")
                .bind(org)
                .fetch_one(&mut *tx)
                .await?;
        }
        sqlx::query("UPDATE hosted_admission_policy SET default_organization_id=$1 WHERE id=1")
            .bind(organization_id)
            .execute(&mut *tx)
            .await?;
        hosted_access::audit(
            &mut tx,
            principal,
            "instance",
            "default_organization",
            organization_id.unwrap_or_default(),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn admission_invite(
        &self,
        principal: &Principal,
        email: &str,
        provider: &str,
        issuer: &str,
        organization_id: Option<&str>,
    ) -> AccessResult<String> {
        let email = email.trim().to_ascii_lowercase();
        if !valid_email(&email) {
            return Err(StoreError::Invalid);
        }
        let token = random_token().map_err(|_| StoreError::Invalid)?;
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        let id = Uuid::new_v4().to_string();
        if let Some(org) = organization_id {
            hosted_access::roster_manager(&mut tx, principal, org).await?;
            hosted_access::audit(&mut tx, principal, org, "invite_member", &id).await?;
        }
        sqlx::query(
            "INSERT INTO hosted_admission_invites(id,digest,email,provider,issuer,expires_at,organization_id,inviter_id)
            VALUES($1,$2,$3,$4,$5,unixepoch()+604800,$6,$7)",
        )
        .bind(id)
        .bind(digest("admission-invite", &token))
        .bind(email)
        .bind(provider)
        .bind(issuer)
        .bind(organization_id)
        .bind(&principal.user_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(token)
    }

    pub(crate) async fn admission_review_invite(
        &self,
        principal: &Principal,
        email: &str,
        provider: &str,
        issuer: &str,
        review: &str,
        role: super::hosted_access::ArtifactRole,
    ) -> AccessResult<String> {
        let email = email.trim().to_ascii_lowercase();
        if !valid_email(&email) {
            return Err(StoreError::Invalid);
        }
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        super::hosted_access::authorize(
            &mut tx,
            principal,
            review,
            super::hosted_access::Action::Manage,
        )
        .await?;
        let review_token = super::hosted_access::invite(
            &mut tx,
            principal,
            review,
            super::hosted_access::InviteInput {
                email: email.clone(),
                role,
                user_id: None,
            },
        )
        .await?;
        let invitation: String =
            sqlx::query_scalar("SELECT id FROM access_invitations WHERE digest=$1")
                .bind(super::hosted_access::digest(&review_token))
                .fetch_one(&mut *tx)
                .await?;
        let token = random_token().map_err(|_| StoreError::Invalid)?;
        sqlx::query("INSERT INTO hosted_admission_invites(id,digest,email,provider,issuer,expires_at,review_invitation,review)
            VALUES($1,$2,$3,$4,$5,unixepoch()+604800,$6,$7)")
            .bind(Uuid::new_v4().to_string()).bind(digest("admission-invite",&token))
            .bind(email).bind(provider).bind(issuer).bind(invitation).bind(review).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(token)
    }

    pub(crate) async fn admission_revoke_invite(
        &self,
        principal: &Principal,
        id: &str,
    ) -> AccessResult<()> {
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        let linked: Option<(String,String)> = sqlx::query_as("SELECT review_invitation,review FROM hosted_admission_invites WHERE id=$1 AND used_at IS NULL AND revoked_at IS NULL AND review_invitation IS NOT NULL")
            .bind(id).fetch_optional(&mut *tx).await?;
        if let Some((invitation, review)) = linked {
            match super::hosted_access::revoke_invite(&mut tx, principal, &review, &invitation)
                .await
            {
                Ok(()) | Err(StoreError::NotFound) => {}
                Err(error) => return Err(error),
            }
        }
        sqlx::query("UPDATE hosted_admission_invites SET revoked_at=coalesce(revoked_at,unixepoch()) WHERE id=$1 AND used_at IS NULL")
            .bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn admission_member(
        &self,
        principal: &Principal,
        id: &str,
        expected: MemberStatus,
        next: MemberStatus,
    ) -> AccessResult<()> {
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        let previous: Member = sqlx::query_as("SELECT id,display_name AS name,email,issuer,instance_admin AS admin,disabled,admission_source FROM hosted_users WHERE id=$1")
            .bind(id).fetch_optional(&mut *tx).await?.ok_or(StoreError::NotFound)?;
        if expected
            != (MemberStatus {
                admin: previous.admin,
                disabled: previous.disabled,
            })
        {
            return Err(StoreError::LifecycleChanged);
        }
        let MemberStatus { admin, disabled } = next;
        if previous.admin && !previous.disabled && (disabled || !admin) {
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM hosted_users WHERE instance_admin=1 AND disabled=0",
            )
            .fetch_one(&mut *tx)
            .await?;
            if count <= 1 {
                return Err(StoreError::Conflict);
            }
        }
        sqlx::query("UPDATE hosted_users SET disabled=$1,instance_admin=$2,
            admission_source=CASE WHEN $2=1 OR (disabled=1 AND $1=0) THEN 'member' ELSE admission_source END WHERE id=$3")
            .bind(i32::from(disabled)).bind(i32::from(admin)).bind(id).execute(&mut *tx).await?;
        if disabled {
            revoke(&mut tx, id).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn admission_policy(
        &self,
        principal: &Principal,
        next: Policy,
        expected_impact: &str,
    ) -> AccessResult<()> {
        let domain = next.domain.map(|value| value.trim().to_ascii_lowercase());
        if !matches!(next.mode.as_str(), "invite" | "domain" | "open")
            || (next.mode == "domain" && !domain.as_deref().is_some_and(valid_domain))
            || (next.mode != "domain" && domain.is_some())
        {
            return Err(StoreError::Invalid);
        }
        let mut tx = backend::write(&self.0).await?;
        authorized(&mut tx, principal).await?;
        let current = policy(&mut tx).await?;
        let users = domain_users(&mut tx).await?;
        if expected_impact != impact(&current, &users) {
            return Err(StoreError::LifecycleChanged);
        }
        if current.mode == "domain" && (next.mode != "domain" || current.domain != domain) {
            sqlx::query(
                "UPDATE hosted_users SET disabled=1 WHERE admission_source='domain' AND disabled=0",
            )
            .execute(&mut *tx)
            .await?;
            for user in users {
                revoke(&mut tx, &user).await?;
            }
        }
        sqlx::query("UPDATE hosted_admission_policy SET mode=$1,domain=$2 WHERE id=1")
            .bind(next.mode)
            .bind(domain)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}
