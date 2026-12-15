CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    org_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS board_objects (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    object TEXT NOT NULL,
    PRIMARY KEY(board_id, id)
);
CREATE TABLE IF NOT EXISTS board_grants (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor')),
    manage INTEGER NOT NULL CHECK(manage IN (0,1)),
    PRIMARY KEY(board_id, user_id)
);
CREATE INDEX IF NOT EXISTS board_grants_person ON board_grants(user_id, board_id);
CREATE TABLE IF NOT EXISTS board_context (
    board_id TEXT NOT NULL,
    object_id TEXT NOT NULL,
    reviews TEXT NOT NULL,
    png BLOB NOT NULL,
    PRIMARY KEY(board_id,object_id),
    FOREIGN KEY(board_id,object_id) REFERENCES board_objects(board_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS board_requests (
    sequence INTEGER PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    attempt TEXT NOT NULL,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    agent_session TEXT,
    input TEXT NOT NULL,
    objects TEXT NOT NULL,
    reviews TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    acknowledged_at TEXT,
    UNIQUE(board_id,id),
    UNIQUE(board_id,sender,attempt)
);
CREATE INDEX IF NOT EXISTS board_request_inbox
ON board_requests(board_id,recipient,agent_session,acknowledged_at,sequence);

CREATE TABLE IF NOT EXISTS board_request_authors (
    board_id TEXT NOT NULL,
    id TEXT NOT NULL,
    browser_key_hash TEXT NOT NULL,
    PRIMARY KEY(board_id,id),
    FOREIGN KEY(board_id,id) REFERENCES board_requests(board_id,id) ON DELETE CASCADE
);

-- A combined submission writes one canvas message. Keep its attempt marker
-- through queue pruning and thread deletion to prevent a duplicate write.
CREATE TABLE IF NOT EXISTS board_request_discussions (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    attempt_key TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    PRIMARY KEY(board_id,id),
    UNIQUE(board_id,attempt_key)
);

CREATE TABLE IF NOT EXISTS board_request_progress (
    board_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_name TEXT,
    state TEXT CHECK (state IN ('working','completed','failed','delivery_unconfirmed')),
    PRIMARY KEY(board_id,id),
    FOREIGN KEY(board_id,id) REFERENCES board_requests(board_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS board_request_delivery (
    board_id TEXT NOT NULL,
    id TEXT NOT NULL,
    PRIMARY KEY(board_id,id),
    FOREIGN KEY(board_id,id) REFERENCES board_requests(board_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS board_images (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    touched INTEGER NOT NULL DEFAULT (unixepoch()),
    png BLOB NOT NULL,
    PRIMARY KEY(board_id,digest)
);
CREATE TRIGGER IF NOT EXISTS board_image_removed BEFORE DELETE ON board_objects
WHEN json_extract(OLD.object,'$.image') IS NOT NULL
BEGIN
    UPDATE board_images SET touched=unixepoch()
    WHERE board_id=OLD.board_id AND digest=json_extract(OLD.object,'$.image');
END;
CREATE TRIGGER IF NOT EXISTS board_image_replaced BEFORE UPDATE OF object ON board_objects
WHEN json_extract(OLD.object,'$.image') IS NOT NULL AND
     json_extract(OLD.object,'$.image') IS NOT json_extract(NEW.object,'$.image')
BEGIN
    UPDATE board_images SET touched=unixepoch()
    WHERE board_id=OLD.board_id AND digest=json_extract(OLD.object,'$.image');
END;

-- A thread is append-only. Indexes remain stable when a message is redacted.
CREATE TABLE IF NOT EXISTS board_message_authors (
    board_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    author TEXT NOT NULL,
    PRIMARY KEY(board_id, thread_id, position),
    FOREIGN KEY(board_id, thread_id) REFERENCES board_objects(board_id, id) ON DELETE CASCADE
);
