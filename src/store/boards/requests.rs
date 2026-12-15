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
}

#[derive(Serialize)]
pub(crate) struct Details {
    #[serde(flatten)]
    receipt: Receipt,
    message: Option<String>,
    objects: Vec<Object>,
}

#[derive(Serialize)]
pub(crate) struct Event {
    schema_version: u8,
    request: String,
    agent_session: Option<Uuid>,
}

impl From<Receipt> for Event {
    fn from(receipt: Receipt) -> Self {
        Self {
            schema_version: receipt.schema_version,
            request: receipt.request,
            agent_session: receipt.agent_session,
        }
    }
}

#[derive(FromRow)]
struct Row {
    id: String,
    input: String,
    reviews: String,
    created_at: String,
    acknowledged_at: Option<String>,
}

impl Row {
    fn receipt(self, board: &str, input: Input) -> Receipt {
        Receipt {
            schema_version: 1,
            request: format!("{board}/{}", self.id),
            board: board.to_owned(),
            id: self.id,
            version: input.version,
            selection: input.selection,
            region: input.region,
            agent_session: input.agent_session,
            created_at: self.created_at,
            acknowledged_at: self.acknowledged_at,
        }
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
    board: &str,
    input: &Input,
) -> Result<Option<Receipt>> {
    let row: Option<Row> = sqlx::query_as(
        "SELECT id,input,reviews,created_at,acknowledged_at FROM board_requests
         WHERE board_id=? AND sender=? AND attempt=?",
    )
    .bind(board)
    .bind(account(sender))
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
    Ok(Some(row.receipt(board, stored)))
}

pub(crate) async fn send(
    conn: &mut SqliteConnection,
    sender: Option<&Principal>,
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
    if pending >= MAX_PENDING {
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
         VALUES(?,?,?,?,?,?,?,?,?) RETURNING id,input,reviews,created_at,acknowledged_at",
    )
    .bind(board)
    .bind(Uuid::new_v4().to_string())
    .bind(input.attempt.to_string())
    .bind(account(sender))
    .bind(account(recipient))
    .bind(input.agent_session.map(|id| id.to_string()))
    .bind(serde_json::to_string(&input)?)
    .bind(captured)
    .bind(reviews)
    .fetch_one(conn)
    .await?;
    Ok(row.receipt(board, input))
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
    let mut selected: Vec<&str> = input.selection.iter().map(String::as_str).collect();
    if let Some(region) = input.region {
        selected.extend(
            objects
                .values()
                .filter(|item| {
                    visible_bounds(item, &objects)
                        .is_some_and(|bounds| region.intersection(bounds).is_some())
                })
                .map(|item| item.id.as_str()),
        );
    }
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
    let mut container = item.anchor.as_deref().or(item.frame.as_deref());
    while let Some(parent) = container.and_then(|id| objects.get(id)) {
        if parent.kind == Kind::Frame {
            return bounds.intersection(world_bounds(parent, objects));
        }
        container = parent.anchor.as_deref().or(parent.frame.as_deref());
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
    let mut anchor = item.anchor.as_deref().or(item.frame.as_deref());
    while let Some(parent) = anchor.and_then(|id| objects.get(id)) {
        region.x += parent.x;
        region.y += parent.y;
        anchor = parent.anchor.as_deref().or(parent.frame.as_deref());
    }
    region
}

pub(crate) async fn list(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
) -> Result<Vec<Receipt>> {
    authorize(conn, principal, board).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id,input,reviews,created_at,acknowledged_at FROM board_requests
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
            let input = serde_json::from_str(&row.input)?;
            result.push(row.receipt(board, input));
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
) -> Result<Option<Receipt>> {
    authorize(conn, principal, board).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id,input,reviews,created_at,acknowledged_at FROM board_requests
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
            let input = serde_json::from_str(&row.input)?;
            return Ok(Some(row.receipt(board, input)));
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
        "SELECT id,input,reviews,created_at,acknowledged_at FROM board_requests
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
            .fetch_one(conn)
            .await?;
    let mut input: Input = serde_json::from_str(&row.input)?;
    let message = input.message.take();
    Ok(Details {
        receipt: row.receipt(board, input),
        message,
        objects: serde_json::from_str(&captured)?,
    })
}

pub(crate) async fn acknowledge(
    conn: &mut SqliteConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
) -> Result<()> {
    let row = recipient_row(conn, principal, board, id).await?;
    if row.acknowledged_at.is_some() {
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
