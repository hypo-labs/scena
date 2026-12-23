BEGIN;

DO $$
BEGIN
    IF NOT pg_catalog.pg_try_advisory_xact_lock(736236241774) THEN
        RAISE EXCEPTION 'Stop the Scena server before cleaning up the restored database';
    END IF;
    IF NOT EXISTS (SELECT FROM public.scena_schema WHERE id = 1 AND version BETWEEN 1 AND 11) THEN
        RAISE EXCEPTION 'This script requires Scena PostgreSQL schema version 1 through 11';
    END IF;
    IF NOT EXISTS (
        SELECT FROM public.storage_mode WHERE id = 1 AND mode IN ('hosted', 'authenticated')
    ) THEN
        RAISE EXCEPTION 'This script requires a hosted Scena PostgreSQL database';
    END IF;
    IF pg_catalog.to_regclass('public.mcp_clients') IS NOT NULL THEN
        DELETE FROM public.mcp_clients;
    END IF;
    IF pg_catalog.to_regclass('public.hosted_admission_invites') IS NOT NULL THEN
        UPDATE public.hosted_admission_invites
        SET revoked_at = COALESCE(revoked_at, public.unixepoch());
    END IF;
    IF pg_catalog.to_regclass('public.board_access_invitations') IS NOT NULL THEN
        UPDATE public.board_access_invitations SET revoked = 1 WHERE revoked = 0;
    END IF;
    IF pg_catalog.to_regclass('public.slide_publications') IS NOT NULL THEN
        DELETE FROM public.slide_publications;
    END IF;
    IF pg_catalog.to_regclass('public.preview_connections') IS NOT NULL THEN
        DELETE FROM public.preview_connections;
    END IF;
    IF pg_catalog.to_regclass('public.submission_grants') IS NOT NULL THEN
        UPDATE public.submission_grants
        SET revoked_at = COALESCE(revoked_at, public.unixepoch());
    END IF;
END;
$$;

UPDATE public.invites
SET revoked_at = COALESCE(revoked_at, public.unixepoch()), session_hash = NULL;

UPDATE public.hosted_credentials
SET revoked_at = public.unixepoch() WHERE revoked_at IS NULL;
DELETE FROM public.hosted_cli_login;
DELETE FROM public.hosted_oidc_login;
DELETE FROM public.hosted_bootstrap;

UPDATE public.access_invitations SET revoked = 1 WHERE revoked = 0;
DELETE FROM public.access_preview_tickets;
DELETE FROM public.access_observations;
DELETE FROM public.hosted_public_tickets;
UPDATE public.hosted_publications
SET withdrawn_at = public.unixepoch() WHERE withdrawn_at IS NULL;

COMMIT;
