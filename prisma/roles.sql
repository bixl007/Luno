-- The role the app connects with: it reads and writes rows and cannot change tables. Migrations keep using the owner.
-- Run this in the app's database after `prisma migrate deploy`, as the role that runs the migrations: only tables that
-- role creates later are covered by the default privileges below. It can be run again. Let this file create luno_app: a
-- role made in Neon's console can do far more. Then give it a password of its own, outside this file:
-- ALTER ROLE luno_app LOGIN PASSWORD '...';

BEGIN;

-- Postgres 14 and older let everyone create tables in this schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'luno_app') THEN
    CREATE ROLE luno_app NOLOGIN;
  ELSIF EXISTS (
    SELECT FROM pg_roles r WHERE r.rolname = 'luno_app' AND (
      r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      OR EXISTS (SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = r.oid AND deptype = 'o') -- owns something
      OR has_schema_privilege(r.oid, 'public', 'CREATE')
      OR has_database_privilege(r.oid, current_database(), 'CREATE')
    )
  ) THEN
    RAISE EXCEPTION 'luno_app already exists with rights it should not have. Drop it and run this file again, which creates it.';
  END IF;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM luno_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM luno_app;
GRANT USAGE ON SCHEMA public TO luno_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO luno_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO luno_app;
REVOKE ALL ON "_prisma_migrations" FROM luno_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO luno_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO luno_app;

COMMIT;
