use super::{
    ArtifactRole, Kind, Message, Mutation, Object, Principal, Result, Route, StoreError, access,
    authorize, coordinate, identifier, mutate, objects, valid_revision, visible_objects,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{AnyConnection, FromRow};
use std::collections::{BTreeSet, HashMap, HashSet};
use uuid::Uuid;

const MAX_SELECTION: usize = 64;
const MAX_PENDING: i64 = 64;
const MAX_CONTEXT_BYTES: usize = 512 * 1024;
const ACKNOWLEDGED_HISTORY: i64 = 32;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Region {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) w: f64,
    pub(crate) h: f64,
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

    fn contains(self, point: Point) -> bool {
        (self.x..=self.x + self.w).contains(&point.x)
            && (self.y..=self.y + self.h).contains(&point.y)
    }

    fn cover(self, other: Self) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        let w = (self.x + self.w).max(other.x + other.w) - x;
        let h = (self.y + self.h).max(other.y + other.h) - y;
        Self { x, y, w, h }
    }

    // Distance from the center relative to the outline grown by `gap`: 1 is on it.
    fn port_factor(self, target: Waypoint, item: &Object, gap: f64) -> f64 {
        let center = self.center();
        let target = rotate(target, center, -item.angle.unwrap_or_default());
        let (dx, dy) = ((target.0 - center.0).abs(), (target.1 - center.1).abs());
        let (half_w, half_h) = ((self.w / 2.0).max(1.0), (self.h / 2.0).max(1.0));
        match item.kind {
            Kind::Diamond => {
                (dx / half_w + dy / half_h) / (1.0 + gap * (1.0 / half_w).hypot(1.0 / half_h))
            }
            Kind::Ellipse => (dx / (half_w + gap)).hypot(dy / (half_h + gap)),
            _ => (dx / (half_w + gap)).max(dy / (half_h + gap)),
        }
    }

    fn port(self, target: Waypoint, item: &Object, gap: f64) -> Waypoint {
        let (x, y) = self.center();
        let factor = self.port_factor(target, item, gap);
        if factor == 0.0 {
            (x, y)
        } else {
            (x + (target.0 - x) / factor, y + (target.1 - y) / factor)
        }
    }

    // Leave air between a docked end and the outline. Close to the other end
    // the gap shrinks, so a short edge never turns around.
    fn spaced_port(
        self,
        aim: Waypoint,
        item: &Object,
        gap: f64,
        edge: Waypoint,
        opposite: Waypoint,
    ) -> Waypoint {
        let center = self.center();
        let (dx, dy) = (opposite.0 - edge.0, opposite.1 - edge.1);
        if dx * (edge.0 - center.0) + dy * (edge.1 - center.1) <= 0.0 {
            return edge;
        }
        let spaced = self.port(aim, item, gap);
        let length = (spaced.0 - edge.0).hypot(spaced.1 - edge.1);
        let t = if length > 0.0 {
            (dx.hypot(dy) / 4.0 / length).min(1.0)
        } else {
            0.0
        };
        (
            edge.0 + t * (spaced.0 - edge.0),
            edge.1 + t * (spaced.1 - edge.1),
        )
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct ReviewThread {
    review: Uuid,
    thread: Uuid,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Point {
    x: f64,
    y: f64,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Discussion {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    point: Option<Point>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Input {
    #[serde(skip_serializing_if = "Option::is_none")]
    review_thread: Option<ReviewThread>,
    #[serde(skip_serializing_if = "Option::is_none")]
    discussion: Option<Discussion>,
    pub(crate) attempt: Uuid,
    version: i64,
    #[serde(default)]
    selection: Vec<String>,
    region: Option<Region>,
    pub(crate) agent_session: Option<Uuid>,
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    observed_context: Option<String>,
}

fn valid_selection(version: i64, selection: &[String], region: Option<Region>) -> bool {
    version > 0
        && selection.len() <= MAX_SELECTION
        && selection.len() == selection.iter().collect::<HashSet<_>>().len()
        && selection.iter().all(|id| identifier(id))
        && (!selection.is_empty() || region.is_some())
        && region.is_none_or(Region::valid)
}

impl Input {
    fn valid(&self) -> bool {
        valid_selection(self.version, &self.selection, self.region)
            && self.observed_context.as_deref().is_none_or(valid_revision)
            && self.discussion.as_ref().is_none_or(|discussion| {
                self.review_thread.is_none()
                    && self.observed_context.is_some()
                    && self.message.as_ref().is_some_and(|message| {
                        !message.trim().is_empty() && message.chars().count() <= 1000
                    })
                    && discussion.name.len() <= 160
                    && !discussion.name.chars().any(char::is_control)
                    && discussion
                        .point
                        .is_none_or(|point| coordinate(point.x) && coordinate(point.y))
            })
            && self.message.as_ref().is_none_or(|message| {
                message.chars().count() <= 2000
                    && !message.chars().any(|character| {
                        character.is_control() && !matches!(character, '\n' | '\r' | '\t')
                    })
            })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ContextInput {
    version: i64,
    context_key: String,
    selection: Vec<String>,
    region: Option<Region>,
}

#[derive(Serialize)]
pub(crate) struct Context {
    key: String,
    revisions: Vec<(String, String)>,
}

#[derive(Serialize)]
pub(crate) struct Receipt {
    #[serde(skip_serializing_if = "Option::is_none")]
    canvas_thread: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review_thread: Option<ReviewThread>,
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
        conn: &mut AnyConnection,
        board: &str,
        input: Input,
        viewer: &str,
    ) -> Result<Receipt> {
        let sender_name = match self.sender.as_str() {
            "" => None,
            TAILNET_SENDER => Some("Tailnet guest".to_owned()),
            user => {
                sqlx::query_scalar("SELECT display_name FROM hosted_users WHERE id=$1")
                    .bind(user)
                    .fetch_optional(&mut *conn)
                    .await?
            }
        };
        let canvas_thread = if input.discussion.is_some() {
            Some(
                sqlx::query_scalar(
                    "SELECT thread_id FROM board_request_discussions WHERE board_id=$1 AND id=$2",
                )
                .bind(board)
                .bind(&self.id)
                .fetch_one(conn)
                .await?,
            )
        } else {
            None
        };
        Ok(Receipt {
            canvas_thread,
            review_thread: input.review_thread,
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

async fn record_shared_author(
    conn: &mut AnyConnection,
    board: &str,
    id: &str,
    author: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO board_request_authors(board_id,id,browser_key_hash) VALUES($1,$2,$3)")
        .bind(board)
        .bind(id)
        .bind(author)
        .execute(conn)
        .await?;
    Ok(())
}

type Visibility = HashMap<String, bool>;

async fn can_read(
    conn: &mut AnyConnection,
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
    conn: &mut AnyConnection,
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

#[derive(Default)]
pub(crate) struct SendAuthority {
    pub(crate) shared_role: Option<ArtifactRole>,
    pub(crate) browser_author: Option<String>,
}

fn discussion_attempt_key(
    sender: Option<&Principal>,
    shared: bool,
    shared_author: Option<&str>,
    attempt: Uuid,
) -> String {
    let mut hash = Sha256::new();
    hash.update(sender_account(sender, shared));
    hash.update([0]);
    if shared {
        hash.update(shared_author.unwrap_or_default());
    }
    hash.update(attempt.as_bytes());
    format!("{:x}", hash.finalize())
}

pub(crate) enum Retry {
    Live(Box<Receipt>),
    Pruned,
}

pub(crate) async fn retry(
    conn: &mut AnyConnection,
    sender: Option<&Principal>,
    shared: bool,
    board: &str,
    input: &Input,
    shared_author: Option<&str>,
) -> Result<Option<Retry>> {
    let row: Option<Row> = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state FROM board_requests
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=$1 AND sender=$2 AND attempt=$3",
    )
    .bind(board)
    .bind(sender_account(sender, shared))
    .bind(input.attempt.to_string())
    .fetch_optional(&mut *conn)
    .await?;
    let attempt_key = discussion_attempt_key(sender, shared, shared_author, input.attempt);
    let discussion: Option<String> = sqlx::query_scalar(
        "SELECT id FROM board_request_discussions WHERE board_id=$1 AND attempt_key=$2",
    )
    .bind(board)
    .bind(attempt_key)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return if discussion.is_some() {
            Ok(Some(Retry::Pruned))
        } else {
            Ok(None)
        };
    };
    if shared {
        let author: Option<String> = sqlx::query_scalar(
            "SELECT browser_key_hash FROM board_request_authors WHERE board_id=$1 AND id=$2",
        )
        .bind(board)
        .bind(&row.id)
        .fetch_optional(&mut *conn)
        .await?;
        if author.as_deref() != shared_author {
            return Err(StoreError::Forbidden);
        }
    }
    let stored: Input = serde_json::from_str(&row.input)?;
    if stored.discussion.is_some() && discussion.as_deref() != Some(&row.id) {
        return Err(StoreError::NotFound);
    }
    if !can_read(conn, sender, &row.reviews, &mut Visibility::new()).await? {
        return Err(StoreError::NotFound);
    }
    if *input != stored {
        return Err(StoreError::Conflict);
    }
    Ok(Some(Retry::Live(Box::new(
        row.receipt(conn, board, stored, sender_account(sender, shared))
            .await?,
    ))))
}

async fn attach_revisions(conn: &mut AnyConnection, captured: &mut [Object]) -> Result<()> {
    let mut revisions = HashMap::<&str, String>::new();
    for item in captured {
        if let Some(review) = item.review.as_deref() {
            let revision = match revisions.get(review) {
                Some(revision) => revision.clone(),
                None => {
                    let revision: String =
                        sqlx::query_scalar("SELECT revision FROM registrations WHERE review=$1")
                            .bind(review)
                            .fetch_one(&mut *conn)
                            .await?;
                    revisions.insert(review, revision.clone());
                    revision
                }
            };
            item.revision = Some(revision);
        }
    }
    Ok(())
}

fn context_key(
    board: &str,
    selection: &[String],
    region: Option<Region>,
    captured: &str,
) -> std::result::Result<String, serde_json::Error> {
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(&(board, selection, region))?);
    hash.update(captured);
    Ok(format!("{:x}", hash.finalize()))
}

pub(crate) async fn context(
    conn: &mut AnyConnection,
    sender: Option<&Principal>,
    board: &str,
    input: ContextInput,
) -> std::result::Result<Context, SendError> {
    if !valid_selection(input.version, &input.selection, input.region) {
        return Err(StoreError::Invalid.into());
    }
    let snapshot = super::snapshot(conn, sender, board).await?;
    if input.version != snapshot.summary.version || input.context_key != snapshot.context_key {
        return Err(StoreError::Stale.into());
    }
    let mut captured = capture(&input.selection, input.region, snapshot.objects.iter())?;
    attach_revisions(conn, &mut captured).await?;
    let serialized = serde_json::to_string(&captured)?;
    if serialized.len() > MAX_CONTEXT_BYTES {
        return Err(SendError::ContextTooLarge);
    }
    Ok(Context {
        key: context_key(board, &input.selection, input.region, &serialized)?,
        revisions: captured
            .into_iter()
            .filter(|item| item.review.is_some())
            .filter_map(|item| Some((item.id, item.revision?)))
            .collect(),
    })
}

pub(crate) async fn send(
    conn: &mut AnyConnection,
    sender: Option<&Principal>,
    authority: SendAuthority,
    recipient: Option<&Principal>,
    board: &str,
    input: Input,
) -> std::result::Result<Receipt, SendError> {
    if !input.valid() {
        return Err(StoreError::Invalid.into());
    }
    let shared = authority.shared_role.is_some();
    if input.discussion.is_some() && shared && authority.browser_author.is_none() {
        return Err(StoreError::Forbidden.into());
    }
    let version: i64 = sqlx::query_scalar("SELECT version FROM boards WHERE id=$1")
        .bind(board)
        .fetch_one(&mut *conn)
        .await?;
    if version < input.version || (version != input.version && input.observed_context.is_none()) {
        return Err(StoreError::Stale.into());
    }
    let all = objects(conn, board).await?;
    let visible = visible_objects(conn, sender, &all).await?;
    let mut captured = capture(
        &input.selection,
        input.region,
        all.iter().filter(|item| visible.contains(&item.id)),
    )?;
    if let Some(source) = &input.review_thread {
        let review = source.review.to_string();
        if input.region.is_some()
            || input.selection.len() != 1
            || !captured.iter().any(|item| {
                item.id == input.selection[0] && item.review.as_deref() == Some(review.as_str())
            })
        {
            return Err(StoreError::Invalid.into());
        }
        let exists: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE review=$1 AND thread=$2)",
        )
        .bind(&review)
        .bind(source.thread.to_string())
        .fetch_one(&mut *conn)
        .await?
        .0;
        if !exists {
            return Err(StoreError::Stale.into());
        }
    }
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
    attach_revisions(conn, &mut captured).await?;
    let serialized = serde_json::to_string(&captured)?;
    if let Some(observed) = &input.observed_context
        && *observed != context_key(board, &input.selection, input.region, &serialized)?
    {
        return Err(StoreError::Stale.into());
    }
    if serialized.len() > MAX_CONTEXT_BYTES {
        return Err(SendError::ContextTooLarge);
    }
    let pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM board_requests WHERE board_id=$1 AND acknowledged_at IS NULL",
    )
    .bind(board)
    .fetch_one(&mut *conn)
    .await?;
    if pending >= MAX_PENDING && (sender.is_none() || !evict_revoked_request(conn, board).await?) {
        return Err(SendError::Full);
    }
    let id = Uuid::new_v4().to_string();
    let thread_id = if let Some(discussion) = &input.discussion {
        let message = Message {
            id: Some(input.attempt.to_string()),
            name: discussion.name.clone(),
            text: input
                .message
                .as_deref()
                .ok_or(StoreError::Invalid)?
                .to_owned(),
            deleted: false,
            agent: false,
        };
        let thread = discussion_thread(&input, discussion, &captured, message)?;
        let thread_id = thread.id.clone();
        mutate(
            conn,
            sender,
            board,
            Mutation {
                imported: false,
                browser_author: authority.browser_author.clone(),
                local_management: false,
                agent_allowed: false,
                version,
                background: None,
                put: vec![thread],
                remove: vec![],
            },
            authority.shared_role,
        )
        .await?;
        Some(thread_id)
    } else {
        input
            .review_thread
            .as_ref()
            .map(|source| source.thread.to_string())
    };
    // Both native comments and HTML handoffs can be retried after the receipt
    // has left the bounded history. Keep the attempt marker with the board.
    if let Some(thread_id) = thread_id {
        let attempt_key = discussion_attempt_key(
            sender,
            shared,
            authority.browser_author.as_deref(),
            input.attempt,
        );
        sqlx::query(
            "INSERT INTO board_request_discussions(board_id,id,attempt_key,thread_id) VALUES($1,$2,$3,$4)",
        )
        .bind(board)
        .bind(&id)
        .bind(attempt_key)
        .bind(thread_id)
        .execute(&mut *conn)
        .await?;
    }
    let row: Row = sqlx::query_as(
        "INSERT INTO board_requests(board_id,id,attempt,sender,recipient,agent_session,input,objects,reviews)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,sender,input,reviews,created_at,acknowledged_at",
    )
    .bind(board)
    .bind(id)
    .bind(input.attempt.to_string())
    .bind(sender_account(sender, shared))
    .bind(account(recipient))
    .bind(input.agent_session.map(|id| id.to_string()))
    .bind(serde_json::to_string(&input)?)
    .bind(serialized)
    .bind(reviews)
    .fetch_one(&mut *conn)
    .await?;
    if shared && let Some(author) = authority.browser_author {
        record_shared_author(conn, board, &row.id, &author).await?;
    }
    Ok(row
        .receipt(conn, board, input, sender_account(sender, shared))
        .await?)
}

fn discussion_thread(
    input: &Input,
    discussion: &Discussion,
    captured: &[Object],
    message: Message,
) -> Result<Object> {
    let objects: HashMap<_, _> = captured
        .iter()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let target = match input.selection.as_slice() {
        [id] => objects.get(id.as_str()).copied(),
        _ => None,
    };
    if let Some(mut thread) = target.filter(|item| item.kind == Kind::Thread).cloned() {
        if discussion.point.is_some() {
            return Err(StoreError::Invalid);
        }
        thread
            .messages
            .as_mut()
            .ok_or(StoreError::Invalid)?
            .push(message);
        return Ok(thread);
    }
    let (x, y) = if let Some(target) = target {
        let origin = world_bounds(target, &objects);
        let visible = visible_bounds(target, &objects);
        if let Some(point) = discussion.point {
            if !visible.is_some_and(|bounds| {
                bounds.contains(Point {
                    x: origin.x + point.x,
                    y: origin.y + point.y,
                })
            }) {
                return Err(StoreError::Invalid);
            }
            (point.x, point.y)
        } else {
            let (x, y) = visible.unwrap_or_else(|| bounds(target, &objects)).center();
            (x - origin.x, y - origin.y)
        }
    } else if let Some(point) = discussion.point {
        if !input.region.is_some_and(|region| region.contains(point)) {
            return Err(StoreError::Invalid);
        }
        (point.x, point.y)
    } else {
        let region = input.region.or_else(|| {
            input
                .selection
                .iter()
                .map(|id| {
                    let item = objects[id.as_str()];
                    visible_bounds(item, &objects).unwrap_or_else(|| bounds(item, &objects))
                })
                .reduce(Region::cover)
        });
        region.ok_or(StoreError::Invalid)?.center()
    };
    Ok(Object {
        id: Uuid::new_v4().to_string(),
        kind: Kind::Thread,
        x,
        y,
        w: 24.0,
        h: 24.0,
        anchor: target.map(|item| item.id.clone()),
        revision: target.and_then(|item| item.revision.clone()),
        messages: Some(vec![message]),
        review: None,
        board: None,
        cover: false,
        image: None,
        text: None,
        created_at: None,
        points: None,
        fixed_segments: None,
        bend: None,
        color: None,
        filled: None,
        dashed: None,
        stroke: None,
        font_size: None,
        slide_order: None,
        slide_skip: None,
        slide_template: None,
        slide_no_download: None,
        reveal_step: None,
        from: None,
        to: None,
        from_port: None,
        to_port: None,
        frame: None,
        group: None,
        groups: None,
        resolved: None,
        style: None,
        angle: None,
        flip_x: None,
        flip_y: None,
        locked: None,
        closed: None,
        layer: None,
        pressures: None,
        crop: None,
        pie: None,
        link: None,
    })
}

// Keep offline recipients' work through credential rotation. Reclaim one slot
// only under queue pressure and only after the recipient loses an account grant.
async fn evict_revoked_request(conn: &mut AnyConnection, board: &str) -> Result<bool> {
    let deleted = sqlx::query(
        "DELETE FROM board_requests WHERE sequence=(
             SELECT r.sequence FROM board_requests r
             WHERE r.board_id=$1 AND r.acknowledged_at IS NULL AND r.recipient<>''
             AND (NOT EXISTS (
                    SELECT 1 FROM board_account_grants WHERE board_id=r.board_id AND user_id=r.recipient
                  ) OR EXISTS (
                    SELECT 1 FROM json_each(r.reviews) dependency WHERE NOT EXISTS (
                        SELECT 1 FROM artifact_effective_grants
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
    selection: &[String],
    region: Option<Region>,
    visible: impl Iterator<Item = &'a Object> + Clone,
) -> Result<Vec<Object>> {
    let objects: HashMap<_, _> = visible
        .clone()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let mut roots = HashSet::new();
    let mut groups = HashSet::new();
    for id in selection {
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
        let areas = region.iter().chain(artifacts.iter().filter(|_| overlay));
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
    Ok(visible
        .filter(|item| included.contains(item.id.as_str()))
        .cloned()
        .collect())
}

fn rotate(point: (f64, f64), origin: (f64, f64), angle: f64) -> (f64, f64) {
    let dx = point.0 - origin.0;
    let dy = point.1 - origin.1;
    let (sin, cos) = angle.sin_cos();
    (
        origin.0 + dx * cos - dy * sin,
        origin.1 + dx * sin + dy * cos,
    )
}

fn fixed_port(bounds: Region, object: &Object, [x, y]: [f64; 2]) -> (f64, f64) {
    let x = if object.flip_x == Some(true) {
        1.0 - x
    } else {
        x
    };
    let y = if object.flip_y == Some(true) {
        1.0 - y
    } else {
        y
    };
    rotate(
        (bounds.x + x * bounds.w, bounds.y + y * bounds.h),
        bounds.center(),
        object.angle.unwrap_or_default(),
    )
}

fn point_region(point: (f64, f64)) -> Region {
    Region {
        x: point.0,
        y: point.1,
        w: 0.0,
        h: 0.0,
    }
}

const ELBOW_CLEARANCE: f64 = 14.0;
type Waypoint = (f64, f64);

fn rotated_region(region: Region, angle: f64) -> Region {
    if angle == 0.0 {
        return region;
    }
    let center = region.center();
    [
        (region.x, region.y),
        (region.x + region.w, region.y),
        (region.x + region.w, region.y + region.h),
        (region.x, region.y + region.h),
    ]
    .into_iter()
    .map(|point| point_region(rotate(point, center, angle)))
    .reduce(Region::cover)
    .unwrap()
}

fn inside_region((x, y): Waypoint, region: Region) -> bool {
    x > region.x && x < region.x + region.w && y > region.y && y < region.y + region.h
}

fn crosses_region(a: Waypoint, b: Waypoint, obstacle: Region) -> bool {
    if a.0 == b.0 {
        a.0 > obstacle.x
            && a.0 < obstacle.x + obstacle.w
            && a.1.min(b.1) < obstacle.y + obstacle.h
            && a.1.max(b.1) > obstacle.y
    } else {
        a.1 > obstacle.y
            && a.1 < obstacle.y + obstacle.h
            && a.0.min(b.0) < obstacle.x + obstacle.w
            && a.0.max(b.0) > obstacle.x
    }
}

fn compact_route(points: impl IntoIterator<Item = Waypoint>) -> Vec<Waypoint> {
    let mut result: Vec<Waypoint> = Vec::new();
    for point in points {
        if result.last() == Some(&point) {
            continue;
        }
        let n = result.len();
        if n >= 2 {
            let earlier = result[n - 2];
            let previous = result[n - 1];
            if (earlier.0 == previous.0
                && previous.0 == point.0
                && (previous.1 - earlier.1) * (point.1 - previous.1) >= 0.0)
                || (earlier.1 == previous.1
                    && previous.1 == point.1
                    && (previous.0 - earlier.0) * (point.0 - previous.0) >= 0.0)
            {
                result[n - 1] = point;
                continue;
            }
        }
        result.push(point);
    }
    result
}

fn grid_detour(
    a: Waypoint,
    b: Waypoint,
    xs: &[f64],
    ys: &[f64],
    obstacles: &[Region],
) -> Option<Vec<Waypoint>> {
    let mut columns = xs.to_vec();
    let mut rows = ys.to_vec();
    columns.sort_by(f64::total_cmp);
    columns.dedup();
    rows.sort_by(f64::total_cmp);
    rows.dedup();
    let width = columns.len();
    let size = width * rows.len();
    if size > 16384 {
        return None;
    }
    let index_of = |point: Waypoint| {
        rows.iter().position(|y| *y == point.1).unwrap() * width
            + columns.iter().position(|x| *x == point.0).unwrap()
    };
    let point_at = |index: usize| (columns[index % width], rows[index / width]);
    let start = index_of(a);
    let finish = index_of(b);
    let unseen = usize::MAX;
    let mut parents = vec![unseen; size];
    parents[start] = start;
    let mut queue = std::collections::VecDeque::from([start]);
    while let Some(current) = queue.pop_front() {
        if parents[finish] != unseen {
            break;
        }
        let column = current % width;
        let row = current / width;
        let neighbors = [
            (column + 1 < width).then_some(current + 1),
            (column > 0).then(|| current - 1),
            (row + 1 < rows.len()).then_some(current + width),
            (row > 0).then(|| current - width),
        ];
        let first = point_at(current);
        for next in neighbors.into_iter().flatten() {
            if parents[next] != unseen {
                continue;
            }
            let last = point_at(next);
            if obstacles.iter().any(|obstacle| {
                inside_region(last, *obstacle) || crosses_region(first, last, *obstacle)
            }) {
                continue;
            }
            parents[next] = current;
            queue.push_back(next);
        }
    }
    if parents[finish] == unseen {
        return None;
    }
    let mut result = vec![point_at(finish)];
    let mut current = finish;
    while current != start {
        current = parents[current];
        result.push(point_at(current));
    }
    result.reverse();
    Some(compact_route(result))
}

fn elbow_between(a: Waypoint, b: Waypoint, all: &[Region]) -> Vec<Waypoint> {
    let padding = (b.0 - a.0).hypot(b.1 - a.1).clamp(40.0, 512.0);
    let search = Region {
        x: a.0.min(b.0) - padding,
        y: a.1.min(b.1) - padding,
        w: (a.0 - b.0).abs() + 2.0 * padding,
        h: (a.1 - b.1).abs() + 2.0 * padding,
    };
    let obstacles: Vec<_> = all
        .iter()
        .copied()
        .filter(|bounds| {
            search.intersection(*bounds).is_some()
                && !inside_region(a, *bounds)
                && !inside_region(b, *bounds)
        })
        .collect();
    let mut xs = vec![(a.0 + b.0) / 2.0, a.0, b.0];
    let mut ys = vec![(a.1 + b.1) / 2.0, a.1, b.1];
    let mut x_edges: Vec<_> = obstacles
        .iter()
        .flat_map(|bounds| [bounds.x, bounds.x + bounds.w])
        .collect();
    let mut y_edges: Vec<_> = obstacles
        .iter()
        .flat_map(|bounds| [bounds.y, bounds.y + bounds.h])
        .collect();
    x_edges.sort_by(f64::total_cmp);
    y_edges.sort_by(f64::total_cmp);
    xs.extend(x_edges);
    ys.extend(y_edges);
    let mut best: Option<Vec<Waypoint>> = None;
    let mut score = f64::INFINITY;
    fn consider(
        candidate: &[Waypoint],
        obstacles: &[Region],
        best: &mut Option<Vec<Waypoint>>,
        score: &mut f64,
    ) {
        let route = compact_route(candidate.iter().copied());
        let mut length = 0.0;
        for pair in route.windows(2) {
            let start = pair[0];
            let end = pair[1];
            if obstacles
                .iter()
                .any(|bounds| crosses_region(start, end, *bounds))
            {
                return;
            }
            length += (start.0 - end.0).abs() + (start.1 - end.1).abs();
        }
        let cost = length + route.len().saturating_sub(2) as f64 * 8.0;
        if cost < *score {
            *score = cost;
            *best = Some(route);
        }
    }
    if a.0 == b.0 || a.1 == b.1 {
        consider(&[a, b], &obstacles, &mut best, &mut score);
    }
    for x in &xs {
        consider(
            &[a, (*x, a.1), (*x, b.1), b],
            &obstacles,
            &mut best,
            &mut score,
        );
    }
    for y in &ys {
        consider(
            &[a, (a.0, *y), (b.0, *y), b],
            &obstacles,
            &mut best,
            &mut score,
        );
    }
    if best.is_none() && !obstacles.is_empty() {
        let extremes_x = [
            xs.iter().copied().reduce(f64::min).unwrap(),
            xs.iter().copied().reduce(f64::max).unwrap(),
        ];
        let extremes_y = [
            ys.iter().copied().reduce(f64::min).unwrap(),
            ys.iter().copied().reduce(f64::max).unwrap(),
        ];
        for x in extremes_x {
            for y in extremes_y {
                consider(
                    &[a, (x, a.1), (x, y), (b.0, y), b],
                    &obstacles,
                    &mut best,
                    &mut score,
                );
                consider(
                    &[a, (a.0, y), (x, y), (x, b.1), b],
                    &obstacles,
                    &mut best,
                    &mut score,
                );
            }
        }
    }
    best.or_else(|| grid_detour(a, b, &xs, &ys, &obstacles))
        .unwrap_or_else(|| compact_route([a, (xs[0], a.1), (xs[0], b.1), b]))
}

fn stub(point: Waypoint, target: Option<(Region, &Object)>) -> Waypoint {
    let Some((bounds, _)) = target else {
        return point;
    };
    let center = bounds.center();
    let dx = point.0 - center.0;
    let dy = point.1 - center.1;
    if dx.abs() / bounds.w.max(1.0) >= dy.abs() / bounds.h.max(1.0) {
        (
            point.0
                + if dx >= 0.0 {
                    ELBOW_CLEARANCE
                } else {
                    -ELBOW_CLEARANCE
                },
            point.1,
        )
    } else {
        (
            point.0,
            point.1
                + if dy >= 0.0 {
                    ELBOW_CLEARANCE
                } else {
                    -ELBOW_CLEARANCE
                },
        )
    }
}

fn elbow_route(
    points: &[Waypoint],
    item: &Object,
    from: Option<(Region, &Object)>,
    to: Option<(Region, &Object)>,
    objects: &HashMap<&str, &Object>,
) -> Vec<Waypoint> {
    // Keep this route selection in sync with geometry.ts. Captures use the
    // exact same deterministic corridor and fixed endpoint positions.
    let obstacles: Vec<_> = objects
        .values()
        .filter(|object| {
            object.id != item.id
                && item.from.as_ref() != Some(&object.id)
                && item.to.as_ref() != Some(&object.id)
                && matches!(
                    object.kind,
                    Kind::Artifact
                        | Kind::Canvas
                        | Kind::Image
                        | Kind::Embed
                        | Kind::Note
                        | Kind::Text
                        | Kind::Rect
                        | Kind::Ellipse
                        | Kind::Diamond
                        | Kind::Draw
                )
        })
        .map(|object| {
            let bounds = rotated_region(
                world_bounds(object, objects),
                object.angle.unwrap_or_default(),
            );
            Region {
                x: bounds.x - ELBOW_CLEARANCE,
                y: bounds.y - ELBOW_CLEARANCE,
                w: bounds.w + 2.0 * ELBOW_CLEARANCE,
                h: bounds.h + 2.0 * ELBOW_CLEARANCE,
            }
        })
        .collect();
    let first = points[0];
    let last = *points.last().unwrap();
    let mut waypoints = points.to_vec();
    waypoints[0] = stub(first, from);
    *waypoints.last_mut().unwrap() = stub(last, to);
    let mut result = vec![first];
    for (index, pair) in waypoints.windows(2).enumerate() {
        if item
            .fixed_segments
            .as_ref()
            .is_some_and(|segments| segments.contains(&index))
            && ((pair[0].0 - pair[1].0).abs() < 1e-7 || (pair[0].1 - pair[1].1).abs() < 1e-7)
        {
            result.extend_from_slice(pair);
        } else {
            result.extend(elbow_between(pair[0], pair[1], &obstacles));
        }
    }
    result.push(last);
    result.dedup();
    result
}

fn edge_targets<'a>(
    item: &Object,
    objects: &HashMap<&str, &'a Object>,
) -> (Option<(Region, &'a Object)>, Option<(Region, &'a Object)>) {
    let target = |id: Option<&str>| {
        let object = objects.get(id?)?;
        Some((world_bounds(object, objects), *object))
    };
    let from = target(item.from.as_deref());
    let to = target(item.to.as_deref());
    (from, to)
}

// Keep bent edges in sync with geometry.ts. A bend is the distance from the
// chord of a two-point edge to the middle of its curve.
fn line_bend(item: &Object) -> f64 {
    let curved = item.style.as_ref().and_then(|style| style.route) == Some(Route::Curved);
    if !curved
        || !matches!(item.kind, Kind::Arrow | Kind::Connection)
        || item.points.as_ref().is_some_and(|points| points.len() > 2)
    {
        return 0.0;
    }
    let mirrored = (item.flip_x == Some(true)) != (item.flip_y == Some(true));
    item.bend.unwrap_or_default() * if mirrored { -1.0 } else { 1.0 }
}

fn bow_point(a: Waypoint, b: Waypoint, bend: f64, t: f64) -> Waypoint {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx.hypot(dy);
    let length = if length > 0.0 { length } else { 1.0 };
    let offset = 4.0 * t * (1.0 - t) * bend;
    (
        a.0 + t * dx - offset * dy / length,
        a.1 + t * dy + offset * dx / length,
    )
}

fn bent_ends(
    a: Waypoint,
    b: Waypoint,
    bend: f64,
    gap: f64,
    start: Option<(Region, &Object)>,
    end: Option<(Region, &Object)>,
) -> Vec<Waypoint> {
    let leaves = |(bounds, object): (Region, &Object), room: f64, reverse: bool| {
        let outside = |t: f64| {
            let point = bow_point(a, b, bend, if reverse { 1.0 - t } else { t });
            bounds.port_factor(point, object, room) >= 1.0
        };
        for i in 1..=64 {
            let mut high = f64::from(i) / 64.0;
            if !outside(high) {
                continue;
            }
            let mut low = f64::from(i - 1) / 64.0;
            for _ in 0..16 {
                let middle = (low + high) / 2.0;
                if outside(middle) {
                    high = middle;
                } else {
                    low = middle;
                }
            }
            return high;
        }
        1.0
    };
    for room in [gap, 0.0] {
        let first = start.map_or(0.0, |target| leaves(target, room, false));
        let last = end.map_or(1.0, |target| 1.0 - leaves(target, room, true));
        if first < last {
            return vec![bow_point(a, b, bend, first), bow_point(a, b, bend, last)];
        }
    }
    vec![a, b]
}

fn line_vertices(
    item: &Object,
    objects: &HashMap<&str, &Object>,
    from: Option<(Region, &Object)>,
    to: Option<(Region, &Object)>,
) -> Vec<Waypoint> {
    let region = world_bounds(item, objects);
    let center = region.center();
    let angle = item.angle.unwrap_or_default();
    let fallback = [[0.0, 0.0], [region.w, region.h]];
    let stored = item
        .points
        .as_deref()
        .filter(|points| points.len() >= 2)
        .unwrap_or(&fallback);
    let mut points: Vec<_> = stored
        .iter()
        .map(|[x, y]| {
            let x = if item.flip_x == Some(true) {
                region.w - x
            } else {
                *x
            };
            let y = if item.flip_y == Some(true) {
                region.h - y
            } else {
                *y
            };
            rotate((region.x + x, region.y + y), center, angle)
        })
        .collect();
    let last = points.len() - 1;
    let (a, b) = (points[0], points[last]);
    let fixed_start =
        from.and_then(|(bounds, start)| Some(fixed_port(bounds, start, item.from_port?)));
    let fixed_end = to.and_then(|(bounds, end)| Some(fixed_port(bounds, end, item.to_port?)));
    let gap = item.stroke.unwrap_or(2.5) / 2.0 + 5.0;
    let bend = line_bend(item);
    if bend != 0.0 {
        let tail = fixed_start.or(from.map(|(bounds, _)| bounds.center()));
        let tip = fixed_end.or(to.map(|(bounds, _)| bounds.center()));
        return bent_ends(
            tail.unwrap_or(a),
            tip.unwrap_or(b),
            bend,
            gap,
            from.filter(|_| fixed_start.is_none()),
            to.filter(|_| fixed_end.is_none()),
        );
    }
    let start_aim = if last > 1 {
        points[1]
    } else {
        to.map_or(b, |(bounds, _)| bounds.center())
    };
    let end_aim = if last > 1 {
        points[last - 1]
    } else {
        from.map_or(a, |(bounds, _)| bounds.center())
    };
    let start_edge = fixed_start
        .or(from.map(|(bounds, start)| bounds.port(start_aim, start, 0.0)))
        .unwrap_or(a);
    let end_edge = fixed_end
        .or(to.map(|(bounds, end)| bounds.port(end_aim, end, 0.0)))
        .unwrap_or(b);
    let (after_start, before_end) = if last > 1 {
        (points[1], points[last - 1])
    } else {
        (end_edge, start_edge)
    };
    points[0] = match from {
        Some((bounds, start)) if fixed_start.is_none() => {
            bounds.spaced_port(start_aim, start, gap, start_edge, after_start)
        }
        _ => start_edge,
    };
    points[last] = match to {
        Some((bounds, end)) if fixed_end.is_none() => {
            bounds.spaced_port(end_aim, end, gap, end_edge, before_end)
        }
        _ => end_edge,
    };
    points
}

fn bounds(item: &Object, objects: &HashMap<&str, &Object>) -> Region {
    if !matches!(item.kind, Kind::Line | Kind::Arrow | Kind::Connection) {
        return rotated_region(world_bounds(item, objects), item.angle.unwrap_or_default());
    }
    let (from, to) = edge_targets(item, objects);
    let mut points = line_vertices(item, objects, from, to);
    let last = points.len() - 1;
    // Curved routes use the same quadratic subdivision as the browser's geometry.
    if item.style.as_ref().and_then(|style| style.route) == Some(Route::Elbow) {
        points = elbow_route(&points, item, from, to, objects);
    } else if line_bend(item) != 0.0 {
        let bend = line_bend(item);
        points = (0..=24)
            .map(|i| bow_point(points[0], points[last], bend, f64::from(i) / 24.0))
            .collect();
    } else if item.style.as_ref().and_then(|style| style.route) == Some(Route::Curved) && last > 1 {
        let mut sampled = vec![points[0]];
        for i in 1..last {
            let p = points[i];
            let next = points[i + 1];
            let stop = if i == last - 1 {
                next
            } else {
                ((p.0 + next.0) / 2.0, (p.1 + next.1) / 2.0)
            };
            let start = *sampled.last().unwrap();
            for n in 1..=12 {
                let t = f64::from(n) / 12.0;
                let u = 1.0 - t;
                sampled.push((
                    u * u * start.0 + 2.0 * u * t * p.0 + t * t * stop.0,
                    u * u * start.1 + 2.0 * u * t * p.1 + t * t * stop.1,
                ));
            }
        }
        points = sampled;
    }
    points
        .into_iter()
        .map(point_region)
        .reduce(Region::cover)
        .unwrap()
}

pub(crate) fn geometry(
    item: &Object,
    objects: &HashMap<&str, &Object>,
) -> (Region, Option<Region>) {
    let bounds = bounds(item, objects);
    (bounds, clip_bounds(item, bounds, objects))
}

pub(crate) fn detach_arrow(
    item: &Object,
    objects: &HashMap<&str, &Object>,
    removed: &HashSet<String>,
) -> Option<Object> {
    if item.kind != Kind::Arrow {
        return None;
    }
    let from = item
        .from
        .as_ref()
        .filter(|id| !removed.contains(*id))
        .cloned();
    let to = item
        .to
        .as_ref()
        .filter(|id| !removed.contains(*id))
        .cloned();
    if from == item.from && to == item.to {
        return None;
    }
    let (start, stop) = edge_targets(item, objects);
    let points = line_vertices(item, objects, start, stop);
    let bounds = points
        .iter()
        .copied()
        .map(point_region)
        .reduce(Region::cover)
        .unwrap();
    let world = world_bounds(item, objects);
    let mut detached = item.clone();
    detached.bend = Some(line_bend(item)).filter(|bend| *bend != 0.0);
    detached.x = bounds.x - (world.x - item.x);
    detached.y = bounds.y - (world.y - item.y);
    detached.w = bounds.w;
    detached.h = bounds.h;
    detached.angle = None;
    detached.flip_x = None;
    detached.flip_y = None;
    detached.from = from;
    detached.to = to;
    if detached.from.is_none() {
        detached.from_port = None;
    }
    if detached.to.is_none() {
        detached.to_port = None;
    }
    detached.points = Some(
        points
            .into_iter()
            .map(|(x, y)| [x - bounds.x, y - bounds.y])
            .collect(),
    );
    Some(detached)
}

fn visible_bounds(item: &Object, objects: &HashMap<&str, &Object>) -> Option<Region> {
    clip_bounds(item, bounds(item, objects), objects)
}

fn clip_bounds(item: &Object, bounds: Region, objects: &HashMap<&str, &Object>) -> Option<Region> {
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
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
) -> Result<Vec<Receipt>> {
    authorize(conn, principal, board).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state,agent_name FROM board_requests
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=$1 AND (sender=$2 OR recipient=$3)
         ORDER BY acknowledged_at IS NOT NULL, acknowledged_at DESC, sequence",
    )
    .bind(board)
    .bind(account(principal))
    .bind(account(principal))
    .fetch_all(&mut *conn)
    .await?;
    receipts(conn, principal, board, account(principal), rows).await
}

pub(crate) async fn list_mine(
    conn: &mut AnyConnection,
    board: &str,
    author: &str,
) -> Result<Vec<Receipt>> {
    let rows = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state,agent_name FROM board_requests
         JOIN board_request_authors USING(board_id,id)
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=$1 AND sender=$2 AND browser_key_hash=$3
         ORDER BY acknowledged_at IS NOT NULL, acknowledged_at DESC, sequence",
    )
    .bind(board)
    .bind(TAILNET_SENDER)
    .bind(author)
    .fetch_all(&mut *conn)
    .await?;
    receipts(conn, None, board, TAILNET_SENDER, rows).await
}

async fn receipts(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
    viewer: &str,
    rows: Vec<Row>,
) -> Result<Vec<Receipt>> {
    let mut result = Vec::new();
    let mut cache = Visibility::new();
    for row in rows {
        if can_read(conn, principal, &row.reviews, &mut cache).await? {
            let mut input: Input = serde_json::from_str(&row.input)?;
            let preview = input
                .message
                .take()
                .map(|text| text.chars().take(180).collect());
            let mut receipt = row.receipt(conn, board, input, viewer).await?;
            receipt.message_preview = preview;
            result.push(receipt);
        }
    }
    Ok(result)
}

pub(crate) async fn next(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
    agent_session: Option<Uuid>,
    include_default: bool,
) -> Result<Option<Event>> {
    authorize(conn, principal, board).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at FROM board_requests
         WHERE board_id=$1 AND recipient=$2 AND acknowledged_at IS NULL
         AND (agent_session IS NOT DISTINCT FROM $3 OR ($4 AND agent_session IS NULL)) ORDER BY sequence",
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
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
) -> Result<Row> {
    authorize(conn, principal, board).await?;
    let row: Row = sqlx::query_as(
        "SELECT id,sender,input,reviews,created_at,acknowledged_at,state,agent_name FROM board_requests
         LEFT JOIN board_request_progress USING(board_id,id)
         WHERE board_id=$1 AND id=$2 AND recipient=$3",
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
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
) -> Result<Details> {
    let row = recipient_row(conn, principal, board, id).await?;
    let captured: String =
        sqlx::query_scalar("SELECT objects FROM board_requests WHERE board_id=$1 AND id=$2")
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
    conn: &mut AnyConnection,
    board: &str,
    id: &str,
    name: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO board_request_progress(board_id,id,agent_name) VALUES($1,$2,$3)")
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

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Delivery {
    Claimed,
    Paused,
    Changed,
}

pub(crate) async fn claim_delivery(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
    id: &str,
    session: Uuid,
) -> Result<Delivery> {
    let head = next(conn, principal, board, Some(session), true).await?;
    if !head.is_some_and(|head| head.id == id) {
        return Ok(Delivery::Changed);
    }
    let row = recipient_row(conn, principal, board, id).await?;
    if row.state.is_some() {
        return Ok(Delivery::Paused);
    }
    // Commit before invoking Codex. A crash or lost reply after this write leaves
    // the request recoverable without submitting the same work twice.
    let marker = sqlx::query(
        "INSERT INTO board_request_delivery(board_id,id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    )
    .bind(board)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    if marker.rows_affected() == 1 {
        Ok(Delivery::Claimed)
    } else {
        update_progress(conn, principal, board, id, Progress::DeliveryUnconfirmed).await?;
        Ok(Delivery::Paused)
    }
}

pub(crate) async fn update_progress(
    conn: &mut AnyConnection,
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
        "INSERT INTO board_request_progress(board_id,id,state) VALUES($1,$2,$3)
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
         WHERE board_id=$1 AND id=$2",
    )
    .bind(board)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM board_requests WHERE sequence IN (
            SELECT sequence FROM board_requests WHERE board_id=$1 AND acknowledged_at IS NOT NULL
            ORDER BY acknowledged_at DESC, sequence DESC LIMIT 9223372036854775807 OFFSET $2
         )",
    )
    .bind(board)
    .bind(ACKNOWLEDGED_HISTORY)
    .execute(conn)
    .await?;
    Ok(())
}

pub(crate) async fn pending(
    conn: &mut AnyConnection,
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
    #[test]
    fn capture_follows_a_bent_arrow_between_docked_objects() {
        let object = |value| serde_json::from_value::<Object>(value).unwrap();
        let left =
            object(serde_json::json!({"id":"left","kind":"rect","x":0,"y":0,"w":100,"h":100}));
        let right =
            object(serde_json::json!({"id":"right","kind":"rect","x":300,"y":0,"w":100,"h":100}));
        let arrow = object(serde_json::json!({
            "id":"arrow","kind":"arrow","x":50,"y":50,"w":300,"h":0,
            "from":"left","to":"right","bend":40,"style":{"route":"curved"}
        }));
        assert!(arrow.valid());
        let map = HashMap::from([("left", &left), ("right", &right), ("arrow", &arrow)]);
        let region = bounds(&arrow, &map);
        assert!(region.x > 105.0 && region.x < 107.0);
        assert!((region.x + region.w / 2.0 - 200.0).abs() < 0.01);
        assert!(region.y > 50.0 && region.y + region.h > 90.0);
        let removed = HashSet::from(["right".to_owned()]);
        assert_eq!(
            detach_arrow(&arrow, &map, &removed).unwrap().bend,
            Some(40.0)
        );
        let mut invalid = left.clone();
        invalid.bend = Some(4.0);
        assert!(!invalid.valid());
    }

    #[test]
    fn capture_retains_manually_fixed_elbow_segments() {
        let arrow: Object = serde_json::from_value(serde_json::json!({
            "id":"arrow","kind":"arrow","x":0,"y":0,"w":200,"h":10,
            "points":[[0,0],[40,10],[160,10],[200,0]],
            "fixed_segments":[1],"style":{"route":"elbow"}
        }))
        .unwrap();
        let obstacle: Object = serde_json::from_value(serde_json::json!({
            "id":"obstacle","kind":"rect","x":75,"y":-10,"w":50,"h":40
        }))
        .unwrap();
        let map = HashMap::from([("arrow", &arrow), ("obstacle", &obstacle)]);
        let (from, to) = edge_targets(&arrow, &map);
        let points = line_vertices(&arrow, &map, from, to);
        let route = elbow_route(&points, &arrow, from, to, &map);
        assert!(
            route
                .windows(2)
                .any(|pair| pair == [(40.0, 10.0), (160.0, 10.0)])
        );
        assert_eq!(
            bounds(&arrow, &map),
            Region {
                x: 0.0,
                y: 0.0,
                w: 200.0,
                h: 10.0
            }
        );
        assert!(arrow.valid());
        let mut invalid = arrow.clone();
        invalid.fixed_segments = Some(vec![0]);
        assert!(!invalid.valid());
        invalid.fixed_segments = Some(vec![1, 1]);
        assert!(!invalid.valid());
    }

    #[test]
    fn capture_bounds_follow_obstacle_avoiding_elbows() {
        let arrow: Object = serde_json::from_value(serde_json::json!({
            "id":"route", "kind":"arrow", "x":0, "y":0, "w":200, "h":0,
            "points":[[0,0],[200,0]], "style":{"route":"elbow"}
        }))
        .unwrap();
        let obstacle: Object = serde_json::from_value(serde_json::json!({
            "id":"obstacle", "kind":"rect", "x":70, "y":-20, "w":60, "h":40
        }))
        .unwrap();
        let objects = HashMap::from([("route", &arrow), ("obstacle", &obstacle)]);
        assert_eq!(
            bounds(&arrow, &objects),
            Region {
                x: 0.0,
                y: -34.0,
                w: 200.0,
                h: 34.0
            }
        );
    }

    use super::*;
    use crate::{portable, store::Store};
    use serde_json::json;
    use std::path::PathBuf;

    #[tokio::test]
    async fn html_handoff_attempt_survives_receipt_pruning() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let doc = portable::validate_html(
            b"<!doctype html><p data-scena-anchor='intro'>Welcome</p>".to_vec(),
            PathBuf::from("test.html"),
        )
        .unwrap();
        let (review, ..) = store.publish(doc, None, None).await.unwrap();
        let thread = store
            .comment(
                &review,
                &Uuid::new_v4().to_string(),
                "intro".into(),
                "Check this",
            )
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let board = super::super::create(
            &mut tx, None, serde_json::from_value(json!({
                "title":"Handoff",
                "objects":[{"id":"preview","kind":"artifact","x":0,"y":0,"w":100,"h":80,"review":review}]
            })).unwrap(),
        ).await.unwrap();
        let input = json!({"attempt":Uuid::new_v4(), "version":board.version, "selection":["preview"],
            "review_thread":{"review":review,"thread":thread.thread}});
        let receipt = send(
            &mut tx,
            None,
            SendAuthority::default(),
            None,
            &board.id,
            serde_json::from_value(input.clone()).unwrap(),
        )
        .await
        .unwrap();
        assert!(receipt.canvas_thread.is_none());
        let retry_input = serde_json::from_value(input).unwrap();
        assert!(matches!(
            retry(&mut tx, None, false, &board.id, &retry_input, None).await,
            Ok(Some(Retry::Live(_)))
        ));
        sqlx::query("DELETE FROM board_requests WHERE board_id=$1 AND id=$2")
            .bind(&board.id)
            .bind(&receipt.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        assert!(matches!(
            retry(&mut tx, None, false, &board.id, &retry_input, None).await,
            Ok(Some(Retry::Pruned))
        ));
    }

    #[tokio::test]
    async fn board_requests_revalidate_an_observed_area_inside_the_send_transaction() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let doc = |text: &str| {
            portable::validate_html(
                format!("<!doctype html><p>{text}</p>").into_bytes(),
                PathBuf::from("test.html"),
            )
            .unwrap()
        };
        let (review, original, _, _, _) = store.publish(doc("A"), None, None).await.unwrap();
        let (other, _, _, _, _) = store.publish(doc("Other"), None, None).await.unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let board = super::super::create(
            &mut tx,
            None,
            serde_json::from_value(json!({
                "title":"Review",
                "objects":[
                    {"id":"section","kind":"frame","x":0,"y":0,"w":300,"h":200},
                    {"id":"preview","kind":"artifact","x":10,"y":10,"w":100,"h":80,"review":review,"frame":"section"},
                    {"id":"other","kind":"artifact","x":500,"y":0,"w":100,"h":80,"review":other}
                ]
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let snapshot = super::super::snapshot(&mut tx, None, &board.id)
            .await
            .unwrap();
        let region = json!({"x":12,"y":12,"w":10,"h":10});
        let proof_input = |snapshot: &super::super::Snapshot| {
            serde_json::from_value(json!({
                "version":snapshot.summary.version,"context_key":snapshot.context_key,
                "selection":[],"region":region
            }))
            .unwrap()
        };
        let before = context(&mut tx, None, &board.id, proof_input(&snapshot))
            .await
            .unwrap();
        assert_eq!(before.revisions, [("preview".to_owned(), original.clone())]);
        tx.commit().await.unwrap();

        store
            .publish(doc("Other updated"), Some(&other), None)
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let version = snapshot.summary.version;
        let changed = super::super::mutate(
            &mut tx,
            None,
            &board.id,
            serde_json::from_value(json!({
                "version":version,
                "put":[{"id":"other","kind":"artifact","x":550,"y":0,"w":100,"h":80,"review":other}]
            }))
            .unwrap(),
            None,
        )
        .await
        .unwrap();
        let send_input = |version, attempt, proof: &str| {
            serde_json::from_value(json!({
                "version":version,"attempt":attempt,"observed_context":proof,
                "region":region,"message":"Remember A"
            }))
            .unwrap()
        };
        let attempt = Uuid::new_v4();
        let accepted = send(
            &mut tx,
            None,
            SendAuthority::default(),
            None,
            &board.id,
            send_input(version, attempt, &before.key),
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        store.publish(doc("B"), Some(&review), None).await.unwrap();
        let mut tx = store.access_tx().await.unwrap();
        // Publication does not advance the board version.
        assert!(matches!(
            send(
                &mut tx,
                None,
                SendAuthority::default(),
                None,
                &board.id,
                send_input(changed.summary.version, Uuid::new_v4(), &before.key)
            )
            .await,
            Err(SendError::Store(StoreError::Stale))
        ));
        let recovered = retry(
            &mut tx,
            None,
            false,
            &board.id,
            &send_input(version, attempt, &before.key),
            None,
        )
        .await
        .unwrap()
        .unwrap();
        let Retry::Live(recovered) = recovered else {
            panic!("missing live receipt")
        };
        assert_eq!(accepted.id, recovered.id);
        let details = show(&mut tx, None, &board.id, &accepted.id).await.unwrap();
        assert_eq!(details.objects.len(), 2);
        assert_eq!(
            details.objects[1].revision.as_deref(),
            Some(original.as_str())
        );

        let current = context(&mut tx, None, &board.id, proof_input(&changed))
            .await
            .unwrap();
        super::super::mutate(
            &mut tx,
            None,
            &board.id,
            serde_json::from_value(json!({
                "version":changed.summary.version,
                "put":[{"id":"section","kind":"frame","x":-200,"y":0,"w":300,"h":200}]
            }))
            .unwrap(),
            None,
        )
        .await
        .unwrap();
        assert!(matches!(
            send(
                &mut tx,
                None,
                SendAuthority::default(),
                None,
                &board.id,
                send_input(changed.summary.version, Uuid::new_v4(), &current.key)
            )
            .await,
            Err(SendError::Store(StoreError::Stale))
        ));
    }

    async fn discussion_input(
        conn: &mut AnyConnection,
        board: &str,
        selection: &[&str],
        region: Option<Region>,
        point: Option<Point>,
    ) -> serde_json::Value {
        let snapshot = super::super::snapshot(conn, None, board).await.unwrap();
        let version = snapshot.summary.version;
        let observed = context(
            conn,
            None,
            board,
            serde_json::from_value(json!({
                "version":version, "context_key":snapshot.context_key,
                "selection":selection, "region":region
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        json!({
            "attempt":Uuid::new_v4(), "version":version, "observed_context":observed.key,
            "selection":selection, "region":region, "message":"Please check this",
            "discussion":{"name":"Reviewer", "point":point}
        })
    }

    #[tokio::test]
    async fn combined_board_requests_create_and_reply_with_original_context() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let board = super::super::create(
            &mut tx,
            None,
            serde_json::from_value(json!({
                "title":"Discussion",
                "objects":[
                    {"id":"note","kind":"note","x":120,"y":60,"w":100,"h":80},
                    {"id":"draw","kind":"draw","x":250,"y":60,"w":42,"h":40,"points":[[0,0],[42,40]]}
                ]
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let board = &board.id;
        let author = format!("browser:{}", Uuid::new_v4());
        let second_author = format!("browser:{}", Uuid::new_v4());
        let guest = |author: &str| SendAuthority {
            shared_role: Some(ArtifactRole::Commenter),
            browser_author: Some(author.to_owned()),
        };
        let note_input = discussion_input(
            &mut tx,
            board,
            &["note"],
            None,
            Some(Point { x: 22.0, y: 29.0 }),
        )
        .await;
        let receipt = send(
            &mut tx,
            None,
            guest(&author),
            None,
            board,
            serde_json::from_value(note_input.clone()).unwrap(),
        )
        .await
        .unwrap();
        let note_thread = receipt.canvas_thread.as_deref().unwrap();
        let note = show(&mut tx, None, board, &receipt.id).await.unwrap();
        assert_eq!(
            note.objects
                .iter()
                .map(|object| object.id.as_str())
                .collect::<Vec<_>>(),
            ["note"]
        );
        assert_eq!(note.receipt.canvas_thread.as_deref(), Some(note_thread));
        assert_eq!(note.message.as_deref(), Some("Please check this"));
        assert_eq!(note.receipt.selection, ["note"]);
        assert_eq!(
            list(&mut tx, None, board).await.unwrap()[0]
                .canvas_thread
                .as_deref(),
            Some(note_thread)
        );
        let threads = objects(&mut tx, board).await.unwrap();
        let thread = threads
            .iter()
            .find(|object| object.id == note_thread)
            .unwrap();
        assert_eq!(
            (thread.x, thread.y, thread.anchor.as_deref()),
            (22.0, 29.0, Some("note"))
        );
        assert_eq!(
            thread.messages.as_ref().unwrap()[0].text,
            "Please check this"
        );

        let retry_input = serde_json::from_value(note_input.clone()).unwrap();
        let Some(Retry::Live(recovered)) =
            retry(&mut tx, None, true, board, &retry_input, Some(&author))
                .await
                .unwrap()
        else {
            panic!("missing live receipt")
        };
        assert_eq!(
            serde_json::to_value(&receipt).unwrap(),
            serde_json::to_value(recovered).unwrap()
        );
        assert!(matches!(
            retry(
                &mut tx,
                None,
                true,
                board,
                &retry_input,
                Some(&second_author)
            )
            .await,
            Err(StoreError::Forbidden)
        ));
        let mut changed = note_input.clone();
        changed["message"] = json!("Changed message");
        assert!(matches!(
            retry(
                &mut tx,
                None,
                true,
                board,
                &serde_json::from_value(changed).unwrap(),
                Some(&author)
            )
            .await,
            Err(StoreError::Conflict)
        ));

        let reply = discussion_input(&mut tx, board, &[note_thread], None, None).await;
        let reply = send(
            &mut tx,
            None,
            guest(&second_author),
            None,
            board,
            serde_json::from_value(reply).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(reply.canvas_thread.as_deref(), Some(note_thread));
        let reply_context = show(&mut tx, None, board, &reply.id).await.unwrap();
        let old_thread = reply_context
            .objects
            .iter()
            .find(|object| object.id == note_thread)
            .unwrap();
        assert_eq!(old_thread.messages.as_ref().unwrap().len(), 1);
        let threads = objects(&mut tx, board).await.unwrap();
        let thread = threads
            .iter()
            .find(|object| object.id == note_thread)
            .unwrap();
        assert_eq!(thread.messages.as_ref().unwrap().len(), 2);
        for (key, position) in [(&author, 0), (&second_author, 1)] {
            let rights =
                super::super::discussions::permissions(&mut tx, board, &threads, Some(key), false)
                    .await
                    .unwrap();
            assert_eq!(
                serde_json::to_value(&rights[note_thread]).unwrap(),
                json!({"messages":[position], "thread":false})
            );
        }

        let region = Region {
            x: -100.0,
            y: -150.0,
            w: 50.0,
            h: 50.0,
        };
        for (selection, region, anchor, position) in [
            (vec!["draw"], None, Some("draw"), (21.0, 20.0)),
            (vec!["note", "draw"], None, None, (206.0, 100.0)),
            (vec![], Some(region), None, (-75.0, -125.0)),
        ] {
            let payload = discussion_input(&mut tx, board, &selection, region, None).await;
            let request = send(
                &mut tx,
                None,
                guest(&author),
                None,
                board,
                serde_json::from_value(payload).unwrap(),
            )
            .await
            .unwrap();
            assert_eq!(request.region, region);
            let thread = objects(&mut tx, board)
                .await
                .unwrap()
                .into_iter()
                .find(|object| Some(&object.id) == request.canvas_thread.as_ref())
                .unwrap();
            assert_eq!((thread.x, thread.y), position);
            assert_eq!(thread.anchor.as_deref(), anchor);
        }

        // History pruning and object deletion must not permit another write.
        sqlx::query("DELETE FROM board_requests WHERE board_id=$1 AND id=$2")
            .bind(board)
            .bind(&receipt.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("DELETE FROM board_objects WHERE board_id=$1 AND id=$2")
            .bind(board)
            .bind(note_thread)
            .execute(&mut *tx)
            .await
            .unwrap();
        assert!(matches!(
            retry(&mut tx, None, true, board, &retry_input, Some(&author)).await,
            Ok(Some(Retry::Pruned))
        ));
        tx.commit().await.unwrap();
    }

    #[tokio::test]
    async fn combined_board_requests_reject_invalid_stale_and_forbidden_submissions() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let board = super::super::create(
            &mut tx,
            None,
            serde_json::from_value(json!({
                "title":"Discussion",
                "objects":[{"id":"note","kind":"note","x":10,"y":20,"w":30,"h":30}]
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let base = discussion_input(&mut tx, &board.id, &["note"], None, None).await;
        for (field, value) in [
            ("message", json!("  \n  ")),
            ("message", json!(null)),
            ("message", json!("a".repeat(1001))),
            ("observed_context", json!(null)),
            (
                "review_thread",
                json!({"review":Uuid::new_v4(),"thread":Uuid::new_v4()}),
            ),
            (
                "discussion",
                json!({"name":"Guest","point":{"x":31.0,"y":10.0}}),
            ),
        ] {
            let mut payload = base.clone();
            payload[field] = value;
            assert!(matches!(
                send(
                    &mut tx,
                    None,
                    SendAuthority::default(),
                    None,
                    &board.id,
                    serde_json::from_value(payload).unwrap()
                )
                .await,
                Err(SendError::Store(StoreError::Invalid))
            ));
        }
        let mut spoof = base.clone();
        spoof["discussion"]["thread"] = json!("other");
        assert!(serde_json::from_value::<Input>(spoof).is_err());
        let mut spoof = base.clone();
        spoof["canvas_thread"] = json!("other");
        assert!(serde_json::from_value::<Input>(spoof).is_err());

        let viewer = SendAuthority {
            shared_role: Some(ArtifactRole::Viewer),
            browser_author: Some("viewer".to_owned()),
        };
        assert!(matches!(
            send(
                &mut tx,
                None,
                viewer,
                None,
                &board.id,
                serde_json::from_value(base.clone()).unwrap()
            )
            .await,
            Err(SendError::Store(StoreError::Forbidden))
        ));
        let no_proof = SendAuthority {
            shared_role: Some(ArtifactRole::Commenter),
            ..Default::default()
        };
        assert!(matches!(
            send(
                &mut tx,
                None,
                no_proof,
                None,
                &board.id,
                serde_json::from_value(base.clone()).unwrap()
            )
            .await,
            Err(SendError::Store(StoreError::Forbidden))
        ));
        mutate(
            &mut tx,
            None,
            &board.id,
            serde_json::from_value(json!({
                "version":board.version,
                "put":[{"id":"note","kind":"note","x":30,"y":20,"w":30,"h":30}]
            }))
            .unwrap(),
            None,
        )
        .await
        .unwrap();
        assert!(matches!(
            send(
                &mut tx,
                None,
                SendAuthority::default(),
                None,
                &board.id,
                serde_json::from_value(base).unwrap()
            )
            .await,
            Err(SendError::Store(StoreError::Stale))
        ));
        assert_eq!(objects(&mut tx, &board.id).await.unwrap().len(), 1);
        assert!(list(&mut tx, None, &board.id).await.unwrap().is_empty());
        let markers: i64 = sqlx::query_scalar("SELECT count(*) FROM board_request_discussions")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(markers, 0);
    }

    #[tokio::test]
    async fn combined_board_requests_roll_back_the_comment_on_enqueue_failure() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let board = super::super::create(
            &mut tx,
            None,
            serde_json::from_value(json!({"title":"Rollback"})).unwrap(),
        )
        .await
        .unwrap();
        let region = Region {
            x: 0.0,
            y: 0.0,
            w: 40.0,
            h: 80.0,
        };
        let input = discussion_input(
            &mut tx,
            &board.id,
            &[],
            Some(region),
            Some(Point { x: 17.0, y: 29.0 }),
        )
        .await;
        tx.commit().await.unwrap();
        let mut tx = store.access_tx().await.unwrap();
        sqlx::query("CREATE TRIGGER reject_request BEFORE INSERT ON board_requests BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END")
            .execute(&mut *tx)
            .await.unwrap();
        assert!(
            send(
                &mut tx,
                None,
                SendAuthority::default(),
                None,
                &board.id,
                serde_json::from_value(input.clone()).unwrap()
            )
            .await
            .is_err()
        );
        tx.rollback().await.unwrap();

        let mut tx = store.access_tx().await.unwrap();
        let snapshot = super::super::snapshot(&mut tx, None, &board.id)
            .await
            .unwrap();
        assert_eq!(snapshot.summary.version, board.version);
        assert!(snapshot.objects.is_empty());
        assert!(list(&mut tx, None, &board.id).await.unwrap().is_empty());
        let input = serde_json::from_value(input).unwrap();
        assert!(
            retry(&mut tx, None, false, &board.id, &input, None)
                .await
                .unwrap()
                .is_none()
        );
        let receipt = send(
            &mut tx,
            None,
            SendAuthority::default(),
            None,
            &board.id,
            input,
        )
        .await
        .unwrap();
        let thread = objects(&mut tx, &board.id).await.unwrap().pop().unwrap();
        assert_eq!(receipt.canvas_thread.as_deref(), Some(thread.id.as_str()));
        assert_eq!((thread.x, thread.y), (17.0, 29.0));
        tx.commit().await.unwrap();
    }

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
        let visible = || {
            objects
                .iter()
                .filter(|item| !item.id.starts_with("hidden-"))
        };
        let ids = |id: &str| {
            capture(&[id.to_owned()], None, visible())
                .unwrap()
                .into_iter()
                .map(|item| item.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            ids("frame"),
            [
                "frame",
                "preview",
                "bound-mark",
                "visible-child",
                "frame-edge"
            ]
        );
        assert_eq!(
            ids("group-note"),
            ["frame", "preview", "bound-mark", "loose-mark", "group-note"]
        );
        assert_eq!(ids("bound-mark"), ["frame", "preview", "bound-mark"]);
        assert!(matches!(
            capture(&["hidden-group".to_owned()], None, visible()),
            Err(StoreError::NotFound)
        ));
    }
}
