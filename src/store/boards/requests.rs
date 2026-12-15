use super::{
    ArtifactRole, Kind, Object, Principal, Result, StoreError, access, authorize, coordinate,
    identifier, objects, visible_objects,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection};
use std::collections::{BTreeSet, HashMap, HashSet};
use uuid::Uuid;

const MAX_SELECTION: usize = 64;
const MAX_PENDING: i64 = 64;
const MAX_CONTEXT_BYTES: usize = 512 * 1024;
const ACKNOWLEDGED_HISTORY: i64 = 32;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Region {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Region {
    fn valid(self) -> bool {
        [self.x, self.y, self.w, self.h].into_iter().all(coordinate) && self.w > 0.0 && self.h > 0.0
    }

    fn intersection(self, other: Self) -> Option<Self> {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        let w = (self.x + self.w).min(other.x + other.w) - x;
        let h = (self.y + self.h).min(other.y + other.h) - y;
        (w >= 0.0 && h >= 0.0).then_some(Self { x, y, w, h })
    }

    fn center(self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }

    fn port(self, target: (f64, f64), kind: Kind) -> (f64, f64) {
        let (x, y) = self.center();
        let (dx, dy) = (target.0 - x, target.1 - y);
        let (scaled_x, scaled_y) = (
            (dx / (self.w / 2.0).max(1.0)).abs(),
            (dy / (self.h / 2.0).max(1.0)).abs(),
        );
        let factor = match kind {
            Kind::Ellipse => scaled_x.hypot(scaled_y),
            Kind::Diamond => scaled_x + scaled_y,
            _ => scaled_x.max(scaled_y),
        };
        if factor == 0.0 {
            (x, y)
        } else {
            (x + dx / factor, y + dy / factor)
        }
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Input {
    pub(crate) attempt: Uuid,
    version: i64,
    #[serde(default)]
    selection: Vec<String>,
    region: Option<Region>,
    pub(crate) agent_session: Option<Uuid>,
    message: Option<String>,
}

impl Input {
    fn valid(&self) -> bool {
        let unique: HashSet<_> = self.selection.iter().collect();
        self.version > 0
            && self.selection.len() <= MAX_SELECTION
            && self.selection.len() == unique.len()
            && self.selection.iter().all(|id| identifier(id))
            && (!self.selection.is_empty() || self.region.is_some())
            && self.region.is_none_or(Region::valid)
            && self.message.as_ref().is_none_or(|message| {
                message.chars().count() <= 2000
                    && !message.chars().any(|character| {
                        character.is_control() && !matches!(character, '\n' | '\r' | '\t')
                    })
            })
    }
}

#[derive(Serialize)]
pub(crate) struct Receipt {
    pub(crate) schema_version: u8,
    pub(crate) request: String,
    board: String,
    pub(crate) id: String,
    version: i64,
    selection: Vec<String>,
    region: Option<Region>,
    agent_session: Option<Uuid>,
    created_at: String,
    pub(crate) acknowledged_at: Option<String>,
    sent_by_you: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent_name: Option<String>,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender_name: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Details {
    #[serde(flatten)]
    receipt: Receipt,
    message: Option<String>,
    pub(crate) objects: Vec<Object>,
}

#[derive(Serialize)]
pub(crate) struct Event {
    schema_version: u8,
    request: String,
    agent_session: Option<Uuid>,
    #[serde(skip)]
    pub(crate) id: String,
}

#[derive(FromRow)]
struct Row {
    id: String,
    sender: String,
    input: String,
    reviews: String,
    created_at: String,
    acknowledged_at: Option<String>,
    #[sqlx(default)]
    state: Option<String>,
    #[sqlx(default)]
    agent_name: Option<String>,
}

impl Row {
    async fn receipt(
        self,
        conn: &mut SqliteConnection,
        board: &str,
        input: Input,
        viewer: &str,
    ) -> Result<Receipt> {
        let sender_name = match self.sender.as_str() {
            "" => None,
            TAILNET_SENDER => Some("Tailnet guest".to_owned()),
            user => {
                sqlx::query_scalar("SELECT display_name FROM hosted_users WHERE id=?")
                    .bind(user)
                    .fetch_optional(conn)
                    .await?
            }
        };
        Ok(Receipt {
            schema_version: 1,
            request: format!("{board}/{}", self.id),
            board: board.to_owned(),
            id: self.id,
            version: input.version,
            selection: input.selection,
            region: input.region,
            agent_session: input.agent_session,
            created_at: self.created_at,
            status: self.state.unwrap_or_else(|| {
                if self.acknowledged_at.is_some() {
                    "acknowledged"
                } else {
                    "queued"
                }
                .into()
            }),
            acknowledged_at: self.acknowledged_at,
            agent_name: self.agent_name,
            message_preview: None,
            sent_by_you: self.sender == viewer,
            sender_name,
        })
    }
}

#[derive(Debug)]
pub(crate) enum SendError {
    Store(StoreError),
    Full,
    ContextTooLarge,
}

impl From<StoreError> for SendError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl From<sqlx::Error> for SendError {
    fn from(error: sqlx::Error) -> Self {
        Self::Store(error.into())
    }
}

impl From<serde_json::Error> for SendError {
    fn from(error: serde_json::Error) -> Self {
        Self::Store(error.into())
    }
}

fn account(principal: Option<&Principal>) -> &str {
    principal.map_or("", |principal| &principal.user_id)
}

const TAILNET_SENDER: &str = "tailnet";

fn sender_account(principal: Option<&Principal>, shared: bool) -> &str {
    if shared {
        TAILNET_SENDER
    } else {
        account(principal)
    }
}

type Visibility = HashMap<String, bool>;

async fn can_read(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    reviews: &str,
    cache: &mut Visibility,
) -> Result<bool> {
    let Some(principal) = principal else {
        return Ok(true);
    };
    for review in serde_json::from_str::<Vec<String>>(reviews)? {
        let visible = if let Some(visible) = cache.get(&review) {
            *visible
        } else {
            let visible =
                match access::authorize(conn, principal, &review, access::Action::View).await {
                    Ok(_) => true,
                    Err(StoreError::NotFound | StoreError::Forbidden) => false,
                    Err(error) => return Err(error),
                };
            cache.insert(review, visible);
            visible
        };
        if !visible {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(crate) async fn authorize_send(
    conn: &mut SqliteConnection,
    sender: Option<&Principal>,
    board: &str,
    shared_role: Option<ArtifactRole>,
) -> Result<()> {
    let board_access = authorize(conn, sender, board).await?;
    if shared_role.unwrap_or(board_access.role) < ArtifactRole::Commenter {
        return Err(StoreError::Forbidden);
    }
    Ok(())
}

pub(crate) async fn retry(
    conn: &mut SqliteConnection,
    sender: Option<&Principal>,
    shared: bool,
    board: &str,
    input: &Input,
) -> Result<Option<Receipt>> {
    let row: Option<Row> = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state FROM board_requests
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=? AND sender=? AND attempt=?",
    )
    .bind(board)
    .bind(sender_account(sender, shared))
    .bind(input.attempt.to_string())
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    if !can_read(conn, sender, &row.reviews, &mut Visibility::new()).await? {
        return Err(StoreError::NotFound);
    }
    let stored: Input = serde_json::from_str(&row.input)?;
    if *input != stored {
        return Err(StoreError::Conflict);
    }
    Ok(Some(
        row.receipt(conn, board, stored, sender_account(sender, shared))
            .await?,
    ))
}

pub(crate) async fn send(
    conn: &mut SqliteConnection,
    sender: Option<&Principal>,
    shared: bool,
    recipient: Option<&Principal>,
    board: &str,
    input: Input,
) -> std::result::Result<Receipt, SendError> {
    if !input.valid() {
        return Err(StoreError::Invalid.into());
    }
    let version: i64 = sqlx::query_scalar("SELECT version FROM boards WHERE id=?")
        .bind(board)
        .fetch_one(&mut *conn)
        .await?;
    if version != input.version {
        return Err(StoreError::Stale.into());
    }
    let pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM board_requests WHERE board_id=? AND acknowledged_at IS NULL",
    )
    .bind(board)
    .fetch_one(&mut *conn)
    .await?;
    if pending >= MAX_PENDING && (sender.is_none() || !evict_revoked_request(conn, board).await?) {
        return Err(SendError::Full);
    }
    let all = objects(conn, board).await?;
    let visible = visible_objects(conn, sender, &all).await?;
    let mut captured: Vec<Object> = capture(&input, &all, &visible)?
        .into_iter()
        .cloned()
        .collect();
    let reviews: BTreeSet<_> = captured
        .iter()
        .filter_map(|item| item.review.as_deref())
        .collect();
    let reviews = serde_json::to_string(&reviews)?;
    if account(recipient) != account(sender) {
        authorize(conn, recipient, board).await?;
        if !can_read(conn, recipient, &reviews, &mut Visibility::new()).await? {
            return Err(StoreError::Forbidden.into());
        }
    }
    for item in &mut captured {
        if let Some(review) = &item.review {
            item.revision = Some(
                sqlx::query_scalar("SELECT revision FROM registrations WHERE review=?")
                    .bind(review)
                    .fetch_one(&mut *conn)
                    .await?,
            );
        }
    }
    let captured = serde_json::to_string(&captured)?;
    if captured.len() > MAX_CONTEXT_BYTES {
        return Err(SendError::ContextTooLarge);
    }
    let row: Row = sqlx::query_as(
        "INSERT INTO board_requests(board_id,id,attempt,sender,recipient,agent_session,input,objects,reviews)
         VALUES(?,?,?,?,?,?,?,?,?) RETURNING id,sender,input,reviews,created_at,acknowledged_at",
    )
    .bind(board)
    .bind(Uuid::new_v4().to_string())
    .bind(input.attempt.to_string())
    .bind(sender_account(sender, shared))
    .bind(account(recipient))
    .bind(input.agent_session.map(|id| id.to_string()))
    .bind(serde_json::to_string(&input)?)
    .bind(captured)
    .bind(reviews)
    .fetch_one(&mut *conn)
    .await?;
    Ok(row
        .receipt(conn, board, input, sender_account(sender, shared))
        .await?)
}

// Keep offline recipients' work through credential rotation. Reclaim one slot
// only under queue pressure and only after the recipient loses an account grant.
async fn evict_revoked_request(conn: &mut SqliteConnection, board: &str) -> Result<bool> {
    let deleted = sqlx::query(
        "DELETE FROM board_requests WHERE sequence=(
             SELECT r.sequence FROM board_requests r
             WHERE r.board_id=? AND r.acknowledged_at IS NULL AND r.recipient<>''
             AND (NOT EXISTS (
                    SELECT 1 FROM board_grants WHERE board_id=r.board_id AND user_id=r.recipient
                  ) OR EXISTS (
                    SELECT 1 FROM json_each(r.reviews) dependency WHERE NOT EXISTS (
                        SELECT 1 FROM artifact_account_grants
                        WHERE review=dependency.value AND user_id=r.recipient
                    )
                  ))
             ORDER BY r.sequence LIMIT 1
         )",
    )
    .bind(board)
    .execute(conn)
    .await?;
    Ok(deleted.rows_affected() == 1)
}

fn capture<'a>(
    input: &Input,
    all: &'a [Object],
    visible: &HashSet<String>,
) -> Result<Vec<&'a Object>> {
    let objects: HashMap<_, _> = all
        .iter()
        .filter(|item| visible.contains(&item.id))
        .map(|item| (item.id.as_str(), item))
        .collect();
    let mut roots = HashSet::new();
    let mut groups = HashSet::new();
    for id in &input.selection {
        let item = objects.get(id.as_str()).ok_or(StoreError::NotFound)?;
        roots.insert(item.id.as_str());
        if let Some(group) = item.group.as_deref() {
            groups.insert(group);
        }
    }
    roots.extend(objects.values().filter_map(|item| {
        groups
            .contains(item.group.as_deref()?)
            .then_some(item.id.as_str())
    }));
    let artifacts: Vec<_> = roots
        .iter()
        .map(|id| objects[id])
        .filter(|item| item.kind == Kind::Artifact)
        .filter_map(|item| visible_bounds(item, &objects))
        .collect();
    let mut selected: Vec<_> = roots.iter().copied().collect();
    for item in objects.values() {
        let mut parents = containers(item, &objects);
        if parents.any(|parent| roots.contains(parent.id.as_str())) {
            selected.push(item.id.as_str());
            continue;
        }
        let overlay = item.anchor.is_none()
            && matches!(
                item.kind,
                Kind::Draw
                    | Kind::Rect
                    | Kind::Ellipse
                    | Kind::Diamond
                    | Kind::Line
                    | Kind::Arrow
                    | Kind::Text
                    | Kind::Note
                    | Kind::Thread
            );
        let areas = input
            .region
            .iter()
            .chain(artifacts.iter().filter(|_| overlay));
        if let Some(bounds) = visible_bounds(item, &objects)
            && areas
                .into_iter()
                .any(|area| area.intersection(bounds).is_some())
        {
            selected.push(item.id.as_str());
        }
    }
    // Edges between captured shapes are separate objects with no frame parent.
    let selected_ids: HashSet<_> = selected.iter().copied().collect();
    selected.extend(objects.values().filter_map(|item| {
        (selected_ids.contains(item.from.as_deref()?) && selected_ids.contains(item.to.as_deref()?))
            .then_some(item.id.as_str())
    }));
    let mut included = HashSet::new();
    while let Some(id) = selected.pop() {
        let item = objects.get(id).ok_or(StoreError::NotFound)?;
        if included.insert(item.id.as_str()) {
            selected.extend(item.references());
        }
    }
    Ok(all
        .iter()
        .filter(|item| included.contains(item.id.as_str()))
        .collect())
}

fn bounds(item: &Object, objects: &HashMap<&str, &Object>) -> Region {
    let region = world_bounds(item, objects);
    if !matches!(item.kind, Kind::Line | Kind::Arrow | Kind::Connection) {
        return region;
    }
    let target = |id: Option<&str>| {
        let object = objects.get(id?)?;
        Some((world_bounds(object, objects), object.kind))
    };
    let from = target(item.from.as_deref());
    let to = target(item.to.as_deref());
    let points = item.points.as_deref().unwrap_or_default();
    let a = points.first().copied().unwrap_or([0.0, 0.0]);
    let b = points.get(1).copied().unwrap_or([region.w, region.h]);
    let fixed_start = (region.x + a[0], region.y + a[1]);
    let fixed_end = (region.x + b[0], region.y + b[1]);
    let start = from.map_or(fixed_start, |(bounds, kind)| {
        bounds.port(to.map_or(fixed_end, |(bounds, _)| bounds.center()), kind)
    });
    let end = to.map_or(fixed_end, |(bounds, kind)| {
        bounds.port(
            from.map_or(fixed_start, |(bounds, _)| bounds.center()),
            kind,
        )
    });
    Region {
        x: start.0.min(end.0),
        y: start.1.min(end.1),
        w: (start.0 - end.0).abs(),
        h: (start.1 - end.1).abs(),
    }
}

fn visible_bounds(item: &Object, objects: &HashMap<&str, &Object>) -> Option<Region> {
    let bounds = bounds(item, objects);
    if matches!(item.kind, Kind::Thread | Kind::Connection)
        || item.from.is_some()
        || item.to.is_some()
    {
        return Some(bounds);
    }
    if let Some(frame) = containers(item, objects).find(|parent| parent.kind == Kind::Frame) {
        return bounds.intersection(world_bounds(frame, objects));
    }
    Some(bounds)
}

fn world_bounds(item: &Object, objects: &HashMap<&str, &Object>) -> Region {
    let mut region = Region {
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
    };
    for parent in containers(item, objects) {
        region.x += parent.x;
        region.y += parent.y;
    }
    region
}

fn containers<'a>(
    item: &'a Object,
    objects: &'a HashMap<&str, &Object>,
) -> impl Iterator<Item = &'a Object> {
    let parent = |item: &'a Object| {
        objects
            .get(item.anchor.as_deref().or(item.frame.as_deref())?)
            .copied()
    };
    std::iter::successors(parent(item), move |item| parent(item))
}

