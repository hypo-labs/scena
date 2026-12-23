use super::*;
use crate::notification_config;
use crate::store::hosted_auth::Principal;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS muted_reviews (
    review TEXT PRIMARY KEY REFERENCES registrations(review) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS notification_state (
    review TEXT NOT NULL,
    thread TEXT NOT NULL,
    message TEXT NOT NULL,
    is_reply INTEGER NOT NULL CHECK(is_reply IN (0, 1)),
    is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0, 1)),
    suppressed INTEGER NOT NULL DEFAULT 0 CHECK(suppressed IN (0, 1)),
    PRIMARY KEY(review,thread,message,is_reply),
    FOREIGN KEY(review,thread) REFERENCES threads(review,thread) ON DELETE CASCADE
);
";

pub(super) const INDEXES: &str = "
CREATE INDEX IF NOT EXISTS notification_comments_time ON threads(created_at);
CREATE INDEX IF NOT EXISTS notification_replies_time ON replies(created_at);";

// Both local and hosted feeds read the actual discussion. Deleted content and
// removed reviews disappear automatically, and titles/targets stay current.
const MESSAGES: &str = "WITH messages AS (
    SELECT review, thread, thread AS message, actor, body, created_at,
           CAST(0 AS BIGINT) AS is_reply, rowid AS message_order
    FROM threads WHERE deleted=0
    UNION ALL
    SELECT review, thread, id AS message, actor, body, created_at,
           CAST(1 AS BIGINT) AS is_reply, sequence AS message_order
    FROM replies WHERE deleted=0
) ";
const ORDER: &str = " ORDER BY m.created_at DESC, m.is_reply DESC, m.message_order DESC LIMIT 100";
const SELECT: &str = "SELECT m.*, COALESCE(r.title,'Untitled artifact') AS title,
    COALESCE(t.attachment_target,t.target) AS current_target";
const MESSAGE_JOINS: &str = " FROM messages m
    JOIN registrations r ON r.review=m.review
    JOIN threads t ON t.review=m.review AND t.thread=m.thread";

#[derive(Serialize)]
pub(crate) struct Item {
    id: String,
    review: String,
    thread: String,
    title: String,
    target: String,
    actor: String,
    agent: bool,
    reply: bool,
    body: String,
    at: String,
    read: bool,
}

impl Item {
    fn from_row(row: &AnyRow) -> Result<Self> {
        let review: String = row.try_get("review")?;
        let thread: String = row.try_get("thread")?;
        let message: String = row.try_get("message")?;
        let reply = row.try_get::<i64, _>("is_reply")? != 0;
        let id = if reply {
            format!("{review}/{thread}/{message}")
        } else {
            format!("{review}/{thread}")
        };
        let actor = stored_actor(row, "actor")?.ok_or(StoreError::Invalid)?;
        let (actor, agent) = actor.notification_actor().ok_or(StoreError::Invalid)?;
        let target: Target = serde_json::from_str(row.try_get("current_target")?)?;
        let body: String = row.try_get("body")?;
        let mut excerpt = body
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("")
            .trim()
            .chars();
        let mut body: String = excerpt.by_ref().take(240).collect();
        if excerpt.next().is_some() {
            body.push('…');
        }
        Ok(Self {
            id,
            review,
            thread,
            title: row.try_get("title")?,
            target: target.notification_label().to_owned(),
            actor: actor.to_owned(),
            agent,
            reply,
            body,
            at: row.try_get("created_at")?,
            read: row.try_get::<i64, _>("is_read")? != 0,
        })
    }
}

