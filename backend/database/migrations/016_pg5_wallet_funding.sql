-- Production wallet funding: no funds are assumed or credited by migration.
-- Actual funding is recorded only after an authorized finance confirmation.
CREATE TABLE pg5_instant_funding (
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  available_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (gateway_code),
  CONSTRAINT fk_pg5_funding_gateway FOREIGN KEY (gateway_code) REFERENCES payment_gateway_configs(gateway_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
INSERT INTO pg5_instant_funding (gateway_code,available_paise) VALUES ('SILVER_PG_5',0);
CREATE TABLE pg5_funding_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payment_id BIGINT UNSIGNED DEFAULT NULL,
  event_type ENUM('DEPOSIT','RESERVE','FINISH','T1_FUNDED') NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  event_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  external_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  actor_id BIGINT UNSIGNED DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id), UNIQUE KEY uq_pg5_funding_event (event_key), KEY idx_pg5_funding_payment (payment_id),
  CONSTRAINT fk_pg5_event_gateway FOREIGN KEY (gateway_code) REFERENCES payment_gateway_configs(gateway_code),
  CONSTRAINT fk_pg5_event_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_pg5_event_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TRIGGER pg5_funding_events_no_update BEFORE UPDATE ON pg5_funding_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PG5 funding events are append-only';
CREATE TRIGGER pg5_funding_events_no_delete BEFORE DELETE ON pg5_funding_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PG5 funding events are append-only';
