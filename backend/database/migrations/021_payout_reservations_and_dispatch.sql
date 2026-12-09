ALTER TABLE payouts
  DROP CHECK chk_payout_reconciliation,
  MODIFY COLUMN status ENUM('PENDING', 'UNKNOWN', 'SUCCESS', 'FAILED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN beneficiary_gateway VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN beneficiary_masked_reference VARCHAR(80) DEFAULT NULL,
  ADD COLUMN beneficiary_verification_status VARCHAR(16) DEFAULT NULL,
  ADD CONSTRAINT chk_payout_reconciliation CHECK (
    reconciliation_required IN (0, 1) AND (status <> 'UNKNOWN' OR reconciliation_required = 1)
  );

ALTER TABLE wallet_ledger_entries
  ADD UNIQUE KEY uq_wallet_ledger_payout_entry (id, payout_id, user_id);

-- Existing 020 payouts have no durable proof of dispatch state. Leave their
-- balances and ledger untouched and do not make them claimable or releasable.
CREATE TABLE payout_reservations (
  payout_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  debit_entry_id BIGINT UNSIGNED NOT NULL,
  state ENUM('HELD', 'CONSUMED', 'RELEASED') NOT NULL DEFAULT 'HELD',
  PRIMARY KEY (payout_id),
  UNIQUE KEY uq_payout_reservation_debit (debit_entry_id),
  KEY idx_payout_reservation_wallet (user_id, state),
  CONSTRAINT fk_reservation_payout_owner FOREIGN KEY (payout_id, user_id) REFERENCES payouts(id, user_id),
  CONSTRAINT fk_reservation_debit FOREIGN KEY (debit_entry_id, payout_id, user_id) REFERENCES wallet_ledger_entries(id, payout_id, user_id),
  CONSTRAINT chk_reservation_amount CHECK (amount_paise BETWEEN 1 AND 999999999999999999)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payout_dispatch_outbox (
  payout_id BIGINT UNSIGNED NOT NULL,
  submission_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('READY', 'LEASED', 'SUBMITTING', 'UNCERTAIN', 'CLOSED') NOT NULL DEFAULT 'READY',
  lease_token CHAR(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  lease_until DATETIME(3) DEFAULT NULL,
  submission_started_at DATETIME(3) DEFAULT NULL,
  final_evidence_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  PRIMARY KEY (payout_id),
  UNIQUE KEY uq_payout_submission_key (submission_key),
  KEY idx_payout_dispatch_work (state, lease_until, payout_id),
  CONSTRAINT fk_dispatch_reservation FOREIGN KEY (payout_id) REFERENCES payout_reservations(payout_id),
  CONSTRAINT chk_dispatch_lease CHECK (
    (state IN ('LEASED', 'SUBMITTING') AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
    OR (state NOT IN ('LEASED', 'SUBMITTING') AND lease_token IS NULL AND lease_until IS NULL)
  ),
  CONSTRAINT chk_dispatch_start CHECK (
    state = 'CLOSED' OR (state IN ('SUBMITTING', 'UNCERTAIN')) = (submission_started_at IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payout_state_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payout_id BIGINT UNSIGNED NOT NULL,
  previous_status VARCHAR(16) DEFAULT NULL,
  new_status VARCHAR(16) NOT NULL,
  reason VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_payout_state_events (payout_id, id),
  CONSTRAINT fk_payout_event_payout FOREIGN KEY (payout_id) REFERENCES payouts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER payout_state_events_no_update BEFORE UPDATE ON payout_state_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout state events are append-only';
CREATE TRIGGER payout_state_events_no_delete BEFORE DELETE ON payout_state_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout state events are append-only';
