-- A verified failure is distinct from a missing or pending provider response.
-- Refunds retain the original order and append a linked credit; no wallet edits.
ALTER TABLE bbps_orders
  DROP CHECK chk_bbps_completion,
  MODIFY COLUMN status ENUM('PENDING','SUCCESS','FAILED','REFUNDED') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN failure_evidence_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN refunded_at DATETIME(3) DEFAULT NULL,
  ADD COLUMN refunded_by BIGINT UNSIGNED DEFAULT NULL,
  ADD CONSTRAINT fk_bbps_refund_admin FOREIGN KEY (refunded_by) REFERENCES users(id),
  ADD CONSTRAINT chk_bbps_completion CHECK (
    (status='PENDING' AND completed_at IS NULL AND provider_reference IS NULL AND provider_operator_reference IS NULL
      AND failure_evidence_hash IS NULL AND refunded_at IS NULL AND refunded_by IS NULL)
    OR (status='SUCCESS' AND completed_at IS NOT NULL AND provider_reference IS NOT NULL AND provider_operator_reference IS NOT NULL
      AND failure_evidence_hash IS NULL AND refunded_at IS NULL AND refunded_by IS NULL)
    OR (status='FAILED' AND completed_at IS NOT NULL AND failure_evidence_hash IS NOT NULL
      AND provider_reference IS NULL AND provider_operator_reference IS NULL AND refunded_at IS NULL AND refunded_by IS NULL)
    OR (status='REFUNDED' AND completed_at IS NOT NULL AND failure_evidence_hash IS NOT NULL
      AND provider_reference IS NULL AND provider_operator_reference IS NULL AND refunded_at IS NOT NULL AND refunded_by IS NOT NULL)
  );
