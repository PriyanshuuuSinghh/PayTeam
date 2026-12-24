-- No backfill. Existing payouts retain their original history and identifiers.
ALTER TABLE payout_dispatch_outbox
  ADD COLUMN status_check_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN next_status_check_at DATETIME(3) DEFAULT NULL,
  ADD CONSTRAINT chk_dmt_status_attempts CHECK (
    status_check_attempts <= 2 AND (status_check_attempts < 2 OR next_status_check_at IS NULL)
  ),
  ADD INDEX idx_dmt_status_due (state, next_status_check_at, payout_id);
