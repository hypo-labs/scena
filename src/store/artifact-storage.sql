-- NULL external_size identifies legacy and database-backed payloads.
ALTER TABLE revisions ADD COLUMN external_size BIGINT;
ALTER TABLE board_images ADD COLUMN external_size BIGINT;
ALTER TABLE board_context ADD COLUMN external_size BIGINT;
ALTER TABLE board_context ADD COLUMN external_digest TEXT;
CREATE TABLE artifact_storage (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    location TEXT NOT NULL
);
