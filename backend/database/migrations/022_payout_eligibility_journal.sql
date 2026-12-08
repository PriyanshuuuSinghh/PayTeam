ALTER TABLE wallet_ledger_entries ADD UNIQUE KEY uq_wallet_ledger_owner_entry (user_id, id);

CREATE TABLE payout_eligibility_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('BASELINE','GRANT','PAYOUT_HOLD','PAYOUT_RELEASE','MAIN_DEBIT','REVOKE') NOT NULL,
  ledger_entry_id BIGINT UNSIGNED DEFAULT NULL,
  delta_paise BIGINT NOT NULL,
  event_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  proven_paise BIGINT UNSIGNED DEFAULT NULL,
  policy_version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_eligibility_event (event_key),
  UNIQUE KEY uq_eligibility_ledger_kind (ledger_entry_id, kind),
  UNIQUE KEY uq_eligibility_evidence (evidence_hash),
  KEY idx_eligibility_owner (user_id, id),
  CONSTRAINT fk_eligibility_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_eligibility_ledger FOREIGN KEY (user_id, ledger_entry_id) REFERENCES wallet_ledger_entries(user_id, id),
  CONSTRAINT chk_eligibility_event CHECK (
    (kind = 'BASELINE' AND delta_paise = 0)
    OR (kind = 'GRANT' AND delta_paise >= 0 AND proven_paise IS NOT NULL AND proven_paise > 0 AND delta_paise <= proven_paise
      AND evidence_hash IS NOT NULL AND policy_version IS NOT NULL AND ledger_entry_id IS NOT NULL)
    OR (kind = 'PAYOUT_RELEASE' AND delta_paise >= 0 AND ledger_entry_id IS NOT NULL)
    OR (kind = 'MAIN_DEBIT' AND delta_paise <= 0 AND ledger_entry_id IS NOT NULL)
    OR (kind = 'REVOKE' AND delta_paise <= 0 AND evidence_hash IS NOT NULL AND ledger_entry_id IS NOT NULL)
    OR (kind = 'PAYOUT_HOLD' AND delta_paise < 0 AND ledger_entry_id IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Record a zero-eligibility cutover. Prior MAIN debits have no eligibility events.
INSERT INTO payout_eligibility_events (user_id, kind, ledger_entry_id, delta_paise, event_key)
SELECT w.user_id, 'BASELINE', (SELECT MAX(l.id) FROM wallet_ledger_entries l
  WHERE l.user_id = w.user_id AND l.wallet_balance_type = 'MAIN'), 0, CONCAT('baseline:', w.user_id)
FROM user_wallets w;

CREATE TRIGGER payout_eligibility_events_no_update BEFORE UPDATE ON payout_eligibility_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout eligibility events are append-only';
CREATE TRIGGER payout_eligibility_events_no_delete BEFORE DELETE ON payout_eligibility_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout eligibility events are append-only';

-- All other MAIN reductions consume proven funds first. The wallet lock also
-- serializes this journal write with explicit payout holds and evidence grants.
CREATE TRIGGER wallet_ledger_main_eligibility_debit AFTER INSERT ON wallet_ledger_entries FOR EACH ROW
BEGIN
  DECLARE locked_wallet BIGINT UNSIGNED DEFAULT NULL;
  DECLARE eligible DECIMAL(25,0) DEFAULT 0;
  IF NEW.wallet_balance_type = 'MAIN' AND NEW.balance_after < NEW.balance_before
    AND NOT (NEW.payout_id IS NOT NULL AND NEW.reason = 'PAYOUT_DEBIT') THEN
    SELECT user_id INTO locked_wallet FROM user_wallets WHERE user_id = NEW.user_id FOR UPDATE;
    IF locked_wallet IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing wallet for MAIN ledger debit';
    END IF;
    SELECT COALESCE(SUM(delta_paise), 0) INTO eligible FROM payout_eligibility_events
      WHERE user_id = NEW.user_id FOR UPDATE;
    INSERT INTO payout_eligibility_events (user_id, kind, ledger_entry_id, delta_paise, event_key)
    VALUES (NEW.user_id, 'MAIN_DEBIT', NEW.id,
      -LEAST(GREATEST(eligible, 0), (NEW.balance_before - NEW.balance_after) * 100), CONCAT('main-debit:', NEW.id));
  END IF;
END;
