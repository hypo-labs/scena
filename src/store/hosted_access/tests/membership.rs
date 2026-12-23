use super::*;
use crate::store::admission::{MemberStatus, Policy, invite_proof};
use hosted_auth::{Identity, PendingLogin};
use memberships::*;

const GOOGLE: &str = "https://accounts.google.com";
const DOMAIN: &str = "example.org";

pub(super) async fn downgrade(database: &Database, store: &Store) {
    sqlx::raw_sql(
        "DROP TABLE hosted_membership_rules;
        DROP TABLE hosted_membership_exclusions;
        ALTER TABLE hosted_memberships DROP COLUMN source_domain;
        ALTER TABLE hosted_memberships DROP COLUMN source;
        ALTER TABLE hosted_cli_login DROP COLUMN hosted_domain;
        ALTER TABLE hosted_admission_policy DROP COLUMN default_organization_id;
        ALTER TABLE hosted_admission_invites DROP COLUMN organization_id;
        ALTER TABLE hosted_admission_invites DROP COLUMN inviter_id;",
    )
    .execute(store.pool())
    .await
    .unwrap();
    if matches!(database, Database::Postgres(_)) {
        sqlx::raw_sql("DROP TABLE local_transfer_manifest, local_review_transfers, incoming_transfer_manifest, incoming_transfer_revisions, incoming_review_transfers, transferred_revision_order;
                     UPDATE scena_schema SET version=8")
            .execute(store.pool())
            .await
            .unwrap();
    }
}

fn google(subject: &str, hd: Option<&str>) -> Identity {
    Identity {
        issuer: GOOGLE.into(),
        subject: subject.into(),
        display_name: subject.into(),
        email: Some(format!("{subject}@example.org")),
        hosted_domain: hd.map(str::to_owned),
    }
}

async fn sign_in(store: &Store, identity: Identity, proof: Option<&str>) -> Option<Principal> {
    let result = store
        .complete_oidc_login(identity, None, None, "google", proof)
        .await
        .unwrap()?;
    store
        .hosted_principal(&result.browser_token.unwrap(), true)
        .await
        .unwrap()
}

async fn open_sign_in(f: &Fixture) {
    f.store
        .admission_policy(
            &f.owner,
            Policy {
                mode: "open".into(),
                domain: None,
            },
            &f.store.admission_overview(&f.owner).await.unwrap().impact,
        )
        .await
        .unwrap();
}

async fn membership(store: &Store, org: &str, user: &str) -> Option<(String, String)> {
    sqlx::query_as("SELECT role,source FROM hosted_memberships WHERE org_id=$1 AND user_id=$2")
        .bind(org)
        .bind(user)
        .fetch_optional(store.pool())
        .await
        .unwrap()
}

async fn configure(f: &Fixture, domain: Option<&str>) {
    let mut tx = f.store.access_tx().await.unwrap();
    set_workspace(&mut tx, &f.owner, &f.migrated_org, domain)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn upgrade_keeps_grants_roles_and_old_invitation_scope_on_reopen() {
    let f = Fixture::new().await;
    let store = &f.store;
    let mut tx = store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "outsider", ArtifactRole::Commenter, false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let token = store
        .admission_invite(&f.owner, "legacy@example.org", "google", GOOGLE, None)
        .await
        .unwrap();
    downgrade(&f.database, store).await;
    store.pool().close().await;
    f.database.open().await.pool().close().await;
    let store = f.database.open().await;
    let overview = store.admission_overview(&f.owner).await.unwrap();
    assert!(overview.default_organization_id.is_none());
    assert!(overview.invitations[0].organization_id.is_none());
    assert!(overview.memberships.iter().all(|m| m.source == "manual"));
    assert_eq!(
        membership(&store, &f.migrated_org, "owner").await,
        Some(("owner".into(), "manual".into()))
    );
    let mut tx = store.access_tx().await.unwrap();
    authorize(&mut tx, &f.outsider, &f.id, Action::Comment)
        .await
        .unwrap();
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .is_err()
    );
    assert!(
        roster(&mut tx, &f.owner, &f.migrated_org).await.unwrap()["workspace_domain"].is_null()
    );
    tx.commit().await.unwrap();
    store
        .default_organization(&f.owner, Some(&f.migrated_org))
        .await
        .unwrap();
    let legacy = sign_in(
        &store,
        google("legacy", Some(DOMAIN)),
        Some(&invite_proof(&token)),
    )
    .await
    .unwrap();
    assert!(
        membership(&store, &f.migrated_org, &legacy.user_id)
            .await
            .is_none()
    );
}

#[tokio::test]
async fn upgrade_preserves_legacy_removals_and_later_restorations() {
    let f = Fixture::new().await;
    open_sign_in(&f).await;
    let org = &f.migrated_org;
    let identity = || google("removed", Some(DOMAIN));
    let removed = sign_in(&f.store, identity(), None).await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    change_member(
        &mut tx,
        &f.owner,
        org,
        &removed.user_id,
        Some("member"),
        None,
    )
    .await
    .unwrap();
    change_member(&mut tx, &f.owner, org, &removed.user_id, None, None)
        .await
        .unwrap();
    change_member(&mut tx, &f.owner, org, "member", None, None)
        .await
        .unwrap();
    change_member(&mut tx, &f.owner, org, "member", Some("admin"), None)
        .await
        .unwrap();
    // Duplicate audit events and missing identities cannot break the upgrade.
    for (resource, user) in [
        (org.as_str(), removed.user_id.as_str()),
        (org, "gone"),
        ("gone", "member"),
    ] {
        audit(&mut tx, &f.owner, resource, "remove_member", user)
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    downgrade(&f.database, &f.store).await;
    f.store.pool().close().await;
    let store = f.database.open().await;
    let exclusions: Vec<(String, String)> =
        sqlx::query_as("SELECT org_id,user_id FROM hosted_membership_exclusions")
            .fetch_all(store.pool())
            .await
            .unwrap();
    assert_eq!(exclusions, [(org.clone(), removed.user_id.clone())]);
    assert_eq!(
        membership(&store, org, "member").await,
        Some(("admin".into(), "manual".into()))
    );
    let mut tx = store.access_tx().await.unwrap();
    set_workspace(&mut tx, &f.owner, org, Some(DOMAIN))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    sign_in(&store, identity(), None).await.unwrap();
    assert!(membership(&store, org, &removed.user_id).await.is_none());
    let fresh = sign_in(&store, google("new", Some(DOMAIN)), None)
        .await
        .unwrap();
    assert_eq!(
        membership(&store, org, &fresh.user_id).await.unwrap().1,
        "workspace"
    );
}

#[tokio::test]
async fn combined_invitation_pins_organization_and_rechecks_both_permissions() {
    let f = Fixture::new().await;
    let store = &f.store;
    let org = &f.migrated_org;
    let overview = store.admission_overview(&f.owner).await.unwrap();
    let other = &overview
        .organizations
        .iter()
        .find(|o| o.id != *org)
        .unwrap()
        .id;
    assert!(
        overview
            .organizations
            .iter()
            .all(|o| o.can_invite == (o.id == *org))
    );
    assert!(
        store
            .default_organization(&f.member, Some(org))
            .await
            .is_err()
    );
    store
        .default_organization(&f.owner, Some(org))
        .await
        .unwrap();
    let email = "invited@example.org";
    assert!(
        store
            .admission_invite(&f.owner, email, "google", GOOGLE, Some(other))
            .await
            .is_err()
    );
    assert!(
        store
            .admission_invite(&f.outsider, email, "google", GOOGLE, Some(other))
            .await
            .is_err()
    );
    let manager = account(store, "manager", true).await;
    let mut tx = store.access_tx().await.unwrap();
    change_member(&mut tx, &f.owner, org, "manager", Some("admin"), None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let proof = invite_proof(
        &store
            .admission_invite(&manager, email, "google", GOOGLE, Some(org))
            .await
            .unwrap(),
    );
    store
        .default_organization(&f.owner, Some(other))
        .await
        .unwrap();
    let overview = store.admission_overview(&f.owner).await.unwrap();
    assert_eq!(overview.default_organization_id.as_ref(), Some(other));
    assert_eq!(
        overview.invitations[0].organization_name.as_deref(),
        Some("Imported")
    );
    let status = |admin| MemberStatus {
        admin,
        disabled: false,
    };
    store
        .admission_member(&f.owner, "manager", status(true), status(false))
        .await
        .unwrap();
    assert!(
        sign_in(store, google("invited", None), Some(&proof))
            .await
            .is_none()
    );
    store
        .admission_member(&f.owner, "manager", status(false), status(true))
        .await
        .unwrap();
    let mut tx = store.access_tx().await.unwrap();
    change_member(&mut tx, &f.owner, org, "manager", Some("member"), None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(
        sign_in(store, google("invited", None), Some(&proof))
            .await
            .is_none()
    );
    let mut tx = store.access_tx().await.unwrap();
    change_member(&mut tx, &f.owner, org, "manager", Some("admin"), None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let recipient = sign_in(store, google("invited", None), Some(&proof))
        .await
        .unwrap();
    assert_eq!(
        membership(store, org, &recipient.user_id).await,
        Some(("member".into(), "invitation".into()))
    );
    assert!(membership(store, other, &recipient.user_id).await.is_none());
    assert!(
        sign_in(store, google("invited", None), Some(&proof))
            .await
            .is_none()
    );
}

#[tokio::test]
async fn roster_lookup_and_atomic_existing_account_additions_preserve_authority() {
    let f = Fixture::new().await;
    let store = &f.store;
    let org = &f.migrated_org;
    let candidate = account(store, "candidate", true).await;
    open_sign_in(&f).await;
    let duplicate = sign_in(store, google("candidate", None), None)
        .await
        .unwrap();
    let mut tx = store.access_tx().await.unwrap();
    assert!(
        lookup_account(&mut tx, &candidate, org, "candidate@example.org")
            .await
            .is_err()
    );
    assert!(
        add_members(&mut tx, &f.member, org, &["candidate".into()])
            .await
            .is_err()
    );
    assert!(
        set_workspace(&mut tx, &candidate, org, Some(DOMAIN))
            .await
            .is_err()
    );
    change_member(&mut tx, &f.owner, org, "member", Some("admin"), None)
        .await
        .unwrap();
    assert!(
        set_workspace(&mut tx, &f.member, org, Some(DOMAIN))
            .await
            .is_err()
    );
    assert!(
        set_workspace(&mut tx, &f.owner, org, Some("*.example.org"))
            .await
            .is_err()
    );
    assert!(
        lookup_account(&mut tx, &f.member, org, "candidate")
            .await
            .is_err()
    );
    let found = lookup_account(&mut tx, &f.member, org, "Candidate@Example.org")
        .await
        .unwrap();
    assert_eq!(found["people"].as_array().unwrap().len(), 2);
    assert!(found["people"][0].get("admin").is_none());
    tx.commit().await.unwrap();
    let mut tx = store.access_tx().await.unwrap();
    assert!(
        add_members(
            &mut tx,
            &f.member,
            org,
            &["candidate".into(), "unknown".into()]
        )
        .await
        .is_err()
    );
    tx.rollback().await.unwrap();
    assert!(membership(store, org, "candidate").await.is_none());
    let mut tx = store.access_tx().await.unwrap();
    add_members(
        &mut tx,
        &f.member,
        org,
        &["owner".into(), "member".into(), "candidate".into()],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    for (user, role) in [
        ("owner", "owner"),
        ("member", "admin"),
        ("candidate", "member"),
    ] {
        assert_eq!(membership(store, org, user).await.unwrap().0, role);
    }
    assert!(membership(store, org, &duplicate.user_id).await.is_none());
}

fn automatic(p: &Principal) -> AutomaticMember {
    AutomaticMember {
        user_id: p.user_id.clone(),
        source_domain: DOMAIN.into(),
    }
}

#[tokio::test]
async fn matching_accounts_join_shared_resources_once_and_removal_survives_sign_in() {
    let f = Fixture::new().await;
    let store = &f.store;
    let org = &f.migrated_org;
    open_sign_in(&f).await;
    let identity = || google("employee", Some("EXAMPLE.org"));
    let p = sign_in(store, identity(), None).await.unwrap();
    let mut tx = store.access_tx().await.unwrap();
    let audience = || Audience {
        audience: "organization".into(),
        organization_role: ArtifactRole::Commenter,
    };
    set_audience(&mut tx, &f.owner, &f.id, audience())
        .await
        .unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Canvas","objects":[]})).unwrap(),
    )
    .await
    .unwrap();
    boards::sharing::audience(&mut tx, &f.owner, &board.id, audience())
        .await
        .unwrap();
    for info in [
        management(&mut tx, &f.id).await.unwrap(),
        boards::sharing::management(&mut tx, &f.owner, &board.id)
            .await
            .unwrap(),
    ] {
        assert_eq!(info["organization_id"], *org);
        assert_eq!(info["organization_name"], "Imported");
    }
    set_workspace(&mut tx, &f.owner, org, Some(" Example.ORG "))
        .await
        .unwrap();
    assert!(
        authorize(&mut tx, &p, &f.id, Action::Comment)
            .await
            .is_err()
    );
    tx.commit().await.unwrap();
    for mut unverified in [
        google("employee", None),
        google("employee", Some("sub.example.org")),
        google("employee", Some("evil-example.org")),
        google("other", Some(DOMAIN)),
    ] {
        if unverified.subject == "other" {
            unverified.issuer = "https://issuer.test".into();
        }
        let signed = sign_in(store, unverified, None).await.unwrap();
        assert!(membership(store, org, &signed.user_id).await.is_none());
    }
    let signed = sign_in(store, identity(), None).await.unwrap();
    sign_in(store, identity(), None).await.unwrap();
    assert_eq!(
        membership(store, org, &signed.user_id).await,
        Some(("member".into(), "workspace".into()))
    );
    let mut tx = store.access_tx().await.unwrap();
    let events:Vec<String>=sqlx::query_scalar("SELECT credential FROM access_audit WHERE event='workspace_join' AND resource=$1 AND actor=$2")
        .bind(org).bind(&p.user_id).fetch_all(&mut *tx).await.unwrap();
    assert_eq!(events, [signed.credential_id]);
    authorize(&mut tx, &p, &f.id, Action::Comment)
        .await
        .unwrap();
    boards::authorize(&mut tx, Some(&p), &board.id)
        .await
        .unwrap();
    grant(&mut tx, &f.id, &p.user_id, ArtifactRole::Viewer, false)
        .await
        .unwrap();
    let ticket = preview_proof(&mut tx, &p, &f.id).await;
    change_member(&mut tx, &f.owner, org, &p.user_id, None, None)
        .await
        .unwrap();
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &ticket)
            .await
            .is_err()
    );
    assert!(
        boards::authorize(&mut tx, Some(&p), &board.id)
            .await
            .is_err()
    );
    assert_eq!(
        authorize(&mut tx, &p, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    tx.commit().await.unwrap();
    sign_in(store, identity(), None).await.unwrap();
    assert!(membership(store, org, &p.user_id).await.is_none());
    let mut tx = store.access_tx().await.unwrap();
    add_members(&mut tx, &f.owner, org, std::slice::from_ref(&p.user_id))
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hosted_membership_exclusions")
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        0
    );
    tx.commit().await.unwrap();
    sign_in(store, identity(), None).await.unwrap();
    assert_eq!(
        membership(store, org, &p.user_id).await.unwrap().1,
        "manual"
    );
}

#[tokio::test]
async fn stale_edits_cannot_overwrite_or_restore_memberships() {
    let f = Fixture::new().await;
    let org = &f.migrated_org;
    configure(&f, Some(DOMAIN)).await;
    open_sign_in(&f).await;
    let identity = || google("automatic", Some(DOMAIN));
    let user = sign_in(&f.store, identity(), None).await.unwrap().user_id;
    let h = Http::start(&f).await;
    let token = cli(&f.store, "owner").await;
    let path = format!("/api/organizations/{org}/members/{user}");
    let edit = async |body: Value| {
        h.post(&path)
            .bearer_auth(&token)
            .json(&body)
            .send()
            .await
            .unwrap()
            .status()
    };
    let automatic = json!({"role":"member","source":"workspace","source_domain":DOMAIN});
    let manual = json!({"role":"member","source":"manual","source_domain":null});
    let make_manual = json!({"role":"member","expected":automatic});
    let promote = json!({"role":"admin","expected":manual});
    // Only an explicit null role removes a member.
    assert_eq!(edit(json!({"expected":automatic})).await, 422);
    assert_eq!(edit(json!({"roles":"admin"})).await, 422);
    assert_eq!(edit(json!({"role":null,"expect":automatic})).await, 422);
    let mut old_domain = automatic.clone();
    old_domain["source_domain"] = json!("old.example.org");
    assert_eq!(edit(json!({"role":null,"expected":old_domain})).await, 409);
    assert_eq!(edit(make_manual.clone()).await, 204);
    let mut invited = manual.clone();
    invited["source"] = json!("invitation");
    assert_eq!(edit(json!({"role":null,"expected":invited})).await, 409);
    assert_eq!(edit(promote.clone()).await, 204);
    assert_eq!(edit(json!({"role":null,"expected":manual})).await, 409);
    assert_eq!(edit(make_manual.clone()).await, 409);
    assert_eq!(
        membership(&f.store, org, &user).await,
        Some(("admin".into(), "manual".into()))
    );
    // Legacy clients can still remove a member without a snapshot.
    assert_eq!(edit(json!({"role":null})).await, 204);
    assert_eq!(edit(make_manual).await, 409);
    assert_eq!(edit(promote).await, 409);
    sign_in(&f.store, identity(), None).await.unwrap();
    assert!(membership(&f.store, org, &user).await.is_none());
}

#[tokio::test]
async fn cleanup_rechecks_automatic_source_and_never_downgrades_roles() {
    let f = Fixture::new().await;
    let store = &f.store;
    let org = &f.migrated_org;
    configure(&f, Some(DOMAIN)).await;
    assert!(
        sign_in(store, google("denied", Some(DOMAIN)), None)
            .await
            .is_none()
    );
    open_sign_in(&f).await;
    let login = |name: &str| sign_in(store, google(name, Some(DOMAIN)), None);
    let owner = login("newowner").await.unwrap();
    let admin = login("newadmin").await.unwrap();
    let member = login("newmember").await.unwrap();
    let removable = login("automatic").await.unwrap();
    let mut tx = store.access_tx().await.unwrap();
    for (person, role) in [(&owner, "owner"), (&admin, "admin"), (&member, "member")] {
        change_member(&mut tx, &f.owner, org, &person.user_id, Some(role), None)
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    for (name, role) in [
        ("newowner", "owner"),
        ("newadmin", "admin"),
        ("newmember", "member"),
    ] {
        let p = login(name).await.unwrap();
        assert_eq!(
            membership(store, org, &p.user_id).await,
            Some((role.into(), "manual".into()))
        );
    }
    configure(&f, Some("other.org")).await;
    configure(&f, None).await;
    assert!(membership(store, org, &removable.user_id).await.is_some());
    for manual in [&owner, &admin, &member] {
        let mut tx = store.access_tx().await.unwrap();
        assert!(matches!(
            remove_automatic_members(
                &mut tx,
                &f.owner,
                org,
                &[automatic(&removable), automatic(manual)]
            )
            .await,
            Err(StoreError::LifecycleChanged)
        ));
        tx.rollback().await.unwrap();
    }
    let mut tx = store.access_tx().await.unwrap();
    remove_automatic_members(&mut tx, &admin, org, &[automatic(&removable)])
        .await
        .unwrap();
    tx.commit().await.unwrap();
    configure(&f, Some(DOMAIN)).await;
    login("automatic").await.unwrap();
    assert!(membership(store, org, &removable.user_id).await.is_none());
}

#[tokio::test]
async fn removal_revokes_outstanding_membership_invites_but_allows_explicit_reinstatement() {
    let f = Fixture::new().await;
    let store = &f.store;
    let org = &f.migrated_org;
    open_sign_in(&f).await;
    configure(&f, Some(DOMAIN)).await;
    // Admission folds ASCII only. Verify that lookup and removal retain É.
    let identity = || google("ÉMile", Some(DOMAIN));
    let p = sign_in(store, identity(), None).await.unwrap();
    let mut tx = store.access_tx().await.unwrap();
    let found = lookup_account(&mut tx, &f.owner, org, "Émile@Example.org")
        .await
        .unwrap();
    assert_eq!(found["people"][0]["id"], p.user_id);
    let distinct = lookup_account(&mut tx, &f.owner, org, "émile@example.org")
        .await
        .unwrap();
    assert_eq!(distinct["people"], json!([]));
    tx.commit().await.unwrap();
    let invite =
        |target| store.admission_invite(&f.owner, "Émile@Example.org", "google", GOOGLE, target);
    let pending = invite_proof(&invite(Some(org)).await.unwrap());
    let instance = invite_proof(&invite(None).await.unwrap());
    let mut tx = store.access_tx().await.unwrap();
    change_member(&mut tx, &f.owner, org, &p.user_id, None, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(sign_in(store, identity(), Some(&pending)).await.is_none());
    sign_in(store, identity(), Some(&instance)).await.unwrap();
    assert!(membership(store, org, &p.user_id).await.is_none());
    let fresh = invite_proof(&invite(Some(org)).await.unwrap());
    sign_in(store, identity(), Some(&fresh)).await.unwrap();
    assert_eq!(
        membership(store, org, &p.user_id).await.unwrap().1,
        "invitation"
    );
}

async fn handoff(store: &Store, name: &str) -> (String, String, String) {
    let verifier = hosted_auth::random_token().unwrap();
    let PendingLogin::Created(flow) = store
        .create_cli_login("http://localhost", &hosted_auth::cli_challenge(&verifier))
        .await
        .unwrap()
    else {
        panic!()
    };
    let (_, code) = store
        .complete_oidc_login(
            google(name, Some(DOMAIN)),
            Some(&flow),
            None,
            "google",
            None,
        )
        .await
        .unwrap()
        .unwrap()
        .cli_redirect
        .unwrap();
    (flow, code, verifier)
}

#[tokio::test]
async fn cli_uses_current_rules_and_exclusions_only_when_issuing_a_credential() {
    let f = Fixture::new().await;
    let store = &f.store;
    let org = &f.migrated_org;
    open_sign_in(&f).await;
    configure(&f, Some(DOMAIN)).await;
    let (flow, code, verifier) = handoff(store, "cli").await;
    assert!(
        store
            .exchange_cli_login(&flow, &code, "wrong")
            .await
            .unwrap()
            .is_none()
    );
    let user: String = sqlx::query_scalar("SELECT id FROM hosted_users WHERE subject='cli'")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert!(membership(store, org, &user).await.is_none());
    configure(&f, None).await;
    store
        .exchange_cli_login(&flow, &code, &verifier)
        .await
        .unwrap()
        .unwrap();
    assert!(membership(store, org, &user).await.is_none());
    let (flow, code, verifier) = handoff(store, "cli").await;
    configure(&f, Some(DOMAIN)).await;
    let token = store
        .exchange_cli_login(&flow, &code, &verifier)
        .await
        .unwrap()
        .unwrap();
    let p = store
        .hosted_principal(&token, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(membership(store, org, &user).await.unwrap().1, "workspace");
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT credential FROM access_audit WHERE event='workspace_join'"
        )
        .fetch_one(store.pool())
        .await
        .unwrap(),
        p.credential_id
    );
    let (flow, code, verifier) = handoff(store, "cli").await;
    let mut tx = store.access_tx().await.unwrap();
    change_member(&mut tx, &f.owner, org, &user, None, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    store
        .exchange_cli_login(&flow, &code, &verifier)
        .await
        .unwrap()
        .unwrap();
    assert!(membership(store, org, &user).await.is_none());
}

#[tokio::test]
async fn failed_migration_rolls_back_then_retries_and_reconnects() {
    let (db, store) = Database::new().await;
    downgrade(&db, &store).await;
    // The first collision resembles SQLite's migration marker. The second
    // forces failure after earlier DDL, which must roll back for retry.
    for (create, drop_table) in [
        (
            "CREATE TABLE hosted_membership_rules (id TEXT)",
            "DROP TABLE hosted_membership_rules",
        ),
        (
            "CREATE TABLE hosted_membership_exclusions (id TEXT)",
            "DROP TABLE hosted_membership_exclusions",
        ),
    ] {
        sqlx::query(create).execute(store.pool()).await.unwrap();
        assert!(db.try_open().await.is_err(), "{create}");
        sqlx::query(drop_table).execute(store.pool()).await.unwrap();
    }
    let upgraded = db.open().await;
    upgraded
        .pool()
        .acquire()
        .await
        .unwrap()
        .close()
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hosted_membership_exclusions")
            .fetch_one(upgraded.pool())
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn audit_failure_rolls_back_automatic_membership_and_credentials() {
    let f = Fixture::new().await;
    let store = &f.store;
    open_sign_in(&f).await;
    configure(&f, Some(DOMAIN)).await;
    let (flow, code, verifier) = handoff(store, "cli").await;
    sqlx::query("ALTER TABLE access_audit RENAME TO unavailable")
        .execute(store.pool())
        .await
        .unwrap();
    assert!(
        store
            .complete_oidc_login(google("web", Some(DOMAIN)), None, None, "google", None)
            .await
            .is_err()
    );
    assert!(
        store
            .exchange_cli_login(&flow, &code, &verifier)
            .await
            .is_err()
    );
    let counts: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM hosted_users WHERE subject='web'),
        (SELECT count(*) FROM hosted_credentials WHERE kind='cli'),
        (SELECT count(*) FROM hosted_memberships WHERE source='workspace')",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(counts, (0, 0, 0));
    sqlx::query("ALTER TABLE unavailable RENAME TO access_audit")
        .execute(store.pool())
        .await
        .unwrap();
    store
        .exchange_cli_login(&flow, &code, &verifier)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn organization_http_separates_management_from_instance_administration() {
    let f = Fixture::new().await;
    let org = &f.migrated_org;
    let mut tx = f.store.access_tx().await.unwrap();
    change_member(&mut tx, &f.owner, org, "member", Some("admin"), None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let h = Http::start(&f).await;
    let token = f
        .store
        .complete_oidc_login(
            Identity {
                issuer: "local".into(),
                ..google("member", None)
            },
            None,
            None,
            "local",
            None,
        )
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let path = format!("/api/organizations/{org}/members");
    let cookie = format!("__Host-scena-session={token}");
    let get = |path: &str| h.get(path).header("cookie", &cookie);
    assert_eq!(
        get("/api/administration").send().await.unwrap().status(),
        403
    );
    let roster: Value = get(&path).send().await.unwrap().json().await.unwrap();
    assert_eq!(roster["role"], "admin");
    assert_eq!(roster["google_workspace"], false);
    let post = || {
        h.post(&path)
            .header("cookie", &cookie)
            .header("origin", "https://app.example.org")
            .json(&json!({"user_ids":["outsider"]}))
    };
    assert_eq!(post().send().await.unwrap().status(), 403);
    assert_eq!(
        post()
            .header("x-scena-csrf", hosted_auth::digest("csrf", &token))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(
        membership(&f.store, org, "outsider").await.unwrap().1,
        "manual"
    );
    let cli = cli(&f.store, "member").await;
    assert_eq!(
        h.post(&format!("{path}/outsider"))
            .bearer_auth(cli)
            .json(&json!({"role":null}))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM hosted_membership_exclusions WHERE org_id=$1 AND user_id='outsider'").bind(org).fetch_one(f.store.pool()).await.unwrap(),1);
}

#[tokio::test]
async fn upgrade_preserves_postgres_v9_transfers() {
    let f = Fixture::new().await;
    if !matches!(f.database, Database::Postgres(_)) {
        return;
    }
    downgrade(&f.database, &f.store).await;
    sqlx::raw_sql(crate::store::transfer::SCHEMA)
        .execute(f.store.pool())
        .await
        .unwrap();
    sqlx::raw_sql("INSERT INTO incoming_review_transfers(id,publisher,organization,state) VALUES ('transfer','owner','org','pending');
                   UPDATE scena_schema SET version=9").execute(f.store.pool()).await.unwrap();
    f.store.pool().close().await;
    let store = f.database.open().await;
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT state FROM incoming_review_transfers WHERE id='transfer'"
        )
        .fetch_one(store.pool())
        .await
        .unwrap(),
        "pending"
    );
    assert!(
        store
            .admission_overview(&f.owner)
            .await
            .unwrap()
            .default_organization_id
            .is_none()
    );
}
