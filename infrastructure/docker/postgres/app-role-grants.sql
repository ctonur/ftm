-- Privileges of the API runtime role (psql variable :app_user). Idempotent – re-run after every migration.
-- Principle: grant what the application code does, nothing more. Everything not listed is denied.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app_user";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_user";

-- Migration bookkeeping and PostGIS catalog tables: read-only / invisible to the application.
REVOKE ALL ON TABLE _prisma_migrations FROM :"app_user";
REVOKE INSERT, UPDATE, DELETE ON TABLE spatial_ref_sys FROM :"app_user";

-- Audit trail and status history are append-only: also at the privilege level (the triggers stay as a second line).
REVOKE UPDATE, DELETE ON TABLE audit_logs FROM :"app_user";
REVOKE UPDATE, DELETE ON TABLE report_status_history FROM :"app_user";

-- The application never hard-deletes these (soft delete / immutable); the category catalogue is changed by operators.
REVOKE DELETE ON TABLE reports, users, locations FROM :"app_user";
REVOKE INSERT, UPDATE, DELETE ON TABLE violation_categories FROM :"app_user";
