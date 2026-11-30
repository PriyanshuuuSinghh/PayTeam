-- Versioned Add Money pricing for Scheme Manager V2. All records are scoped to
-- scheme_versions; published versions cannot be edited. No payment is enabled.

ALTER TABLE scheme_gateway_eligibility
  ADD COLUMN priority INT UNSIGNED NOT NULL DEFAULT 100 AFTER eligible,
  ADD KEY idx_scheme_gateway_priority (scheme_version_id, service_code, eligible, priority);

INSERT INTO services (code, name, description, status, display_order)
SELECT 'ADD_MONEY', 'Add Money', 'Load funds into the customer main wallet', 1,
       COALESCE(MAX(display_order), 0) + 1
  FROM services
HAVING NOT EXISTS (SELECT 1 FROM services WHERE code = 'ADD_MONEY');

CREATE TABLE scheme_add_money_configurations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  service_code VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  effective_from DATETIME(3) NOT NULL,
  effective_to DATETIME(3) DEFAULT NULL,
  currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
  rounding_mode ENUM('HALF_UP', 'DOWN') CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  gateway_selection ENUM('EXPLICIT', 'PRIORITY') CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_scheme_add_money_version_service (scheme_version_id, service_code),
  UNIQUE KEY uq_scheme_add_money_version_owner (scheme_version_id, id),
  KEY idx_scheme_add_money_effective (service_code, enabled, effective_from, effective_to),
  CONSTRAINT fk_scheme_add_money_version FOREIGN KEY (scheme_version_id) REFERENCES scheme_versions(id),
  CONSTRAINT fk_scheme_add_money_service FOREIGN KEY (service_code) REFERENCES services(code),
  CONSTRAINT fk_scheme_add_money_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_scheme_add_money_updated_by FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT chk_scheme_add_money_revision CHECK (revision > 0),
  CONSTRAINT chk_scheme_add_money_enabled CHECK (enabled IN (0, 1)),
  CONSTRAINT chk_scheme_add_money_currency CHECK (currency = 'INR'),
  CONSTRAINT chk_scheme_add_money_dates CHECK (effective_to IS NULL OR effective_to > effective_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE scheme_add_money_rules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  configuration_id BIGINT UNSIGNED NOT NULL,
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  rule_code VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  display_name VARCHAR(100) NOT NULL,
  sequence_no SMALLINT UNSIGNED NOT NULL,
  rule_kind ENUM('CHARGE', 'TAX', 'CASHBACK', 'REWARD_POINTS') CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  charge_category ENUM('INSTANT_WALLET_LOAD', 'OTHER') CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  calculation_type ENUM('FIXED', 'PERCENTAGE', 'FIXED_POINTS', 'POINTS_PER_RUPEE') CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  calculation_value DECIMAL(18,4) NOT NULL,
  calculation_base ENUM('REQUESTED_AMOUNT', 'CUSTOMER_PAYABLE', 'MAIN_WALLET_CREDIT', 'RULE_AMOUNT') CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  base_rule_id BIGINT UNSIGNED DEFAULT NULL,
  financial_effect ENUM('PAYABLE_ADD', 'WALLET_CREDIT_DEDUCT', 'CASHBACK_CREDIT', 'POINTS_CREDIT') CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_scheme_add_money_rule_code (configuration_id, rule_code),
  UNIQUE KEY uq_scheme_add_money_rule_sequence (configuration_id, sequence_no),
  UNIQUE KEY uq_scheme_add_money_rule_owner (configuration_id, id),
  CONSTRAINT fk_scheme_add_money_rule_configuration FOREIGN KEY (configuration_id) REFERENCES scheme_add_money_configurations(id),
  CONSTRAINT fk_scheme_add_money_rule_gateway FOREIGN KEY (gateway_code) REFERENCES payment_gateway_configs(gateway_code),
  CONSTRAINT fk_scheme_add_money_rule_base FOREIGN KEY (configuration_id, base_rule_id) REFERENCES scheme_add_money_rules(configuration_id, id),
  CONSTRAINT chk_scheme_add_money_rule_value CHECK (calculation_value >= 0),
  CONSTRAINT chk_scheme_add_money_rule_sequence CHECK (sequence_no > 0),
  CONSTRAINT chk_scheme_add_money_rule_base CHECK (
    (calculation_base = 'RULE_AMOUNT' AND base_rule_id IS NOT NULL)
    OR (calculation_base <> 'RULE_AMOUNT' AND base_rule_id IS NULL)
  ),
  CONSTRAINT chk_scheme_add_money_rule_charge_category CHECK (
    (rule_kind = 'CHARGE' AND charge_category IS NOT NULL)
    OR (rule_kind <> 'CHARGE' AND charge_category IS NULL)
  ),
  CONSTRAINT chk_scheme_add_money_rule_kind CHECK (
    (rule_kind IN ('CHARGE', 'TAX') AND calculation_type IN ('FIXED', 'PERCENTAGE')
      AND financial_effect IN ('PAYABLE_ADD', 'WALLET_CREDIT_DEDUCT'))
    OR (rule_kind = 'CASHBACK' AND calculation_type IN ('FIXED', 'PERCENTAGE')
      AND financial_effect = 'CASHBACK_CREDIT')
    OR (rule_kind = 'REWARD_POINTS' AND calculation_type IN ('FIXED_POINTS', 'POINTS_PER_RUPEE')
      AND financial_effect = 'POINTS_CREDIT')
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER scheme_add_money_config_insert_draft BEFORE INSERT ON scheme_add_money_configurations FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = NEW.scheme_version_id FOR UPDATE;
  IF version_status IS NULL OR version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Add Money configuration can only be added to a draft scheme version';
  END IF;
END;

CREATE TRIGGER scheme_add_money_config_update_draft BEFORE UPDATE ON scheme_add_money_configurations FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' OR NEW.id <> OLD.id OR NEW.scheme_version_id <> OLD.scheme_version_id
     OR NEW.service_code <> OLD.service_code OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
     OR NEW.revision <> OLD.revision + 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Add Money configuration changes require a new draft revision';
  END IF;
END;

CREATE TRIGGER scheme_add_money_config_delete_draft BEFORE DELETE ON scheme_add_money_configurations FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published Add Money configurations cannot be deleted';
  END IF;
END;

CREATE TRIGGER scheme_add_money_rule_insert_draft BEFORE INSERT ON scheme_add_money_rules FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT v.status INTO version_status FROM scheme_add_money_configurations c
    JOIN scheme_versions v ON v.id = c.scheme_version_id WHERE c.id = NEW.configuration_id FOR UPDATE;
  IF version_status IS NULL OR version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Add Money rules can only be added to a draft scheme version';
  END IF;
END;

CREATE TRIGGER scheme_add_money_rule_update_draft BEFORE UPDATE ON scheme_add_money_rules FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT v.status INTO version_status FROM scheme_add_money_configurations c
    JOIN scheme_versions v ON v.id = c.scheme_version_id WHERE c.id = OLD.configuration_id FOR UPDATE;
  IF version_status <> 'draft' OR NEW.id <> OLD.id OR NEW.configuration_id <> OLD.configuration_id
     OR NEW.created_at <> OLD.created_at THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published Add Money rules cannot be changed';
  END IF;
END;

CREATE TRIGGER scheme_add_money_rule_delete_draft BEFORE DELETE ON scheme_add_money_rules FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT v.status INTO version_status FROM scheme_add_money_configurations c
    JOIN scheme_versions v ON v.id = c.scheme_version_id WHERE c.id = OLD.configuration_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published Add Money rules cannot be deleted';
  END IF;
END;

CREATE TRIGGER scheme_gateway_eligibility_insert_draft BEFORE INSERT ON scheme_gateway_eligibility FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = NEW.scheme_version_id FOR UPDATE;
  IF version_status IS NULL OR version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Gateway eligibility can only be added to a draft scheme version';
  END IF;
END;

CREATE TRIGGER scheme_gateway_eligibility_update_draft BEFORE UPDATE ON scheme_gateway_eligibility FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' OR NEW.scheme_version_id <> OLD.scheme_version_id
     OR NEW.service_code <> OLD.service_code OR NEW.gateway_code <> OLD.gateway_code THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published gateway eligibility cannot be changed';
  END IF;
END;

CREATE TRIGGER scheme_gateway_eligibility_delete_draft BEFORE DELETE ON scheme_gateway_eligibility FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published gateway eligibility cannot be deleted';
  END IF;
END;
