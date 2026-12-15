use super::*;
use sha2::{Digest, Sha256};

/// Board links may be shared by several people. Never infer authorship from a
/// display name, presence ID, or the shared role.
pub(crate) fn identity(
    board: &str,
    principal: Option<&Principal>,
    key: Option<&str>,
) -> Option<String> {
    if let Some(principal) = principal {
        return Some(format!("user:{}", principal.user_id));
    }
    let key = uuid::Uuid::parse_str(key?).ok()?;
    Some(format!(
        "browser:{:x}",
        Sha256::digest(format!("{board}:{key}"))
    ))
}

#[derive(Serialize, Default)]
pub(crate) struct Permissions {
    messages: Vec<usize>,
    thread: bool,
}

pub(crate) async fn permissions(
    conn: &mut SqliteConnection,
    board: &str,
    objects: &[Object],
    author: Option<&str>,
    manager: bool,
) -> Result<HashMap<String, Permissions>> {
    let mut result = HashMap::new();
    for object in objects.iter().filter(|o| o.kind == Kind::Thread) {
        result.insert(
            object.id.clone(),
            Permissions {
                thread: manager,
                ..Default::default()
            },
        );
    }
    if result.is_empty() || author.is_none() {
        return Ok(result);
    }
    let rows:Vec<(String,i64)>=sqlx::query_as("SELECT thread_id,position FROM board_message_authors WHERE board_id=? AND author=? ORDER BY thread_id, position")
        .bind(board).bind(author).fetch_all(conn).await?;
    for (thread, position) in rows {
        if let Some(rights) = result.get_mut(&thread) {
            rights.messages.push(position as usize);
        }
    }
    for object in objects {
        if let Some(rights) = result.get_mut(&object.id) {
            let messages = object.messages.as_deref().unwrap_or_default();
            rights.thread |= !messages.is_empty() && messages.len() == rights.messages.len();
            rights
                .messages
                .retain(|&i| messages.get(i).is_some_and(|m| !m.deleted));
        }
    }
    Ok(result)
}

pub(super) async fn record(
    conn: &mut SqliteConnection,
    board: &str,
    thread: &str,
    author: &str,
    range: std::ops::Range<usize>,
) -> Result<()> {
    for index in range {
        sqlx::query(
            "INSERT INTO board_message_authors(board_id,thread_id,position,author) VALUES(?,?,?,?)",
        )
        .bind(board)
        .bind(thread)
        .bind(index as i64)
        .bind(author)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

pub(super) fn check_prefix(
    earlier: &[Message],
    messages: &[Message],
    rights: Option<&Permissions>,
) -> Result<()> {
    if messages.len() < earlier.len() || messages[earlier.len()..].iter().any(|m| m.deleted) {
        return Err(StoreError::Forbidden);
    }
    for (i, (old, new)) in earlier.iter().zip(messages).enumerate() {
        if old == new {
            continue;
        }
        if old.deleted
            || !new.deleted
            || !new.text.is_empty()
            || new.id != old.id
            || new.name != old.name
            || new.agent != old.agent
            || !rights.is_some_and(|p| p.messages.contains(&i))
        {
            return Err(StoreError::Forbidden);
        }
    }
    Ok(())
}
impl Permissions {
    pub(super) fn can_delete(&self) -> bool {
        self.thread
    }
}
