-- Restore only the eligibility consumed by the linked original BBPS debit.
ALTER TABLE payout_eligibility_events
  DROP CHECK chk_eligibility_event,
  MODIFY COLUMN kind ENUM('BASELINE','GRANT','PAYOUT_HOLD','PAYOUT_RELEASE','MAIN_DEBIT','REVOKE','BBPS_REFUND') NOT NULL,
  ADD CONSTRAINT chk_eligibility_event CHECK (
    (kind = 'BASELINE' AND delta_paise = 0)
    OR (kind = 'GRANT' AND delta_paise >= 0 AND proven_paise IS NOT NULL AND proven_paise > 0 AND delta_paise <= proven_paise
      AND evidence_hash IS NOT NULL AND policy_version IS NOT NULL AND ledger_entry_id IS NOT NULL)
    OR (kind = 'PAYOUT_RELEASE' AND delta_paise >= 0 AND ledger_entry_id IS NOT NULL)
    OR (kind = 'MAIN_DEBIT' AND delta_paise <= 0 AND ledger_entry_id IS NOT NULL)
    OR (kind = 'REVOKE' AND delta_paise <= 0 AND evidence_hash IS NOT NULL AND ledger_entry_id IS NOT NULL)
    OR (kind = 'PAYOUT_HOLD' AND delta_paise < 0 AND ledger_entry_id IS NOT NULL)
    OR (kind = 'BBPS_REFUND' AND delta_paise >= 0 AND ledger_entry_id IS NOT NULL)
  );
