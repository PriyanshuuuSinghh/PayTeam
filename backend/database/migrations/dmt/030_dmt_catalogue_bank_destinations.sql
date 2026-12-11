-- Preserve the selected catalogue identity and the bank name shown at save time.
ALTER TABLE payout_beneficiaries
  ADD COLUMN bank_catalogue_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN bank_catalogue_name VARCHAR(160) DEFAULT NULL,
  ADD CONSTRAINT chk_dmt_catalogue_bank CHECK (
    (bank_catalogue_id IS NULL AND bank_catalogue_name IS NULL) OR
    (gateway = 'PAYTEAM_LOCAL_BANK' AND bank_catalogue_id IS NOT NULL AND bank_catalogue_name IS NOT NULL
      AND display_name IS NOT NULL)
  );

CREATE TRIGGER payout_beneficiaries_guard_catalogue_bank BEFORE UPDATE ON payout_beneficiaries FOR EACH ROW
FOLLOWS payout_beneficiaries_guard_destination
BEGIN
  IF NOT (NEW.bank_catalogue_id <=> OLD.bank_catalogue_id)
    OR NOT (BINARY NEW.bank_catalogue_name <=> BINARY OLD.bank_catalogue_name)
    OR (OLD.bank_catalogue_id IS NOT NULL AND NOT (BINARY NEW.display_name <=> BINARY OLD.display_name)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Catalogue destinations require a new record when identity details change';
  END IF;
END;
