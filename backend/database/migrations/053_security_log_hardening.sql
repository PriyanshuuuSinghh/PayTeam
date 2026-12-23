-- Extend the operational journal without changing any applied migration.
ALTER TABLE login_logs
  ADD COLUMN event_stage ENUM('outcome', 'otp_request', 'otp_resend') NOT NULL DEFAULT 'outcome' AFTER event_type,
  ADD KEY idx_login_logs_stage_date (event_stage, created_at, id);

ALTER TABLE admin_activity_logs
  ADD COLUMN record_source ENUM('http', 'transaction') NOT NULL DEFAULT 'http' AFTER action,
  MODIFY COLUMN http_status SMALLINT UNSIGNED DEFAULT NULL,
  ADD KEY idx_admin_activity_source_date (record_source, created_at, id);

-- The existing customer status service already writes the two account status
-- event types. Also record successful non-contact profile updates in the same
-- security ledger. Preserve the original enum members and their order.
ALTER TABLE account_security_events
  MODIFY COLUMN event_type ENUM('contacts_changed', 'admin_password_reset',
    'account_deactivated', 'account_reactivated', 'profile_updated') NOT NULL;

-- All source events below are inserted or consumed in the existing business
-- transaction. A failure to mirror the event aborts that transaction as well.
-- Do not copy rejection reasons, contact data, pricing JSON, credentials,
-- external references or payment evidence. HTTP details are not inferred.
CREATE TRIGGER security_log_kyc_commit AFTER INSERT ON kyc_status_history FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.actor_user_id, IF(NEW.new_status = 'approved', 'KYC approve', 'KYC reject'),
    'transaction', CONCAT('case:', NEW.case_id), 'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.actor_user_id AND role_id = 1
    AND NEW.old_status IN ('submitted', 'under_review') AND NEW.new_status IN ('approved', 'rejected');

CREATE TRIGGER security_log_account_commit AFTER INSERT ON account_security_events FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.actor_user_id,
    CASE NEW.event_type
      WHEN 'contacts_changed' THEN 'Customer contacts changed'
      WHEN 'profile_updated' THEN 'Customer profile update'
      WHEN 'admin_password_reset' THEN 'Customer password reset'
      WHEN 'account_deactivated' THEN 'Customer deactivated'
      WHEN 'account_reactivated' THEN 'Customer reactivated'
      ELSE 'Account security change' END,
    'transaction', CONCAT('user:', NEW.target_user_id), 'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.actor_user_id AND role_id = 1
    AND NEW.actor_user_id <> NEW.target_user_id AND NEW.outcome = 'succeeded';

CREATE TRIGGER security_log_admin_otp_commit AFTER UPDATE ON admin_account_otp_challenges FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.user_id, IF(NEW.purpose = 'profile', 'Admin profile update', 'Admin password update'),
    'transaction', CONCAT('user:', NEW.user_id), 'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.user_id AND role_id = 1
    AND OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL;

CREATE TRIGGER security_log_scheme_commit AFTER INSERT ON scheme_audit_events FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.administrator_id, CONCAT('Scheme: ', REPLACE(LOWER(NEW.action), '_', ' ')),
    'transaction', CONCAT('scheme:', NEW.scheme_id), 'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.administrator_id AND role_id = 1;

-- Assignment history is per customer; the scheme audit may also contain an
-- aggregate assignment event. Both are distinct committed records.
CREATE TRIGGER security_log_assignment_commit AFTER INSERT ON scheme_assignment_history FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.administrator_id, 'Customer scheme assignment', 'transaction',
    CONCAT('user:', NEW.customer_id), 'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.administrator_id AND role_id = 1;

CREATE TRIGGER security_log_pg5_commit AFTER INSERT ON pg5_funding_events FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.actor_id, 'Release T+1 settlement', 'transaction', CONCAT('payment:', NEW.payment_id),
    'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.actor_id AND role_id = 1 AND NEW.event_type = 'T1_FUNDED';

CREATE TRIGGER security_log_dmt_commit AFTER INSERT ON dmt_payout_admin_reconciliations FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.admin_user_id, 'DMT funded reconciliation', 'transaction', CONCAT('payout:', NEW.payout_id),
    'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.admin_user_id AND role_id = 1;

CREATE TRIGGER security_log_dmt_dev_commit AFTER INSERT ON dmt_dev_unfunded_payout_events FOR EACH ROW
  INSERT INTO admin_activity_logs (actor_user_id, action, record_source, target_ref, method, status, created_at)
  SELECT NEW.actor_user_id, 'DMT development reconciliation', 'transaction', CONCAT('payout:', NEW.payout_id),
    'DB', 'success', UTC_TIMESTAMP(3)
  FROM users WHERE id = NEW.actor_user_id AND role_id = 1 AND NEW.new_status IN ('SUCCESS', 'FAILED');

-- Append-only application records. Retention requires a separate reviewed
-- maintenance operation; do not grant runtime users DDL privileges.
CREATE TRIGGER login_logs_no_update BEFORE UPDATE ON login_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Login logs are append-only';
CREATE TRIGGER login_logs_no_delete BEFORE DELETE ON login_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Login logs are append-only';
CREATE TRIGGER admin_activity_logs_no_update BEFORE UPDATE ON admin_activity_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Admin activity logs are append-only';
CREATE TRIGGER admin_activity_logs_no_delete BEFORE DELETE ON admin_activity_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Admin activity logs are append-only';
