pub(crate) mod deletion;
pub(crate) mod discussions;
pub(crate) mod requests;
pub(crate) mod sharing;

use super::{
    hosted_access::{self as access, ArtifactRole},
    hosted_auth::Principal,
    *,
};
use sqlx::FromRow;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fmt::Write,
};

pub(super) const SCHEMA: &str = include_str!("boards.sql");
pub(super) const SETTINGS_SCHEMA: &str = include_str!("board-settings.sql");
pub(super) const SLIDE_SCHEMA: &str = include_str!("slide-publications.sql");
pub(crate) const MAX_OBJECTS: usize = 4096;
pub(crate) const MAX_CONTENT_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_MUTATION_BYTES: usize = 20 * 1024 * 1024;

#[derive(Clone, FromRow, Serialize)]
pub(crate) struct Summary {
    pub(crate) id: String,
    title: String,
    pub(crate) version: i64,
    created_at: String,
    updated_at: String,
    #[sqlx(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    open_threads: Option<i64>,
    #[sqlx(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    total_threads: Option<i64>,
    #[sqlx(skip)]
    pub(crate) can_delete: bool,
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) created_by_me: Option<bool>,
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) organization: Option<CatalogOrganization>,
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    context_key: Option<String>,
}

impl Summary {
    // A grant change can hide a review without changing the board version.
    fn context_key(&self, reviews: &BTreeSet<&str>) -> Result<String> {
        use sha2::{Digest, Sha256};
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(&self.id, self.version, reviews))?)
        ))
    }
}

#[derive(Serialize)]
pub(crate) struct Snapshot {
    #[serde(flatten)]
    pub(crate) summary: Summary,
    pub(crate) organization_id: Option<String>,
    pub(crate) role: ArtifactRole,
    pub(crate) manage_access: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    cover_locked: bool,
    pub(crate) objects: Vec<Object>,
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<String>,
    pub(crate) context_key: String,
    pub(crate) screenshots: Vec<String>,
    #[serde(skip)]
    pub(crate) sharing_changed: bool,
}

