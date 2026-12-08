-- Successful provider responses remain separate from payout-authorizing evidence
-- until the payer accepts the verified details.
CREATE TABLE dmt_verification_acceptances (
  attempt_id BIGINT UNSIGNED NOT NULL,
  account_holder_name VARCHAR(150) NOT NULL,
  valid_until DATETIME(3) NOT NULL,
  evidence_id BIGINT UNSIGNED DEFAULT NULL,
  declined_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (attempt_id),
  UNIQUE KEY uq_dmt_accepted_evidence (evidence_id),
  CONSTRAINT fk_dmt_acceptance_job FOREIGN KEY (attempt_id) REFERENCES dmt_verification_jobs(attempt_id),
  CONSTRAINT fk_dmt_acceptance_evidence FOREIGN KEY (evidence_id) REFERENCES dmt_destination_verification_evidence(id),
  CONSTRAINT chk_dmt_acceptance_decision CHECK (evidence_id IS NULL OR declined_at IS NULL)
) ENGINE=InnoDB;
