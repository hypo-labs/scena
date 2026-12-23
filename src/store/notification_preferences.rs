use super::*;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS review_notification_preferences (
    review TEXT PRIMARY KEY REFERENCES registrations(review) ON DELETE CASCADE,
    desktop_alerts INTEGER NOT NULL CHECK(desktop_alerts IN (0, 1)),
    agent_replies INTEGER NOT NULL CHECK(agent_replies IN (0, 1))
);";

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Preferences {
    pub desktop_alerts: bool,
    pub agent_replies: bool,
}

impl Store {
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

    pub(crate) async fn notification_preferences(&self, review: &str) -> Result<Preferences> {
        let (desktop_alerts, agent_replies): (i64, i64) = sqlx::query_as(
            "SELECT COALESCE(p.desktop_alerts,1), COALESCE(p.agent_replies,1)
             FROM registrations r LEFT JOIN review_notification_preferences p USING (review)
             WHERE r.review=$1",
        )
        .bind(review)
        .fetch_one(&self.0)
        .await?;
        Ok(Preferences {
            desktop_alerts: desktop_alerts != 0,
            agent_replies: agent_replies != 0,
        })
    }

    pub(crate) async fn set_notification_preferences(
        &self,
        review: &str,
        preferences: Preferences,
    ) -> Result<()> {
        let result = sqlx::query(
            "INSERT INTO review_notification_preferences(review,desktop_alerts,agent_replies)
             SELECT review,$2,$3 FROM registrations WHERE review=$1
             ON CONFLICT(review) DO UPDATE SET desktop_alerts=excluded.desktop_alerts,
             agent_replies=excluded.agent_replies",
        )
        .bind(review)
        .bind(i64::from(preferences.desktop_alerts))
        .bind(i64::from(preferences.agent_replies))
        .execute(&self.0)
        .await?;
        if result.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }
}
