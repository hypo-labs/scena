import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { join } from 'node:path';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const execute = promisify(execFile);
const [binary, run] = process.argv.slice(2);
const data = join(run, 'data');
const authConfig = join(run, 'auth.json');
const ca = join(run, 'ca.pem');
const tlsOptions = { key: readFileSync(join(run, 'tls.key')), cert: readFileSync(join(run, 'tls.pem')) };
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('SCENA_') && !/proxy/i.test(key)));
Object.assign(environment, {
    SCENA_CONFIG: join(run, 'config.json'),
    SSL_CERT_FILE: ca,
    SCENA_NO_BROWSER: '1',
    SCENA_MCP: '1',
    SCENA_MCP_REDIRECT_URIS: 'https://client.example/callback',
});
const redirectUri = environment.SCENA_MCP_REDIRECT_URIS;
const scope = 'scena:read scena:write offline_access';
const hash = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding);
const secret = () => randomBytes(32).toString('hex');
const serverSockets = new Set();
const clients = [];
const servers = [];
let processServer;
let serverLog = '';

// Every listener binds a fresh loopback port. The TLS proxy forwards bytes so
// Streamable HTTP requests keep their real method, headers and streaming body.
async function listen(server) {
    server.on('connection', socket => {
        serverSockets.add(socket);
        socket.on('close', () => serverSockets.delete(socket));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    servers.push(server);
    return server.address().port;
}

async function startFixture() {
    // The OIDC fixture supplies discovery metadata only. Seed an already signed
    // in browser below to exercise Scena's OAuth consent without a third-party login.
    let issuer;
    const issuerServer = https.createServer(tlsOptions, (request, response) => {
        const body = request.url === '/.well-known/openid-configuration' ? {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['RS256'],
        } : request.url === '/jwks' ? { keys: [] } : null;
        response.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
    });
    issuer = `https://127.0.0.1:${await listen(issuerServer)}`;
    const reserved = net.createServer();
    const backend = await listen(reserved);
    await new Promise(resolve => reserved.close(resolve));
    servers.pop();
    const proxy = tls.createServer(tlsOptions, socket => {
        const upstream = net.connect(backend, '127.0.0.1');
        socket.on('error', () => upstream.destroy());
        socket.on('close', () => upstream.destroy());
        upstream.on('error', () => socket.destroy());
        upstream.on('close', () => socket.destroy());
        socket.pipe(upstream).pipe(socket);
    });
    const port = await listen(proxy);
    const origin = `https://127.0.0.1:${port}`;
    writeFileSync(authConfig, JSON.stringify({ ca_file: ca, providers: [{
        id: 'local', issuer, client_id: 'scena-mcp-qa', client_secret_env: 'QA_OIDC_SECRET',
    }] }));
    environment.QA_OIDC_SECRET = secret();
    await execute(binary, ['hosted', 'init', '--data-dir', data], { env: environment });
    processServer = spawn(binary, [
        'serve', '--authenticated', '--data-dir', data, '--auth-config', authConfig,
        '--listen', `127.0.0.1:${backend}`, '--public-url', origin,
        '--preview-origin', `https://localhost:${port}`,
    ], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [processServer.stdout, processServer.stderr]) {
        stream.on('data', chunk => { serverLog += chunk.toString(); });
    }
    for (let attempt = 0; attempt < 100; attempt++) {
        assert.equal(processServer.exitCode, null, 'Scena stopped during startup');
        try {
            const response = await fetch(`${origin}/readyz`, { signal: AbortSignal.timeout(1000) });
            if (response.ok) {
                assert.equal(response.headers.get('x-scena-mode'), 'authenticated');
                return { origin, issuer };
            }
        } catch (error) {
            if (attempt === 99) throw error;
        }
        await delay(100);
    }
    throw new Error('Scena did not become ready');
}

async function seedAccounts(origin, issuer) {
    const accounts = ['Alice', 'Bob'].map(name => ({
        name, user: randomUUID(), organization: randomUUID(), browser: secret(), cli: secret(),
        profile: join(run, name),
    }));
    // Seed only the freshly created disposable SQLite volume and CLI profiles.
    // Use real credential digests and cookie/CLI authentication on every request.
    await execute('python3', ['-c', `
import hashlib, json, sqlite3, sys, time, uuid
accounts, issuer, directory = json.loads(sys.argv[1])
with sqlite3.connect(directory + '/reviews.sqlite3') as connection:
    connection.execute('PRAGMA foreign_keys=ON')
    for account in accounts:
        user, org, name = account['user'], account['organization'], account['name']
        connection.execute('INSERT INTO hosted_users(id,issuer,subject,email,display_name) VALUES(?,?,?,?,?)',
                           (user, issuer, user, name.lower()+'@example.test', name))
        connection.execute('INSERT INTO hosted_organizations(id,name) VALUES(?,?)', (org, name+' QA'))
        connection.execute('INSERT INTO hosted_memberships(org_id,user_id,role) VALUES(?,?,?)', (org,user,'owner'))
        for kind in ('browser','cli'):
            digest = hashlib.sha256(('scena-hosted/credential/'+account[kind]).encode()).hexdigest()
            connection.execute('INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES(?,?,?,?,?)',
                               (str(uuid.uuid4()),user,kind,digest,int(time.time())+3600))
`, JSON.stringify([accounts, issuer, data])]);
    for (const account of accounts) {
        mkdirSync(account.profile, { mode: 0o700 });
        writeFileSync(join(account.profile, `hosted-credential-${hash(origin)}`), account.cli,
            { mode: 0o600 });
    }
    return accounts;
}

async function cli(origin, account, ...args) {
    const result = await execute(binary, ['--remote', origin, ...args], {
        env: { ...environment, SCENA_PROFILE: account.profile }, timeout: 30_000,
    });
    return result.stdout;
}

async function checked(response, expected = 200) {
    assert.equal(response.status, expected, `${response.url} returned ${response.status}`);
    return response;
}

async function postForm(origin, path, fields, expected = 200, headers = {}) {
    return checked(await fetch(origin + path, {
        method: 'POST', body: new URLSearchParams(fields), headers, redirect: 'manual',
    }), expected);
}

async function consent(origin, account, url, state, selected = [], decision = 'allow') {
    const approval = await fetch(url, { redirect: 'manual' });
    assert.ok([302, 303, 307].includes(approval.status));
    const consentUrl = new URL(approval.headers.get('Location'), origin);
    assert.equal(consentUrl.origin, origin);
    assert.ok(consentUrl.pathname.startsWith('/auth/mcp/'));
    const cookie = `__Host-scena-session=${account.browser}`;
    const page = await checked(await fetch(consentUrl, { headers: { Cookie: cookie } }));
    const html = await page.text();
    const csrf = html.match(/name="csrf"[^>]*value="([a-f0-9]+)"/)?.[1];
    assert.ok(csrf, 'consent page contains a CSRF token');
    for (const name of selected) assert.ok(html.includes('name="' + name + '" value="yes"'));
    const choices = Object.fromEntries(selected.map(name => [name, 'yes']));
    const approved = await postForm(origin, consentUrl.pathname, { csrf, decision, ...choices }, 200,
        { Cookie: cookie, Origin: origin });
    const callback = new URL(approved.headers.get('Refresh').replace(/^0;\s*url=/i, ''));
    assert.equal(callback.origin + callback.pathname, redirectUri);
    assert.equal(callback.searchParams.get('state'), state);
    assert.equal(callback.searchParams.get('iss'), origin);
    return callback;
}

// Exercise SDK discovery, dynamic registration and the SDK's PKCE implementation.
async function sdkReadOnly(origin, account) {
    let client, tokens, verifier, url;
    const state = secret();
    const provider = {
        redirectUrl: redirectUri,
        clientMetadata: {
            redirect_uris: [redirectUri], token_endpoint_auth_method: 'none',
            grant_types: ['authorization_code'], response_types: ['code'],
        },
        clientInformation: () => client,
        saveClientInformation: value => { client = value; },
        tokens: () => tokens,
        saveTokens: value => { tokens = value; },
        codeVerifier: () => verifier,
        saveCodeVerifier: value => { verifier = value; },
        state: () => state,
        redirectToAuthorization: target => { url = target; },
    };
    const options = { serverUrl: new URL('/mcp', origin), scope: 'scena:read' };
    assert.equal(await auth(provider, options), 'REDIRECT');
    assert.equal(client.scope, 'scena:read');
    const callback = await consent(origin, account, url, state);
    const authorizationCode = callback.searchParams.get('code');
    assert.equal(await auth(provider, { ...options, authorizationCode }), 'AUTHORIZED');
    assert.equal(tokens.scope, 'scena:read');
    return tokens;
}

async function authorize(origin, account, scopes, rejectVerifier = false, selected = [], decision = 'allow') {
    const registration = await checked(await fetch(`${origin}/oauth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            client_name: 'Scena SDK QA', redirect_uris: [redirectUri],
            token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
        }),
    }), 201);
    const { client_id } = await registration.json();
    assert.ok(client_id);
    const verifier = secret();
    const state = secret();
    const resource = `${origin}/mcp`;
    const params = new URLSearchParams({
        response_type: 'code', client_id, redirect_uri: redirectUri, resource, scope: scopes, state,
        code_challenge: hash(verifier, 'base64url'), code_challenge_method: 'S256',
    });
    if (!scopes) params.delete('scope');
    const callback = await consent(origin, account, `${origin}/oauth/authorize?${params}`, state, selected, decision);
    const exchange = { grant_type: 'authorization_code', client_id, redirect_uri: redirectUri,
        resource, code: callback.searchParams.get('code'), code_verifier: verifier };
    assert.ok(exchange.code);
    if (rejectVerifier) {
        await postForm(origin, '/oauth/token', { ...exchange, code_verifier: secret() }, 400);
        await postForm(origin, '/oauth/token', exchange, 400);
        return;
    }
    const token = await (await postForm(origin, '/oauth/token', exchange)).json();
    assert.ok(token.access_token);
    assert.equal(token.token_type.toLowerCase(), 'bearer');
    await postForm(origin, '/oauth/token', exchange, 400);
    return { ...token, client_id, resource };
}

async function connect(origin, token) {
    const identity = { token };
    const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        fetch: async (url, init) => {
            // Leave room under the server's 64 requests/second limit on fast
            // runners. Concurrent calls still start together. Never replay a write.
            await delay(30);
            const headers = new Headers(init.headers);
            headers.set('Authorization', `Bearer ${identity.token}`);
            const response = await fetch(url, { ...init, headers });
            assert.equal(response.headers.has('mcp-session-id'), false);
            return response;
        },
    });
    const client = new Client({ name: 'scena-sdk-qa', version: '1.0.0' });
    clients.push(client);
    await client.connect(transport);
    assert.equal(client.getServerVersion().name.toLowerCase(), 'scena');
    return { client, identity };
}

async function tool(session, name, args = {}) {
    const result = await session.client.callTool({ name, arguments: args });
    assert.ok(!result.isError, `${name} returned a tool error`);
    assert.ok(result.structuredContent, `${name} returned no structured content`);
    return result.structuredContent;
}

async function refused(session, name, args) {
    const result = await session.client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, `${name} must return a tool error`);
}

async function unavailable(session, name, args) {
    await assert.rejects(session.client.callTool({ name, arguments: args }), { code: -32602 });
}

const htmlA = '<!doctype html><html><head><title>CLI QA</title></head><body><h1 data-scena-anchor="headline">Résumé 🎨</h1></body></html>';
const htmlB = htmlA.replace('Résumé 🎨', 'Updated 🦀');

async function verify() {
    const { origin, issuer } = await startFixture();
    const [alice, bob] = await seedAccounts(origin, issuer);
    const file = join(run, 'review.html');
    writeFileSync(file, htmlA);
    const published = JSON.parse(await cli(origin, alice, 'publish', file,
        '--organization', alice.organization, '--agent'));
    const review_id = published.id;
    assert.ok(review_id);
    console.log('Authenticated fixture and CLI publish passed');

    const protectedResource = await (await checked(await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`))).json();
    assert.equal(protectedResource.resource, `${origin}/mcp`);
    assert.deepEqual(protectedResource.authorization_servers, [origin]);
    const metadata = await (await checked(await fetch(`${origin}/.well-known/oauth-authorization-server`))).json();
    assert.equal(metadata.issuer, origin);
    assert.equal(metadata.registration_endpoint, `${origin}/oauth/register`);
    assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
    const missing = await checked(await fetch(`${origin}/mcp`), 401);
    assert.match(missing.headers.get('WWW-Authenticate'), /resource_metadata=/i);
    for (const authorization of [`Bearer ${alice.cli}`, 'Bearer invalid']) {
        await checked(await fetch(`${origin}/mcp`, { headers: { Authorization: authorization } }), 401);
    }
    await authorize(origin, alice, 'scena:read', true);
    const tokenA = await authorize(origin, alice, scope);
    await checked(await fetch(`${origin}/mcp`, { headers: { Cookie: `__Host-scena-session=${alice.browser}` } }), 403);
    await checked(await fetch(`${origin}/api/reviews`, { headers: { Authorization: `Bearer ${tokenA.access_token}` } }), 401);
    const tokenB = await authorize(origin, bob, scope);
    const readToken = await sdkReadOnly(origin, alice);
    assert.ok(tokenA.refresh_token);
    assert.ok(!readToken.refresh_token);
    console.log('Resource discovery, PKCE, consent, code replay and credential isolation passed');

    const a = await connect(origin, tokenA.access_token);
    const b = await connect(origin, tokenB.access_token);
    const read = await connect(origin, readToken.access_token);
    const names = (await a.client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(names, ['comment', 'get_guide', 'inspect_html', 'list_organizations', 'list_reviews', 'open_scena', 'publish', 'read_feedback', 'read_html', 'reply', 'show_review']);
    const descriptors = (await a.client.listTools()).tools;
    const uri = descriptors.find(t => t.name === 'show_review')._meta.ui.resourceUri;
    assert.match(uri, /^ui:\/\/scena\/workspace-[a-f0-9]{64}\.html$/);
    assert.equal(descriptors.find(t => t.name === 'publish')._meta.ui.resourceUri, uri);
    assert.equal(descriptors.find(t => t.name === 'inspect_html')._meta.ui.resourceUri, uri);
    assert.deepEqual(descriptors.find(t => t.name === 'read_html')._meta.ui.visibility, ['model', 'app']);
    assert.deepEqual(descriptors.find(t => t.name === 'publish')._meta.ui.visibility, ['model']);
    const launch = descriptors.find(t => t.name === 'open_scena');
    assert.equal(launch._meta.ui.resourceUri, uri);
    assert.deepEqual(launch._meta.ui.entrypoints, [{ type: 'global' }, { type: 'thread' }]);
    const home = await tool(read, 'open_scena');
    assert.equal(home.start, 'create');
    assert.equal(home.can_create_canvas, false);
    assert.equal(home.reviews, undefined);
    const resources = await read.client.listResources();
    assert.equal(resources.resources[0].uri, uri);
    const skillUri = 'skill://scena/SKILL.md';
    assert.ok(resources.resources.some(r => r.uri === skillUri));
    const skill = await read.client.readResource({ uri: skillUri });
    assert.match(skill.contents[0].text, /get_guide/);
    const paper = await read.client.readResource({ uri: 'skill://scena/references/taste-paper.md' });
    assert.equal(paper.contents[0].text, (await tool(read, 'get_guide', { topic: 'taste-paper' })).content);
    const { contents: [app] } = await read.client.readResource({ uri });
    assert.equal(app.mimeType, 'text/html;profile=mcp-app');
    assert.equal(app.text, readFileSync(join(process.env.SCENA_QA_WEB, 'dist/mcp-app.html'), 'utf8'));
    assert.deepEqual(app._meta.ui.csp.connectDomains, []);
    await assert.rejects(read.client.readResource({ uri: uri + '?token' }), { code: -32002 });
    const shown = await read.client.callTool({ name: 'show_review', arguments: { review_id } });
    assert.equal(shown.structuredContent.can_write, false);
    assert.equal(shown._meta.scenaPreview, htmlA);
    assert.ok(!JSON.stringify(shown.content).includes('Résumé'));
    await refused(b, 'show_review', { review_id });
    console.log('MCP Apps discovery, bundled resource, scoped preview and plain text fallback passed');
    const organizations = (await tool(a, 'list_organizations')).organizations;
    assert.deepEqual(organizations, JSON.parse(await cli(origin, alice, 'org', 'list')).organizations);
    const actual = await tool(a, 'list_reviews');
    const cliReviews = JSON.parse(await cli(origin, alice, 'review', 'list', '--agent')).reviews;
    assert.deepEqual(actual.reviews.map(r => [r.review_id, r.revision]), cliReviews.map(r => [r.review, r.revision]));
    assert.equal(actual.reviews[0].review_id, review_id);
    assert.equal((await tool(b, 'list_reviews')).reviews.length, 0);
    await refused(b, 'read_html', { review_id });
    const html = await cli(origin, alice, 'review', 'export', review_id);
    const current = await tool(a, 'read_html', { review_id });
    assert.equal(current.html, html);
    let chunks = '';
    let offset = 0;
    do {
        const page = await tool(a, 'read_html', { review_id, revision: current.revision, offset, limit: 13 });
        chunks += page.html;
        assert.ok(page.next_offset == null || page.next_offset > offset);
        offset = page.next_offset;
    } while (offset != null);
    assert.equal(chunks, html);
    const readNames = (await read.client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(readNames, ['get_guide', 'inspect_html', 'list_organizations', 'list_reviews', 'open_scena', 'read_feedback', 'read_html', 'show_review']);
    await unavailable(read, 'publish', { review_id, html: htmlB });
    await unavailable(read, 'comment', { review_id, anchor: 'headline', body: 'Forbidden', attempt: randomUUID() });
    console.log('SDK tool catalog, CLI lists/export, Unicode pagination, access and read scope passed');

    const guide = await tool(read, 'get_guide');
    assert.ok(guide.topics.includes('starter-interactive'));
    const inline = await tool(read, 'get_guide', { topic: 'starter-inline' });
    assert.equal((await read.client.readResource({ uri: 'skill://scena/assets/inline/index.html' })).contents[0].text, inline.content);
    const starter = await tool(read, 'get_guide', { topic: 'starter-document' });
    await tool(read, 'inspect_html', { html: starter.content });
    await refused(read, 'get_guide', { topic: '../config' });
    const inspection = await tool(read, 'inspect_html', { html });
    assert.equal(inspection.revision, current.revision);
    const draft = { html: `<!doctype html><html><head><title>Release plan</title>
        <style>
          body { margin: 0; padding: 6%; background: #f7efe2; color: #2d2118; font: 17px 'Instrument Sans', sans-serif }
          h1 { font: 500 clamp(32px, 6vw, 56px) Fraunces, serif; margin: 12px 0 22px }
          small { text-transform: uppercase; letter-spacing: .1em; color: #833e2a; font-weight: 700 }
          p { border-top: 1px solid #cdbba7; margin: 0; padding: 14px 0 }
          b { display: inline-block; min-width: 28%; color: #833e2a }
        </style></head><body><small>Field notes / Product</small><h1 data-scena-anchor="headline">Release plan</h1>
        <p><b>01 · Draft</b> Check the artifact and its anchors.</p>
        <p><b>02 · Review</b> Collect feedback on the canvas.</p>
        <p><b>03 · Publish</b> Keep the review link.</p></body></html>`, taste: 'paper' };
    const inspected = await read.client.callTool({ name: 'inspect_html', arguments: draft });
    const styled = inspected.structuredContent;
    assert.equal(styled.draft, true);
    assert.match(inspected._meta.scenaPreview, /@font-face/);
    assert.equal(Buffer.byteLength(inspected._meta.scenaPreview), styled.bytes);
    assert.ok(!JSON.stringify(inspected.content).includes('Release plan'));
    assert.equal(styled.review_id, undefined);
    const saved = await tool(a, 'publish', { ...draft, organization_id: alice.organization });
    assert.equal(saved.revision, styled.revision);
    const editable = await tool(read, 'read_html', { review_id: saved.review_id, editable: true });
    assert.equal(editable.html, draft.html);
    assert.equal(editable.taste, draft.taste);
    console.log('Skill, starter validation, CLI digest and editable font round trip passed');

    const optional = ['scena:canvas:read', 'scena:canvas:write', 'scena:submissions:read', 'scena:submissions:write', 'scena:placements:write'];
    const writesOnly = await authorize(origin, alice, null, false, optional.filter(s => s.endsWith(':write')));
    assert.equal(writesOnly.scope, scope);
    const extended = await authorize(origin, alice, null, false, optional);
    const selected = await connect(origin, extended.access_token);
    const extraNames = (await selected.client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(extraNames, [...names, 'list_canvases', 'read_canvas', 'list_canvas_requests',
        'read_canvas_request', 'create_canvas', 'edit_canvas', 'comment_canvas', 'update_canvas_request',
        'list_submissions', 'read_submission', 'advance_submission', 'place_artifact'].sort());
    await unavailable(a, 'list_canvases', {});
    await unavailable(a, 'list_submissions', { review_id });
    await refused(selected, 'list_submissions', { review_id });
    const canvas = await tool(selected, 'create_canvas', { title: 'Release workspace', organization_id: alice.organization });
    const { canvas_id } = canvas;
    assert.ok(canvas_id);
    assert.equal(canvas.can_write, true);
    assert.equal(canvas.can_comment, true);
    const note = { id: 'n', kind: 'note', text: 'Review the draft', x: 1, y: 2, w: 120, h: 80 };
    const change = { canvas_id, version: canvas.version, put: [note] };
    await tool(selected, 'edit_canvas', change);
    await refused(selected, 'edit_canvas', change);
    const limited = await authorize(origin, alice, null, false, optional.slice(0, 2), 'read');
    assert.equal(limited.scope, 'scena:read offline_access scena:canvas:read');
    const viewer = await connect(origin, limited.access_token);
    const board = await tool(viewer, 'read_canvas', { canvas_id });
    assert.equal(board.can_write, false);
    assert.equal(board.can_comment, false);
    assert.equal(board.offset, 0);
    assert.ok(board.snapshot);
    await refused(viewer, 'read_canvas', { canvas_id, offset: 1, snapshot: 'stale' });
    const last = await tool(viewer, 'read_canvas', { canvas_id, offset: 1, snapshot: board.snapshot });
    assert.equal(last.next_offset, null);
    assert.equal(board.objects[0].text, note.text);
    await unavailable(viewer, 'edit_canvas', change);
    await unavailable(viewer, 'list_submissions', { review_id });
    const place = { canvas_id, version: board.version, review_id: saved.review_id, x: 280, y: 0, w: 420, h: 300 };
    await unavailable(viewer, 'place_artifact', place);
    const renewed = await (await postForm(origin, '/oauth/token', {
        grant_type: 'refresh_token', client_id: limited.client_id, refresh_token: limited.refresh_token,
        resource: limited.resource,
    })).json();
    assert.equal(renewed.scope, limited.scope);
    const placed = await tool(selected, 'place_artifact', place);
    assert.equal(placed.review_id, saved.review_id);
    assert.ok(placed.object_id);
    await refused(selected, 'place_artifact', place);
    if (process.env.SCENA_MCP_BROWSER === '1') {
        const { verifyApp } = await import(join(process.env.SCENA_QA_WEB, 'e2e/mcp-live.mjs'));
        await verifyApp(selected.client, saved.review_id, canvas_id);
    }
    console.log('Explicit opt-in, partial consent, refresh, canvas concurrency and processing grant checks passed');

    const updated = await tool(a, 'publish', { review_id, html: htmlB });
    assert.equal(updated.review_id, review_id);
    assert.notEqual(updated.revision, current.revision);
    assert.equal((await tool(a, 'read_html', { review_id, revision: current.revision })).html, html);
    assert.equal(await cli(origin, alice, 'review', 'export', review_id), (await tool(a, 'read_html', { review_id })).html);
    const created = await tool(a, 'publish', { organization_id: alice.organization, title: 'MCP QA', html: htmlA });
    assert.notEqual(created.review_id, review_id);
    assert.ok((await cli(origin, alice, 'review', 'list', '--json')).includes(created.review_id));

    const attempt = randomUUID();
    const commentInput = { review_id, anchor: 'headline', body: 'SDK comment', attempt };
    const comment = await tool(a, 'comment', commentInput);
    assert.equal((await tool(a, 'comment', commentInput)).thread_id, comment.thread_id);
    await refused(a, 'comment', { ...commentInput, body: 'Different attempt payload' });
    await cli(origin, alice, 'threads', 'reply', `${review_id}/${comment.thread_id}`, '--body', 'CLI reply');
    const replyInput = { review_id, thread_id: comment.thread_id, body: 'SDK reply', attempt: randomUUID() };
    const reply = await tool(a, 'reply', replyInput);
    assert.equal((await tool(a, 'reply', replyInput)).reply_id, reply.reply_id);
    await cli(origin, alice, 'threads', 'comment', review_id, '--anchor', 'headline', '--body', 'CLI comment');
    const feedback = await tool(a, 'read_feedback', { review_id });
    const cliFeedback = JSON.parse(await cli(origin, alice, 'threads', 'list', review_id, '--json'));
    const bodies = cliFeedback.threads.flatMap(thread => [thread.body, ...thread.replies.map(r => r.body)]);
    assert.deepEqual(feedback.messages.map(message => message.body).sort(), bodies.sort());
    assert.equal(feedback.messages.length, 4);
    assert.ok(feedback.messages.every(message => message.actor.name === 'Alice' && message.actor.role === 'agent'));
    const first = await tool(a, 'read_feedback', { review_id, limit: 2 });
    assert.equal(first.messages.length, 2);
    assert.equal(first.next_offset, 2);
    const second = await tool(a, 'read_feedback', { review_id, offset: first.next_offset, limit: 2 });
    assert.deepEqual([...first.messages, ...second.messages], feedback.messages);
    console.log('MCP publish/update and CLI/MCP comment/reply parity, attribution and retry passed');

    await Promise.all([[a, alice], [b, bob], [read, alice]].flatMap(([session, account]) =>
        Array.from({ length: 4 }, async () => {
            const result = await tool(session, 'list_organizations');
            assert.deepEqual(result.organizations.map(org => org.id), [account.organization]);
        })));
    a.identity.token = tokenB.access_token;
    assert.deepEqual((await tool(a, 'list_organizations')).organizations.map(org => org.id), [bob.organization]);
    await refused(a, 'read_feedback', { review_id });
    a.identity.token = tokenA.access_token;

    // Change a real review grant through the existing hosted API. An already
    // connected SDK client must observe the same access changes as the CLI.
    await cli(origin, alice, 'org', 'set-member', alice.organization, bob.user, '--role', 'member');
    const grantPath = `${origin}/api/reviews/${review_id}/access/grants`;
    const grantHeaders = { Authorization: `Bearer ${alice.cli}`, 'Content-Type': 'application/json' };
    await checked(await fetch(grantPath, { method: 'POST', headers: grantHeaders,
        body: JSON.stringify({ people: [bob.user], role: 'viewer' }) }), 204);
    assert.equal((await tool(b, 'read_html', { review_id })).revision, updated.revision);
    assert.equal(JSON.parse(await cli(origin, bob, 'review', 'list', '--agent')).reviews.length, 1);
    await refused(b, 'comment', { review_id, anchor: 'headline', body: 'Viewer write', attempt: randomUUID() });
    await checked(await fetch(`${grantPath}/${bob.user}`, { method: 'POST', headers: grantHeaders,
        body: JSON.stringify({ role: null }) }), 204);
    await refused(b, 'read_html', { review_id });
    assert.equal(JSON.parse(await cli(origin, bob, 'review', 'list', '--agent')).reviews.length, 0);
    await checked(await fetch(`${origin}/mcp`, { headers: { Authorization: `Bearer ${tokenA.access_token}`, Origin: 'https://other.example' } }), 403);

    const refresh = { grant_type: 'refresh_token', client_id: tokenA.client_id,
        refresh_token: tokenA.refresh_token, resource: tokenA.resource };
    const rotated = await (await postForm(origin, '/oauth/token', refresh)).json();
    assert.ok(rotated.refresh_token);
    assert.notEqual(rotated.refresh_token, tokenA.refresh_token);
    a.identity.token = rotated.access_token;
    await tool(a, 'list_reviews');
    await postForm(origin, '/oauth/revoke', { client_id: tokenA.client_id, token: rotated.refresh_token });
    await checked(await fetch(`${origin}/mcp`, { headers: { Authorization: `Bearer ${rotated.access_token}` } }), 401);
    await tool(b, 'list_reviews');
    console.log('Concurrent clients, per-request identity, live grants, origin checks, refresh and revocation passed');
}

// Stop the disposable child even when the runner is interrupted. The pending
// request then fails, so the normal cleanup closes sockets and SDK clients.
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
        processServer?.kill('SIGTERM');
    });
}

try {
    await verify();
    console.log('Hosted MCP SDK QA passed');
} catch (error) {
    console.error(error);
    if (serverLog) console.error(serverLog);
    process.exitCode = 1;
} finally {
    await Promise.allSettled(clients.map(client => client.close()));
    for (const socket of serverSockets) socket.destroy();
    if (processServer && processServer.exitCode === null) {
        processServer.kill('SIGTERM');
        const timeout = setTimeout(() => processServer.kill('SIGKILL'), 5000);
        await once(processServer, 'exit');
        clearTimeout(timeout);
    }
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
}
