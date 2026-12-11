-- Independent publication history so a transfer price change cannot retire a
-- PG5 or effective-dated Add Money publication. No rates or links are seeded.
CREATE TABLE scheme_transfer_pricing_versions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  scheme_id BIGINT UNSIGNED NOT NULL,
  version_number INT UNSIGNED NOT NULL,
  status ENUM('draft','published','retired') NOT NULL DEFAULT 'draft',
  current_slot VARCHAR(9) GENERATED ALWAYS AS (IF(status = 'retired', NULL, status)) STORED,
  configuration JSON NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  published_by BIGINT UNSIGNED DEFAULT NULL,
  published_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_transfer_version (scheme_id, version_number),
  UNIQUE KEY uq_transfer_current_slot (scheme_id, current_slot),
  CONSTRAINT fk_transfer_pricing_scheme FOREIGN KEY (scheme_id) REFERENCES schemes(id),
  CONSTRAINT fk_transfer_pricing_creator FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_transfer_pricing_publisher FOREIGN KEY (published_by) REFERENCES users(id),
  CONSTRAINT chk_transfer_pricing_publication CHECK (
    (status = 'draft' AND published_by IS NULL AND published_at IS NULL) OR
    (status IN ('published','retired') AND published_by IS NOT NULL AND published_at IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER transfer_pricing_insert_draft BEFORE INSERT ON scheme_transfer_pricing_versions FOR EACH ROW
BEGIN
  IF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Transfer pricing versions begin as drafts';
  END IF;
END;

CREATE TRIGGER transfer_pricing_guard_update BEFORE UPDATE ON scheme_transfer_pricing_versions FOR EACH ROW
BEGIN
  IF NEW.id <> OLD.id OR NEW.scheme_id <> OLD.scheme_id OR NEW.version_number <> OLD.version_number
    OR NEW.created_by <> OLD.created_by OR OLD.status = 'retired'
    OR (OLD.status = 'draft' AND NEW.status = 'retired')
    OR (NEW.status <> 'draft' AND NOT (NEW.configuration <=> OLD.configuration))
    OR (OLD.status = 'published' AND (NEW.status <> 'retired'
      OR NOT (NEW.published_by <=> OLD.published_by) OR NOT (NEW.published_at <=> OLD.published_at))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid transfer pricing version change';
  END IF;  
END;

CREATE TRIGGER transfer_pricing_guard_delete BEFORE DELETE ON scheme_transfer_pricing_versions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Transfer pricing history cannot be deleted';
