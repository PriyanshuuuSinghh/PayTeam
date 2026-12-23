-- Authentication outcomes and privileged API actions. Never store credentials.
CREATE TABLE login_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED DEFAULT NULL,
  mobile VARCHAR(20) DEFAULT NULL,
  event_type ENUM('login', 'registration') NOT NULL,
  status ENUM('success', 'failed') NOT NULL,
  message VARCHAR(100) NOT NULL,
  ip_address VARCHAR(45) DEFAULT NULL,
  device_type VARCHAR(20) NOT NULL,
  browser VARCHAR(30) NOT NULL,
  operating_system VARCHAR(30) NOT NULL,
  latitude DECIMAL(5,2) DEFAULT NULL,
  longitude DECIMAL(5,2) DEFAULT NULL,
  location_accuracy INT UNSIGNED DEFAULT NULL,
  city VARCHAR(100) DEFAULT NULL,
  state VARCHAR(100) DEFAULT NULL,
  country VARCHAR(100) DEFAULT NULL,
  risk_reason VARCHAR(120) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_login_logs_date (created_at, id),
  KEY idx_login_logs_user_date (user_id, created_at, id),
  KEY idx_login_logs_ip_date (ip_address, created_at, id),
  KEY idx_login_logs_status_date (status, created_at, id),
  CONSTRAINT chk_login_logs_lat CHECK (latitude BETWEEN -90 AND 90),
  CONSTRAINT chk_login_logs_lon CHECK (longitude BETWEEN -180 AND 180)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE admin_activity_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(80) NOT NULL,
  target_ref VARCHAR(80) DEFAULT NULL,
  method VARCHAR(8) NOT NULL,
  status ENUM('success', 'failed') NOT NULL,
  http_status SMALLINT UNSIGNED NOT NULL,
  ip_address VARCHAR(45) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_admin_activity_date (created_at, id),
  KEY idx_admin_activity_actor_date (actor_user_id, created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
