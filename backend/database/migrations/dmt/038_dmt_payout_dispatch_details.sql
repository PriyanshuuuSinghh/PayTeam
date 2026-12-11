-- Freeze the exact recipient contact and transaction location before dispatch.
-- The encrypted payload is bound to the payout ID; bank credentials stay in the
-- existing encrypted beneficiary destination and accepted verification evidence.
CREATE TABLE dmt_payout_dispatch_details (
  payout_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  encrypted_payload VARBINARY(1024) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (payout_id),
  CONSTRAINT fk_dmt_dispatch_payout FOREIGN KEY (payout_id, user_id) REFERENCES payouts (id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER dmt_payout_dispatch_details_no_update BEFORE UPDATE ON dmt_payout_dispatch_details FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DMT dispatch details are immutable';
CREATE TRIGGER dmt_payout_dispatch_details_no_delete BEFORE DELETE ON dmt_payout_dispatch_details FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DMT dispatch details are immutable';
