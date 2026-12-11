-- Catalogue availability does not enable a service on any scheme.
INSERT INTO services (code, name, status, display_order) VALUES
  ('DMT', 'DMT', 1, 100), ('ACCOUNT_VERIFY', 'Account Verify', 1, 101);

CREATE TABLE scheme_transfer_service_pricing (
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NOT NULL,
  configuration JSON NOT NULL,
  PRIMARY KEY (scheme_version_id, service_id),
  CONSTRAINT fk_transfer_service_link FOREIGN KEY (scheme_version_id, service_id)
    REFERENCES scheme_services(scheme_version_id, service_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER transfer_service_pricing_insert BEFORE INSERT ON scheme_transfer_service_pricing FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = NEW.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only draft transfer service pricing can change';
  END IF;
END;

CREATE TRIGGER transfer_service_pricing_update BEFORE UPDATE ON scheme_transfer_service_pricing FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' OR NEW.scheme_version_id <> OLD.scheme_version_id OR NEW.service_id <> OLD.service_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only draft transfer service pricing can change';
  END IF;
END;

CREATE TRIGGER transfer_service_pricing_delete BEFORE DELETE ON scheme_transfer_service_pricing FOR EACH ROW
BEGIN
  DECLARE version_status VARCHAR(9);
  SELECT status INTO version_status FROM scheme_versions WHERE id = OLD.scheme_version_id FOR UPDATE;
  IF version_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only draft transfer service pricing can change';
  END IF;
END;