pub(crate) async fn list(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
) -> Result<Vec<Receipt>> {
    authorize(conn, principal, board).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state,agent_name FROM board_requests
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=? AND (sender=? OR recipient=?)
         ORDER BY acknowledged_at IS NOT NULL, acknowledged_at DESC, sequence",
    )
    .bind(board)
    .bind(account(principal))
    .bind(account(principal))
    .fetch_all(&mut *conn)
    .await?;
    let mut result = Vec::new();
    let mut cache = Visibility::new();
    for row in rows {
        if can_read(conn, principal, &row.reviews, &mut cache).await? {
            let mut input: Input = serde_json::from_str(&row.input)?;
            let preview = input
                .message
                .take()
                .map(|text| text.chars().take(180).collect());
            let mut receipt = row.receipt(conn, board, input, account(principal)).await?;
            receipt.message_preview = preview;
            result.push(receipt);
        }
    }
    Ok(result)
}

pub(crate) async fn next(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
    agent_session: Option<Uuid>,
    include_default: bool,
) -> Result<Option<Event>> {
    authorize(conn, principal, board).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at FROM board_requests
         WHERE board_id=? AND recipient=? AND acknowledged_at IS NULL
         AND (agent_session IS ? OR (? AND agent_session IS NULL)) ORDER BY sequence",
    )
    .bind(board)
    .bind(account(principal))
    .bind(agent_session.map(|id| id.to_string()))
    .bind(include_default)
    .fetch_all(&mut *conn)
    .await?;
    let mut cache = Visibility::new();
    for row in rows {
        if can_read(conn, principal, &row.reviews, &mut cache).await? {
            let input: Input = serde_json::from_str(&row.input)?;
            return Ok(Some(Event {
                schema_version: 1,
                request: format!("{board}/{}", row.id),
                agent_session: input.agent_session,
                id: row.id,
            }));
        }
    }
    Ok(None)
}

