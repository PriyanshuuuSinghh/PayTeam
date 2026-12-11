-- Internal gateway-wide pricing mapping. No rates, scheme versions or gateway
-- activation are changed. Existing records are never overwritten or deleted.
INSERT INTO operators (code, name, operator_type, status)
SELECT 'PG5_CHECKOUT', 'Silver PG 5 Checkout', 'PAYMENT_METHOD', 0
WHERE NOT EXISTS (SELECT 1 FROM operators WHERE code = 'PG5_CHECKOUT');

INSERT INTO service_operators (service_id, operator_id, status, display_order)
SELECT s.id, o.id, 0, 1
FROM services s JOIN operators o ON o.code = 'PG5_CHECKOUT'
WHERE s.code = 'Silver 5'
  AND NOT EXISTS (SELECT 1 FROM service_operators m WHERE m.service_id = s.id AND m.operator_id = o.id);
