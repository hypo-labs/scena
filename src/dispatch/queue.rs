use crate::{owner, remote::Remote, store::valid_body, thread_reference};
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

    pub(super) async fn pending_context(
        &self,
        review: Uuid,
        thread: Uuid,
    ) -> Result<Option<Value>> {
        let response = self.post(&format!("threads/{review}/{thread}")).await?;
        let context: Value = serde_json::from_str(&response)?;
        ensure!(
            context["schema_version"] == 1
                && context["review"] == review.to_string()
                && context["thread"] == thread.to_string(),
            "invalid thread context for {review}/{thread}"
        );
        // Lookup may wait for a preview observation. Deleting the comment in
        // that interval clears its body and acknowledges the delivery.
        if !self.pending(&format!("{review}/{thread}")).await? {
            return Ok(None);
        }
        let content = &context["quoted_content"];
        ensure!(
            content
                .get("deleted")
                .is_none_or(|deleted| deleted == false)
                && content["body"].as_str().is_some_and(valid_body),
            "invalid comment for {review}/{thread}"
        );
        Ok(Some(context))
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
