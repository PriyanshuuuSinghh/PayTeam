-- Claim one canonical beneficiary for new saves without changing historical fingerprints.
-- Existing destinations are matched using their encrypted account data on the first save.
CREATE TABLE dmt_saved_bank_identities (
  identity_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payer_id BIGINT UNSIGNED NOT NULL,
  recipient_id BIGINT UNSIGNED NOT NULL,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (identity_fingerprint),
  UNIQUE KEY uq_dmt_saved_bank_identity_beneficiary (beneficiary_id),
  CONSTRAINT fk_dmt_saved_bank_identity_destination
    FOREIGN KEY (beneficiary_id, payer_id, recipient_id)
    REFERENCES payout_beneficiaries (id, user_id, recipient_id)
) ENGINE=InnoDB;
