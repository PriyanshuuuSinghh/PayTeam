-- Add an independently auditable ledger source for a successfully accepted
-- bank verification. This is a separate atomic DDL migration from 036.
ALTER TABLE wallet_ledger_entries
  ADD COLUMN verification_attempt_id BIGINT UNSIGNED DEFAULT NULL AFTER payout_id,
  ADD CONSTRAINT fk_wallet_ledger_dmt_verification FOREIGN KEY (verification_attempt_id)
    REFERENCES dmt_account_verification_attempts(id),
  DROP CHECK chk_wallet_ledger_source,
  ADD CONSTRAINT chk_wallet_ledger_source CHECK (
    (payment_id IS NOT NULL) + (payout_id IS NOT NULL) + (verification_attempt_id IS NOT NULL) = 1
  );
