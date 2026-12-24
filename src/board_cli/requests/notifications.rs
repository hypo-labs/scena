use super::{Client, DispatcherClient, Method, path, read_next};
use crate::board_cli::RequestStatus;
use anyhow::{Context, Result, ensure};
use axum::{body::Bytes, http::StatusCode};
use http_body_util::BodyExt;
use std::{future::Future, time::Duration};
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

const INITIAL_BACKOFF: Duration = Duration::from_millis(500);
const MAX_BACKOFF: Duration = Duration::from_secs(15);
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(15);

pub(super) async fn retry<T, F: Future<Output = Result<T>>>(
    mut operation: impl FnMut() -> F,
) -> Result<T> {
    let mut delay = INITIAL_BACKOFF;
    loop {
        match operation().await {
            Ok(value) => return Ok(value),
            Err(error) if retryable(&error) => {
                sleep(delay).await;
                delay = (delay * 2).min(MAX_BACKOFF);
            }
            Err(error) => return Err(error),
        }
    }
}

fn retryable(error: &anyhow::Error) -> bool {
    if let Some(error) = error.downcast_ref::<RequestStatus>() {
        return error.status.is_server_error()
            || matches!(
                error.status,
                StatusCode::TOO_MANY_REQUESTS | StatusCode::REQUEST_TIMEOUT
            );
    }
    error.is::<reqwest::Error>()
        || error.is::<hyper::Error>()
        || error.is::<std::io::Error>()
        || error.is::<tokio::time::error::Elapsed>()
}

pub(super) struct Notifications<'a> {
    client: &'a DispatcherClient<'a>,
    board: Uuid,
    session: Uuid,
    stream: Option<QueueStream>,
    retry_at: Instant,
    backoff: Duration,
}

impl<'a> Notifications<'a> {
    pub(super) fn new(client: &'a DispatcherClient<'a>, board: Uuid, session: Uuid) -> Self {
        Self {
            client,
            board,
            session,
            stream: None,
            retry_at: Instant::now(),
            backoff: INITIAL_BACKOFF,
        }
    }

    pub(super) async fn wait(&mut self, waiting: Option<Uuid>) -> Result<()> {
        if self.stream.is_none() && Instant::now() >= self.retry_at {
            let route = format!("{}/events?agent_session={}", path(self.board), self.session,);
            match timeout(
                Duration::from_secs(8),
                self.client.using(async |client| open(client, &route).await),
            )
            .await
            {
                Ok(Ok(stream)) => self.stream = Some(stream),
                Ok(Err(error))
                    if error.downcast_ref::<RequestStatus>().is_some_and(|error| {
                        matches!(
                            error.status,
                            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
                        )
                    }) =>
                {
                    return Err(error);
                }
                _ => self.disconnected(),
            }
        }
        if let Some(stream) = &mut self.stream {
            match stream.wait().await {
                Ok(StreamEvent::Queue) => {
                    self.backoff = INITIAL_BACKOFF;
                    return Ok(());
                }
                Ok(StreamEvent::Revoked) => {
                    self.disconnected();
                    // A fresh queue lookup checks access and detects revocation.
                    return Ok(());
                }
                Err(_) => self.disconnected(),
            }
        }

        // Proxies can buffer or reject an event stream. The bounded watch is a
        // wake-up in that case, and the next lookup still reads the durable queue.
        let result = self
            .client
            .using(async |client| {
                read_next(client, self.board, Some(self.session), waiting, true, true).await
            })
            .await;
        sleep(INITIAL_BACKOFF).await;
        match result {
            Err(error) if !retryable(&error) => Err(error),
            _ => Ok(()),
        }
    }

    fn disconnected(&mut self) {
        self.stream = None;
        self.retry_at = Instant::now() + self.backoff;
        self.backoff = (self.backoff * 2).min(MAX_BACKOFF);
    }
}

enum EventBody {
    Local(hyper::body::Incoming),
    Hosted(reqwest::Response),
}

impl EventBody {
    async fn chunk(&mut self) -> Result<Option<Bytes>> {
        match self {
            Self::Local(body) => {
                while let Some(frame) = body.frame().await {
                    if let Ok(data) = frame?.into_data() {
                        return Ok(Some(data));
                    }
                }
                Ok(None)
            }
            Self::Hosted(response) => Ok(response.chunk().await?),
        }
    }
}

async fn open(client: &Client, route: &str) -> Result<QueueStream> {
    let (status, content_type, body) = match client {
        Client::Local(owner) => {
            let response = owner.api_stream(route).await?;
            let (parts, body) = response.into_parts();
            (
                parts.status,
                parts.headers.get("content-type").cloned(),
                EventBody::Local(body),
            )
        }
        Client::Hosted(remote) => {
            let response = remote
                .request(Method::GET, route)
                .header("Accept", "text/event-stream")
                .timeout(Duration::from_secs(3600))
                .send()
                .await?;
            (
                response.status(),
                response.headers().get("content-type").cloned(),
                EventBody::Hosted(response),
            )
        }
        Client::Peer(_) => anyhow::bail!("a shared canvas link cannot carry a dispatcher"),
    };
    if status != StatusCode::OK {
        return Err(RequestStatus {
            status,
            detail: None,
        }
        .into());
    }
    ensure!(
        content_type.is_some_and(|header| header.as_bytes().starts_with(b"text/event-stream")),
        "canvas request events require an SSE response"
    );
    Ok(QueueStream {
        body,
        pending: Vec::new(),
        event: None,
    })
}

#[derive(Clone, Copy)]
enum StreamEvent {
    Queue,
    Revoked,
}

struct QueueStream {
    body: EventBody,
    pending: Vec<u8>,
    event: Option<StreamEvent>,
}

impl QueueStream {
    async fn wait(&mut self) -> Result<StreamEvent> {
        loop {
            let mut consumed = 0;
            while let Some(end) = self.pending[consumed..]
                .iter()
                .position(|byte| *byte == b'\n')
            {
                let line = &self.pending[consumed..consumed + end];
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                consumed += end + 1;
                if line.is_empty() {
                    if let Some(event) = self.event.take() {
                        self.pending.drain(..consumed);
                        return Ok(event);
                    }
                } else if let Some(name) = line.strip_prefix(b"event:") {
                    self.event = match name.strip_prefix(b" ").unwrap_or(name) {
                        b"queue" => Some(StreamEvent::Queue),
                        b"revoked" => Some(StreamEvent::Revoked),
                        _ => None,
                    };
                }
            }
            self.pending.drain(..consumed);
            let chunk = timeout(STREAM_IDLE_TIMEOUT, self.body.chunk())
                .await??
                .context("canvas request stream closed")?;
            ensure!(
                self.pending.len().saturating_add(chunk.len()) <= 64 * 1024,
                "canvas request event exceeded the size limit"
            );
            self.pending.extend(chunk);
        }
    }
}
