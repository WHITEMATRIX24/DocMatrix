-- Run as the migration owner, against the application schema, before provisioning the runtime login.
-- This group has NOLOGIN. Provision its member login/password using the provider's secrets manager.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='docmatrix_runtime') THEN
    CREATE ROLE docmatrix_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;
-- The application uses a dedicated database/schema. Remove inherited public DDL rights.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO docmatrix_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO docmatrix_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO docmatrix_runtime;
REVOKE ALL ON TABLE public."_prisma_migrations" FROM docmatrix_runtime;
REVOKE UPDATE, DELETE ON TABLE public."AuditEvent", public."ConsentRevision" FROM docmatrix_runtime;
GRANT UPDATE ("forwardedAt", "forwardAttempts") ON public."AuditEvent" TO docmatrix_runtime;
-- Branches are deactivated, never deleted. UPDATE is also what allows SELECT ... FOR SHARE.
GRANT SELECT, INSERT, UPDATE ON TABLE public."Branch" TO docmatrix_runtime;
REVOKE DELETE ON TABLE public."Branch" FROM docmatrix_runtime;
-- Re-run after each schema migration so new tables receive deliberate grants.
-- Do not grant this group to the database owner or make the runtime login a member of an owner role.
