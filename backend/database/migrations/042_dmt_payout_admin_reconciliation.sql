-- Record the human and provider-dashboard reference used for a funded DMT
-- settlement decision. The settlement and this audit row commit together.
ALTER TABLE payouts ADD COLUMN provider_utr VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL;

CREATE TABLE dmt_payout_admin_reconciliations (
  payout_id BIGINT UNSIGNED NOT NULL,
  admin_user_id BIGINT UNSIGNED NOT NULL,
  status ENUM('SUCCESS','FAILED') NOT NULL,
  evidence_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  utr VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (payout_id),
  KEY idx_dmt_admin_reconciliation_actor (admin_user_id,created_at),
  CONSTRAINT fk_dmt_admin_reconciliation_payout FOREIGN KEY (payout_id) REFERENCES payouts(id),
  CONSTRAINT fk_dmt_admin_reconciliation_actor FOREIGN KEY (admin_user_id) REFERENCES users(id),
  CONSTRAINT chk_dmt_admin_success_utr CHECK (status <> 'SUCCESS' OR utr IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER dmt_admin_reconciliation_no_update BEFORE UPDATE ON dmt_payout_admin_reconciliations FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DMT reconciliation evidence is append-only';
CREATE TRIGGER dmt_admin_reconciliation_no_delete BEFORE DELETE ON dmt_payout_admin_reconciliations FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DMT reconciliation evidence is append-only';
