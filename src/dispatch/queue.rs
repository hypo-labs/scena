use crate::{owner, remote::Remote, thread_reference};
use anyhow::{Context, Result, ensure};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use uuid::Uuid;

pub(crate) enum Queue {
    Local(owner::Owner),
    Remote(Remote),
}

impl Queue {
    pub(crate) async fn connect(profile: &Path, remote: Option<Remote>) -> Result<Self> {
        Ok(match remote {
            Some(server) => Self::Remote(server),
            None => Self::Local(owner::start(profile).await?),
        })
    }

    async fn post(&self, route: &str) -> Result<String> {
        match self {
            Self::Local(owner) => owner.operation(route, b"").await,
            Self::Remote(server) => {
                server
                    .operation(Method::POST, &format!("/api/{route}"), None)
                    .await
            }
        }
    }

    pub(super) async fn check(&self, review: Uuid) -> Result<()> {
        match self {
            Self::Local(_) => self.post(&format!("reviews/{review}")).await?,
            Self::Remote(_) => {
                self.post(&format!("reviews/{review}/threads/watch?check=true"))
                    .await?
            }
        };
        Ok(())
    }

    pub(crate) async fn watch(&self, review: Uuid, waiting: Option<Uuid>) -> Result<Uuid> {
        #[derive(Deserialize)]
        struct Delivery {
            schema_version: u32,
            thread: String,
        }

        let mut route = format!("reviews/{review}/threads/watch");
        if let Some(thread) = waiting {
            route.push_str(&format!("?waiting_for_ack={thread}"));
        }
        loop {
            let result = self.post(&route).await?;
            if result.is_empty() {
                continue;
            }
            let delivery: Delivery = serde_json::from_str(&result)?;
            let (id, thread) = thread_reference(&delivery.thread)?;
            ensure!(
                delivery.schema_version == 1 && id == review,
                "unexpected review delivery"
            );
            ensure!(
                waiting != Some(thread),
                "server does not support --follow; update Scena and retry"
            );
            return Ok(thread);
        }
    }

    pub(super) async fn pending(&self, reference: &str) -> Result<bool> {
        let pending = self
            .post(&format!("threads/{reference}/pending"))
            .await
            .context("could not check request status; restart Scena after updating")?;
        Ok(serde_json::from_str(&pending)?)
    }

    pub(super) async fn show(&self, reference: &str) -> Result<Value> {
        Ok(serde_json::from_str(
            &self.post(&format!("threads/{reference}")).await?,
        )?)
    }

    pub(crate) async fn acknowledge(&self, review: Uuid, thread: Uuid) -> Result<()> {
        self.post(&format!("threads/{review}/{thread}/ack")).await?;
        Ok(())
    }

    pub(super) async fn reply_and_ack(
        &self,
        review: Uuid,
        thread: Uuid,
        reply: &str,
    ) -> Result<()> {
        let input = json!({"body":reply, "attempt":thread, "acknowledge":true});
        match self {
            Self::Local(owner) => {
                owner
                    .operation_json(&format!("threads/{review}/{thread}/replies"), input)
                    .await?
            }
            Self::Remote(server) => {
                server
                    .operation(
                        Method::POST,
                        &format!("/api/threads/{review}/{thread}/agent/replies"),
                        Some(input),
                    )
                    .await?
            }
        };
        Ok(())
    }
}
