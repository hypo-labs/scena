use super::hosted_auth::Principal;
use super::*;
use sqlx::{Any, Transaction};

pub(crate) mod memberships;

pub(crate) const SCHEMA: &str = include_str!("hosted_access.sql");
pub(super) const CATALOG_INDEXES: &str = "
CREATE INDEX IF NOT EXISTS catalog_publications ON access_audit(resource,id)
    WHERE event IN ('publish_revision','transfer_review');
CREATE INDEX IF NOT EXISTS catalog_canvas_creators ON access_audit(actor,resource)
    WHERE event='board_create';";

pub(crate) type AccessResult<T> = std::result::Result<T, StoreError>;
pub(crate) type Tx = Transaction<'static, Any>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ArtifactRole {
    Viewer,
    Commenter,
    Editor,
}
impl ArtifactRole {
    pub(super) fn parse(role: &str) -> Result<Self> {
        match role {
            "viewer" => Ok(Self::Viewer),
            "commenter" => Ok(Self::Commenter),
            "editor" => Ok(Self::Editor),
            _ => Err(StoreError::Invalid),
        }
    }
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Commenter => "commenter",
            Self::Editor => "editor",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Action {
    View,
    Comment,
    Edit,
    Manage,
}

#[derive(Serialize, PartialEq, Clone)]
pub(crate) struct Capabilities {
    pub(crate) role: ArtifactRole,
    pub(crate) comment: bool,
    pub(crate) edit: bool,
    pub(crate) manage_access: bool,
}

pub(crate) async fn live(conn: &mut AnyConnection, p: &Principal) -> Result<String> {
    sqlx::query_scalar("SELECT kind FROM hosted_credentials WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>unixepoch()")
        .bind(&p.credential_id).bind(&p.user_id).fetch_optional(conn).await?.ok_or(StoreError::Unauthorized)
}
pub(crate) async fn human(conn: &mut AnyConnection, p: &Principal) -> Result<()> {
    if live(conn, p).await? == "automation" {
        return Err(StoreError::Forbidden);
    }
    Ok(())
}

pub(crate) async fn authorize(
    conn: &mut AnyConnection,
    p: &Principal,
    review: &str,
    action: Action,
) -> Result<Capabilities> {
    let kind = live(conn, p).await?;
    let grants: Vec<(String, i64)> = sqlx::query_as(
        "SELECT role,manage FROM artifact_effective_grants WHERE review=$1 AND user_id=$2",
    )
    .bind(review)
    .bind(&p.user_id)
    .fetch_all(&mut *conn)
    .await?;
    let manage = grants.iter().any(|(_, manage)| *manage != 0);
    let mut role = grants
        .iter()
        .map(|(role, _)| ArtifactRole::parse(role))
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .max()
        .ok_or(StoreError::NotFound)?;
    if kind == "automation" {
        let scope: String = sqlx::query_scalar(
            "SELECT role FROM access_scopes WHERE credential_id=$1 AND review=$2",
        )
        .bind(&p.credential_id)
        .bind(review)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(StoreError::NotFound)?;
        role = role.min(ArtifactRole::parse(&scope)?);
    }
    let caps = Capabilities {
        role,
        comment: role >= ArtifactRole::Commenter,
        edit: role >= ArtifactRole::Editor,
        manage_access: manage && kind != "automation",
    };
    let allowed = match action {
        Action::View => true,
        Action::Comment => caps.comment,
        Action::Edit => caps.edit,
        Action::Manage => caps.manage_access,
    };
    if !allowed {
        return Err(StoreError::Forbidden);
    }
    Ok(caps)
}

pub(crate) async fn audit(
    conn: &mut AnyConnection,
    p: &Principal,
    review: &str,
    event: &str,
    subject: &str,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO access_audit(actor,credential,resource,event,subject) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(&p.user_id)
    .bind(&p.credential_id)
    .bind(review)
    .bind(event)
    .bind(subject)
    .execute(conn)
    .await?;
    Ok(())
}

pub(crate) async fn grant(
    conn: &mut AnyConnection,
    review: &str,
    person: &str,
    role: ArtifactRole,
    manage: bool,
) -> Result<()> {
    sqlx::query("INSERT INTO artifact_grants(review,user_id,role,manage) VALUES($1,$2,$3,$4) ON CONFLICT(review,user_id) DO UPDATE SET role=excluded.role,manage=excluded.manage")
       .bind(review).bind(person).bind(role.name()).bind(i64::from(manage)).execute(conn).await?;
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum AccessKind {
    Review,
    Board,
}

impl AccessKind {
    // Select the request and invitation tables for the resource. Both schemas
    // have the same columns, including the resource reference.
    fn sql(self, query: &'static str) -> sqlx::AssertSqlSafe<String> {
        // Only fixed table identifiers are substituted. All inputs remain bound.
        sqlx::AssertSqlSafe(match self {
            Self::Review => query.to_owned(),
            Self::Board => query
                .replace("access_requests", "board_access_requests")
                .replace("access_invitations", "board_access_invitations"),
        })
    }
}

// Approvals and redemptions add a permission. An explicit grant edit can lower it.
pub(super) async fn grant_at_least(
    kind: AccessKind,
    conn: &mut AnyConnection,
    id: &str,
    user: &str,
    requested: ArtifactRole,
) -> Result<()> {
    let previous: Option<(String, i64)> = sqlx::query_as(match kind {
        AccessKind::Review => {
            "SELECT role,manage FROM artifact_grants WHERE review=$1 AND user_id=$2"
        }
        AccessKind::Board => {
            "SELECT role,manage FROM board_grants WHERE board_id=$1 AND user_id=$2"
        }
    })
    .bind(id)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let (role, manage) = match previous {
        Some((role, manage)) => (requested.max(ArtifactRole::parse(&role)?), manage != 0),
        None => (requested, false),
    };
    match kind {
        AccessKind::Review => grant(conn, id, user, role, manage).await,
        AccessKind::Board => super::boards::grant(conn, id, user, Some(role), manage).await,
    }
}

impl Store {
    pub(crate) async fn access_tx(&self) -> Result<Tx> {
        Ok(super::backend::write(&self.0).await?)
    }
    pub(crate) async fn init_access(&self) -> Result<()> {
        let mut tx = self.access_tx().await?;
        sqlx::raw_sql(SCHEMA).execute(&mut *tx).await?;
        sqlx::raw_sql(CATALOG_INDEXES).execute(&mut *tx).await?;
        thread_deletion::initialize(&mut tx).await?;
        sqlx::raw_sql(super::submissions::SCHEMA)
            .execute(&mut *tx)
            .await?;
        super::submissions::init_grants(&mut tx).await?;
        sqlx::raw_sql(super::connect::SCHEMA)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(super::catalog::SCHEMA)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(super::boards::SCHEMA)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(super::boards::SETTINGS_SCHEMA)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(super::boards::SLIDE_SCHEMA)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(include_str!("canvas-access.sql"))
            .execute(&mut *tx)
            .await?;
        super::payload::migrate_sqlite(&mut tx).await?;
        sqlx::raw_sql(super::transfer::SCHEMA)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}
pub(crate) fn digest(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}
pub(crate) fn secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Audience {
    pub audience: String,
    pub organization_role: ArtifactRole,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GrantInput {
    pub people: Vec<String>,
    pub role: ArtifactRole,
    #[serde(default)]
    pub manage_access: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GrantUpdate {
    pub role: Option<ArtifactRole>,
    #[serde(default)]
    pub manage_access: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Decision {
    pub decision: String,
    pub role: Option<ArtifactRole>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InviteInput {
    pub email: String,
    pub role: ArtifactRole,
    pub user_id: Option<String>,
}

async fn in_directory(conn: &mut AnyConnection, review: &str, person: &str) -> Result<bool> {
    Ok(sqlx::query_scalar::<_,crate::store::backend::Flag>("SELECT EXISTS(SELECT 1 FROM hosted_memberships m JOIN artifact_access a USING(org_id) WHERE a.review=$1 AND m.user_id=$2) OR EXISTS(SELECT 1 FROM artifact_effective_grants WHERE review=$3 AND user_id=$4)")
        .bind(review).bind(person).bind(review).bind(person).fetch_one(conn).await?.0)
}

// All manager operations execute after Manage authorization in the caller's transaction.
pub(crate) async fn set_audience(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: Audience,
) -> Result<()> {
    if input.organization_role == ArtifactRole::Editor {
        return Err(StoreError::Invalid);
    }
    let org_role = match input.audience.as_str() {
        "specific" => None,
        "organization" => Some(input.organization_role.name()),
        _ => return Err(StoreError::Invalid),
    };
    sqlx::query("UPDATE artifact_access SET org_role=$1 WHERE review=$2")
        .bind(org_role)
        .bind(id)
        .execute(&mut *conn)
        .await?;
    audit(conn, p, id, "audience", &input.audience).await
}
pub(crate) async fn add_people(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: GrantInput,
) -> Result<()> {
    if input.people.is_empty() || input.people.len() > 100 {
        return Err(StoreError::Invalid);
    }
    for person in input.people {
        if !in_directory(conn, id, &person).await? {
            return Err(StoreError::NotFound);
        }
        grant(conn, id, &person, input.role, input.manage_access).await?;
        audit(conn, p, id, "grant", &person).await?;
    }
    Ok(())
}
pub(crate) async fn update_grant(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    person: &str,
    input: GrantUpdate,
) -> Result<()> {
    if !in_directory(conn, id, person).await? {
        return Err(StoreError::NotFound);
    }
    if let Some(role) = input.role {
        grant(conn, id, person, role, input.manage_access).await?;
    } else {
        if input.manage_access {
            return Err(StoreError::Invalid);
        }
        sqlx::query("DELETE FROM artifact_grants WHERE review=$1 AND user_id=$2")
            .bind(id)
            .bind(person)
            .execute(&mut *conn)
            .await?;
        sqlx::query("UPDATE access_requests SET status='revoked' WHERE review=$1 AND user_id=$2 AND status='approved'").bind(id).bind(person).execute(&mut *conn).await?;
    }
    audit(conn, p, id, "grant_update", person).await
}
pub(crate) async fn decide(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    request: &str,
    input: Decision,
) -> Result<()> {
    decide_for(AccessKind::Review, conn, p, id, request, input).await
}
pub(crate) async fn decide_for(
    kind: AccessKind,
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    request: &str,
    input: Decision,
) -> Result<()> {
    let approve = match input.decision.as_str() {
        "approve" => true,
        "decline" => false,
        _ => return Err(StoreError::Invalid),
    };
    if approve && kind == AccessKind::Board {
        super::boards::sharing::approve_legacy(conn, p, id).await?;
    }
    let person:String=sqlx::query_scalar(kind.sql("UPDATE access_requests SET status=$1 WHERE id=$2 AND review=$3 AND status='pending' RETURNING user_id"))
        .bind(if approve {"approved"}else{"declined"}).bind(request).bind(id).fetch_one(&mut *conn).await?;
    if approve {
        let role = match input.role {
            Some(role) => role,
            None => {
                let invited: Option<String> = sqlx::query_scalar(
                    kind.sql("SELECT role FROM access_invitations WHERE review=$1 AND claimant=$2 AND revoked=0
                     AND redeemed_at IS NULL AND expires_at>unixepoch() ORDER BY rowid DESC LIMIT 1")
                ).bind(id).bind(&person).fetch_optional(&mut *conn).await?;
                ArtifactRole::parse(invited.as_deref().unwrap_or("viewer"))?
            }
        };
        grant_at_least(kind, conn, id, &person, role).await?;
        sqlx::query(kind.sql("UPDATE access_invitations SET redeemed_at=unixepoch() WHERE review=$1 AND claimant=$2 AND revoked=0 AND redeemed_at IS NULL AND expires_at>unixepoch()"))
            .bind(id).bind(&person).execute(&mut *conn).await?;
    }
    audit(conn, p, id, &input.decision, &person).await
}

pub(crate) async fn directory(conn: &mut AnyConnection, id: &str, q: &str) -> Result<Value> {
    if q.len() > 256 {
        return Err(StoreError::Invalid);
    }
    let rows=sqlx::query("SELECT u.id,u.display_name,u.email FROM hosted_users u JOIN hosted_memberships m ON m.user_id=u.id JOIN artifact_access a USING(org_id) WHERE a.review=$1 AND (instr(lower(u.display_name),lower($2))>0 OR instr(lower(COALESCE(u.email,'')),lower($3))>0) ORDER BY u.display_name,u.id LIMIT 50")
        .bind(id).bind(q).bind(q).fetch_all(conn).await?;
    Ok(json!({"people":rows.iter().map(person).collect::<Result<Vec<_>>>()?}))
}
fn person(row: &AnyRow) -> Result<Value> {
    Ok(
        json!({"id":row.try_get::<String,_>("id")?,"name":row.try_get::<String,_>("display_name")?,"email":row.try_get::<Option<String>,_>("email")?}),
    )
}
#[cfg(test)]
pub(crate) async fn management(conn: &mut AnyConnection, id: &str) -> Result<Value> {
    management_for(conn, id, None).await
}

pub(crate) async fn management_for(
    conn: &mut AnyConnection,
    id: &str,
    viewer: Option<&str>,
) -> Result<Value> {
    let (org,name,org_role): (String,String,Option<String>) =
        sqlx::query_as("SELECT o.id,o.name,a.org_role FROM artifact_access a JOIN hosted_organizations o ON o.id=a.org_id WHERE review=$1")
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
    let rows=sqlx::query("SELECT u.id,u.display_name,u.email,g.role,COALESCE(g.manage,0) manage,CASE WHEN m.role IS NOT NULL THEN a.org_role END inherited
      FROM artifact_access a CROSS JOIN hosted_users u LEFT JOIN artifact_grants g ON g.review=a.review AND g.user_id=u.id
      LEFT JOIN hosted_memberships m ON m.org_id=a.org_id AND m.user_id=u.id WHERE a.review=$1 AND (g.role IS NOT NULL OR (m.role IS NOT NULL AND a.org_role IS NOT NULL) OR EXISTS(SELECT 1 FROM board_artifact_grants bg WHERE bg.review=a.review AND bg.user_id=u.id))
      ORDER BY u.display_name,u.id").bind(id).fetch_all(&mut *conn).await?;
    let mut people = rows
        .iter()
        .map(|r| {
            let mut v = person(r)?;
            v["role"] = json!(r.try_get::<Option<String>, _>("role")?);
            v["manage_access"] = json!(r.try_get::<i64, _>("manage")? != 0);
            v["inherited_role"] = json!(r.try_get::<Option<String>, _>("inherited")?);
            Ok(v)
        })
        .collect::<Result<Vec<_>>>()?;
    let sources: Vec<(String, Option<String>, i64)> = sqlx::query_as(
        "SELECT g.user_id,CASE WHEN EXISTS(SELECT 1 FROM board_account_grants v WHERE v.board_id=g.board_id AND v.user_id=$2) THEN b.title END,
           CAST(MAX(CASE WHEN g.role='commenter' THEN 2 ELSE 1 END) AS BIGINT)
         FROM board_artifact_grants g JOIN boards b ON b.id=g.board_id WHERE g.review=$1 GROUP BY g.user_id,g.board_id,b.title",
    )
    .bind(id).bind(viewer)
    .fetch_all(&mut *conn)
    .await?;
    for person in &mut people {
        let inherited: Vec<Value> = sources
            .iter()
            .filter(|(user, _, _)| person["id"].as_str() == Some(user.as_str()))
            .map(|(_, title, rank)| {
                let mut source = json!({"role": if *rank == 2 {"commenter"} else {"viewer"}});
                if let Some(title) = title {
                    source["title"] = json!(title);
                }
                source
            })
            .collect();
        person["canvas_sources"] = json!(inherited);
    }
    let (requests, invitations) = request_lists(AccessKind::Review, conn, id).await?;
    Ok(
        json!({"organization_id":org,"organization_name":name,"audience":if org_role.is_some(){"organization"}else{"specific"},"organization_role":org_role.as_deref().unwrap_or("viewer"),"people":people,"requests":requests,"invitations":invitations,"publication":null,"can_publish_publicly":false}),
    )
}

pub(crate) async fn request_lists(
    kind: AccessKind,
    conn: &mut AnyConnection,
    id: &str,
) -> Result<(Vec<Value>, Vec<Value>)> {
    let rows = sqlx::query(kind.sql(
        "SELECT r.id AS request,r.message,u.id,u.display_name,u.email,
          (SELECT i.role FROM access_invitations i WHERE i.review=r.review AND i.claimant=r.user_id
           AND i.revoked=0 AND i.redeemed_at IS NULL AND i.expires_at>unixepoch()
           ORDER BY i.rowid DESC LIMIT 1) AS invited_role
         FROM access_requests r JOIN hosted_users u ON u.id=r.user_id
         WHERE r.review=$1 AND r.status='pending' ORDER BY r.rowid",
    ))
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let requests = rows
        .iter()
        .map(|r| {
            Ok(json!({
                "id": r.try_get::<String, _>("request")?,
                "person": person(r)?,
                "message": r.try_get::<String, _>("message")?,
                "invited_role": r.try_get::<Option<String>, _>("invited_role")?,
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    let invites:Vec<(String,String,String)>=sqlx::query_as(kind.sql("SELECT id,email,role FROM access_invitations WHERE review=$1 AND revoked=0 AND claimant IS NULL AND expires_at>unixepoch() ORDER BY rowid"))
        .bind(id).fetch_all(conn).await?;
    Ok((
        requests,
        invites
            .into_iter()
            .map(|(id, email, role)| json!({ "id":id,"email":email,"role":role}))
            .collect(),
    ))
}

pub(crate) async fn request_status(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
) -> Result<Value> {
    request_status_for(AccessKind::Review, conn, p, id).await
}
pub(crate) async fn request_status_for(
    kind: AccessKind,
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
) -> Result<Value> {
    let result = match kind {
        AccessKind::Review => authorize(conn, p, id, Action::View).await.map(|_| ()),
        AccessKind::Board => super::boards::authorize(conn, Some(p), id)
            .await
            .map(|_| ()),
    };
    match result {
        Ok(_) => return Ok(json!({"status":"approved"})),
        Err(StoreError::NotFound) => (),
        Err(error) => return Err(error),
    }
    let record: Option<String> = sqlx::query_scalar(
        kind.sql("SELECT status FROM access_requests WHERE review=$1 AND user_id=$2"),
    )
    .bind(id)
    .bind(&p.user_id)
    .fetch_optional(&mut *conn)
    .await?;
    let status = match record.as_deref() {
        Some("approved") => "revoked",
        Some(status) => status,
        None => "none",
    };
    Ok(json!({"status":status}))
}
pub(crate) async fn request_access(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    message: &str,
) -> Result<Value> {
    request_access_for(AccessKind::Review, conn, p, id, message).await
}
pub(crate) async fn request_access_for(
    kind: AccessKind,
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    message: &str,
) -> Result<Value> {
    if message.chars().count() > 1000 || Uuid::parse_str(id).is_err() {
        return Err(StoreError::Invalid);
    }
    let pending: i64 = sqlx::query_scalar(kind.sql(
        "SELECT count(*) FROM access_requests WHERE user_id=$1 AND status='pending' AND review!=$2",
    ))
    .bind(&p.user_id)
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    if pending >= 100 {
        return Err(StoreError::Forbidden);
    }
    // Identical replies for all valid review references prevent an artifact existence oracle.
    sqlx::query(kind.sql("INSERT INTO access_requests(id,review,user_id,status,message) VALUES($1,$2,$3,'pending',$4) ON CONFLICT(review,user_id) DO UPDATE SET status='pending',message=excluded.message WHERE access_requests.status IN ('declined','revoked')"))
        .bind(Uuid::new_v4().to_string()).bind(id).bind(&p.user_id).bind(message).execute(&mut *conn).await?;
    request_status_for(kind, conn, p, id).await
}
pub(crate) async fn invite(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: InviteInput,
) -> Result<String> {
    invite_for(AccessKind::Review, conn, p, id, input)
        .await
        .map(|(token, _)| token)
}
pub(crate) async fn invite_for(
    kind: AccessKind,
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: InviteInput,
) -> Result<(String, bool)> {
    let email = input.email.trim();
    if email.len() > 254 || !email.contains('@') || email.chars().any(char::is_whitespace) {
        return Err(StoreError::Invalid);
    }
    if let Some(person) = &input.user_id {
        if !(match kind {
            AccessKind::Review => in_directory(conn, id, person).await?,
            AccessKind::Board => super::boards::sharing::in_directory(conn, id, person).await?,
        }) {
            return Err(StoreError::NotFound);
        }
        let matches: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM hosted_users WHERE id=$1 AND lower(email)=$2)",
        )
        .bind(person)
        .bind(email.to_ascii_lowercase())
        .fetch_one(&mut *conn)
        .await?
        .0;
        if !matches {
            return Err(StoreError::Invalid);
        }
    }
    let changed =
        kind == AccessKind::Board && super::boards::sharing::approve_legacy(conn, p, id).await?;
    let token = secret();
    let invitation = Uuid::new_v4().to_string();
    sqlx::query(kind.sql("INSERT INTO access_invitations(id,digest,review,email,bound_user,role,expires_at) VALUES($1,$2,$3,$4,$5,$6,unixepoch()+604800)"))
        .bind(&invitation).bind(digest(&token)).bind(id).bind(email).bind(&input.user_id).bind(input.role.name()).execute(&mut *conn).await?;
    audit(conn, p, id, "invite", &invitation).await?;
    Ok((token, changed))
}
pub(crate) async fn revoke_invite(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    invitation: &str,
) -> Result<()> {
    revoke_invite_for(AccessKind::Review, conn, p, id, invitation).await
}
pub(crate) async fn revoke_invite_for(
    kind: AccessKind,
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    invitation: &str,
) -> Result<()> {
    let affected=sqlx::query(kind.sql("UPDATE access_invitations SET revoked=1 WHERE id=$1 AND review=$2 AND claimant IS NULL AND revoked=0"))
        .bind(invitation).bind(id).execute(&mut *conn).await?.rows_affected();
    if affected == 0 {
        return Err(StoreError::NotFound);
    }
    if kind == AccessKind::Review {
        sqlx::query("UPDATE hosted_admission_invites SET revoked_at=coalesce(revoked_at,unixepoch()) WHERE review_invitation=$1 AND used_at IS NULL")
            .bind(invitation).execute(&mut *conn).await?;
    }
    audit(conn, p, id, "invite_revoke", invitation).await
}
pub(crate) async fn redeem(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    token: &str,
) -> Result<Value> {
    redeem_for(AccessKind::Review, conn, p, id, token).await
}
pub(crate) async fn redeem_for(
    kind: AccessKind,
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    token: &str,
) -> Result<Value> {
    let (invitation,bound,role):(String,Option<String>,String)=sqlx::query_as(
        kind.sql("UPDATE access_invitations SET claimant=$1 WHERE digest=$2 AND review=$3 AND revoked=0 AND claimant IS NULL AND expires_at>unixepoch()
         AND (bound_user IS NULL OR bound_user=$4) AND lower(email)=(SELECT lower(email) FROM hosted_users WHERE id=$5) RETURNING id,bound_user,role"))
        .bind(&p.user_id).bind(digest(token)).bind(id).bind(&p.user_id).bind(&p.user_id).fetch_one(&mut *conn).await?;
    let status = if bound.is_some() {
        grant_at_least(kind, conn, id, &p.user_id, ArtifactRole::parse(&role)?).await?;
        sqlx::query(
            kind.sql("UPDATE access_requests SET status='approved' WHERE review=$1 AND user_id=$2"),
        )
        .bind(id)
        .bind(&p.user_id)
        .execute(&mut *conn)
        .await?;
        sqlx::query(kind.sql("UPDATE access_invitations SET redeemed_at=unixepoch() WHERE id=$1"))
            .bind(&invitation)
            .execute(&mut *conn)
            .await?;
        "approved"
    } else {
        request_access_for(kind, conn, p, id, "Requested through an invitation").await?;
        "pending"
    };
    audit(conn, p, id, "invite_claim", &invitation).await?;
    Ok(json!({"status":status}))
}

pub(crate) async fn organizations(conn: &mut AnyConnection, p: &Principal) -> Result<Value> {
    let rows:Vec<(String,String,Option<String>)>=sqlx::query_as(
        "SELECT o.id,o.name,m.role FROM hosted_organizations o LEFT JOIN hosted_memberships m ON m.org_id=o.id AND m.user_id=$1
         WHERE m.role IS NOT NULL OR (SELECT instance_admin=1 FROM hosted_users WHERE id=$2) ORDER BY o.name,o.id")
        .bind(&p.user_id).bind(&p.user_id).fetch_all(conn).await?;
    Ok(
        json!({"organizations":rows.into_iter().map(|(id,name,role)|json!({ "id":id,"name":name,"role":role})).collect::<Vec<_>>() }),
    )
}
pub(crate) async fn create_org(
    conn: &mut AnyConnection,
    p: &Principal,
    name: &str,
    owner: &str,
    require_new_name: bool,
) -> Result<Value> {
    if name.trim().is_empty() || name.chars().count() > 120 {
        return Err(StoreError::Invalid);
    }
    let admin: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT instance_admin FROM hosted_users WHERE id=$1",
    )
    .bind(&p.user_id)
    .fetch_one(&mut *conn)
    .await?
    .0;
    if !admin {
        return Err(StoreError::Forbidden);
    }
    if require_new_name
        && sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM hosted_organizations WHERE name=$1)",
        )
        .bind(name.trim())
        .fetch_one(&mut *conn)
        .await?
        .0
    {
        return Err(StoreError::Invalid);
    }
    let id = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO hosted_organizations(id,name) VALUES($1,$2)")
        .bind(&id)
        .bind(name.trim())
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO hosted_memberships(org_id,user_id,role) SELECT $1,id,'owner' FROM hosted_users WHERE id=$2 RETURNING user_id").bind(&id).bind(owner).fetch_one(&mut *conn).await?;
    audit(conn, p, &id, "create_organization", owner).await?;
    Ok(json!({"id":id}))
}
pub(super) async fn roster_manager(
    conn: &mut AnyConnection,
    p: &Principal,
    org: &str,
) -> Result<String> {
    let role: Option<String> =
        sqlx::query_scalar("SELECT role FROM hosted_memberships WHERE org_id=$1 AND user_id=$2")
            .bind(org)
            .bind(&p.user_id)
            .fetch_optional(conn)
            .await?;
    match role.as_deref() {
        Some("owner" | "admin") => Ok(role.unwrap()),
        Some(_) => Err(StoreError::Forbidden),
        None => Err(StoreError::NotFound),
    }
}
pub(crate) async fn roster(conn: &mut AnyConnection, p: &Principal, org: &str) -> Result<Value> {
    let role = roster_manager(conn, p, org).await?;
    let domain: Option<String> =
        sqlx::query_scalar("SELECT domain FROM hosted_membership_rules WHERE org_id=$1")
            .bind(org)
            .fetch_optional(&mut *conn)
            .await?;
    let rows=sqlx::query("SELECT u.id,u.display_name,u.email,m.role,m.source,m.source_domain FROM hosted_memberships m
        JOIN hosted_users u ON u.id=m.user_id WHERE org_id=$1 ORDER BY u.display_name,u.id")
        .bind(org).fetch_all(conn).await?;
    let people = rows
        .iter()
        .map(|r| {
            let mut v = person(r)?;
            v["role"] = json!(r.try_get::<String, _>("role")?);
            v["source"] = json!(r.try_get::<String, _>("source")?);
            v["source_domain"] = json!(r.try_get::<Option<String>, _>("source_domain")?);
            Ok(v)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"people":people,"role":role,"workspace_domain":domain}))
}

#[derive(Deserialize, sqlx::FromRow, PartialEq)]
pub(crate) struct MembershipSnapshot {
    pub role: String,
    pub source: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub source_domain: Option<String>,
}

pub(crate) async fn change_member(
    tx: &mut Tx,
    p: &Principal,
    org: &str,
    user: &str,
    role: Option<&str>,
    expected: Option<&MembershipSnapshot>,
) -> Result<()> {
    if !matches!(role, None | Some("member" | "admin" | "owner")) {
        return Err(StoreError::Invalid);
    }
    let conn = &mut **tx;
    let membership = sqlx::query_as::<_, MembershipSnapshot>(
        "SELECT role,source,source_domain FROM hosted_memberships WHERE org_id=$1 AND user_id=$2",
    )
    .bind(org)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let current = membership.as_ref().map(|member| member.role.as_str());
    let owners: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM hosted_memberships WHERE org_id=$1 AND role='owner'",
    )
    .bind(org)
    .fetch_one(&mut *conn)
    .await?;
    if expected.is_none() && owners == 0 && role == Some("owner") {
        // Explicit first-owner assignment allows recovery of an imported organization.
        let admin: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT instance_admin FROM hosted_users WHERE id=$1",
        )
        .bind(&p.user_id)
        .fetch_one(&mut *conn)
        .await?
        .0;
        if !admin {
            return Err(StoreError::Forbidden);
        }
    } else {
        let manager = roster_manager(conn, p, org).await?;
        if expected.is_some() && membership.as_ref() != expected {
            return Err(StoreError::LifecycleChanged);
        }
        if (current == Some("owner") || role == Some("owner")) && manager != "owner" {
            return Err(StoreError::Forbidden);
        }
        if current == Some("owner") && owners == 1 && role != Some("owner") {
            return Err(StoreError::Forbidden);
        }
    }
    if let Some(role) = role {
        sqlx::query("INSERT INTO hosted_memberships(org_id,user_id,role) SELECT o.id,u.id,$1 FROM hosted_organizations o,hosted_users u WHERE o.id=$2 AND u.id=$3 ON CONFLICT(org_id,user_id) DO UPDATE SET role=excluded.role,source='manual',source_domain=NULL RETURNING role")
            .bind(role).bind(org).bind(user).fetch_one(&mut *conn).await?;
        memberships::restore_eligibility(conn, org, user).await?;
    } else {
        sqlx::query("DELETE FROM access_preview_tickets WHERE credential IN (SELECT id FROM hosted_credentials WHERE user_id=$1)
             AND review IN (SELECT s.review FROM board_review_shares s JOIN boards b ON b.id=s.board_id
                JOIN board_audiences a ON a.board_id=b.id WHERE b.org_id=$2
                AND EXISTS(SELECT 1 FROM hosted_memberships m WHERE m.org_id=b.org_id AND m.user_id=$3)
                AND NOT EXISTS(SELECT 1 FROM board_grants g WHERE g.board_id=b.id AND g.user_id=$4
                    AND (g.role!='viewer' OR a.org_role='viewer')))")
            .bind(user).bind(org).bind(user).bind(user).execute(&mut *conn).await?;
        sqlx::query(
            "INSERT INTO hosted_membership_exclusions(org_id,user_id)
            SELECT org_id,user_id FROM hosted_memberships WHERE org_id=$1 AND user_id=$2
            ON CONFLICT(org_id,user_id) DO NOTHING",
        )
        .bind(org)
        .bind(user)
        .execute(&mut *conn)
        .await?;
        // A pending invitation must not silently undo a later removal.
        if current.is_some() {
            sqlx::query(
                "UPDATE hosted_admission_invites SET revoked_at=unixepoch()
                 WHERE organization_id=$1 AND used_at IS NULL AND revoked_at IS NULL
                   AND EXISTS(SELECT 1 FROM hosted_users u WHERE u.id=$2
                     AND u.issuer=hosted_admission_invites.issuer
                     AND lower(u.email)=hosted_admission_invites.email)",
            )
            .bind(org)
            .bind(user)
            .execute(&mut *conn)
            .await?;
        }
        sqlx::query("DELETE FROM hosted_memberships WHERE org_id=$1 AND user_id=$2")
            .bind(org)
            .bind(user)
            .execute(&mut *conn)
            .await?;
    }
    audit(conn, p, org, role.unwrap_or("remove_member"), user).await
}
pub(crate) async fn recover(
    conn: &mut AnyConnection,
    p: &Principal,
    org: &str,
    review: &str,
    user: &str,
) -> Result<()> {
    roster_manager(conn, p, org).await?;
    let granted=sqlx::query("INSERT INTO artifact_grants(review,user_id,role,manage) SELECT a.review,m.user_id,'viewer',1
       FROM artifact_access a JOIN hosted_memberships m USING(org_id) WHERE a.review=$1 AND a.org_id=$2 AND m.user_id=$3
       ON CONFLICT(review,user_id) DO UPDATE SET manage=1").bind(review).bind(org).bind(user).execute(&mut *conn).await?.rows_affected();
    if granted != 0 {
        return audit(conn, p, review, "recover_management", user).await;
    }
    super::boards::recover(conn, p, org, review, user).await
}

pub(super) async fn select_organization(
    conn: &mut AnyConnection,
    p: &Principal,
    org: Option<&str>,
) -> Result<String> {
    let memberships: Vec<String> = sqlx::query_scalar(
        "SELECT org_id FROM hosted_memberships WHERE user_id=$1 ORDER BY org_id",
    )
    .bind(&p.user_id)
    .fetch_all(conn)
    .await?;
    match org {
        Some(org) if memberships.iter().any(|member| member == org) => Ok(org.to_owned()),
        Some(_) => Err(StoreError::Forbidden),
        None if memberships.len() == 1 => Ok(memberships.into_iter().next().unwrap()),
        None if memberships.is_empty() => Err(StoreError::Forbidden),
        None => Err(StoreError::OrganizationRequired),
    }
}

pub(crate) async fn authorize_publish(
    conn: &mut AnyConnection,
    p: &Principal,
    review: Option<&str>,
    org: Option<&str>,
) -> Result<(Option<String>, bool)> {
    let selected = if let Some(id) = review {
        let caps = authorize(conn, p, id, Action::Edit).await?;
        if let Some(org) = org {
            let actual: String =
                sqlx::query_scalar("SELECT org_id FROM artifact_access WHERE review=$1")
                    .bind(id)
                    .fetch_one(&mut *conn)
                    .await?;
            if actual != org {
                return Err(StoreError::NotFound);
            }
        }
        (None, caps.manage_access)
    } else {
        human(conn, p).await?;
        (Some(select_organization(conn, p, org).await?), true)
    };
    Ok(selected)
}

pub(crate) async fn publish(
    store: &Store,
    conn: &mut AnyConnection,
    p: &Principal,
    doc: PreparedRevision,
    review: Option<&str>,
    title: Option<&str>,
    org: Option<&str>,
) -> Result<(String, String, i64, String, bool)> {
    let (selected, can_title) = authorize_publish(conn, p, review, org).await?;
    // Editors may publish content without overwriting a manager's catalog title.
    let title = title.filter(|_| can_title);
    let result = store.publish_in(conn, doc, review, title).await?;
    if let Some(org) = selected {
        sqlx::query("INSERT INTO artifact_access(review,org_id) VALUES($1,$2)")
            .bind(&result.0)
            .bind(org)
            .execute(&mut *conn)
            .await?;
        grant(conn, &result.0, &p.user_id, ArtifactRole::Editor, true).await?;
    }
    if result.4 {
        audit(conn, p, &result.0, "publish_revision", &result.1).await?;
    }
    Ok(result)
}
pub(crate) async fn list(conn: &mut AnyConnection, p: &Principal) -> Result<Vec<ReviewSummary>> {
    let kind = live(conn, p).await?;
    // Only the first publication or transfer establishes authorship. Migrated
    // reviews predate accounts, so a later editor cannot claim them.
    let rows = sqlx::query(review_summary_query!(
        ", o.id AS organization_id, o.name AS organization_name,
         creator.display_name AS owner_name,
         CASE WHEN creator.id=$1 THEN 1 ELSE 0 END AS created_by_me",
        // Mirror boards::visible_dependencies before counting placements. A legacy
        // canvas can show a review but hide a placement anchored to a private object.
        "AND $2!='automation' AND board_id IN (SELECT board_id FROM board_account_grants WHERE user_id=$1)
         AND rowid NOT IN (
             WITH RECURSIVE private_objects AS (
                 SELECT board_id,id,rowid AS object_row FROM board_objects
                 WHERE board_id IN (SELECT board_id FROM board_account_grants WHERE user_id=$1)
                   AND json_extract(object,'$.review') IS NOT NULL
                   AND json_extract(object,'$.review') NOT IN (SELECT review FROM artifact_effective_grants WHERE user_id=$1)
             ), paths(path) AS (VALUES ('$.anchor'),('$.frame'),('$.from'),('$.to')),
             links AS MATERIALIZED (
                 SELECT board_id,id,o.rowid AS object_row,CAST(json_extract(object,path) AS TEXT) AS dependency
                 FROM board_objects o CROSS JOIN paths
                 WHERE board_id IN (SELECT board_id FROM private_objects) AND json_extract(object,path) IS NOT NULL
             ), hidden AS (
                 SELECT board_id,id,object_row FROM private_objects
                 UNION
                 SELECT l.board_id,l.id,l.object_row FROM links l JOIN hidden h ON l.board_id=h.board_id AND l.dependency=h.id
             ) SELECT object_row FROM hidden
         )",
        "JOIN artifact_access a USING(review) JOIN hosted_organizations o ON o.id=a.org_id
         LEFT JOIN hosted_users creator ON creator.id=(
             SELECT actor FROM access_audit
             WHERE resource=r.review AND event IN ('publish_revision','transfer_review')
             ORDER BY id LIMIT 1
         ) AND NOT EXISTS (SELECT 1 FROM hosted_migrated_artifacts m WHERE m.artifact=r.artifact)
         WHERE EXISTS(SELECT 1 FROM artifact_effective_grants g WHERE g.review=r.review AND g.user_id=$1)
         AND ($2!='automation' OR EXISTS(SELECT 1 FROM access_scopes s WHERE s.credential_id=$3 AND s.review=r.review))"
    ))
    .bind(&p.user_id)
    .bind(&kind)
    .bind(&p.credential_id)
    .fetch_all(&mut *conn)
    .await?;
    let managed: std::collections::HashSet<String> = if kind == "automation" {
        Default::default()
    } else {
        sqlx::query_scalar(
            "SELECT review FROM artifact_account_grants WHERE user_id=$1 AND manage<>0",
        )
        .bind(&p.user_id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect()
    };
    let mut summaries = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut summary = ReviewSummary::from_row(row)?;
        summary.can_delete = managed.contains(&summary.review);
        summary.created_by_me = row.try_get::<i32, _>("created_by_me")? != 0;
        // A provider can supply an email as the name even without a verified email claim.
        summary.owner_name = row
            .try_get::<Option<String>, _>("owner_name")?
            .filter(|name| !matches!(name.trim(), "" | "Scena user") && !name.contains('@'));
        summary.organization = Some(CatalogOrganization {
            id: row.try_get("organization_id")?,
            name: row.try_get("organization_name")?,
        });
        summaries.push(summary);
    }
    Ok(summaries)
}

pub(crate) async fn actor(
    conn: &mut AnyConnection,
    p: &Principal,
    agent_write: bool,
) -> Result<Actor> {
    let name: String = sqlx::query_scalar("SELECT display_name FROM hosted_users WHERE id=$1")
        .bind(&p.user_id)
        .fetch_one(&mut *conn)
        .await?;
    let kind = live(conn, p).await?;
    let automation = kind == "automation";
    Ok(Actor {
        role: if automation || (agent_write && kind == "cli") {
            Role::Agent
        } else {
            Role::Reviewer
        },
        name: Some(name),
        invite_id: None,
        principal_id: Some(if automation {
            p.credential_id.clone()
        } else {
            p.user_id.clone()
        }),
    })
}
pub(crate) async fn create_thread(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: Attempt,
) -> Result<Thread> {
    if input.send_to_agent {
        human(conn, p).await?;
    }
    let actor = actor(conn, p, false).await?;
    Store::create_thread_in(
        conn,
        id,
        NewThread {
            attempt: &input.attempt,
            expected_revision: Some(&input.revision),
            target: input.target,
            body: &input.body,
            actor,
            send_to_agent: input.send_to_agent,
        },
    )
    .await
    .map(|(thread, _)| thread)
}
pub(crate) async fn agent_comment(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    attempt: &str,
    anchor: String,
    body: &str,
) -> Result<Thread> {
    let attempt = canonical_attempt(attempt)?;
    let actor = actor(conn, p, true).await?;
    let target = Target::Authored {
        evidence: Evidence {
            label: anchor.clone(),
            quote: String::new(),
            before: String::new(),
            after: String::new(),
            incomplete: true,
            truncated: false,
        },
        anchor,
    };
    Store::create_thread_in(
        conn,
        id,
        NewThread {
            attempt: &attempt,
            expected_revision: None,
            target,
            body,
            actor,
            send_to_agent: false,
        },
    )
    .await
    .map(|(thread, _)| thread)
}

async fn credential(conn: &mut AnyConnection, id: &str) -> Result<Principal> {
    sqlx::query_as("SELECT user_id,id AS credential_id,kind,expires_at FROM hosted_credentials WHERE id=$1 AND revoked_at IS NULL AND expires_at>unixepoch()")
        .bind(id).fetch_optional(conn).await?.ok_or(StoreError::NotFound)
}
pub(crate) async fn ticket(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    revision: Option<&str>,
    origin: &str,
) -> Result<String> {
    ticket_with_connect(conn, p, id, revision, origin, None).await
}
pub(crate) async fn ticket_with_connect(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    revision: Option<&str>,
    origin: &str,
    connect: Option<&str>,
) -> Result<String> {
    let (artifact, rev): (String, String) = sqlx::query_as(
        "SELECT r.artifact, v.digest FROM registrations r
         JOIN revisions v ON v.artifact=r.artifact AND v.digest=COALESCE($1, r.revision)
         WHERE r.review=$2",
    )
    .bind(revision)
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let token = secret();
    let key = if let Some(id) = connect {
        let grant = super::connect::grant(conn, &artifact, &rev).await?;
        if !grant.is_some_and(|g| g.id == id) {
            return Err(StoreError::Forbidden);
        }
        digest(&format!("{token}/{id}"))
    } else {
        digest(&token)
    };
    sqlx::query("DELETE FROM access_preview_tickets WHERE expires_at<=unixepoch()")
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO access_preview_tickets(digest,credential,review,revision,expires_at) VALUES($1,$2,$3,$4,unixepoch()+60)")
        .bind(key).bind(&p.credential_id).bind(id).bind(&rev).execute(conn).await?;
    let mut url = format!("{origin}/preview/{artifact}/{rev}?ticket={token}");
    if let Some(id) = connect {
        url.push_str(&format!("&connect={id}"));
    }
    Ok(url)
}
#[cfg(test)]
pub(crate) async fn consume_ticket(
    conn: &mut AnyConnection,
    artifact: &str,
    rev: &str,
    token: &str,
) -> Result<(Vec<u8>, i64, Option<i64>)> {
    let (html, offset, size, _) =
        consume_ticket_with_connect(conn, artifact, rev, token, None).await?;
    Ok((html, offset, size))
}
pub(crate) async fn consume_ticket_with_connect(
    conn: &mut AnyConnection,
    artifact: &str,
    rev: &str,
    token: &str,
    connect: Option<&str>,
) -> Result<(Vec<u8>, i64, Option<i64>, Option<crate::connect::Grant>)> {
    let grant = if let Some(id) = connect {
        let grant = super::connect::grant(conn, artifact, rev).await?;
        Some(grant.filter(|g| g.id == id).ok_or(StoreError::Forbidden)?)
    } else {
        None
    };
    let key = match connect {
        Some(id) => digest(&format!("{token}/{id}")),
        None => digest(token),
    };
    let (cred,id):(String,String)=sqlx::query_as("DELETE FROM access_preview_tickets WHERE digest=$1 AND revision=$2 AND expires_at>unixepoch()
        AND review=(SELECT review FROM registrations WHERE artifact=$3) RETURNING credential,review")
        .bind(key).bind(rev).bind(artifact).fetch_one(&mut *conn).await?;
    let p = credential(conn, &cred).await?;
    authorize(conn, &p, &id, Action::View).await?;
    let (html, offset, size) = sqlx::query_as(
        "SELECT html,bridge_offset,external_size FROM revisions WHERE artifact=$1 AND digest=$2",
    )
    .bind(artifact)
    .bind(rev)
    .fetch_one(conn)
    .await?;
    Ok((html, offset, size, grant))
}
pub(crate) async fn snapshot(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    c: &Capabilities,
    origin: &str,
    defer_preview: bool,
) -> Result<Value> {
    let mut review = snapshot_in(conn, id).await?;
    review.connect = super::connect::grant(conn, &review.artifact, &review.revision).await?;
    review.history = super::transfer::hosted_revision_ids(conn, id)
        .await?
        .into_iter()
        .map(|revision| HistoricalRevision {
            preview: format!("{origin}/preview/{}/{revision}", review.artifact),
            revision,
        })
        .collect();
    if p.kind != super::hosted_auth::CredentialKind::Automation {
        thread_deletion::ThreadDeletion::account(&p.user_id, c.comment, c.manage_access)
            .annotate(&mut review);
    }
    review.preview = if defer_preview {
        format!("{origin}{}", review.preview)
    } else {
        ticket(conn, p, id, Some(&review.revision), origin).await?
    };
    let title: String = sqlx::query_scalar(
        "SELECT COALESCE(title,'Untitled artifact') FROM registrations WHERE review=$1",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let mut v = serde_json::to_value(review)?;
    v["capabilities"] = json!(c);
    v["role"] = json!(c.role);
    v["title"] = json!(title);
    Ok(v)
}
pub(crate) async fn export(
    conn: &mut AnyConnection,
    id: &str,
    revision: Option<&str>,
) -> Result<(String, Vec<u8>, String, Option<i64>)> {
    let row = sqlx::query_as("SELECT COALESCE(r.title,r.review),v.html,v.digest,v.external_size FROM registrations r JOIN revisions v ON r.artifact=v.artifact AND v.digest=COALESCE($1,r.revision) WHERE r.review=$2")
        .bind(revision).bind(id).fetch_one(conn).await?;
    Ok(row)
}
pub(crate) async fn issue_automation(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    role: ArtifactRole,
    seconds: i64,
) -> Result<Value> {
    use super::hosted_auth::credential_digest;
    human(conn, p).await?;
    let caps = authorize(conn, p, id, Action::View).await?;
    if role > caps.role || !(60..=2_592_000).contains(&seconds) {
        return Err(StoreError::Invalid);
    }
    let token = secret();
    let credential = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$2,'automation',$3,unixepoch()+$4)")
        .bind(&credential).bind(&p.user_id).bind(credential_digest(&token)).bind(seconds).execute(&mut *conn).await?;
    sqlx::query("INSERT INTO access_scopes(credential_id,review,role) VALUES($1,$2,$3)")
        .bind(&credential)
        .bind(id)
        .bind(role.name())
        .execute(&mut *conn)
        .await?;
    audit(conn, p, id, "issue_automation", &credential).await?;
    Ok(json!({"id":credential,"token":token}))
}
pub(crate) async fn revoke_automation(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    credential: &str,
) -> Result<()> {
    human(conn, p).await?;
    sqlx::query("UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE id=$1 AND user_id=$2 AND kind='automation'
      AND EXISTS(SELECT 1 FROM access_scopes WHERE credential_id=$3 AND review=$4) RETURNING id")
        .bind(credential).bind(&p.user_id).bind(credential).bind(id).fetch_one(&mut *conn).await?;
    audit(conn, p, id, "revoke_automation", credential).await
}
pub(crate) async fn observe_start(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    thread: &str,
) -> Result<(String, Value)> {
    let value = Store::lookup_in(conn, id, thread).await?;
    let request = Uuid::new_v4().to_string();
    sqlx::query("DELETE FROM access_observations WHERE expires_at<=unixepoch()")
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO access_observations(id,credential,review,thread,revision,version,expires_at) VALUES($1,$2,$3,$4,$5,$6,unixepoch()+3)")
        .bind(&request).bind(&p.credential_id).bind(id).bind(thread).bind(value["current_revision"].as_str()).bind(value["review_version"].as_i64()).execute(conn).await?;
    Ok((request, value))
}
pub(crate) async fn pending_observation(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
) -> Result<Option<AnyRow>> {
    Ok(sqlx::query("SELECT q.id,q.thread,q.revision,q.version,q.credential FROM access_observations q
      JOIN registrations r ON r.review=q.review AND r.version=q.version AND r.revision=q.revision
      WHERE q.review=$1 AND q.credential!=$2 AND q.result IS NULL AND q.expires_at>unixepoch()
      AND NOT EXISTS(SELECT 1 FROM access_observation_clients c WHERE c.request=q.id AND c.credential=$3)
      ORDER BY q.rowid LIMIT 1")
        .bind(id).bind(&p.credential_id).bind(&p.credential_id).fetch_optional(conn).await?)
}

pub(crate) async fn next_observation(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
) -> Result<Option<Value>> {
    let Some(row) = pending_observation(conn, p, id).await? else {
        return Ok(None);
    };
    let request: String = row.try_get("id")?;
    let observer = match credential(conn, row.try_get("credential")?).await {
        Ok(p) => p,
        Err(StoreError::NotFound) => return Ok(None),
        Err(e) => return Err(e),
    };
    match authorize(conn, &observer, id, Action::View).await {
        Ok(_) => (),
        Err(StoreError::NotFound | StoreError::Forbidden | StoreError::Unauthorized) => {
            return Ok(None);
        }
        Err(e) => return Err(e),
    }
    sqlx::query("INSERT INTO access_observation_clients(request,credential) VALUES($1,$2)")
        .bind(&request)
        .bind(&p.credential_id)
        .execute(conn)
        .await?;
    Ok(Some(
        json!({"request":request,"review":id,"thread":row.try_get::<String,_>("thread")?,"revision":row.try_get::<String,_>("revision")?,"version":row.try_get::<i64,_>("version")?}),
    ))
}
pub(crate) async fn observe_submit(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    request: &str,
    rev: &str,
    status: &str,
) -> Result<()> {
    let source:String=sqlx::query_scalar("SELECT q.credential FROM access_observations q JOIN access_observation_clients c ON c.request=q.id
        JOIN registrations r ON r.review=q.review AND r.version=q.version AND r.revision=q.revision
        WHERE q.id=$1 AND q.review=$2 AND q.revision=$3 AND q.expires_at>unixepoch() AND q.result IS NULL AND c.credential=$4")
        .bind(request).bind(id).bind(rev).bind(&p.credential_id).fetch_one(&mut *conn).await?;
    let observer = credential(conn, &source).await?;
    authorize(conn, &observer, id, Action::View).await?;
    sqlx::query("UPDATE access_observations SET result=$1 WHERE id=$2")
        .bind(status)
        .bind(request)
        .execute(conn)
        .await?;
    Ok(())
}
pub(crate) async fn observe_finish(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    thread: &str,
    request: &str,
) -> Result<Value> {
    let mut value = Store::lookup_in(conn, id, thread).await?;
    let result: Option<String> = sqlx::query_scalar(
        "DELETE FROM access_observations WHERE id=$1 AND credential=$2 AND review=$3 AND thread=$4
      AND revision=$5 AND version=$6 AND expires_at>unixepoch() RETURNING result",
    )
    .bind(request)
    .bind(&p.credential_id)
    .bind(id)
    .bind(thread)
    .bind(value["current_revision"].as_str())
    .bind(value["review_version"].as_i64())
    .fetch_optional(conn)
    .await?
    .flatten();
    if let Some(status) = result {
        value["current_target_status"] = json!(status);
    }
    Ok(value)
}

#[cfg(test)]
mod tests;
