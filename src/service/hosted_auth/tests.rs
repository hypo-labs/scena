use super::*;
use crate::store::hosted_auth;

#[test]
fn return_paths_and_loopback_urls_allow_only_expected_destinations() {
    let valid = "/reviews/64e56c64-a131-46d6-bfec-9c2f28d70e80?panel=discussion#thread";
    assert_eq!(safe_return(Some(valid)), valid);
    assert_eq!(safe_return(Some("/administration")), "/administration");
    for invalid in [
        "https://outside.test/",
        "//outside.test/",
        "/\\outside.test",
        "/reviews/..",
        "/reviews/%2Foutside.test",
        "/reviews/id/../../",
        "/reviews/id\r\nSet-Cookie:abc",
    ] {
        assert_eq!(safe_return(Some(invalid)), "/");
    }
    assert!(loopback_callback("http://127.0.0.1:30211/auth/callback").is_some());
    for invalid in [
        "http://localhost:30211/auth/callback",
        "https://127.0.0.1:30211/auth/callback",
        "http://127.0.0.1:0/auth/callback",
        "http://127.0.0.1:30211/auth/callback?code=code",
        "http://127.0.0.1:30211/auth/callback#secret",
        "http://127.0.0.1:30211@outside.test/auth/callback",
    ] {
        assert!(loopback_callback(invalid).is_none(), "{invalid}");
    }
}

#[test]
fn session_cookies_remain_host_only_on_issue_and_expiration() {
    let token = random_token().unwrap();
    let mut response = StatusCode::NO_CONTENT.into_response();
    set_cookie(&mut response, LOGIN_COOKIE, &token, LOGIN_TTL);
    set_cookie(&mut response, SESSION_COOKIE, &token, BROWSER_TTL);
    set_cookie(&mut response, SESSION_COOKIE, "", 0);

    let cookies: Vec<_> = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| value.to_str().unwrap())
        .collect();
    assert_eq!(cookies.len(), 3);
    for (cookie, name, value, age) in [
        (cookies[0], "__Host-scena-login", token.as_str(), LOGIN_TTL),
        (
            cookies[1],
            "__Host-scena-session",
            token.as_str(),
            BROWSER_TTL,
        ),
        (cookies[2], "__Host-scena-session", "", 0),
    ] {
        let mut parts = cookie.split("; ");
        assert_eq!(parts.next().unwrap(), format!("{name}={value}"));
        let flags: Vec<_> = parts.collect();
        for required in ["Secure", "HttpOnly", "Path=/", "SameSite=Lax"] {
            assert!(flags.contains(&required), "{required} missing from {name}");
        }
        assert!(flags.contains(&format!("Max-Age={age}").as_str()));
        assert!(
            !flags
                .iter()
                .any(|flag| flag.to_ascii_lowercase().starts_with("domain="))
        );
    }
}

#[test]
fn session_selection_rejects_duplicates_within_and_across_cookie_headers() {
    let token = random_token().unwrap();
    let session = format!("{SESSION_COOKIE}={token}");
    let mut headers = HeaderMap::new();
    headers.append(
        header::COOKIE,
        format!("{LOGIN_COOKIE}={token}; theme=dark")
            .parse()
            .unwrap(),
    );
    assert_eq!(cookie(&headers, SESSION_COOKIE), None);
    headers.append(header::COOKIE, session.parse().unwrap());
    assert_eq!(cookie(&headers, SESSION_COOKIE), Some(token.as_str()));

    let other = format!("{SESSION_COOKIE}={}", random_token().unwrap());
    headers.append(header::COOKIE, other.parse().unwrap());
    assert_eq!(cookie(&headers, SESSION_COOKIE), None);
    headers.insert(
        header::COOKIE,
        format!("{session}; {other}").parse().unwrap(),
    );
    assert_eq!(cookie(&headers, SESSION_COOKIE), None);
}

