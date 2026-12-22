-- PayTeam contacts only. Bank registration and provider codes belong to each destination.
-- Old mobile fingerprints cannot be converted back to numbers.
CREATE TABLE dmt_v3_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payer_id BIGINT UNSIGNED NOT NULL,
  mobile_number VARCHAR(15) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  full_name VARCHAR(255) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_dmt_v3_payer_mobile (payer_id, mobile_number),
  UNIQUE KEY uq_dmt_v3_recipient_owner (id, payer_id),
  CONSTRAINT fk_dmt_v3_payer FOREIGN KEY (payer_id) REFERENCES users(id),
  CONSTRAINT chk_dmt_v3_mobile CHECK (mobile_number REGEXP '^[0-9]{10,15}$'),
  CONSTRAINT chk_dmt_v3_name CHECK (CHAR_LENGTH(TRIM(full_name)) > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
