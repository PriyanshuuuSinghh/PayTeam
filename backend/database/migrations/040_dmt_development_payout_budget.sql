-- A single InnoDB row serializes the global development payout test budget.
CREATE TABLE dmt_dev_unfunded_budget (
  id TINYINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT chk_dmt_dev_budget_singleton CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO dmt_dev_unfunded_budget (id) VALUES (1);
