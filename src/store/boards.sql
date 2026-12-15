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
