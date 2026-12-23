
CREATE TABLE dmt_v3_beneficiaries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipient_id BIGINT UNSIGNED NOT NULL,

  bene_code VARCHAR(30) NOT NULL,
  beneficiary_name VARCHAR(255) NOT NULL,
  account_number VARCHAR(64) NOT NULL,
  ifsc_code VARCHAR(11) NOT NULL,
  bank_name VARCHAR(255) NOT NULL,
  email_id VARCHAR(255) NOT NULL,

  request_id VARCHAR(100) NOT NULL,

  status ENUM(
    'PENDING',
    'ACTIVE',
    'FAILED',
    'UNKNOWN'
  ) NOT NULL DEFAULT 'PENDING',

  created_at DATETIME(3) NOT NULL
    DEFAULT CURRENT_TIMESTAMP(3),

  updated_at DATETIME(3) NOT NULL
    DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),

  PRIMARY KEY (id),

  UNIQUE KEY uq_dmt_v3_bene_code (bene_code),
  UNIQUE KEY uq_dmt_v3_bene_request (request_id),

  UNIQUE KEY uq_dmt_v3_bene_account (
    recipient_id,
    account_number,
    ifsc_code
  ),

  CONSTRAINT fk_dmt_v3_bene_recipient
    FOREIGN KEY (recipient_id)
    REFERENCES dmt_v3_recipients(id)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
