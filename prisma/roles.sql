-- The role the app connects with: it reads and writes rows and cannot change tables. Migrations keep using the owner.
-- Run this in the app's database after `prisma migrate deploy`, as the role that runs the migrations: only tables that
-- role creates later are covered by the default privileges below. It can be run again. Then give the role a password
-- of its own, outside this file: ALTER ROLE luno_app LOGIN PASSWORD '...';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'luno_app') THEN
    CREATE ROLE luno_app NOLOGIN;
  END IF;
END
$$;

-- Postgres 14 and older let everyone create tables in this schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO luno_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO luno_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO luno_app;
REVOKE ALL ON "_prisma_migrations" FROM luno_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO luno_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO luno_app;
