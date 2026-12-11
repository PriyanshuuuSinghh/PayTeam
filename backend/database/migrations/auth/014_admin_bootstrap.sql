CREATE TABLE admin_bootstrap (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  consumed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_admin_bootstrap_singleton CHECK (id = 1)
) ENGINE=InnoDB;

INSERT INTO admin_bootstrap (id)
SELECT 1 WHERE EXISTS (SELECT 1 FROM users WHERE role_id = 1);
