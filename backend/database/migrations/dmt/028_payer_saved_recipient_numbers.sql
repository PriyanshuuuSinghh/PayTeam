-- Preserve payer-scoped recipient IDs, encrypted bank destinations, and their evidence.
-- MySQL can commit either DDL statement before the migration runner records this file.
SET @dmt_028_old = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dmt_payout_recipients' AND TABLE_TYPE = 'BASE TABLE'
);
SET @dmt_028_new = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dmt_saved_recipient_numbers' AND TABLE_TYPE = 'BASE TABLE'
);

CREATE TEMPORARY TABLE dmt_028_preflight (
  id SMALLINT NOT NULL PRIMARY KEY,
  valid BOOLEAN NOT NULL,
  CONSTRAINT chk_dmt_028_expected_schema CHECK (valid = 1)
) ENGINE=InnoDB;

-- Accept exactly one table name and the corresponding two-column foreign key.
INSERT INTO dmt_028_preflight VALUES (1,
  @dmt_028_old + @dmt_028_new = 1
  AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payout_beneficiaries'
      AND CONSTRAINT_NAME = 'fk_dmt_destination_recipient'
      AND REFERENCED_TABLE_SCHEMA = DATABASE()
      AND REFERENCED_TABLE_NAME = IF(@dmt_028_old = 1, 'dmt_payout_recipients', 'dmt_saved_recipient_numbers')
      AND ((COLUMN_NAME = 'recipient_id' AND REFERENCED_COLUMN_NAME = 'id' AND ORDINAL_POSITION = 1)
        OR (COLUMN_NAME = 'user_id' AND REFERENCED_COLUMN_NAME = 'payer_id' AND ORDINAL_POSITION = 2))) = 2
  AND NOT EXISTS (SELECT 1 FROM information_schema.TRIGGERS
    WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = 'dmt_saved_recipient_numbers_no_update'
      AND NOT (@dmt_028_new = 1 AND EVENT_OBJECT_TABLE = 'dmt_saved_recipient_numbers'
        AND ACTION_TIMING = 'BEFORE' AND EVENT_MANIPULATION = 'UPDATE'
        AND BINARY TRIM(TRAILING ';' FROM TRIM(ACTION_STATEMENT)) =
          BINARY 'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Saved payout recipient numbers are immutable'''))
);
DROP TEMPORARY TABLE dmt_028_preflight;

SET @dmt_028_sql = IF(@dmt_028_old = 1,
  'RENAME TABLE dmt_payout_recipients TO dmt_saved_recipient_numbers',
  'DO 0');
PREPARE dmt_028_rename FROM @dmt_028_sql;
EXECUTE dmt_028_rename;
DEALLOCATE PREPARE dmt_028_rename;

CREATE TRIGGER IF NOT EXISTS dmt_saved_recipient_numbers_no_update BEFORE UPDATE ON dmt_saved_recipient_numbers FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved payout recipient numbers are immutable';
