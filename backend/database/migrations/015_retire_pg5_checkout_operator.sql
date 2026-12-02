-- Retire the temporary gateway-wide pricing operator; preserve its identity and all history.
UPDATE service_operators m JOIN services s ON s.id=m.service_id JOIN operators o ON o.id=m.operator_id
SET m.status=0 WHERE s.code='Silver 5' AND o.code='PG5_CHECKOUT';
UPDATE operators SET status=0 WHERE code='PG5_CHECKOUT' AND NOT EXISTS (
  SELECT 1 FROM service_operators m WHERE m.operator_id=operators.id AND m.status=1
);