async fn recipient_row(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
) -> Result<Row> {
    authorize(conn, principal, board).await?;
    let row: Row = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state,agent_name FROM board_requests
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=? AND id=? AND recipient=?",
    )
    .bind(board)
    .bind(id)
    .bind(account(principal))
    .fetch_one(&mut *conn)
    .await?;
    if !can_read(conn, principal, &row.reviews, &mut Visibility::new()).await? {
        return Err(StoreError::NotFound);
    }
    Ok(row)
}

pub(crate) async fn show(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
) -> Result<Details> {
    let row = recipient_row(conn, principal, board, id).await?;
    let captured: String =
        sqlx::query_scalar("SELECT objects FROM board_requests WHERE board_id=? AND id=?")
            .bind(board)
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
    let mut input: Input = serde_json::from_str(&row.input)?;
    let message = input.message.take();
    Ok(Details {
        receipt: row.receipt(conn, board, input, account(principal)).await?,
        message,
        objects: serde_json::from_str(&captured)?,
    })
}

pub(crate) async fn save_agent_name(
    conn: &mut SqliteConnection,
    board: &str,
    id: &str,
    name: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO board_request_progress(board_id,id,agent_name) VALUES(?,?,?)")
        .bind(board)
        .bind(id)
        .bind(name)
        .execute(conn)
        .await?;
    Ok(())
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Progress {
    Working,
    Completed,
    Failed,
    DeliveryUnconfirmed,
    Acknowledged,
}

pub(crate) async fn update_progress(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
    progress: Progress,
) -> Result<()> {
    let row = recipient_row(conn, principal, board, id).await?;
    let state = match progress {
        Progress::Working => "working",
        Progress::Completed => "completed",
        Progress::Failed => "failed",
        Progress::DeliveryUnconfirmed => "delivery_unconfirmed",
        Progress::Acknowledged => "acknowledged",
    };
    if row.acknowledged_at.is_some() {
        return if matches!(progress, Progress::Acknowledged) || row.state.as_deref() == Some(state)
        {
            Ok(())
        } else {
            Err(StoreError::Conflict)
        };
    }
    // A dispatcher timeout cannot undo an explicit start from the recipient.
    if matches!(progress, Progress::DeliveryUnconfirmed) && row.state.as_deref() == Some("working")
    {
        return Ok(());
    }
    // A legacy ack closes the receipt without claiming the work succeeded.
    sqlx::query(
        "INSERT INTO board_request_progress(board_id,id,state) VALUES(?,?,?)
                 ON CONFLICT(board_id,id) DO UPDATE SET state=excluded.state",
    )
    .bind(board)
    .bind(id)
    .bind((!matches!(progress, Progress::Acknowledged)).then_some(state))
    .execute(&mut *conn)
    .await?;
    if matches!(progress, Progress::Working | Progress::DeliveryUnconfirmed) {
        return Ok(());
    }
    sqlx::query(
        "UPDATE board_requests SET acknowledged_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE board_id=? AND id=?",
    )
    .bind(board)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM board_requests WHERE sequence IN (
            SELECT sequence FROM board_requests WHERE board_id=? AND acknowledged_at IS NOT NULL
            ORDER BY acknowledged_at DESC, sequence DESC LIMIT -1 OFFSET ?
         )",
    )
    .bind(board)
    .bind(ACKNOWLEDGED_HISTORY)
    .execute(conn)
    .await?;
    Ok(())
}

