CREATE TABLE IF NOT EXISTS slide_publications (
    board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE,
    digest TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    allow_download BIGINT NOT NULL,
    deck TEXT NOT NULL
);
