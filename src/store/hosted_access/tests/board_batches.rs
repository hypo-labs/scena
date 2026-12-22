use super::*;
use crate::store::boards;

// Threads straddle the first batch boundary. The last batch contains one object.
fn items() -> Vec<Value> {
    (0..513)
        .map(|i| {
            let id = format!("item-{i}");
            if i == 255 || i == 256 {
                json!({"id":id,"kind":"thread","x":i,"y":0,"w":24,"h":24,
                    "messages":[{"name":"owner","text":"Where?"}]})
            } else {
                json!({"id":id,"kind":"rect","x":i,"y":0,"w":10,"h":10})
            }
        })
        .collect()
}

async fn edit(tx: &mut Tx, user: &Principal, id: &str, input: Value) -> Result<boards::Snapshot> {
    let mutation = serde_json::from_value(input).unwrap();
    boards::mutate(tx, Some(user), id, mutation, None).await
}

async fn authors(tx: &mut Tx, id: &str) -> Vec<(String, i64, String)> {
    sqlx::query_as(
        "SELECT thread_id,position,author FROM board_message_authors
         WHERE board_id=$1 ORDER BY thread_id,position",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

#[tokio::test]
async fn batches_keep_order_versions_and_message_ownership() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let input = serde_json::from_value(json!({"title":"Batches"})).unwrap();
    let board = boards::create(&mut tx, Some(&f.owner), input)
        .await
        .unwrap();
    let id = &board.id;
    let grant = serde_json::from_value(json!({"user_id":"member","role":"editor"})).unwrap();
    boards::update_grant(&mut tx, &f.owner, id, grant)
        .await
        .unwrap();

    let mut rows = items();
    let first = json!({"version":1,"put":rows});
    let saved = edit(&mut tx, &f.owner, id, first.clone()).await.unwrap();
    assert_eq!(saved.summary.version, 2);
    let ids: Vec<_> = saved.objects.iter().map(|o| o.id.as_str()).collect();
    for (i, item) in ids.iter().enumerate() {
        assert_eq!(*item, format!("item-{i}"));
    }
    assert_eq!(ids.len(), rows.len());
    assert!(matches!(
        edit(&mut tx, &f.owner, id, first).await,
        Err(StoreError::Stale)
    ));
    let noop = json!({"version":2,"put":rows,"remove":["missing","absent"]});
    let same = edit(&mut tx, &f.owner, id, noop).await.unwrap();
    assert_eq!(same.summary.version, 2);

    // Reverse two full batches. The unchanged final row stays outside the write.
    for (i, row) in rows[..512].iter_mut().enumerate() {
        row["y"] = json!(i + 1);
        if let Some(messages) = row.get_mut("messages").and_then(Value::as_array_mut) {
            messages.push(json!({"name":"visitor","text":format!("Reply to {i}")}));
        }
    }
    rows[..512].reverse();
    assert_eq!(rows[255]["id"], "item-256");
    assert_eq!(rows[256]["id"], "item-255");
    let moved = edit(&mut tx, &f.member, id, json!({"version":2,"put":rows}))
        .await
        .unwrap();
    assert_eq!(moved.summary.version, 3);
    assert!(
        moved
            .objects
            .iter()
            .map(|o| o.id.as_str())
            .eq(ids.iter().copied())
    );
    assert!(moved.objects[512] == saved.objects[512]);
    for (i, object) in moved.objects[..512].iter().enumerate() {
        let item = serde_json::to_value(object).unwrap();
        assert_eq!(item["y"], (i + 1) as f64);
        if i == 255 || i == 256 {
            assert_eq!(
                item["messages"],
                json!([
                    {"name":"owner","text":"Where?"},
                    {"name":"member","text":format!("Reply to {i}")}
                ])
            );
        }
    }
    let author = |i, position, name: &str| (format!("item-{i}"), position, format!("user:{name}"));
    assert_eq!(
        authors(&mut tx, id).await,
        [
            author(255, 0, "owner"),
            author(255, 1, "member"),
            author(256, 0, "owner"),
            author(256, 1, "member"),
        ]
    );

    let mut remove = ids[..512].to_vec();
    remove.push("absent");
    let deleted = edit(&mut tx, &f.owner, id, json!({"version":3,"remove":remove}))
        .await
        .unwrap();
    assert_eq!(deleted.summary.version, 4);
    assert_eq!(deleted.objects.len(), 1);
    assert_eq!(deleted.objects[0].id, "item-512");
    assert!(authors(&mut tx, id).await.is_empty());
    let restore = json!({"version":4,"put":[saved.objects[255],saved.objects[0]]});
    let restored = edit(&mut tx, &f.member, id, restore).await.unwrap();
    assert_eq!(restored.summary.version, 5);
    assert!(
        restored
            .objects
            .iter()
            .map(|o| o.id.as_str())
            .eq(["item-512", "item-255", "item-0"])
    );
    assert_eq!(authors(&mut tx, id).await, [author(255, 0, "member")]);
}

#[tokio::test]
async fn last_batch_failure_rolls_back_earlier_objects_authors_and_removals() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let initial = json!({"title":"Rollback","objects":[
        {"id":"original","kind":"rect","x":0,"y":0,"w":10,"h":10}
    ]});
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(initial).unwrap(),
    )
    .await
    .unwrap();
    // The first and last objects collide only when the last batch executes.
    sqlx::query(
        "CREATE UNIQUE INDEX fail_last_batch ON board_objects(board_id)
         WHERE id IN ('item-0','item-512')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let mut tx = f.store.access_tx().await.unwrap();
    let change =
        json!({"version":board.version,"remove":["original"],"put":items(),"background":"#ffeeaa"});
    assert!(matches!(
        edit(&mut tx, &f.owner, &board.id, change).await,
        Err(StoreError::Storage(sqlx::Error::Database(error))) if error.is_unique_violation()
    ));
    tx.rollback().await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    let saved = boards::snapshot(&mut tx, Some(&f.owner), &board.id)
        .await
        .unwrap();
    assert_eq!(saved.summary.version, board.version);
    assert_eq!(saved.objects.len(), 1);
    assert_eq!(saved.objects[0].id, "original");
    assert!(
        serde_json::to_value(saved)
            .unwrap()
            .get("background")
            .is_none()
    );
    assert!(authors(&mut tx, &board.id).await.is_empty());
}
