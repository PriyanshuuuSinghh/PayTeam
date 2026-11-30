-- Requires the same trigger-creation privileges as migration 003.
CREATE TABLE pricing_quotes (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NOT NULL,
  operator_id BIGINT UNSIGNED NOT NULL,
  snapshot JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_pricing_quotes_customer (customer_id, created_at),
  CONSTRAINT fk_pricing_quotes_customer FOREIGN KEY (customer_id) REFERENCES users(id),
  CONSTRAINT fk_pricing_quotes_version FOREIGN KEY (scheme_id, scheme_version_id) REFERENCES scheme_versions(scheme_id, id),
  CONSTRAINT fk_pricing_quotes_operator FOREIGN KEY (scheme_version_id, service_id, operator_id)
    REFERENCES scheme_operator_pricing(scheme_version_id, service_id, operator_id),
  CONSTRAINT chk_pricing_quotes_snapshot CHECK (JSON_TYPE(snapshot) = 'OBJECT'),
  CONSTRAINT chk_pricing_quotes_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE pricing_quote_acceptances (
  quote_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  accepted_at DATETIME(3) NOT NULL,
  PRIMARY KEY (quote_id),
  CONSTRAINT fk_pricing_quote_acceptances_quote FOREIGN KEY (quote_id) REFERENCES pricing_quotes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER pricing_quotes_no_update BEFORE UPDATE ON pricing_quotes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Pricing quotes are immutable';
CREATE TRIGGER pricing_quotes_no_delete BEFORE DELETE ON pricing_quotes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Pricing quotes are immutable';

CREATE TRIGGER pricing_quote_acceptances_guard_insert BEFORE INSERT ON pricing_quote_acceptances FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM pricing_quotes WHERE id = NEW.quote_id AND expires_at <= UTC_TIMESTAMP(3)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Pricing quote has expired';
  END IF;
  SET NEW.accepted_at = UTC_TIMESTAMP(3);
END;
CREATE TRIGGER pricing_quote_acceptances_no_update BEFORE UPDATE ON pricing_quote_acceptances FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quote acceptance is immutable';
CREATE TRIGGER pricing_quote_acceptances_no_delete BEFORE DELETE ON pricing_quote_acceptances FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quote acceptance is immutable';
