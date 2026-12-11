-- Keep every provider submission and its fee evidence, while permitting a
-- fresh request after the latest attempt has an uncertain outcome.
ALTER TABLE dmt_account_verification_attempts
  DROP INDEX uq_dmt_verification_destination_use,
  ADD INDEX idx_dmt_verification_destination_latest
    (user_id, beneficiary_id, destination_fingerprint, id);
