-- BBPS is one scheme pricing operator. Provider billers are not scheme rows.
-- Never rewrite older pricing versions or automatically grant permissions.
START TRANSACTION;

UPDATE services SET status = 1 WHERE code = 'BBPS';

INSERT INTO operators (code, name, operator_type, status)
SELECT 'CREDIT_CARD', 'Credit Card', 'PAYMENT_METHOD', 1
WHERE NOT EXISTS (SELECT 1 FROM operators WHERE code = 'CREDIT_CARD');

INSERT INTO service_operators (service_id, operator_id, status, display_order)
SELECT s.id, o.id, 1, 1
FROM services s CROSS JOIN operators o
WHERE s.code = 'BBPS' AND o.code = 'CREDIT_CARD'
  AND o.operator_type = 'PAYMENT_METHOD' AND o.status = 1
  AND NOT EXISTS (
    SELECT 1 FROM service_operators m WHERE m.service_id = s.id AND m.operator_id = o.id
  );

INSERT INTO scheme_service_availability (scheme_id, service_id, status)
SELECT i.scheme_id, i.service_id, 0
FROM scheme_service_identities i JOIN services s ON s.id = i.service_id
WHERE s.code = 'BBPS' AND NOT EXISTS (
  SELECT 1 FROM scheme_service_availability a WHERE a.scheme_id = i.scheme_id AND a.service_id = i.service_id
);

COMMIT;
