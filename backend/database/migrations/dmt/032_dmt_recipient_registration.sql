-- Existing saved numbers retain their IDs and bank links. Registration adds
-- only the payer's recipient details. The base row keeps its mobile fingerprint.
CREATE TABLE dmt_saved_recipient_details (
  recipient_id BIGINT UNSIGNED NOT NULL,
  payer_id BIGINT UNSIGNED NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  city VARCHAR(100) NOT NULL,
  date_of_birth DATE NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (recipient_id),
  CONSTRAINT fk_dmt_recipient_details_owner FOREIGN KEY (recipient_id, payer_id)
    REFERENCES dmt_saved_recipient_numbers (id, payer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
