-- Additive Migration 0001 (D1 = B):
-- Adds 'approved' to tasks.status CHECK constraint so owner approval records
-- manual PR review ("sudah ditinjau, saya merge manual") instead of falsely marking 'succeeded'.
-- DO NOT run automatically on production Neon without explicit L3 owner approval.

BEGIN;

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;

ALTER TABLE tasks
  ADD CONSTRAINT tasks_status_check CHECK (
    status IN ('queued', 'running', 'awaiting_approval', 'approved', 'succeeded', 'failed', 'cancelled')
  );

COMMIT;
