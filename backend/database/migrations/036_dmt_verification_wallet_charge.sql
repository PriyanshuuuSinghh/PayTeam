-- Charge a newly verified bank only when the payer accepts the provider name.
-- Existing attempts remain unchanged. A new attempt records its published price
-- before submission and captures that exact amount at acceptance.
ALTER TABLE dmt_verification_fee_events
  MODIFY COLUMN kind ENUM('RESERVATION_PLANNED','RESERVATION_VOIDED','CHARGED','WAIVED_DEV') NOT NULL,
  ADD COLUMN scheme_version_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN waived_dev TINYINT(1) NOT NULL DEFAULT 0,
  ADD CONSTRAINT chk_dmt_verification_fee_waiver CHECK (waived_dev IN (0, 1)),
  ADD CONSTRAINT fk_dmt_verification_fee_version FOREIGN KEY (scheme_version_id) REFERENCES scheme_versions(id);
