-- Silver PG 5's documented initiation endpoint is now known. Do not modify 008.
-- Retain the endpoint constraint, replacing the obsolete NULL-only condition.
ALTER TABLE payment_gateway_configs
  DROP CHECK chk_payment_gateway_endpoint,
  ADD CONSTRAINT chk_payment_gateway_pg5_endpoint CHECK (
    gateway_code <> 'SILVER_PG_5' OR endpoint_suffix IS NULL OR endpoint_suffix = 'nixa-silver-5'
  );

-- Register endpoint metadata only. Neither provider activation nor callback
-- authentication is granted by this migration. No balances or history change.
UPDATE payment_gateway_configs
SET endpoint_suffix = 'nixa-silver-5', enabled = 0, callback_auth_confirmed = 0
WHERE gateway_code = 'SILVER_PG_5' AND endpoint_suffix IS NULL;
