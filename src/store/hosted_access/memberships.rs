use super::*;
use crate::store::admission::{valid_domain, valid_email};

pub(crate) async fn lookup_account(
    conn: &mut AnyConnection,
    p: &Principal,
    org: &str,
    email: &str,
) -> Result<Value> {
    roster_manager(conn, p, org).await?;
    let email = email.trim().to_ascii_lowercase();
    if !valid_email(&email) {
        return Err(StoreError::Invalid);
    }
    // Managers outside instance administration can only look up an exact
    // verified address. Show all identities so the caller chooses by ID.
    let rows = sqlx::query(
        "SELECT id,display_name,email,issuer FROM hosted_users
        WHERE disabled=0 AND lower(email)=$1 ORDER BY issuer,id",
    )
    .bind(email)
    .fetch_all(conn)
    .await?;
    let people = rows
        .iter()
        .map(|r| {
            let mut v = person(r)?;
            v["issuer"] = json!(r.try_get::<String, _>("issuer")?);
            Ok(v)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"people": people}))
}

pub(crate) async fn restore_eligibility(
    conn: &mut AnyConnection,
    org: &str,
    user: &str,
) -> Result<()> {
    sqlx::query("DELETE FROM hosted_membership_exclusions WHERE org_id=$1 AND user_id=$2")
        .bind(org)
        .bind(user)
        .execute(conn)
        .await?;
    Ok(())
}

// Explicit additions never overwrite a role. A confirmed manual membership
// can no longer be removed by cleanup of an old automatic rule.
async fn add_member(
    conn: &mut AnyConnection,
    actor: &Principal,
    org: &str,
    user: &str,
    source: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO hosted_memberships(org_id,user_id,role,source)
        SELECT $1,id,'member',$2 FROM hosted_users WHERE id=$3 AND disabled=0
        ON CONFLICT(org_id,user_id) DO UPDATE SET
          source=CASE WHEN hosted_memberships.source='workspace' THEN excluded.source ELSE hosted_memberships.source END,
          source_domain=NULL RETURNING user_id")
        .bind(org).bind(source).bind(user).fetch_one(&mut *conn).await?;
    restore_eligibility(conn, org, user).await?;
    audit(
        conn,
        actor,
        org,
        if source == "manual" {
            "add_member"
        } else {
            "accept_membership"
        },
        user,
    )
    .await
}

pub(crate) async fn add_members(
    tx: &mut Tx,
    actor: &Principal,
    org: &str,
    users: &[String],
) -> Result<()> {
    roster_manager(tx, actor, org).await?;
    if users.is_empty() || users.len() > 500 {
        return Err(StoreError::Invalid);
    }
    for user in users.iter().collect::<std::collections::BTreeSet<_>>() {
        add_member(tx, actor, org, user, "manual").await?;
    }
    Ok(())
}

pub(crate) async fn join_on_login(
    tx: &mut Tx,
    principal: &Principal,
    invitation: Option<&str>,
    domain: Option<&str>,
) -> Result<()> {
    if let Some(org) = invitation {
        add_member(tx, principal, org, &principal.user_id, "invitation").await?;
    }
    let Some(domain) = domain else { return Ok(()) };
    let organizations: Vec<String> = sqlx::query_scalar(
        "INSERT INTO hosted_memberships(org_id,user_id,role,source,source_domain)
         SELECT r.org_id,$1,'member','workspace',r.domain FROM hosted_membership_rules r
         WHERE r.domain=$2 AND NOT EXISTS (
            SELECT 1 FROM hosted_membership_exclusions e WHERE e.org_id=r.org_id AND e.user_id=$1)
         ON CONFLICT(org_id,user_id) DO NOTHING RETURNING org_id",
    )
    .bind(&principal.user_id)
    .bind(domain)
    .fetch_all(&mut **tx)
    .await?;
    for org in organizations {
        audit(tx, principal, &org, "workspace_join", domain).await?;
    }
    Ok(())
}

pub(crate) async fn set_workspace(
    conn: &mut AnyConnection,
    p: &Principal,
    org: &str,
    domain: Option<&str>,
) -> Result<()> {
    if roster_manager(conn, p, org).await? != "owner" {
        return Err(StoreError::Forbidden);
    }
    if let Some(domain) = domain {
        let domain = domain.trim().to_ascii_lowercase();
        if !valid_domain(&domain) {
            return Err(StoreError::Invalid);
        }
        sqlx::query(
            "INSERT INTO hosted_membership_rules(org_id,domain) VALUES($1,$2)
            ON CONFLICT(org_id) DO UPDATE SET domain=excluded.domain",
        )
        .bind(org)
        .bind(&domain)
        .execute(&mut *conn)
        .await?;
        audit(conn, p, org, "set_workspace", &domain).await
    } else {
        sqlx::query("DELETE FROM hosted_membership_rules WHERE org_id=$1")
            .bind(org)
            .execute(&mut *conn)
            .await?;
        audit(conn, p, org, "disable_workspace", "").await
    }
}

#[derive(Deserialize)]
pub(crate) struct AutomaticMember {
    pub user_id: String,
    pub source_domain: String,
}

pub(crate) async fn remove_automatic_members(
    tx: &mut Tx,
    p: &Principal,
    org: &str,
    members: &[AutomaticMember],
) -> Result<()> {
    roster_manager(tx, p, org).await?;
    if members.is_empty() || members.len() > 500 {
        return Err(StoreError::Invalid);
    }
    for member in members {
        let automatic = sqlx::query_scalar::<_, backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM hosted_memberships WHERE org_id=$1 AND user_id=$2
                AND role='member' AND source='workspace' AND source_domain=$3)",
        )
        .bind(org)
        .bind(&member.user_id)
        .bind(&member.source_domain)
        .fetch_one(&mut **tx)
        .await?
        .0;
        if !automatic {
            return Err(StoreError::LifecycleChanged);
        }
        change_member(tx, p, org, &member.user_id, None).await?;
    }
    Ok(())
}
