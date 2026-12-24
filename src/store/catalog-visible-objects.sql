-- Mirror boards::visible_dependencies for both placement and discussion counts.
AND board_id IN (SELECT board_id FROM board_account_grants WHERE user_id=$1)
AND rowid NOT IN (
    WITH RECURSIVE private_objects AS (
        SELECT board_id,id,rowid AS object_row FROM board_objects
        WHERE board_id IN (SELECT board_id FROM board_account_grants WHERE user_id=$1)
          AND json_extract(object,'$.review') IS NOT NULL
          AND json_extract(object,'$.review') NOT IN (SELECT review FROM artifact_effective_grants WHERE user_id=$1)
    ), paths(path) AS (VALUES ('$.anchor'),('$.frame'),('$.from'),('$.to')),
    links AS MATERIALIZED (
        SELECT board_id,id,o.rowid AS object_row,CAST(json_extract(object,path) AS TEXT) AS dependency
        FROM board_objects o CROSS JOIN paths
        WHERE board_id IN (SELECT board_id FROM private_objects) AND json_extract(object,path) IS NOT NULL
    ), hidden AS (
        SELECT board_id,id,object_row FROM private_objects
        UNION
        SELECT l.board_id,l.id,l.object_row FROM links l JOIN hidden h ON l.board_id=h.board_id AND l.dependency=h.id
    ) SELECT object_row FROM hidden
)
