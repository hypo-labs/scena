CREATE TABLE IF NOT EXISTS board_settings (
    board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
    background TEXT NOT NULL
);
