-- Preserve attempt IDs, quote links, jobs, and all historical evidence.
-- Quote-free attempts use the same owner/destination uniqueness and job history.
ALTER TABLE dmt_account_verification_attempts
  MODIFY quote_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN direct_recipient_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN direct_catalogue_bank_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN direct_bank_ifsc_code CHAR(11) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD CONSTRAINT fk_dmt_direct_verification_destination
    FOREIGN KEY (beneficiary_id, user_id, direct_recipient_id)
    REFERENCES payout_beneficiaries (id, user_id, recipient_id),
  ADD CONSTRAINT chk_dmt_verification_source CHECK (
    (quote_id IS NOT NULL AND direct_recipient_id IS NULL AND direct_catalogue_bank_id IS NULL AND direct_bank_ifsc_code IS NULL)
    OR (quote_id IS NULL AND direct_recipient_id IS NOT NULL AND direct_bank_ifsc_code IS NOT NULL)
  );