pub(crate) async fn local_items(
    conn: &mut AnyConnection,
    scope: Option<&str>,
) -> Result<Vec<Item>> {
    let scope_filter = if scope.is_some() {
        "m.review=$1"
    } else {
        "CAST($1 AS TEXT) IS NULL"
    };
    let query = format!(
        "{MESSAGES}{SELECT}, COALESCE(s.is_read,0) AS is_read{MESSAGE_JOINS}
         LEFT JOIN notification_state s ON s.review=m.review AND s.thread=m.thread
           AND s.message=m.message AND s.is_reply=m.is_reply
         WHERE {scope_filter}
           AND json_extract(m.actor,'$.role') IN ('reviewer','agent')
           AND COALESCE(s.suppressed,0)=0{ORDER}"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(query))
        .bind(scope)
        .fetch_all(conn)
        .await?;
    rows.iter().map(Item::from_row).collect()
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Quiet {
    pub review: Option<Uuid>,
    pub from: i64,
    pub until: Option<i64>,
}

pub(crate) async fn hosted_items(
    conn: &mut AnyConnection,
    p: &Principal,
    quiet: &[Quiet],
) -> Result<Vec<Item>> {
    if hosted_access::live(conn, p).await? != "browser" {
        return Err(StoreError::Forbidden);
    }
    // Dates are Unix milliseconds, because preferences belong to the browser.
    // Bound the amount of work a caller can request before executing the query.
    const MAX_DATE: i64 = 253402300799999;
    if quiet.len() > 256
        || quiet.iter().any(|q| {
            !(0..=MAX_DATE).contains(&q.from)
                || q.until
                    .is_some_and(|until| !(q.from..=MAX_DATE).contains(&until))
        })
    {
        return Err(StoreError::Invalid);
    }
    let at_ms = match conn.backend_name() {
        "PostgreSQL" => {
            "CAST(EXTRACT(EPOCH FROM CAST(m.created_at AS TIMESTAMPTZ))*1000 AS BIGINT)"
        }
        _ => "CAST(ROUND(unixepoch(m.created_at,'subsec')*1000) AS BIGINT)",
    };
    // Apply effective access before the limit. Actors of automation messages
    // have a credential ID in place of the user's account ID.
    let query = format!(
        "{MESSAGES}{SELECT}, CAST(0 AS BIGINT) AS is_read{MESSAGE_JOINS}
         WHERE EXISTS (SELECT 1 FROM artifact_effective_grants g
           WHERE g.review=m.review AND g.user_id=$1)
           AND EXISTS (SELECT 1 FROM hosted_credentials c WHERE c.id=$2 AND c.user_id=$1
             AND c.kind='browser' AND c.revoked_at IS NULL AND c.expires_at>unixepoch())
           AND json_extract(m.actor,'$.role') IN ('reviewer','agent')
           AND json_extract(m.actor,'$.principal_id') IS NOT NULL
           AND json_extract(m.actor,'$.principal_id')<>$1
           AND NOT EXISTS (SELECT 1 FROM hosted_credentials c WHERE c.user_id=$1
             AND c.id=json_extract(m.actor,'$.principal_id') AND c.kind='automation')
           AND NOT EXISTS (SELECT 1 FROM json_each($3) q
             WHERE (json_extract(q.value,'$.review')=m.review OR
                (json_extract(q.value,'$.review') IS NULL AND json_extract(m.actor,'$.role')='agent'))
               AND {at_ms} >= CAST(json_extract(q.value,'$.from') AS BIGINT)
               AND (json_extract(q.value,'$.until') IS NULL OR {at_ms}<CAST(json_extract(q.value,'$.until') AS BIGINT)))
         {ORDER}"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(query))
        .bind(&p.user_id)
        .bind(&p.credential_id)
        .bind(serde_json::to_string(quiet)?)
        .fetch_all(conn)
        .await?;
    rows.iter().map(Item::from_row).collect()
}

pub(crate) async fn muted_reviews(
    conn: &mut AnyConnection,
    scope: Option<&str>,
) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT review FROM muted_reviews WHERE CAST($1 AS TEXT) IS NULL OR review=$1 ORDER BY review")
        .bind(scope).fetch_all(conn).await?)
}

pub(crate) async fn set_muted(conn: &mut AnyConnection, review: &str, muted: bool) -> Result<()> {
    if muted {
        sqlx::query("INSERT INTO muted_reviews(review) SELECT review FROM registrations WHERE review=$1 ON CONFLICT DO NOTHING")
            .bind(review).execute(conn).await?;
    } else {
        sqlx::query("DELETE FROM muted_reviews WHERE review=$1")
            .bind(review)
            .execute(conn)
            .await?;
    }
    Ok(())
}

pub(crate) async fn set_read(
    conn: &mut AnyConnection,
    scope: Option<&str>,
    ids: &[String],
    read: bool,
) -> Result<()> {
    if ids.len() > 100 {
        return Err(StoreError::Invalid);
    }
    for id in ids {
        let parts: Vec<&str> = id.split('/').collect();
        if !(2..=3).contains(&parts.len()) || parts.iter().any(|part| !canonical_uuid(part)) {
            return Err(StoreError::Invalid);
        }
        let review = parts[0];
        let thread = parts[1];
        let message = parts.get(2).copied().unwrap_or(thread);
        if scope.is_some_and(|scope| scope != review) {
            return Err(StoreError::Forbidden);
        }
        let query = format!(
            "{MESSAGES}
             INSERT INTO notification_state(review,thread,message,is_reply,is_read)
             SELECT review,thread,message,is_reply,$5 FROM messages
             WHERE review=$1 AND thread=$2 AND message=$3 AND is_reply=$4
               AND json_extract(actor,'$.role') IN ('reviewer','agent')
             ON CONFLICT(review,thread,message,is_reply) DO UPDATE SET is_read=excluded.is_read
             WHERE notification_state.suppressed=0"
        );
        // Deletion between reading the list and marking an item is harmless.
        sqlx::query(sqlx::AssertSqlSafe(query))
            .bind(review)
            .bind(thread)
            .bind(message)
            .bind(i64::from(parts.len() == 3))
            .bind(i64::from(read))
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

fn canonical_uuid(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|uuid| uuid.to_string() == value)
}

// Called within the message transaction. A suppressed notice must stay absent
// after unmuting or re-enabling agent notices, even after an owner restart.
pub(super) async fn suppress_if_disabled(
    conn: &mut AnyConnection,
    review: &str,
    thread: &str,
    reply: Option<&str>,
    actor: &Actor,
) -> Result<()> {
    let Some((_, agent)) = actor.notification_actor() else {
        return Ok(());
    };
    let mode: String = sqlx::query_scalar("SELECT mode FROM storage_mode WHERE id=1")
        .fetch_one(&mut *conn)
        .await?;
    if mode != "local" {
        return Ok(());
    }
    let settings = notification_config::load().unwrap_or_default();
    if (agent && !settings.agent_replies) || is_muted(conn, review).await? {
        sqlx::query(
            "INSERT INTO notification_state(review,thread,message,is_reply,suppressed)
                     VALUES($1,$2,$3,$4,1)",
        )
        .bind(review)
        .bind(thread)
        .bind(reply.unwrap_or(thread))
        .bind(i64::from(reply.is_some()))
        .execute(conn)
        .await?;
    }
    Ok(())
}

async fn is_muted(conn: &mut AnyConnection, review: &str) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM muted_reviews WHERE review=$1)",
    )
    .bind(review)
    .fetch_one(conn)
    .await?
    .0)
}

