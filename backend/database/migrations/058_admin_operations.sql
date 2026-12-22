-- Additive admin operations. No changes to financial ledgers, transaction
-- engines, authentication, existing tables, or previously applied migrations.
CREATE TABLE ops_financial_cases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('REFUND','RECONCILIATION') NOT NULL,
  payment_id BIGINT UNSIGNED DEFAULT NULL,
  payout_id BIGINT UNSIGNED DEFAULT NULL,
  bbps_order_id BIGINT UNSIGNED DEFAULT NULL,
  status ENUM('OPEN','IN_REVIEW','RESOLVED','REJECTED') NOT NULL DEFAULT 'OPEN',
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  platform_amount_paise BIGINT UNSIGNED NOT NULL,
  platform_status VARCHAR(24) NOT NULL,
  observed_amount_paise BIGINT UNSIGNED DEFAULT NULL,
  observed_status ENUM('SUCCESS','FAILED','PENDING','REFUNDED') DEFAULT NULL,
  resolution ENUM('EXTERNAL_REFUND_RECORDED','NOT_REFUNDABLE','MATCHED','MISMATCH_CONFIRMED') DEFAULT NULL,
  evidence_reference VARCHAR(128) DEFAULT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ops_case_payment (kind,payment_id),
  UNIQUE KEY uq_ops_case_payout (kind,payout_id),
  UNIQUE KEY uq_ops_case_bbps (kind,bbps_order_id),
  KEY idx_ops_finance_list (kind,created_at,id),
  KEY idx_ops_finance_status (kind,status,created_at,id),
  CONSTRAINT fk_ops_case_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_ops_case_payout FOREIGN KEY (payout_id) REFERENCES payouts(id),
  CONSTRAINT fk_ops_case_bbps FOREIGN KEY (bbps_order_id) REFERENCES bbps_orders(id),
  CONSTRAINT fk_ops_case_creator FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_ops_case_updater FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT chk_ops_case_source CHECK ((payment_id IS NOT NULL)+(payout_id IS NOT NULL)+(bbps_order_id IS NOT NULL)=1),
  CONSTRAINT chk_ops_case_amount CHECK (platform_amount_paise>0),
  CONSTRAINT chk_ops_case_terminal CHECK (
    (status IN ('OPEN','IN_REVIEW') AND resolution IS NULL AND evidence_reference IS NULL)
    OR (status='RESOLVED' AND resolution IS NOT NULL AND resolution IN ('EXTERNAL_REFUND_RECORDED','MATCHED','MISMATCH_CONFIRMED')
      AND evidence_reference IS NOT NULL AND observed_amount_paise IS NOT NULL AND observed_status IS NOT NULL)
    OR (status='REJECTED' AND resolution IS NOT NULL AND resolution='NOT_REFUNDABLE' AND evidence_reference IS NOT NULL
      AND observed_amount_paise IS NULL AND observed_status IS NULL)
  ),
  CONSTRAINT chk_ops_case_refund_amount CHECK (resolution IS NULL OR resolution<>'EXTERNAL_REFUND_RECORDED' OR
    (observed_amount_paise IS NOT NULL AND observed_amount_paise>0 AND observed_amount_paise<=platform_amount_paise AND observed_status='REFUNDED')),
  CONSTRAINT chk_ops_case_kind CHECK (
    resolution IS NULL OR (kind='REFUND' AND resolution IN ('EXTERNAL_REFUND_RECORDED','NOT_REFUNDABLE'))
    OR (kind='RECONCILIATION' AND resolution IN ('MATCHED','MISMATCH_CONFIRMED'))
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ops_support_tickets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  client_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  category ENUM('PAYMENT','PAYOUT','BBPS','REFUND','KYC','WALLET','ACCOUNT','TECHNICAL','OTHER') NOT NULL,
  subject VARCHAR(160) NOT NULL,
  transaction_reference VARCHAR(64) DEFAULT NULL,
  priority ENUM('NORMAL','HIGH','URGENT') NOT NULL DEFAULT 'NORMAL',
  status ENUM('OPEN','IN_PROGRESS','WAITING_CUSTOMER','RESOLVED') NOT NULL DEFAULT 'OPEN',
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) DEFAULT NULL,
  UNIQUE KEY uq_ops_ticket_request (customer_id,client_key),
  KEY idx_ops_ticket_date (created_at,id),
  KEY idx_ops_ticket_status (status,created_at,id),
  KEY idx_ops_ticket_customer (customer_id,created_at,id),
  CONSTRAINT fk_ops_ticket_customer FOREIGN KEY (customer_id) REFERENCES users(id),
  CONSTRAINT chk_ops_ticket_resolved CHECK ((status='RESOLVED')=(resolved_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ops_support_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ticket_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  author_role ENUM('CUSTOMER','ADMIN') NOT NULL,
  visibility ENUM('PUBLIC','INTERNAL') NOT NULL DEFAULT 'PUBLIC',
  client_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  body VARCHAR(2000) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ops_message_request (ticket_id,actor_id,client_key),
  KEY idx_ops_message_ticket (ticket_id,id),
  CONSTRAINT fk_ops_message_ticket FOREIGN KEY (ticket_id) REFERENCES ops_support_tickets(id),
  CONSTRAINT fk_ops_message_actor FOREIGN KEY (actor_id) REFERENCES users(id),
  CONSTRAINT chk_ops_message_visibility CHECK (author_role='ADMIN' OR visibility='PUBLIC')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ops_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  created_by BIGINT UNSIGNED NOT NULL,
  client_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  title VARCHAR(120) NOT NULL,
  body VARCHAR(1000) NOT NULL,
  severity ENUM('INFO','IMPORTANT','URGENT') NOT NULL,
  audience ENUM('ALL_ACTIVE','CUSTOMER') NOT NULL,
  target_customer_id BIGINT UNSIGNED DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ops_notification_request (created_by,client_key),
  KEY idx_ops_notification_date (created_at,id),
  CONSTRAINT fk_ops_notification_actor FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_ops_notification_target FOREIGN KEY (target_customer_id) REFERENCES users(id),
  CONSTRAINT chk_ops_notification_audience CHECK ((audience='CUSTOMER')=(target_customer_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ops_notification_recipients (
  notification_id BIGINT UNSIGNED NOT NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  read_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (notification_id,customer_id),
  KEY idx_ops_recipient_customer (customer_id,published_at,notification_id),
  CONSTRAINT fk_ops_recipient_notification FOREIGN KEY (notification_id) REFERENCES ops_notifications(id),
  CONSTRAINT fk_ops_recipient_customer FOREIGN KEY (customer_id) REFERENCES users(id),
  CONSTRAINT chk_ops_recipient_read CHECK (read_at IS NULL OR read_at>=published_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ops_risk_cases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  login_log_id BIGINT UNSIGNED NOT NULL,
  status ENUM('OPEN','IN_REVIEW','ESCALATED','RESOLVED','DISMISSED') NOT NULL DEFAULT 'OPEN',
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ops_risk_login (login_log_id),
  KEY idx_ops_risk_status (status,created_at,id),
  CONSTRAINT fk_ops_risk_log FOREIGN KEY (login_log_id) REFERENCES login_logs(id),
  CONSTRAINT fk_ops_risk_creator FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_ops_risk_updater FOREIGN KEY (updated_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Only customer communications are editable. Provider secrets, wallet policies
-- and pricing remain in their existing authoritative configuration.
CREATE TABLE ops_platform_settings (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  support_email VARCHAR(254) DEFAULT NULL,
  support_phone VARCHAR(24) DEFAULT NULL,
  support_hours VARCHAR(160) DEFAULT NULL,
  support_notice VARCHAR(500) DEFAULT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  updated_by BIGINT UNSIGNED DEFAULT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT chk_ops_settings_singleton CHECK (id=1),
  CONSTRAINT fk_ops_settings_actor FOREIGN KEY (updated_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
INSERT INTO ops_platform_settings (id) VALUES (1);

CREATE TABLE ops_audit_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity_type ENUM('REFUND','RECONCILIATION','SUPPORT','NOTIFICATION','RISK','SETTINGS') NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  note VARCHAR(1000) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_ops_audit_entity (entity_type,entity_id,id),
  CONSTRAINT fk_ops_audit_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TRIGGER ops_audit_no_update BEFORE UPDATE ON ops_audit_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Operations audit is append-only';
CREATE TRIGGER ops_audit_no_delete BEFORE DELETE ON ops_audit_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Operations audit is append-only';
CREATE TRIGGER ops_message_no_update BEFORE UPDATE ON ops_support_messages FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Support messages are append-only';
CREATE TRIGGER ops_message_no_delete BEFORE DELETE ON ops_support_messages FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Support messages are append-only';
CREATE TRIGGER ops_notification_no_update BEFORE UPDATE ON ops_notifications FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Published notifications are immutable';
CREATE TRIGGER ops_notification_no_delete BEFORE DELETE ON ops_notifications FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Published notifications are immutable';