pub(crate) async fn pending(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
) -> Result<bool> {
    Ok(recipient_row(conn, principal, board, id)
        .await?
        .acknowledged_at
        .is_none())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn saved_context_expands_selected_frames_groups_and_artifact_marks() {
        let objects: Vec<Object> = serde_json::from_value(json!([
            {"id":"frame","kind":"frame","x":100,"y":100,"w":300,"h":300},
            {"id":"preview","kind":"artifact","x":10,"y":10,"w":80,"h":80,"frame":"frame","group":"controls","review":Uuid::new_v4()},
            {"id":"bound-mark","kind":"rect","x":1,"y":1,"w":10,"h":10,"anchor":"preview"},
            {"id":"loose-mark","kind":"rect","x":120,"y":130,"w":10,"h":10},
            {"id":"visible-child","kind":"note","x":180,"y":190,"w":10,"h":10,"frame":"frame"},
            {"id":"frame-edge","kind":"connection","x":0,"y":0,"w":0,"h":0,"from":"preview","to":"visible-child"},
            {"id":"outgoing-edge","kind":"connection","x":0,"y":0,"w":0,"h":0,"from":"visible-child","to":"outside"},
            {"id":"group-note","kind":"note","x":500,"y":510,"w":10,"h":10,"group":"controls"},
            {"id":"hidden-group","kind":"artifact","x":510,"y":520,"w":10,"h":10,"group":"controls","review":Uuid::new_v4()},
            {"id":"hidden-child","kind":"artifact","x":1,"y":1,"w":10,"h":10,"frame":"frame","review":Uuid::new_v4()},
            {"id":"outside","kind":"rect","x":550,"y":560,"w":10,"h":10}
        ])).unwrap();
        let visible = objects
            .iter()
            .filter(|item| !item.id.starts_with("hidden-"))
            .map(|item| item.id.clone())
            .collect();
        let input = |id: &str| {
            serde_json::from_value::<Input>(json!({
                "attempt":Uuid::new_v4(),
                "version":1,
                "selection":[id]
            }))
            .unwrap()
        };
        let ids = |input: Input| {
            capture(&input, &objects, &visible)
                .unwrap()
                .into_iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            ids(input("frame")),
            [
                "frame",
                "preview",
                "bound-mark",
                "visible-child",
                "frame-edge"
            ]
        );
        assert_eq!(
            ids(input("group-note")),
            ["frame", "preview", "bound-mark", "loose-mark", "group-note"]
        );
        assert_eq!(ids(input("bound-mark")), ["frame", "preview", "bound-mark"]);
        assert!(matches!(
            capture(&input("hidden-group"), &objects, &visible),
            Err(StoreError::NotFound)
        ));
    }
}