impl Store {
    pub(crate) async fn notification_allowed(
        &self,
        review: &str,
        thread: &str,
        reply: Option<&str>,
    ) -> Result<bool> {
        let mut conn = self.0.acquire().await?;
        if is_muted(&mut conn, review).await? {
            return Ok(false);
        }
        let query = format!("{MESSAGES}SELECT EXISTS(SELECT 1 FROM messages m
            WHERE m.review=$1 AND m.thread=$2 AND m.message=$3 AND m.is_reply=$4
            AND NOT EXISTS (SELECT 1 FROM notification_state s WHERE s.review=m.review
              AND s.thread=m.thread AND s.message=m.message AND s.is_reply=m.is_reply AND s.suppressed=1))");
        Ok(
            sqlx::query_scalar::<_, backend::Flag>(sqlx::AssertSqlSafe(query))
                .bind(review)
                .bind(thread)
                .bind(reply.unwrap_or(thread))
                .bind(i64::from(reply.is_some()))
                .fetch_one(&mut *conn)
                .await?
                .0,
        )
    }

    pub(crate) async fn notification_thread(
        &self,
        review: &str,
        thread: &str,
    ) -> Result<(Option<String>, Thread, Vec<Reply>)> {
        let mut tx = self.0.begin().await?;
        let row = sqlx::query(
            "SELECT r.title,t.* FROM threads t JOIN registrations r USING (review)
             WHERE t.review=$1 AND t.thread=$2",
        )
        .bind(review)
        .bind(thread)
        .fetch_one(&mut *tx)
        .await?;
        let title = row.try_get("title")?;
        let comment = thread_from(&row)?;
        let rows = sqlx::query(
            "SELECT id,body,created_at,actor,deleted FROM replies WHERE review=$1 AND thread=$2 ORDER BY sequence",
        )
        .bind(review)
        .bind(thread)
        .fetch_all(&mut *tx)
        .await?;
        let replies = rows.iter().map(reply_from).collect::<Result<_>>()?;
        tx.commit().await?;
        Ok((title, comment, replies))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn prior_local_database_keeps_messages_and_initializes_notification_state() {
        let directory = tempfile::tempdir().unwrap();
        let profile = directory.path().join("profile");
        let store = Store::open_directory(&profile).await.unwrap();
        sqlx::raw_sql("DROP TABLE notification_state;
            DROP TABLE muted_reviews;
            CREATE TABLE review_notification_preferences (
                review TEXT PRIMARY KEY REFERENCES registrations(review) ON DELETE CASCADE,
                desktop_alerts INTEGER NOT NULL, agent_replies INTEGER NOT NULL
            );
            INSERT INTO registrations(artifact,review,path,revision) VALUES('a','r',X'61','rev');
            INSERT INTO review_notification_preferences(review,desktop_alerts,agent_replies) VALUES('r',1,0);
            INSERT INTO threads(review,thread,attempt,revision,target,body,actor)
            VALUES('r','t','attempt','rev','{\"anchor\":\"target\",\"label\":\"Target\",\"quote\":\"\",\"before\":\"\",\"after\":\"\",\"truncated\":false}',
              'Pre-upgrade message','{\"role\":\"reviewer\",\"name\":\"Reviewer\"}');")
            .execute(store.pool()).await.unwrap();
        store.pool().close().await;
        let store = Store::open_directory(&profile).await.unwrap();
        let mut conn = store.pool().acquire().await.unwrap();
        let items = local_items(&mut conn, None).await.unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].body, "Pre-upgrade message");
        assert!(!items[0].read);
        assert!(muted_reviews(&mut conn, None).await.unwrap().is_empty());
    }
}
