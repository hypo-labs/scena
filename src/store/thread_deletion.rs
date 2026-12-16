use super::*;

pub(super) async fn initialize(tx: &mut AnyConnection) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS deleted_thread_attempts (
            review TEXT NOT NULL REFERENCES registrations(review),
            attempt TEXT NOT NULL, PRIMARY KEY (review, attempt)
        )",
    )
    .execute(&mut *tx)
    .await?;
    for (table, migration) in [
        (
            "threads",
            "ALTER TABLE threads ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "replies",
            "ALTER TABLE replies ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
        ),
    ] {
        let exists: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info($1) WHERE name='deleted')",
        )
        .bind(table)
        .fetch_one(&mut *tx)
        .await?
        .0;
        if !exists {
            sqlx::query(migration).execute(&mut *tx).await?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum DeleteThreadContent {
    Comment,
    Reply { id: Uuid },
    Thread { message_count: usize },
}

enum MessageOwner {
    LocalAuthor,
    Invite(String),
    Principal(String),
}

#[derive(Default)]
pub(crate) struct ThreadDeletion {
    owner: Option<MessageOwner>,
    manage: bool,
}

impl ThreadDeletion {
    pub(crate) fn local_author() -> Self {
        Self {
            owner: Some(MessageOwner::LocalAuthor),
            manage: true,
        }
    }

    pub(crate) fn account(id: &str, comment: bool, manage: bool) -> Self {
        Self {
            owner: comment.then(|| MessageOwner::Principal(id.to_owned())),
            manage,
        }
    }

    pub(crate) fn for_actor(actor: &Actor) -> Self {
        let owner = actor
            .invite_id
            .clone()
            .map(MessageOwner::Invite)
            .or_else(|| actor.principal_id.clone().map(MessageOwner::Principal));
        Self {
            owner,
            manage: false,
        }
    }

    pub(crate) fn browser(key: Option<Uuid>, review: &str, manage: bool) -> Self {
        Self {
            owner: browser_principal(key, review).map(MessageOwner::Principal),
            manage,
        }
    }

    fn owns(&self, actor: Option<&Actor>) -> bool {
        let Some(actor) = actor else { return false };
        match &self.owner {
            Some(MessageOwner::LocalAuthor) => {
                actor.role == Role::Author
                    && actor.invite_id.is_none()
                    && actor.principal_id.is_none()
            }
            Some(MessageOwner::Invite(id)) => actor.invite_id.as_ref() == Some(id),
            Some(MessageOwner::Principal(id)) => actor.principal_id.as_ref() == Some(id),
            None => false,
        }
    }

    fn can_remove_thread<'a>(
        &self,
        author: Option<&Actor>,
        mut replies: impl Iterator<Item = &'a Option<Actor>>,
    ) -> bool {
        self.manage || (self.owns(author) && replies.all(|actor| self.owns(actor.as_ref())))
    }

    pub(crate) fn annotate(&self, review: &mut Review) {
        for entry in &mut review.threads {
            let thread = &mut entry.thread;
            entry.can_delete_thread = self.can_remove_thread(
                thread.actor.as_ref(),
                entry.replies.iter().map(|reply| &reply.actor),
            );
            thread.can_delete = !thread.deleted && self.owns(thread.actor.as_ref());
            for reply in &mut entry.replies {
                reply.can_delete = !reply.deleted && self.owns(reply.actor.as_ref());
            }
        }
    }
}

fn browser_principal(key: Option<Uuid>, review: &str) -> Option<String> {
    key.map(|key| {
        let digest = Sha256::digest(format!("scena-review-author/{review}/{key}"));
        format!("browser/{digest:x}")
    })
}

impl Actor {
    pub(crate) fn with_browser_key(mut self, key: Option<Uuid>, review: &str) -> Self {
        self.principal_id = browser_principal(key, review);
        self
    }
}

impl Store {
    pub(crate) async fn delete_thread_content(
        &self,
        review: &str,
        thread: &str,
        input: DeleteThreadContent,
        access: ThreadDeletion,
    ) -> Result<bool> {
        let mut tx = self.access_tx().await?;
        if let Some(MessageOwner::Invite(invite)) = &access.owner {
            let active: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
                "SELECT EXISTS(SELECT 1 FROM invites WHERE review=$1 AND id=$2
                 AND revoked_at IS NULL AND expires_at>unixepoch() AND failed_pin_attempts<5)",
            )
            .bind(review)
            .bind(invite)
            .fetch_one(&mut *tx)
            .await?
            .0;
            if !active {
                return Err(StoreError::Unauthorized);
            }
        }
        let changed =
            Self::delete_thread_content_in(&mut tx, review, thread, input, access).await?;
        tx.commit().await?;
        Ok(changed)
    }

    pub(crate) async fn delete_thread_content_in(
        tx: &mut AnyConnection,
        review: &str,
        thread: &str,
        input: DeleteThreadContent,
        access: ThreadDeletion,
    ) -> Result<bool> {
        let root = sqlx::query("SELECT actor,attempt FROM threads WHERE review=$1 AND thread=$2")
            .bind(review)
            .bind(thread)
            .fetch_one(&mut *tx)
            .await?;
        let author = stored_actor(&root, "actor")?;
        let changed = match input {
            DeleteThreadContent::Comment => {
                if !access.owns(author.as_ref()) {
                    return Err(StoreError::Forbidden);
                }
                sqlx::query(
                    "UPDATE threads SET body='', deleted=1, agent_acknowledged=1
                     WHERE review=$1 AND thread=$2 AND deleted=0",
                )
                .bind(review)
                .bind(thread)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                    != 0
            }
            DeleteThreadContent::Reply { id } => {
                let id = id.to_string();
                let reply = sqlx::query(
                    "SELECT actor FROM replies WHERE review=$1 AND thread=$2 AND id=$3",
                )
                .bind(review)
                .bind(thread)
                .bind(&id)
                .fetch_one(&mut *tx)
                .await?;
                if !access.owns(stored_actor(&reply, "actor")?.as_ref()) {
                    return Err(StoreError::Forbidden);
                }
                sqlx::query(
                    "UPDATE replies SET body='', deleted=1 WHERE review=$1 AND thread=$2 AND id=$3 AND deleted=0",
                )
                .bind(review)
                .bind(thread)
                .bind(id)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                    != 0
            }
            DeleteThreadContent::Thread { message_count } => {
                let replies =
                    sqlx::query("SELECT actor FROM replies WHERE review=$1 AND thread=$2")
                        .bind(review)
                        .bind(thread)
                        .fetch_all(&mut *tx)
                        .await?;
                let actors = replies
                    .iter()
                    .map(|row| stored_actor(row, "actor"))
                    .collect::<Result<Vec<_>>>()?;
                if !access.can_remove_thread(author.as_ref(), actors.iter()) {
                    return Err(StoreError::Forbidden);
                }
                if message_count != replies.len() + 1 {
                    return Err(StoreError::ThreadChanged);
                }
                sqlx::query("INSERT INTO deleted_thread_attempts(review,attempt) VALUES($1,$2)")
                    .bind(review)
                    .bind(root.try_get::<&str, _>("attempt")?)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("DELETE FROM replies WHERE review=$1 AND thread=$2")
                    .bind(review)
                    .bind(thread)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("DELETE FROM threads WHERE review=$1 AND thread=$2")
                    .bind(review)
                    .bind(thread)
                    .execute(&mut *tx)
                    .await?;
                true
            }
        };
        if changed {
            bump_version(tx, review).await?;
        }
        Ok(changed)
    }
}
