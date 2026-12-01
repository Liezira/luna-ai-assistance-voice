-- Rollback for Migration 0001 (D1 = B):
-- Converts any 'approved' tasks back to 'awaiting_approval' before restoring original CHECK constraint.

BEGIN;

UPDATE tasks
SET status = 'awaiting_approval', updated_at = NOW()
WHERE status = 'approved';

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;

ALTER TABLE tasks
  ADD CONSTRAINT tasks_status_check CHECK (
    status IN ('queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')
  );

COMMIT;