#[test]
fn hosted_origins_keep_nondefault_ports_and_exclude_resource_urls() {
    for (raw, expected) in [
        ("https://APP.example.org:443/", "app.example.org"),
        ("https://app.example.org:8443", "app.example.org:8443"),
        ("https://[::1]:8443", "[::1]:8443"),
    ] {
        assert_eq!(authority(&https_origin(raw).unwrap()), expected);
    }
    for raw in [
        "http://app.example.org",
        "https://user@app.example.org",
        "https://app.example.org/path",
        "https://app.example.org/?query",
        "https://app.example.org/#fragment",
    ] {
        assert!(https_origin(raw).is_err(), "{raw}");
    }
}

#[tokio::test]
async fn protected_admission_checks_host_and_browser_writes_and_revokes_sessions() {
    let directory = tempfile::tempdir().unwrap();
    hosted_auth::init(directory.path()).await.unwrap();
    let store = Store::open_protected(directory.path()).await.unwrap();
    let mut app = HostedAuth::test_app(
        store,
        "https://app.example.test",
        "https://preview.example.test",
    )
    .unwrap();
    Arc::get_mut(&mut app).unwrap().cli_starts = RateLimit::new(0, Duration::from_secs(1));
    let mut cookies = Vec::new();
    for user in ["first", "second"] {
        sqlx::query("INSERT INTO hosted_users(id,issuer,subject,display_name) VALUES($1,'https://issuer.example.test',$1,$1)")
            .bind(user).execute(app.store.pool()).await.unwrap();
        let login = app
            .store
            .complete_oidc_login(
                hosted_auth::Identity {
                    issuer: "https://issuer.example.test".to_owned(),
                    subject: user.to_owned(),
                    email: None,
                    display_name: user.to_owned(),
                    hosted_domain: None,
                },
                None,
                None,
                "provider",
                None,
            )
            .await
            .unwrap()
            .unwrap();
        cookies.push(format!("{SESSION_COOKIE}={}", login.browser_token.unwrap()));
    }
    sqlx::query("UPDATE hosted_users SET instance_admin=1 WHERE id='first'")
        .execute(app.store.pool())
        .await
        .unwrap();
    let cli_token = random_token().unwrap();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES('cli','first','cli',$1,unixepoch()+3600)")
        .bind(hosted_auth::credential_digest(&cli_token)).execute(app.store.pool()).await.unwrap();
    let private = Router::new()
        .route("/preview/fixture", get(|| async { "Preview" }))
        .route("/api/write", post(|| async { StatusCode::NO_CONTENT }));
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    let running = tokio::spawn(async move {
        axum::serve(server, protected_router(app, private))
            .await
            .unwrap()
    });
    // Install the same TLS provider used by the runtime before building the test client.
    secure_http(None).unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request = |method, host: &str, path: &str| {
        client
            .request(method, format!("{base}{path}"))
            .header(header::HOST, host)
    };
    let app_host = "app.example.test";
    let app_origin = "https://app.example.test";
    let preview_host = "preview.example.test";
    for (host, expected, role) in [
        (app_host, 200, Some("app")),
        (preview_host, 200, Some("preview")),
        ("wrong.example.test", 403, None),
    ] {
        let response = request(Method::GET, host, "/readyz").send().await.unwrap();
        assert_eq!(response.status(), expected);
        if let Some(role) = role {
            assert_eq!(response.headers()[READY_HOST_ROLE], role);
            assert_eq!(response.headers()[READY_MODE], "authenticated");
            assert_eq!(response.headers()[READY_VERSION], env!("CARGO_PKG_VERSION"));
            assert_eq!(response.text().await.unwrap(), "ready");
        } else {
            assert!(!response.headers().contains_key(READY_HOST_ROLE));
        }
    }
    assert_eq!(
        request(Method::GET, "wrong.example.test", "/api/auth/session")
            .header("x-forwarded-host", app_host)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    for (host, path) in [
        (app_host, "/preview/fixture"),
        (preview_host, "/api/auth/session"),
        (app_host, "/api/reviews/device-review"),
        (app_host, "/api/publish"),
    ] {
        assert_eq!(
            request(Method::GET, host, path)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    for path in ["/auth/login/local", "/auth/callback/local"] {
        assert_eq!(
            request(Method::HEAD, app_host, path)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
    }
    let limited = request(Method::POST, app_host, "/api/auth/cli/start")
        .json(&serde_json::json!({ "callback": "http://127.0.0.1:30211/auth/callback", "challenge": random_token().unwrap() }))
        .send().await.unwrap();
    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(limited.headers()[header::RETRY_AFTER], "1");

    let preview = request(Method::GET, preview_host, "/preview/fixture")
        .send()
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    assert!(
        preview
            .headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("frame-ancestors https://app.example.test")
    );

    let bootstrap = request(Method::GET, app_host, "/auth/bootstrap")
        .header(header::COOKIE, &cookies[0])
        .send()
        .await
        .unwrap();
    assert_eq!(bootstrap.status(), StatusCode::OK);
    assert_eq!(bootstrap.headers()[header::REFERRER_POLICY], "same-origin");

    let state = request(Method::GET, app_host, "/api/auth/session")
        .header(header::COOKIE, &cookies[0])
        .send()
        .await
        .unwrap()
        .json::<serde_json::Value>()
        .await
        .unwrap();
    let csrf = state["csrf_token"].as_str().unwrap();
    assert_eq!(state["user"]["name"], "first");
    for (origin, header_csrf) in [
        (None, Some(csrf)),
        (Some(app_origin), None),
        (Some("https://preview.example.test"), Some(csrf)),
        (Some(app_origin), Some("wrong")),
    ] {
        let mut call =
            request(Method::POST, app_host, "/api/write").header(header::COOKIE, &cookies[0]);
        if let Some(origin) = origin {
            call = call.header(header::ORIGIN, origin)
        }
        if let Some(csrf) = header_csrf {
            call = call.header(CSRF_HEADER, csrf)
        }
        assert_eq!(call.send().await.unwrap().status(), StatusCode::FORBIDDEN);
    }
    let authorized = |path| {
        request(Method::POST, app_host, path)
            .header(header::COOKIE, &cookies[0])
            .header(header::ORIGIN, app_origin)
            .header(CSRF_HEADER, csrf)
    };
    assert_eq!(
        authorized("/api/write").send().await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let mut impact = String::new();
    for (cookie, status) in [
        (&cookies[0], StatusCode::OK),
        (&cookies[1], StatusCode::FORBIDDEN),
    ] {
        let response = request(Method::GET, app_host, "/api/administration")
            .header(header::COOKIE, cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        if status == StatusCode::OK {
            let overview: serde_json::Value = response.json().await.unwrap();
            impact = overview["impact"].as_str().unwrap().to_owned();
        }
    }
    assert_eq!(
        request(Method::GET, app_host, "/api/administration")
            .bearer_auth(&cli_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(Method::POST, app_host, "/api/administration/policy")
            .header(header::COOKIE, &cookies[0])
            .json(&serde_json::json!({"mode":"open","domain":null,"impact":impact}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        authorized("/api/administration/policy")
            .json(&serde_json::json!({"mode":"open","domain":null,"impact":impact}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        authorized("/api/administration/people/first")
            .json(&serde_json::json!({"admin":false,"disabled":true,"expected":{"admin":true,"disabled":false}}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let logout = authorized("/api/auth/logout").send().await.unwrap();
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    let cleared = logout
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap();
    assert_eq!(
        cleared,
        "__Host-scena-session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0"
    );
    for (index, expected) in [false, true].into_iter().enumerate() {
        let session = request(Method::GET, app_host, "/api/auth/session")
            .header(header::COOKIE, &cookies[index])
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(session["authenticated"], expected);
    }
    running.abort();
}
