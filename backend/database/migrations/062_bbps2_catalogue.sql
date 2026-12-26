-- Preserve the existing BBPS service identity and its published pricing.
START TRANSACTION;
UPDATE services SET name = 'BBPS 1' WHERE code = 'BBPS';
INSERT INTO services (code, name, status, display_order)
SELECT 'BBPS_2', 'BBPS 2', 1, 29
WHERE NOT EXISTS (SELECT 1 FROM services WHERE code = 'BBPS_2');
INSERT INTO service_operators (service_id, operator_id, status, display_order)
SELECT s.id, o.id, 1, 1
FROM services s CROSS JOIN operators o
WHERE s.code = 'BBPS_2' AND o.code = 'CREDIT_CARD'
  AND o.operator_type = 'PAYMENT_METHOD' AND o.status = 1
  AND NOT EXISTS (
    SELECT 1 FROM service_operators m WHERE m.service_id = s.id AND m.operator_id = o.id
  );
COMMIT;
