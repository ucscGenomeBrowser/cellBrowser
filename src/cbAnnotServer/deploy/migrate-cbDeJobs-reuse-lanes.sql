-- Adds result reuse and fast/slow lanes to an existing cbDeJobs table (RM #38664).
-- Only for a table made before these columns existed; schema-mysql.sql already
-- has them for a new install. Safe while the services run: old code ignores the
-- new columns, and new rows from old code get NULLs (no reuse, slow lane).
--   hgsql hgcentraltest < migrate-cbDeJobs-reuse-lanes.sql
ALTER TABLE cbDeJobs
    ADD COLUMN spec_hash      VARCHAR(64),
    ADD COLUMN data_stamp     VARCHAR(512),
    ADD COLUMN result_version VARCHAR(16),
    ADD COLUMN reused_from    VARCHAR(32),
    ADD COLUMN lane           VARCHAR(8),
    ADD INDEX idx_dejob_reuse (spec_hash, state),
    ADD INDEX idx_dejob_lane (state, lane, id);
