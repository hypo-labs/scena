CREATE TABLE IF NOT EXISTS slide_publications (
    board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE,
    digest TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    allow_download BIGINT NOT NULL,
    deck TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS slide_publication_reviews (
    publication_id TEXT NOT NULL REFERENCES slide_publications(id) ON DELETE CASCADE,
    review_id TEXT NOT NULL REFERENCES registrations(review) ON DELETE CASCADE,
    PRIMARY KEY (publication_id, review_id)
);
CREATE INDEX IF NOT EXISTS slide_publication_review_dependencies ON slide_publication_reviews(review_id);
