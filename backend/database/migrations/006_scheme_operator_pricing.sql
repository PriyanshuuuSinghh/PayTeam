-- The migration account requires the same trigger privileges as migration 003.
CREATE TABLE scheme_operator_pricing (
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NOT NULL,
  operator_id BIGINT UNSIGNED NOT NULL,
  charge JSON NOT NULL,
  cashback JSON NOT NULL,
  PRIMARY KEY (scheme_version_id, service_id, operator_id),
  KEY idx_scheme_operator_pricing_mapping (service_id, operator_id),
  CONSTRAINT fk_scheme_pricing_version_service
    FOREIGN KEY (scheme_version_id, service_id) REFERENCES scheme_services(scheme_version_id, service_id),
  CONSTRAINT fk_scheme_pricing_catalogue_mapping
    FOREIGN KEY (service_id, operator_id) REFERENCES service_operators(service_id, operator_id),
  CONSTRAINT chk_scheme_pricing_rule_objects CHECK (JSON_TYPE(charge) = 'OBJECT' AND JSON_TYPE(cashback) = 'OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER scheme_operator_pricing_guard_insert BEFORE INSERT ON scheme_operator_pricing FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = NEW.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only draft operator pricing can change';
  END IF;
END;

CREATE TRIGGER scheme_operator_pricing_guard_update BEFORE UPDATE ON scheme_operator_pricing FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' OR NEW.scheme_version_id <> OLD.scheme_version_id
     OR NEW.service_id <> OLD.service_id OR NEW.operator_id <> OLD.operator_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only draft operator pricing can change';
  END IF;
END;

CREATE TRIGGER scheme_operator_pricing_guard_delete BEFORE DELETE ON scheme_operator_pricing FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only draft operator pricing can change';
  END IF;
END;