impl Snapshot {
    // Match frame playback's parent traversal. Published frames exclude
    // skipped slides, templates, nested canvases and discussion pins.
    pub(crate) fn published_reviews(&self) -> HashSet<&str> {
        let objects: HashMap<_, _> = self
            .objects
            .iter()
            .filter(|object| !matches!(object.kind, Kind::Canvas | Kind::Thread))
            .map(|object| (object.id.as_str(), object))
            .collect();
        let mut reviews = HashSet::new();
        for object in objects.values() {
            let Some(review) = object.review.as_deref() else {
                continue;
            };
            let mut parent = object.anchor.as_deref().or(object.frame.as_deref());
            let mut visited = HashSet::new();
            while let Some(id) = parent {
                if !visited.insert(id) {
                    break;
                }
                let Some(container) = objects.get(id) else {
                    break;
                };
                if container.kind == Kind::Frame {
                    if container.slide_template != Some(true) && container.slide_skip != Some(true)
                    {
                        reviews.insert(review);
                    }
                    break;
                }
                parent = container.anchor.as_deref().or(container.frame.as_deref());
            }
        }
        reviews
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Create {
    #[serde(skip_serializing)]
    attempt: Option<Uuid>,
    title: String,
    #[serde(default)]
    automatic_title: bool,
    organization_id: Option<String>,
    background: Option<String>,
    #[serde(default)]
    objects: Vec<Object>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mutation {
    #[serde(skip)]
    imported: bool,
    #[serde(skip)]
    pub(crate) browser_author: Option<String>,
    #[serde(skip)]
    pub(crate) local_management: bool,
    #[serde(skip)]
    pub(crate) agent_allowed: bool,
    pub(crate) version: i64,
    background: Option<String>,
    #[serde(default)]
    put: Vec<Object>,
    #[serde(default)]
    remove: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Object {
    pub(crate) id: String,
    pub(crate) kind: Kind,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) review: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    cover: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    board: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    created_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    points: Option<Vec<[f64; 2]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fixed_segments: Option<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bend: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    filled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dashed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stroke: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_size: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    slide_order: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) slide_skip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) slide_template: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) slide_no_download: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reveal_step: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from_port: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_port: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    frame: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    groups: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    messages: Option<Vec<Message>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resolved: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    style: Option<ObjectStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    angle: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flip_x: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flip_y: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    closed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layer: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pressures: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    crop: Option<Crop>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pie: Option<Pie>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<String>,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Artifact,
    Canvas,
    Image,
    Embed,
    Frame,
    Note,
    Text,
    Draw,
    Rect,
    Ellipse,
    Diamond,
    Line,
    Arrow,
    Connection,
    Thread,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum Fill {
    Solid,
    Hachure,
    CrossHatch,
    Zigzag,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum StrokeStyle {
    Solid,
    Dashed,
    Dotted,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum MarkFont {
    Hand,
    Sans,
    Mono,
    Serif,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum VerticalAlign {
    Top,
    Middle,
    Bottom,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Pressure {
    Constant,
    Variable,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Route {
    Straight,
    Curved,
    Elbow,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Arrowhead {
    None,
    Arrow,
    Bar,
    Circle,
    CircleOutline,
    Triangle,
    TriangleOutline,
    Diamond,
    DiamondOutline,
    CardinalityOne,
    CardinalityMany,
    CardinalityOneOrMany,
    CardinalityExactlyOne,
    CardinalityZeroOrOne,
    CardinalityZeroOrMany,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct ObjectStyle {
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fill: Option<Fill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stroke_style: Option<StrokeStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    roughness: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    seed: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rounded: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font: Option<MarkFont>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    align: Option<TextAlign>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vertical_align: Option<VerticalAlign>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_resize: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pressure: Option<Pressure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    route: Option<Route>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_head: Option<Arrowhead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_head: Option<Arrowhead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label_position: Option<f64>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Crop {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Pie {
    start: f64,
    end: f64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Message {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    name: String,
    text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deleted: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    agent: bool,
}

pub(crate) fn identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(crate) fn coordinate(value: f64) -> bool {
    value.is_finite() && value.abs() <= 10_000_000.0
}

impl Object {
    fn links(&self) -> [Option<&str>; 4] {
        [
            self.anchor.as_deref(),
            self.frame.as_deref(),
            self.from.as_deref(),
            self.to.as_deref(),
        ]
    }

    fn references(&self) -> impl Iterator<Item = &str> {
        self.links().into_iter().flatten()
    }

    fn valid(&self) -> bool {
        if !identifier(&self.id)
            || self.board.is_some() != (self.kind == Kind::Canvas)
            || (self.cover && self.kind != Kind::Artifact)
            || ![self.x, self.y, self.w, self.h].into_iter().all(coordinate)
            || self.w < 0.0
            || self.h < 0.0
            || self.references().any(|id| !identifier(id) || id == self.id)
            || self
                .text
                .as_ref()
                .is_some_and(|text| text.len() > 16_384 || text.contains('\0'))
            || self
                .stroke
                .is_some_and(|stroke| !(0.5..=12.).contains(&stroke))
            || self
                .font_size
                .is_some_and(|size| !(8..=128).contains(&size))
            || self
                .slide_order
                .is_some_and(|order| self.kind != Kind::Frame || order > 512)
            || self.slide_skip.is_some() && self.kind != Kind::Frame
            || self.slide_template.is_some() && self.kind != Kind::Frame
            || self.slide_no_download.is_some() && self.kind != Kind::Frame
            || self.reveal_step.is_some_and(|step| {
                matches!(self.kind, Kind::Frame | Kind::Thread) || !(1..=512).contains(&step)
            })
            || self.color.as_ref().is_some_and(|color| !valid_color(color))
            || self.revision.as_ref().is_some_and(|revision| {
                revision.len() != 64 || !revision.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            || self.points.as_ref().is_some_and(|points| {
                points.len() > 2048 || !points.iter().flatten().copied().all(coordinate)
            })
        {
            return false;
        }
        let valid_review = match &self.review {
            Some(id) => self.kind == Kind::Artifact && Uuid::parse_str(id).is_ok(),
            None => self.kind != Kind::Artifact,
        };
        let valid_image = match &self.image {
            Some(digest) => {
                self.kind == Kind::Image
                    && digest.len() == 64
                    && digest
                        .bytes()
                        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            }
            None => self.kind != Kind::Image,
        };
        let valid_frame = if self.kind == Kind::Frame {
            self.anchor.is_none()
                && self.frame.is_none()
                && self.group.is_none()
                && self.w > 0.0
                && self.h > 0.0
                && self
                    .text
                    .as_ref()
                    .is_none_or(|title| title.len() <= 640 && !title.chars().any(char::is_control))
        } else {
            (self.frame.is_none()
                || self.anchor.is_none()
                    && self.from.is_none()
                    && self.to.is_none()
                    && !matches!(self.kind, Kind::Thread | Kind::Connection))
                && self.group.as_deref().is_none_or(|group| {
                    self.kind != Kind::Thread && identifier(group) && group != self.id
                })
        };
        let valid_endpoints = match self.kind {
            Kind::Connection => self.from.is_some() && self.to.is_some() && self.from != self.to,
            Kind::Arrow => true,
            _ => self.from.is_none() && self.to.is_none(),
        };
        let valid_thread = match self.kind {
            Kind::Thread => self.messages.as_ref().is_some_and(|messages| {
                let mut ids = HashSet::new();
                (1..=256).contains(&messages.len())
                    && messages.iter().all(|message| {
                        message
                            .id
                            .as_deref()
                            .is_none_or(|id| identifier(id) && ids.insert(id))
                            && message.name.len() <= 160
                            && !message.name.chars().any(char::is_control)
                            && if message.deleted {
                                message.text.is_empty()
                            } else {
                                !message.text.trim().is_empty()
                            }
                            && message.text.len() <= 4096
                            && !message.text.contains('\0')
                    })
            }),
            _ => self.messages.is_none() && self.resolved.is_none(),
        };
        let valid_groups = self.groups.as_ref().is_none_or(|groups| {
            let mut seen = HashSet::new();
            !matches!(self.kind, Kind::Frame | Kind::Thread)
                && !groups.is_empty()
                && groups.len() <= 32
                && groups
                    .iter()
                    .all(|group| identifier(group) && group != &self.id && seen.insert(group))
                && groups.last() == self.group.as_ref()
        });
        let valid_ports = [
            (self.from.as_ref(), self.from_port),
            (self.to.as_ref(), self.to_port),
        ]
        .iter()
        .all(|(reference, port)| {
            port.is_none_or(|port| {
                reference.is_some()
                    && port
                        .into_iter()
                        .all(|coordinate| (0.0..=1.0).contains(&coordinate))
            })
        });
        valid_groups
            && valid_ports
            && valid_review
            && valid_image
            && valid_frame
            && valid_endpoints
            && valid_thread
            && self.valid_appearance()
    }
    fn valid_appearance(&self) -> bool {
        let edge = matches!(self.kind, Kind::Line | Kind::Arrow | Kind::Connection);
        let transformable = !matches!(
            self.kind,
            Kind::Thread | Kind::Frame | Kind::Artifact | Kind::Canvas
        );
        self.created_at
            .is_none_or(|time| self.kind == Kind::Note && time <= 9_007_199_254_740_991)
            && self.angle.is_none_or(|angle| {
                transformable && (-std::f64::consts::TAU..=std::f64::consts::TAU).contains(&angle)
            })
            && (transformable || self.flip_x.is_none() && self.flip_y.is_none())
            && (self.closed.is_none() || matches!(self.kind, Kind::Line | Kind::Draw))
            && self.bend.is_none_or(|bend| {
                matches!(self.kind, Kind::Arrow | Kind::Connection) && coordinate(bend)
            })
            && self.fixed_segments.as_ref().is_none_or(|segments| {
                let mut seen = HashSet::new();
                edge && !segments.is_empty()
                    && self.points.as_ref().is_some_and(|points| {
                        points.len() >= 4
                            && segments.iter().all(|&index| {
                                index >= 1 && index <= points.len() - 3 && seen.insert(index)
                            })
                    })
            })
            && self.pressures.as_ref().is_none_or(|pressures| {
                self.kind == Kind::Draw
                    && self
                        .points
                        .as_ref()
                        .is_some_and(|points| points.len() == pressures.len())
                    && pressures
                        .iter()
                        .all(|pressure| (0.0..=1.0).contains(pressure))
            })
            && self.crop.as_ref().is_none_or(|crop| {
                self.kind == Kind::Image
                    && [crop.x, crop.y].iter().all(|v| (0.0..=1.0).contains(v))
                    && crop.w > 0.0
                    && crop.h > 0.0
                    && crop.x + crop.w <= 1.0
                    && crop.y + crop.h <= 1.0
            })
            && self.pie.as_ref().is_none_or(|pie| {
                self.kind == Kind::Ellipse
                    && [pie.start, pie.end].iter().all(|angle| {
                        (-std::f64::consts::TAU..=std::f64::consts::TAU).contains(angle)
                    })
            })
            && self
                .link
                .as_ref()
                .is_none_or(|link| valid_link(link, self.kind))
            && (self.kind != Kind::Embed || self.link.is_some())
            && self.style.as_ref().is_none_or(|style| {
                style.background.as_deref().is_none_or(valid_style_color)
                    && style.text_color.as_deref().is_none_or(valid_style_color)
                    && style.font_name.as_deref().is_none_or(|name| {
                        !name.trim().is_empty()
                            && name.chars().count() <= 80
                            && name.chars().all(|ch| {
                                ch.is_alphanumeric() || matches!(ch, ' ' | '.' | '-' | '_')
                            })
                    })
                    && style.roughness.is_none_or(|roughness| roughness <= 2)
                    && style
                        .opacity
                        .is_none_or(|opacity| (0.0..=100.0).contains(&opacity))
                    && (style.pressure.is_none() || self.kind == Kind::Draw)
                    && ((style.route.is_none()
                        && style.start_head.is_none()
                        && style.end_head.is_none()
                        && style.label_position.is_none())
                        || edge)
                    && style
                        .label_position
                        .is_none_or(|position| (0.0..=1.0).contains(&position))
            })
    }
}

fn valid_style_color(color: &str) -> bool {
    color == "transparent"
        || color.strip_prefix('#').is_some_and(|hex| {
            matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
}

fn valid_link(value: &str, kind: Kind) -> bool {
    value.len() <= 2048
        && !value.chars().any(char::is_control)
        && (kind != Kind::Embed && value.strip_prefix('#').is_some_and(identifier)
            || url::Url::parse(value).is_ok_and(|url| {
                matches!(url.scheme(), "http" | "https")
                    && url.host().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && !contains_scena_link_secret(&url)
            }))
}

// Navigation credentials must never enter a shared drawing snapshot or request.
fn contains_scena_link_secret(url: &url::Url) -> bool {
    let path = url.path().to_ascii_lowercase();
    let secret_fragment = url.fragment().is_some_and(|fragment| {
        fragment.len() == 64 && fragment.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    if path == "/" && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) {
        return secret_fragment;
    }
    if !["/boards/", "/reviews/", "/preview/", "/slides/"]
        .iter()
        .any(|prefix| path.starts_with(prefix))
    {
        return false;
    }
    secret_fragment
        || url.query_pairs().any(|(key, _)| {
            matches!(
                key.to_ascii_lowercase().as_str(),
                "token"
                    | "access_token"
                    | "credential"
                    | "grant"
                    | "reload"
                    | "connect"
                    | "proof"
                    | "key"
                    | "ticket"
                    | "remote"
                    | "pair"
                    | "submission"
            )
        })
}

fn valid_color(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'#' | b' ' | b'(' | b')' | b',' | b'.' | b'%' | b'-')
        })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct BoardAccess {
    pub(crate) role: ArtifactRole,
    pub(crate) manage: bool,
}

pub(crate) async fn authorize(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
) -> Result<BoardAccess> {
    if let Some(principal) = principal {
        access::human(conn, principal).await?;
        let grants: Vec<(String, i64)> = sqlx::query_as(
            "SELECT role, manage FROM board_account_grants WHERE board_id=$1 AND user_id=$2",
        )
        .bind(board)
        .bind(&principal.user_id)
        .fetch_all(conn)
        .await?;
        return Ok(BoardAccess {
            role: grants
                .iter()
                .map(|(role, _)| ArtifactRole::parse(role))
                .collect::<Result<Vec<_>>>()?
                .into_iter()
                .max()
                .ok_or(StoreError::NotFound)?,
            manage: grants.iter().any(|(_, manage)| *manage != 0),
        });
    }
    sqlx::query_scalar::<_, String>("SELECT id FROM boards WHERE id=$1")
        .bind(board)
        .fetch_one(conn)
        .await?;
    Ok(BoardAccess {
        role: ArtifactRole::Editor,
        manage: false,
    })
}

// SQLite projects JSON booleans as integers and PostgreSQL as text.
macro_rules! board_summary_query {
    ($($organization_columns:literal, $placements:literal, $board_filter:expr, $access_filter:literal)?) => {
        concat!(
            "SELECT b.id,b.title,b.version,b.created_at,b.updated_at,
                    COALESCE(t.total_threads,0) AS total_threads, COALESCE(t.open_threads,0) AS open_threads",
            $($organization_columns,)?
            " FROM boards b LEFT JOIN (
                  SELECT board_id, COUNT(*) FILTER (WHERE json_extract(object,'$.kind')='thread') AS total_threads,
                         COUNT(CASE WHEN CAST(json_extract(object,'$.resolved') AS TEXT) IN ('1','true')
                                    THEN NULL ELSE 1 END) FILTER (WHERE json_extract(object,'$.kind')='thread') AS open_threads",
            $($placements,)?
            " FROM board_objects WHERE json_extract(object,'$.kind') IN ('thread','artifact') ",
            $($board_filter,)?
            " GROUP BY board_id) t ON t.board_id=b.id ",
            $($access_filter,)?
            " ORDER BY b.updated_at DESC,b.id"
        )
    };
}

pub(crate) async fn list(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
) -> Result<Vec<Summary>> {
    if let Some(principal) = principal {
        access::human(conn, principal).await?;
        let rows = sqlx::query(board_summary_query!(
            ", t.placements,o.id AS organization_id,o.name AS organization_name,
               CASE WHEN b.id IN (SELECT resource FROM access_audit WHERE event='board_create' AND actor=$1)
                    THEN 1 ELSE 0 END AS created_by_me",
            ", string_agg(json_extract(object,'$.review'), ',') AS placements",
            include_str!("catalog-visible-objects.sql"),
            "LEFT JOIN hosted_organizations o ON o.id=b.org_id
             WHERE EXISTS(SELECT 1 FROM board_account_grants g WHERE g.board_id=b.id AND g.user_id=$1)"
        ))
        .bind(&principal.user_id)
        .fetch_all(&mut *conn)
        .await?;
        let managed: HashSet<String> =
            sqlx::query_scalar("SELECT board_id FROM board_grants WHERE user_id=$1 AND manage=1")
                .bind(&principal.user_id)
                .fetch_all(conn)
                .await?
                .into_iter()
                .collect();
        rows.iter()
            .map(|row| {
                let mut summary = Summary::from_row(row)?;
                // Only artifact UUIDs enter this aggregate. Match snapshot ordering and deduplication.
                let placements: Option<String> = row.try_get("placements")?;
                let visible = placements
                    .as_deref()
                    .unwrap_or_default()
                    .split_terminator(',')
                    .collect();
                summary.context_key = Some(summary.context_key(&visible)?);
                summary.can_delete = managed.contains(&summary.id);
                summary.created_by_me = Some(row.try_get::<i32, _>("created_by_me")? != 0);
                if let Some(id) = row.try_get("organization_id")? {
                    summary.organization = Some(CatalogOrganization {
                        id,
                        name: row.try_get("organization_name")?,
                    });
                }
                Ok(summary)
            })
            .collect()
    } else {
        let mut summaries: Vec<Summary> = sqlx::query_as(board_summary_query!())
            .fetch_all(conn)
            .await?;
        for summary in &mut summaries {
            summary.can_delete = true;
        }
        Ok(summaries)
    }
}

// Keep removed placements available for undo. A retained request, including
// an acknowledged one, still owns its original image until history pruning.
pub(crate) async fn prune_images(conn: &mut AnyConnection, board: &str) -> Result<u64> {
    Ok(sqlx::query(
        "DELETE FROM board_images WHERE board_id=$1 AND touched < unixepoch()-86400
         AND NOT EXISTS (SELECT 1 FROM board_objects WHERE board_id=board_images.board_id
             AND json_extract(object, '$.image')=board_images.digest)
         AND NOT EXISTS (SELECT 1 FROM board_requests AS r, json_each(r.objects) AS o
             WHERE r.board_id=board_images.board_id AND json_extract(o.value,'$.image')=board_images.digest)"
    ).bind(board).execute(conn).await?.rows_affected())
}

pub(crate) async fn rename(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    resource: deletion::Resource,
    id: &str,
    title: &str,
    local: bool,
) -> Result<()> {
    use deletion::Resource;
    let title = title.trim();
    if title.is_empty()
        || title.chars().any(char::is_control)
        || match resource {
            Resource::Board => title.len() > 200,
            Resource::Review => title.chars().count() > 160,
        }
    {
        return Err(StoreError::Invalid);
    }
    let query = match resource {
        Resource::Board => {
            let rights = authorize(conn, principal, id).await?;
            if let Some(p) = principal {
                if !rights.manage {
                    return Err(StoreError::Forbidden);
                }
                access::audit(conn, p, id, "board_rename", id).await?;
            }
            "UPDATE boards SET title=$1,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=$2"
        }
        Resource::Review => {
            if let Some(p) = principal {
                access::authorize(conn, p, id, access::Action::Manage).await?;
                access::audit(conn, p, id, "review_rename", id).await?;
            }
            // Local file refreshes must preserve a title explicitly chosen in the catalog.
            if local {
                "UPDATE registrations SET title=$1,manual_title=1,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE review=$2"
            } else {
                "UPDATE registrations SET title=$1,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE review=$2"
            }
        }
    };
    if sqlx::query(query)
        .bind(title)
        .bind(id)
        .execute(conn)
        .await?
        .rows_affected()
        == 0
    {
        return Err(StoreError::NotFound);
    }
    Ok(())
}

pub(crate) async fn create(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    input: Create,
) -> Result<Summary> {
    let title = input.title.trim();
    if title.is_empty()
        || title.contains('\0')
        || title.len() > 200
        || title.chars().any(char::is_control)
    {
        return Err(StoreError::Invalid);
    }
    let receipt = if let Some(attempt) = input.attempt {
        let receipt = catalog::Receipt::new("board", principal, attempt, &input)?;
        if let Some(id) = receipt.lookup(conn).await? {
            let access = authorize(conn, principal, &id).await?;
            return summary(conn, &id, principal.is_none() || access.manage).await;
        }
        Some(receipt)
    } else {
        None
    };
    let organization = match principal {
        Some(principal) => {
            access::human(conn, principal).await?;
            Some(
                access::select_organization(conn, principal, input.organization_id.as_deref())
                    .await?,
            )
        }
        None if input.organization_id.is_some() => return Err(StoreError::Invalid),
        None => None,
    };
    // Allocate names under the existing serialized write transaction. Only
    // consider boards the creator can see, including direct grants.
    let generated;
    let title = if input.automatic_title {
        if title != "Untitled canvas" {
            return Err(StoreError::Invalid);
        }
        let taken: HashSet<String> = list(conn, principal)
            .await?
            .into_iter()
            .map(|b| b.title)
            .collect();
        generated = (1..)
            .map(|n| {
                if n == 1 {
                    title.to_owned()
                } else {
                    format!("{title} {n}")
                }
            })
            .find(|name| !taken.contains(name))
            .expect("finite catalog");
        generated.as_str()
    } else {
        title
    };
    let board = Uuid::new_v4().to_string();
    let mut summary: Summary = sqlx::query_as(
        "INSERT INTO boards(id,title,org_id) VALUES($1,$2,$3) RETURNING id,title,version,created_at,updated_at",
    )
    .bind(&board)
    .bind(title)
    .bind(organization)
    .fetch_one(&mut *conn)
    .await?;
    if let Some(principal) = principal {
        grant(
            conn,
            &board,
            &principal.user_id,
            Some(ArtifactRole::Editor),
            true,
        )
        .await?;
        access::audit(conn, principal, &board, "board_create", &board).await?;
    }
    if let Some(receipt) = receipt {
        receipt.save(conn, &board).await?;
    }
    summary.can_delete = true;
    if input.objects.is_empty() && input.background.is_none() {
        return Ok(summary);
    }
    // Import the initial graph in the same transaction as its grants.
    let mutation = Mutation {
        version: 1,
        imported: true,
        browser_author: None,
        local_management: false,
        agent_allowed: false,
        put: input.objects,
        background: input.background,
        remove: vec![],
    };
    Ok(mutate(conn, principal, &board, mutation, None)
        .await?
        .summary)
}

async fn objects(conn: &mut AnyConnection, id: &str) -> Result<Vec<Object>> {
    let rows: Vec<String> =
        sqlx::query_scalar("SELECT object FROM board_objects WHERE board_id=$1 ORDER BY rowid")
            .bind(id)
            .fetch_all(conn)
            .await?;
    Ok(rows
        .iter()
        .map(|row| serde_json::from_str(row))
        .collect::<serde_json::Result<_>>()?)
}

struct ObjectAccess<'a> {
    id: &'a str,
    review: Option<&'a str>,
    links: [Option<&'a str>; 4],
}

async fn visible_objects(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    objects: &[Object],
) -> Result<HashSet<String>> {
    visible_ids(
        conn,
        principal,
        objects
            .iter()
            .map(|object| ObjectAccess {
                id: &object.id,
                review: object.review.as_deref(),
                links: object.links(),
            })
            .collect(),
    )
    .await
}

pub(crate) async fn visible_object_ids(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    board: &str,
) -> Result<HashSet<String>> {
    let Some(principal) = principal else {
        return Ok(
            sqlx::query_scalar("SELECT id FROM board_objects WHERE board_id=$1")
                .bind(board)
                .fetch_all(conn)
                .await?
                .into_iter()
                .collect(),
        );
    };
    // Presence and covers only need visibility metadata. A live human can view
    // a review with any account grant. Check all placements in one query.
    access::human(conn, principal).await?;
    // Skip deserializing geometry, images and discussion messages on this path.
    #[derive(sqlx::FromRow)]
    struct Row {
        id: String,
        hidden: crate::store::backend::Flag,
        anchor: Option<String>,
        frame: Option<String>,
        from_id: Option<String>,
        to_id: Option<String>,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, (json_extract(object, '$.review') IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM artifact_effective_grants g
                WHERE g.review=json_extract(o.object, '$.review') AND g.user_id=$2
            )) AS hidden,
            json_extract(object, '$.anchor') AS anchor, json_extract(object, '$.frame') AS frame,
            json_extract(object, '$.from') AS from_id, json_extract(object, '$.to') AS to_id
         FROM board_objects o WHERE board_id=$1",
    )
    .bind(board)
    .bind(&principal.user_id)
    .fetch_all(conn)
    .await?;
    let hidden = rows
        .iter()
        .filter(|row| row.hidden.0)
        .map(|row| row.id.as_str())
        .collect();
    let objects = rows
        .iter()
        .map(|row| ObjectAccess {
            id: &row.id,
            review: None,
            links: [
                row.anchor.as_deref(),
                row.frame.as_deref(),
                row.from_id.as_deref(),
                row.to_id.as_deref(),
            ],
        })
        .collect();
    Ok(visible_dependencies(objects, hidden))
}

async fn visible_ids(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    objects: Vec<ObjectAccess<'_>>,
) -> Result<HashSet<String>> {
    let mut hidden = HashSet::new();
    if let Some(principal) = principal {
        let mut visible_reviews = HashMap::new();
        for object in &objects {
            if let Some(review) = object.review {
                if !visible_reviews.contains_key(review) {
                    let visible = match access::authorize(
                        conn,
                        principal,
                        review,
                        access::Action::View,
                    )
                    .await
                    {
                        Ok(_) => true,
                        Err(StoreError::NotFound | StoreError::Forbidden) => false,
                        Err(error) => return Err(error),
                    };
                    visible_reviews.insert(review, visible);
                }
                if !visible_reviews[review] {
                    hidden.insert(object.id);
                }
            }
        }
    }
    Ok(visible_dependencies(objects, hidden))
}

fn visible_dependencies<'a>(
    objects: Vec<ObjectAccess<'a>>,
    mut hidden: HashSet<&'a str>,
) -> HashSet<String> {
    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::new();
    for object in &objects {
        for reference in object.links.into_iter().flatten() {
            dependents.entry(reference).or_default().push(object.id);
        }
    }
    let mut pending: Vec<_> = hidden.iter().copied().collect();
    while let Some(id) = pending.pop() {
        if let Some(items) = dependents.get(id) {
            for &dependent in items {
                if hidden.insert(dependent) {
                    pending.push(dependent);
                }
            }
        }
    }
    objects
        .into_iter()
        .filter(|object| !hidden.contains(object.id))
        .map(|object| object.id.to_owned())
        .collect()
}

#[derive(Serialize)]
pub(crate) struct Cover {
    title: String,
    review: Option<String>,
    revision: Option<String>,
    can_delete: bool,
}

pub(crate) async fn cover(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    id: &str,
) -> Result<Cover> {
    let rights = authorize(conn, principal, id).await?;
    let title = sqlx::query_scalar("SELECT title FROM boards WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    // Apply the same transitive visibility rules as the board, without loading
    // its discussions, geometry or nested boards. Only true flags are stored.
    let visible = if principal.is_some() {
        Some(visible_object_ids(conn, principal, id).await?)
    } else {
        None
    };
    let candidates: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT o.id, r.review, r.revision FROM board_objects o
         JOIN registrations r ON r.review=json_extract(o.object,'$.review')
         WHERE o.board_id=$1 AND json_extract(o.object,'$.kind')='artifact'
         ORDER BY (json_extract(o.object,'$.cover') IS NOT NULL) DESC, o.rowid",
    )
    .bind(id)
    .fetch_all(conn)
    .await?;
    let (review, revision) = candidates
        .into_iter()
        .find(|(id, _, _)| visible.as_ref().is_none_or(|ids| ids.contains(id)))
        .map(|(_, review, revision)| (review, revision))
        .unzip();
    Ok(Cover {
        title,
        review,
        revision,
        can_delete: principal.is_none() || rights.manage,
    })
}

async fn summary(conn: &mut AnyConnection, id: &str, can_delete: bool) -> Result<Summary> {
    let mut summary: Summary =
        sqlx::query_as("SELECT id,title,version,created_at,updated_at FROM boards WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
    summary.can_delete = can_delete;
    Ok(summary)
}

pub(crate) async fn snapshot(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    id: &str,
) -> Result<Snapshot> {
    let access = authorize(conn, principal, id).await?;
    let summary = summary(conn, id, principal.is_none() || access.manage).await?;
    let objects = objects(conn, id).await?;
    let visible = visible_objects(conn, principal, &objects).await?;
    let cover_locked = access.role == ArtifactRole::Editor
        && objects
            .iter()
            .any(|object| object.cover && !visible.contains(&object.id));
    let objects: Vec<_> = objects
        .into_iter()
        .filter(|object| visible.contains(&object.id))
        .collect();
    let reviews: BTreeSet<_> = objects.iter().filter_map(|o| o.review.as_deref()).collect();
    let context_key = summary.context_key(&reviews)?;
    let mut screenshots = Vec::new();
    for (object, source) in sqlx::query_as::<_, (String, String)>(
        "SELECT object_id,reviews FROM board_context WHERE board_id=$1",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?
    {
        let dependencies: Vec<String> = serde_json::from_str(&source)?;
        if visible.contains(&object) && dependencies.iter().all(|r| reviews.contains(r.as_str())) {
            screenshots.push(object);
        }
    }
    let organization_id = if principal.is_some() {
        sqlx::query_scalar("SELECT org_id FROM boards WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *conn)
            .await?
    } else {
        None
    };
    let background: Option<String> =
        sqlx::query_scalar("SELECT background FROM board_settings WHERE board_id=$1")
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(Snapshot {
        summary,
        organization_id,
        role: access.role,
        manage_access: access.manage,
        cover_locked,
        objects,
        background,
        context_key,
        screenshots,
        sharing_changed: false,
    })
}

pub(crate) fn validate_references(objects: &HashMap<&str, &Object>) -> Result<()> {
    if objects.values().filter(|object| object.cover).count() > 1 {
        return Err(StoreError::Invalid);
    }
    let mut parents = HashMap::new();
    for object in objects.values() {
        let legacy = object
            .group
            .as_ref()
            .map(std::slice::from_ref)
            .unwrap_or_default();
        let groups = object.groups.as_deref().unwrap_or(legacy);
        for (index, group) in groups.iter().enumerate() {
            let parent = groups.get(index + 1);
            if parents
                .insert(group, parent)
                .is_some_and(|known| known != parent)
            {
                return Err(StoreError::Invalid);
            }
        }
    }
    let mut remaining = HashMap::new();
    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut ready = Vec::new();
    for (&id, object) in objects {
        if let Some(frame) = object.frame.as_deref()
            && !objects
                .get(frame)
                .is_some_and(|target| target.kind == Kind::Frame)
        {
            return Err(StoreError::Invalid);
        }
        let mut count = 0;
        for reference in object.references() {
            if !objects.contains_key(reference) {
                return Err(StoreError::Invalid);
            }
            dependents.entry(reference).or_default().push(id);
            count += 1;
        }
        if count == 0 {
            ready.push(id);
        }
        remaining.insert(id, count);
    }
    let mut finished = 0;
    while let Some(id) = ready.pop() {
        finished += 1;
        if let Some(items) = dependents.get(id) {
            for dependent in items {
                let count = remaining.get_mut(dependent).unwrap();
                *count -= 1;
                if *count == 0 {
                    ready.push(dependent);
                }
            }
        }
    }
    if finished != objects.len() {
        return Err(StoreError::Invalid);
    }
    Ok(())
}

// Writes are serialized. Each new edge must leave the parent unreachable
// from the child, including through boards the editor cannot read.
async fn validate_child(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    parent: &str,
    child: Uuid,
) -> Result<()> {
    let child = child.to_string();
    authorize(conn, principal, &child).await?;
    let cycle = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "WITH RECURSIVE reachable(id) AS (
            SELECT CAST($1 AS TEXT)
            UNION
            SELECT json_extract(o.object,'$.board') FROM board_objects o
            JOIN reachable r ON r.id=o.board_id
            WHERE json_extract(o.object,'$.board') IS NOT NULL
        ) SELECT EXISTS(SELECT 1 FROM reachable WHERE id=$2)",
    )
    .bind(child)
    .bind(parent)
    .fetch_one(conn)
    .await?;
    if cycle.0 {
        return Err(StoreError::Invalid);
    }
    Ok(())
}

pub(crate) async fn mutate(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    id: &str,
    mut mutation: Mutation,
    shared_role: Option<ArtifactRole>,
) -> Result<Snapshot> {
    let mut grant = authorize(conn, principal, id).await?;
    if let Some(role) = shared_role {
        grant.role = grant.role.min(role);
    }
    if grant.role == ArtifactRole::Viewer
        || (grant.role == ArtifactRole::Commenter
            && (mutation.background.is_some()
                || mutation.put.iter().any(|o| o.kind != Kind::Thread)))
    {
        return Err(StoreError::Forbidden);
    }
    let version: i64 = sqlx::query_scalar("SELECT version FROM boards WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    if version != mutation.version {
        return Err(StoreError::Stale);
    }
    if mutation.background.as_deref().is_some_and(|value| {
        !value.is_empty()
            && (value.len() != 7
                || !value.starts_with('#')
                || !value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit))
    }) {
        return Err(StoreError::Invalid);
    }
    if mutation.put.len() > MAX_OBJECTS || mutation.remove.len() > MAX_OBJECTS {
        return Err(StoreError::Invalid);
    }
    let mut touched = HashSet::new();
    for object in &mutation.put {
        if !mutation.imported
            && let Some(digest) = &object.image
        {
            let exists: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
                "SELECT EXISTS(SELECT 1 FROM board_images WHERE board_id=$1 AND digest=$2)",
            )
            .bind(id)
            .bind(digest)
            .fetch_one(&mut *conn)
            .await?
            .0;
            if !exists {
                return Err(StoreError::Invalid);
            }
        }
        if !object.valid() || !touched.insert(object.id.clone()) {
            return Err(StoreError::Invalid);
        }
    }
    for id in &mutation.remove {
        if !identifier(id) || !touched.insert(id.clone()) {
            return Err(StoreError::Invalid);
        }
    }
    let previous = objects(conn, id).await?;
    let visible = visible_objects(conn, principal, &previous).await?;
    if previous
        .iter()
        .any(|object| touched.contains(&object.id) && !visible.contains(&object.id))
    {
        return Err(StoreError::Forbidden);
    }
    let author = discussions::identity(id, principal, None).or(mutation.browser_author);
    let manager = shared_role.is_none() && (mutation.local_management || grant.manage);
    let rights =
        if !mutation.remove.is_empty() || mutation.put.iter().any(|o| o.kind == Kind::Thread) {
            discussions::permissions(conn, id, &previous, author.as_deref(), manager).await?
        } else {
            HashMap::new()
        };
    for removed in &mutation.remove {
        match rights.get(removed) {
            Some(p) if p.can_delete() => {}
            None if grant.role == ArtifactRole::Editor => {}
            _ => return Err(StoreError::Forbidden),
        }
    }
    let previous: HashMap<_, _> = previous
        .iter()
        .map(|object| (object.id.as_str(), object))
        .collect();
    let existing_reviews: HashSet<_> = previous
        .values()
        .filter_map(|object| object.review.as_deref())
        .collect();
    let existing_children: HashSet<_> = previous
        .values()
        .filter_map(|object| object.board)
        .collect();
    let mut accessible = visible;
    accessible.extend(mutation.put.iter().map(|object| object.id.clone()));
    let name = if let Some(principal) = principal {
        Some(
            sqlx::query_scalar::<_, String>("SELECT display_name FROM hosted_users WHERE id=$1")
                .bind(&principal.user_id)
                .fetch_one(&mut *conn)
                .await?,
        )
    } else {
        None
    };
    let mut checked_children = HashSet::new();
    let mut sharing_changed = false;
    for object in &mut mutation.put {
        let before = previous.get(object.id.as_str()).copied();
        if before.is_some_and(|before| before.kind != object.kind) {
            return Err(StoreError::Invalid);
        }
        if let Some(child) = object.board
            && before.and_then(|item| item.board) != Some(child)
        {
            if shared_role.is_some() {
                if !existing_children.contains(&child) {
                    return Err(StoreError::Forbidden);
                }
            } else if checked_children.insert(child) {
                validate_child(conn, principal, id, child).await?;
            }
        }
        if object
            .references()
            .any(|reference| !accessible.contains(reference))
        {
            return Err(StoreError::Invalid);
        }
        if let Some(review) = &object.review {
            if shared_role.is_some() && !existing_reviews.contains(review.as_str()) {
                return Err(StoreError::Forbidden);
            }
            if let Some(principal) = principal {
                access::authorize(conn, principal, review, access::Action::View).await?;
                if !existing_reviews.contains(review.as_str()) {
                    sharing::require_manage(conn, principal, review).await?;
                    sharing_changed |= sharing::approve(conn, principal, id, review).await?;
                }
            } else {
                sqlx::query_scalar::<_, String>("SELECT review FROM registrations WHERE review=$1")
                    .bind(review)
                    .fetch_one(&mut *conn)
                    .await?;
            }
        }
        if object.kind == Kind::Thread {
            if mutation.imported {
                // Creation restores validated history, including deleted messages.
                // Imported names and agent roles are not verified identities.
                for message in object.messages.iter_mut().flatten() {
                    message.agent = false;
                    if principal.is_some() {
                        let mut label = format!("Imported · {}", message.name);
                        while label.len() > 160 {
                            label.pop();
                        }
                        message.name = label;
                    } else if message.name.trim().is_empty() {
                        message.name = "Guest".into();
                    }
                }
            } else {
                let start = before.and_then(|o| o.messages.as_ref()).map_or(0, Vec::len);
                if !mutation.agent_allowed
                    && object
                        .messages
                        .iter()
                        .flatten()
                        .skip(start)
                        .any(|m| m.agent)
                {
                    return Err(StoreError::Forbidden);
                }
                update_thread(
                    object,
                    before,
                    grant.role,
                    name.as_deref(),
                    rights.get(&object.id),
                )?;
            }
        }
    }
    let mut after = previous.clone();
    for removed in &mutation.remove {
        after.remove(removed.as_str());
    }
    for object in &mutation.put {
        after.insert(&object.id, object);
    }
    // A shared editor can only reattach reviews that still have a placement.
    if shared_role.is_some() {
        let retained: HashSet<_> = after
            .values()
            .filter_map(|object| object.review.as_deref())
            .collect();
        let children: HashSet<_> = after.values().filter_map(|object| object.board).collect();
        if !existing_reviews.is_subset(&retained) || !existing_children.is_subset(&children) {
            return Err(StoreError::Forbidden);
        }
    }
    if after.len() > MAX_OBJECTS {
        return Err(StoreError::Invalid);
    }
    validate_references(&after)?;
    let mut content_bytes = 0;
    for object in after.values() {
        content_bytes += serde_json::to_vec(object)?.len();
        if content_bytes > MAX_CONTENT_BYTES {
            return Err(StoreError::Invalid);
        }
    }
    let mut changed = false;
    if let Some(background) = mutation.background {
        if background.is_empty() {
            changed |= sqlx::query("DELETE FROM board_settings WHERE board_id=$1")
                .bind(id)
                .execute(&mut *conn)
                .await?
                .rows_affected()
                > 0;
        } else {
            changed |= sqlx::query(
                "INSERT INTO board_settings(board_id,background) VALUES($1,$2)
                 ON CONFLICT(board_id) DO UPDATE SET background=excluded.background
                 WHERE board_settings.background<>excluded.background",
            )
            .bind(id)
            .bind(background)
            .execute(&mut *conn)
            .await?
            .rows_affected()
                > 0;
        }
    }
    for batch in mutation.remove.chunks(OBJECT_BATCH) {
        changed |= remove_objects(conn, id, batch).await?;
    }
    // Keep the input order for new rowids. Existing objects retain their rowids on update.
    mutation
        .put
        .retain(|object| previous.get(object.id.as_str()).copied() != Some(object));
    for batch in mutation.put.chunks(OBJECT_BATCH) {
        put_objects(conn, id, batch).await?;
        changed = true;
        for object in batch {
            if !mutation.imported
                && let (Some(messages), Some(author)) = (&object.messages, author.as_deref())
            {
                let start = previous
                    .get(object.id.as_str())
                    .and_then(|old| old.messages.as_ref())
                    .map_or(0, Vec::len);
                discussions::record(conn, id, &object.id, author, start..messages.len()).await?;
            }
        }
    }
    if principal.is_some() {
        sharing_changed |= sharing::prune(conn, id).await?;
    }
    if changed {
        sqlx::query("UPDATE boards SET version=version+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=$1")
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    let mut snapshot = snapshot(conn, principal, id).await?;
    snapshot.role = grant.role;
    snapshot.sharing_changed = sharing_changed;
    Ok(snapshot)
}

// Share $1 across rows for a maximum of 513 binds. Only parameter numbers
// enter the SQL text. Both drivers accept numbered $N placeholders.
const OBJECT_BATCH: usize = 256;

async fn remove_objects(conn: &mut AnyConnection, board: &str, ids: &[String]) -> Result<bool> {
    let query = if ids.len() == 1 {
        sqlx::query("DELETE FROM board_objects WHERE board_id=$1 AND id=$2")
    } else {
        let mut sql = String::from("DELETE FROM board_objects WHERE board_id=$1 AND id IN ($2");
        for index in 3..=ids.len() + 1 {
            write!(sql, ",${index}").unwrap();
        }
        sql.push(')');
        sqlx::query(sqlx::AssertSqlSafe(sql))
    };
    let mut query = query.bind(board);
    for id in ids {
        query = query.bind(id);
    }
    Ok(query.execute(conn).await?.rows_affected() > 0)
}

async fn put_objects(conn: &mut AnyConnection, board: &str, objects: &[Object]) -> Result<()> {
    let query = if objects.len() == 1 {
        sqlx::query(
            "INSERT INTO board_objects(board_id,id,object) VALUES($1,$2,$3)
             ON CONFLICT(board_id,id) DO UPDATE SET object=excluded.object",
        )
    } else {
        let mut sql =
            String::from("INSERT INTO board_objects(board_id,id,object) VALUES($1,$2,$3)");
        for row in 1..objects.len() {
            write!(sql, ",($1,${},${})", row * 2 + 2, row * 2 + 3).unwrap();
        }
        sql.push_str(" ON CONFLICT(board_id,id) DO UPDATE SET object=excluded.object");
        sqlx::query(sqlx::AssertSqlSafe(sql))
    };
    let mut query = query.bind(board);
    for object in objects {
        query = query.bind(&object.id).bind(serde_json::to_string(object)?);
    }
    query.execute(conn).await?;
    Ok(())
}

fn update_thread(
    object: &mut Object,
    before: Option<&Object>,
    role: ArtifactRole,
    name: Option<&str>,
    rights: Option<&discussions::Permissions>,
) -> Result<()> {
    let old_messages = before
        .and_then(|old| old.messages.as_deref())
        .unwrap_or_default();
    let messages = object.messages.as_mut().ok_or(StoreError::Invalid)?;
    discussions::check_prefix(old_messages, messages, rights)?;
    if let Some(name) = name {
        let name: String = name
            .chars()
            .filter(|char| !char.is_control())
            .take(160)
            .collect();
        for message in &mut messages[old_messages.len()..] {
            message.name.clone_from(&name);
        }
    } else {
        for message in &mut messages[old_messages.len()..] {
            if message.name.trim().is_empty() {
                message.name = "Guest".into();
            }
        }
    }
    if let Some(before) = before.filter(|_| role == ArtifactRole::Commenter) {
        let mut allowed = before.clone();
        allowed.messages.clone_from(&object.messages);
        allowed.resolved = object.resolved;
        if &allowed != object {
            return Err(StoreError::Forbidden);
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Grant {
    pub(crate) user_id: String,
    pub(crate) role: Option<ArtifactRole>,
    #[serde(default)]
    pub(crate) manage_access: bool,
}

pub(super) async fn management_org(
    conn: &mut AnyConnection,
    principal: &Principal,
    id: &str,
) -> Result<String> {
    if !authorize(conn, Some(principal), id).await?.manage {
        return Err(StoreError::Forbidden);
    }
    Ok(sqlx::query_scalar("SELECT org_id FROM boards WHERE id=$1")
        .bind(id)
        .fetch_one(conn)
        .await?)
}

pub(crate) async fn grant(
    conn: &mut AnyConnection,
    id: &str,
    user: &str,
    role: Option<ArtifactRole>,
    manage: bool,
) -> Result<()> {
    if let Some(role) = role {
        sqlx::query(
            "INSERT INTO board_grants(board_id,user_id,role,manage) VALUES($1,$2,$3,$4)
             ON CONFLICT(board_id,user_id) DO UPDATE SET role=excluded.role,manage=excluded.manage",
        )
        .bind(id)
        .bind(user)
        .bind(role.name())
        .bind(i64::from(manage))
        .execute(conn)
        .await?;
    } else {
        sqlx::query("DELETE FROM board_grants WHERE board_id=$1 AND user_id=$2")
            .bind(id)
            .bind(user)
            .execute(conn)
            .await?;
    }
    Ok(())
}

pub(crate) async fn update_grant(
    conn: &mut AnyConnection,
    principal: &Principal,
    id: &str,
    input: Grant,
) -> Result<()> {
    let org = management_org(conn, principal, id).await?;
    if input.role.is_none() && input.manage_access {
        return Err(StoreError::Invalid);
    }
    let in_directory: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM hosted_memberships WHERE org_id=$1 AND user_id=$2)
         OR EXISTS(SELECT 1 FROM board_grants WHERE board_id=$3 AND user_id=$4)",
    )
    .bind(org)
    .bind(&input.user_id)
    .bind(id)
    .bind(&input.user_id)
    .fetch_one(&mut *conn)
    .await?
    .0;
    if !in_directory {
        return Err(StoreError::NotFound);
    }
    if let Some(role) = input.role {
        let previous: Option<String> =
            sqlx::query_scalar("SELECT role FROM board_grants WHERE board_id=$1 AND user_id=$2")
                .bind(id)
                .bind(&input.user_id)
                .fetch_optional(&mut *conn)
                .await?;
        if previous
            .as_deref()
            .map(ArtifactRole::parse)
            .transpose()?
            .is_none_or(|previous| role > previous)
        {
            sharing::approve_legacy(conn, principal, id).await?;
        }
    }
    let previous = sharing::user_role(conn, id, &input.user_id).await?;
    grant(conn, id, &input.user_id, input.role, input.manage_access).await?;
    let current = sharing::user_role(conn, id, &input.user_id).await?;
    if current < previous {
        sharing::invalidate_user_tickets(conn, id, &input.user_id).await?;
    }
    if input.role.is_none() {
        sqlx::query("UPDATE board_access_requests SET status='revoked' WHERE review=$1 AND user_id=$2 AND status='approved'")
            .bind(id).bind(&input.user_id).execute(&mut *conn).await?;
    }
    let has_manager: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM board_grants WHERE board_id=$1 AND manage=1)",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?
    .0;
    if !has_manager {
        return Err(StoreError::Invalid);
    }
    access::audit(conn, principal, id, "board_grant", &input.user_id).await
}

// The organization recovery endpoint checks roster-manager authority before calling this.
pub(super) async fn recover(
    conn: &mut AnyConnection,
    principal: &Principal,
    organization: &str,
    board: &str,
    user: &str,
) -> Result<()> {
    let count = sqlx::query(
        "INSERT INTO board_grants(board_id,user_id,role,manage)
         SELECT b.id,m.user_id,'viewer',1 FROM boards b JOIN hosted_memberships m ON m.org_id=b.org_id
         WHERE b.id=$1 AND b.org_id=$2 AND m.user_id=$3
         ON CONFLICT(board_id,user_id) DO UPDATE SET manage=1",
    )
    .bind(board)
    .bind(organization)
    .bind(user)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if count == 0 {
        return Err(StoreError::NotFound);
    }
    access::audit(conn, principal, board, "board_recover_management", user).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn object(id: &str, kind: &str) -> Object {
        serde_json::from_value(json!({"id":id,"kind":kind,"x":0,"y":0,"w":10,"h":10})).unwrap()
    }

    #[test]
    fn validates_the_largest_supported_reference_chain_without_recursion() {
        let mut chain = (0..MAX_OBJECTS)
            .map(|index| {
                let mut item = object(&format!("item-{index}"), "rect");
                if index > 0 {
                    item.anchor = Some(format!("item-{}", index - 1));
                }
                item
            })
            .collect::<Vec<_>>();
        let map: HashMap<_, _> = chain.iter().map(|item| (item.id.as_str(), item)).collect();
        assert!(validate_references(&map).is_ok());
        chain[0].anchor = Some(format!("item-{}", MAX_OBJECTS - 1));
        let map: HashMap<_, _> = chain.iter().map(|item| (item.id.as_str(), item)).collect();
        assert!(validate_references(&map).is_err());
    }

    #[test]
    fn drawing_links_reject_scena_capabilities_and_pairing_credentials() {
        let secret = "a".repeat(64);
        for link in [
            format!("https://scena.example/boards/id#{secret}"),
            format!("https://scena.example/preview/id?Ticket={secret}"),
            format!("http://127.0.0.1:9090/#{secret}"),
            format!("http://localhost:9090/#{secret}"),
            format!("http://[::1]:9090/#{secret}"),
            "https://scena.example/boards/id?remote=peer&pair=id#key".into(),
        ] {
            assert!(!valid_link(&link, Kind::Rect));
        }
        assert!(valid_link(
            "https://scena.example/boards/id?object=box",
            Kind::Rect
        ));
        for link in [
            format!("https://example.com/#{secret}"),
            format!("http://127.0.0.1:9090/help#{secret}"),
            "http://127.0.0.1:9090/?key=value#section".into(),
        ] {
            assert!(valid_link(&link, Kind::Rect));
        }
    }

    #[test]
    fn nested_groups_and_fixed_ports_validate_the_complete_board() {
        let a: Object = serde_json::from_value(json!({
            "id":"a","kind":"rect","x":0,"y":0,"w":100,"h":40,
            "group":"outer","groups":["inner","outer"],"style":{"text_color":"#abcedf"}
        }))
        .unwrap();
        let b: Object = serde_json::from_value(json!({
            "id":"b","kind":"ellipse","x":120,"y":0,"w":100,"h":40,
            "group":"outer","groups":["inner","outer"]
        }))
        .unwrap();
        let edge: Object = serde_json::from_value(json!({
            "id":"edge","kind":"arrow","x":50,"y":20,"w":120,"h":20,
            "from":"a","to":"b","from_port":[1,0.5],"to_port":[0,0.5]
        }))
        .unwrap();
        assert!(a.valid() && b.valid() && edge.valid());
        let mut objects = HashMap::from([("a", &a), ("b", &b), ("edge", &edge)]);
        assert!(validate_references(&objects).is_ok());
        let mut inconsistent = b.clone();
        inconsistent.group = Some("other".into());
        inconsistent.groups = Some(vec!["inner".into(), "other".into()]);
        objects.insert("b", &inconsistent);
        assert!(inconsistent.valid());
        assert!(validate_references(&objects).is_err());
        let mut orphaned = edge.clone();
        orphaned.from = None;
        assert!(!orphaned.valid());
        let mut invalid = edge.clone();
        invalid.from_port = Some([1.1, 0.5]);
        assert!(!invalid.valid());
    }

    #[test]
    fn appearance_validates_ranges_and_kind_constraints() {
        let mut value = json!({
            "id":"ink","kind":"draw","x":10.0,"y":20.0,"w":40.0,"h":40.0,
            "points":[[0.0,0.0],[20.0,30.0]], "pressures":[0.2,0.8], "angle":1.0, "flip_x":true,
            "locked":true,"closed":true,"layer":-4,
            "style":{"background":"#aabbcc88","fill":"cross-hatch","stroke_style":"dotted",
                "roughness":2,"seed":4294967295u32,"opacity":70.0,"pressure":"variable"}
        });
        let parsed: Object = serde_json::from_value(value.clone()).unwrap();
        assert!(parsed.valid());
        assert_eq!(serde_json::to_value(&parsed).unwrap(), value);
        for (field, invalid) in [
            ("angle", json!(7.0)),
            ("pressures", json!([0.4])),
            ("pressures", json!([0.5, 1.1])),
            ("crop", json!({"x":0.0,"y":0.0,"w":1.0,"h":1.0})),
            ("pie", json!({"start":0.0,"end":1.0})),
            ("style", json!({"background":"url(evil)"})),
            ("style", json!({"roughness":3})),
            ("style", json!({"opacity":101})),
            ("style", json!({"route":"elbow"})),
            ("link", json!("javascript:alert(1)")),
        ] {
            let old = value[field].clone();
            value[field] = invalid;
            assert!(
                !serde_json::from_value::<Object>(value.clone())
                    .unwrap()
                    .valid()
            );
            value[field] = old;
        }
        value["style"] = json!({"typo":true});
        assert!(serde_json::from_value::<Object>(value).is_err());
        assert!(object("legacy", "rect").valid());
    }

    #[tokio::test]
    async fn appearance_survives_a_saved_snapshot_and_an_atomic_update() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let item = json!({
            "id":"route","kind":"arrow","x":0.0,"y":0.0,"w":80.0,"h":60.0,"points":[[0.0,0.0],[15.0,60.0],[80.0,20.0]],
            "style":{"route":"curved","end_head":"diamond_outline","label_position":0.25}, "text":"Flow"
        });
        let input = serde_json::from_value(json!({"title":"Routes","objects":[item]})).unwrap();
        let board = create(&mut tx, None, input).await.unwrap();
        let saved = objects(&mut tx, &board.id).await.unwrap();
        assert_eq!(serde_json::to_value(&saved[0]).unwrap(), item);
        let mut changed = item.clone();
        changed["style"]["route"] = json!("elbow");
        let update =
            serde_json::from_value(json!({"version":board.version,"put":[changed]})).unwrap();
        let snapshot = mutate(&mut tx, None, &board.id, update, None)
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(&snapshot.objects[0]).unwrap(), changed);
    }

    #[test]
    fn canvas_content_must_be_readable_by_both_json_engines() {
        let mut item = object("a", "line");
        item.text = Some("before\0after".into());
        assert!(!item.valid());
        let mut thread = object("b", "thread");
        thread.messages =
            Some(serde_json::from_value(json!([{"name":"A","text":"before\0after"}])).unwrap());
        assert!(!thread.valid());
    }

    #[test]
    fn frame_membership_references_only_frames() {
        let frame = object("frame", "frame");
        let mut child = object("child", "line");
        child.frame = Some(frame.id.clone());
        child.group = Some("group".into());
        assert!(frame.valid() && child.valid());
        let mut objects = HashMap::from([(frame.id.as_str(), &frame), (child.id.as_str(), &child)]);
        assert!(validate_references(&objects).is_ok());
        objects.remove("frame");
        assert!(validate_references(&objects).is_err());
        let shape = object("frame", "diamond");
        objects.insert(shape.id.as_str(), &shape);
        assert!(validate_references(&objects).is_err());

        child.anchor = Some("other".into());
        assert!(!child.valid());
        let mut nested = object("nested", "frame");
        nested.frame = Some(frame.id);
        assert!(!nested.valid());
    }

    #[test]
    fn slide_metadata_is_scoped_to_frame_and_reveal_objects() {
        let mut frame = object("slide", "frame");
        frame.slide_order = Some(1);
        frame.slide_skip = Some(false);
        frame.slide_template = Some(true);
        frame.slide_no_download = Some(true);
        assert!(frame.valid());
        frame.reveal_step = Some(1);
        assert!(!frame.valid());
        frame.reveal_step = None;
        frame.slide_order = Some(513);
        assert!(!frame.valid());
        let mut shape = object("shape", "rect");
        shape.reveal_step = Some(1);
        assert!(shape.valid());
        shape.slide_skip = Some(true);
        assert!(!shape.valid());
        shape.slide_skip = None;
        shape.reveal_step = Some(0);
        assert!(!shape.valid());
    }

    #[test]
    fn only_images_require_a_canonical_digest() {
        let mut image = object("image", "image");
        assert!(!image.valid());
        image.image = Some("a9".repeat(32));
        assert!(image.valid());
        image.image = Some("A9".repeat(32));
        assert!(!image.valid());
        let mut line = object("line", "line");
        line.image = Some("a9".repeat(32));
        assert!(!line.valid());
    }

    #[tokio::test]
    async fn canvas_edges_check_the_complete_graph_and_scoped_editors_cannot_retarget_them() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let input = |title| serde_json::from_value(json!({"title":title})).unwrap();
        let a = create(&mut tx, None, input("A")).await.unwrap();
        let b = create(&mut tx, None, input("B")).await.unwrap();
        let c = create(&mut tx, None, input("C")).await.unwrap();
        let put = |version, board: &str| {
            serde_json::from_value(json!({"version":version,"put":[{
                "id":"nested","kind":"canvas","x":version,"y":10,"w":100,"h":80,"board":board
            }]}))
            .unwrap()
        };
        let shared = Some(ArtifactRole::Editor);
        assert!(matches!(
            mutate(&mut tx, None, &a.id, put(1, &b.id), shared).await,
            Err(StoreError::Forbidden)
        ));
        mutate(&mut tx, None, &a.id, put(1, &b.id), None)
            .await
            .unwrap();
        mutate(&mut tx, None, &b.id, put(1, &c.id), None)
            .await
            .unwrap();
        for child in [&a.id, &b.id, &c.id] {
            assert!(matches!(
                mutate(&mut tx, None, &c.id, put(1, child), None).await,
                Err(StoreError::Invalid)
            ));
        }
        assert!(matches!(
            mutate(&mut tx, None, &a.id, put(2, &c.id), shared).await,
            Err(StoreError::Forbidden)
        ));
        mutate(&mut tx, None, &a.id, put(2, &b.id), shared)
            .await
            .unwrap();
        assert!(matches!(
            mutate(
                &mut tx,
                None,
                &c.id,
                put(1, &Uuid::new_v4().to_string()),
                None
            )
            .await,
            Err(StoreError::NotFound)
        ));
        let remove = |version| {
            serde_json::from_value(json!({"version":version,"remove":["nested"]})).unwrap()
        };
        assert!(matches!(
            mutate(&mut tx, None, &a.id, remove(3), shared).await,
            Err(StoreError::Forbidden)
        ));
        let mut copy: Mutation = put(3, &b.id);
        copy.put[0].id = "copy".into();
        mutate(&mut tx, None, &a.id, copy, shared).await.unwrap();
        mutate(&mut tx, None, &a.id, remove(4), shared)
            .await
            .unwrap();
        mutate(&mut tx, None, &a.id, put(5, &b.id), shared)
            .await
            .unwrap();
        let mut invalid = object("note", "note");
        invalid.board = Some(Uuid::new_v4());
        assert!(!invalid.valid());
        invalid.board = None;
        invalid.cover = true;
        assert!(!invalid.valid());
        assert!(!object("card", "canvas").valid());
    }

    #[tokio::test]
    async fn trusted_import_restores_deleted_messages_without_allowing_new_tombstones() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_hosted(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let input = serde_json::from_value(json!({"title":"Imported","objects":[{
            "id":"discussion","kind":"thread","x":10,"y":10,"w":24,"h":24,
            "messages":[
                {"id":"first","name":"A","text":"","deleted":true},
                {"id":"next","name":"B","text":"Keep","agent":true}
            ]
        }]}))
        .unwrap();
        let board = create(&mut tx, None, input).await.unwrap();
        let mut imported = objects(&mut tx, &board.id).await.unwrap();
        let messages = imported[0].messages.as_mut().unwrap();
        assert!(messages[0].deleted);
        assert!(messages[0].text.is_empty());
        assert_eq!(messages[1].name, "B");
        assert_eq!(messages[1].text, "Keep");
        assert!(!messages[1].agent);
        let mut extra = messages[0].clone();
        extra.id = Some("extra".into());
        messages.push(extra);
        let edit = serde_json::from_value(json!({"version":board.version,"put":imported})).unwrap();
        assert!(matches!(
            mutate(&mut tx, None, &board.id, edit, None).await,
            Err(StoreError::Forbidden)
        ));
        imported[0].messages.as_mut().unwrap()[0].text = "hidden".into();
        assert!(!imported[0].valid());
    }

    #[tokio::test]
    async fn replacing_an_image_preserves_the_old_digest_for_undo() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&directory.path().join("profile"))
            .await
            .unwrap();
        let mut tx = store.access_tx().await.unwrap();
        let board = create(
            &mut tx,
            None,
            serde_json::from_value(json!({"title":"Images"})).unwrap(),
        )
        .await
        .unwrap();
        let old = "ab".repeat(32);
        let new = "cd".repeat(32);
        for digest in [&old, &new] {
            sqlx::query(
                "INSERT INTO board_images(board_id,digest,png,touched) VALUES($1,$2,X'00',0)",
            )
            .bind(&board.id)
            .bind(digest)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        let placement = |version, digest: &str| {
            serde_json::from_value(json!({
                "version": version,
                "put": [
                    {"id":"photo","kind":"image","image":digest,"x":0,"y":0,"w":10,"h":10},
                    {"id":"frame","kind":"rect","x":version,"y":0,"w":10,"h":10}
                ]
            }))
            .unwrap()
        };
        let first = mutate(
            &mut tx,
            None,
            &board.id,
            placement(board.version, &old),
            None,
        )
        .await
        .unwrap();
        mutate(
            &mut tx,
            None,
            &board.id,
            placement(first.summary.version, &new),
            None,
        )
        .await
        .unwrap();
        let retained = sqlx::query_scalar::<_, backend::Flag>(
            "SELECT touched >= unixepoch()-86400 FROM board_images WHERE board_id=$1 AND digest=$2",
        )
        .bind(&board.id)
        .bind(&old)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert!(retained.0);
        sqlx::query("UPDATE board_images SET touched=0 WHERE board_id=$1")
            .bind(&board.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO board_requests(board_id,id,attempt,sender,recipient,input,objects,reviews,acknowledged_at)
            VALUES($1, 'saved','attempt','','','{}',$2,'[]','2026-01-01')")
            .bind(&board.id).bind(json!([{"image": old}]).to_string()).execute(&mut *tx).await.unwrap();
        assert_eq!(prune_images(&mut tx, &board.id).await.unwrap(), 0);
        sqlx::query("DELETE FROM board_requests WHERE board_id=$1")
            .bind(&board.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(prune_images(&mut tx, &board.id).await.unwrap(), 1);
        let remaining: String =
            sqlx::query_scalar("SELECT digest FROM board_images WHERE board_id=$1")
                .bind(&board.id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(remaining, new);
    }
}
