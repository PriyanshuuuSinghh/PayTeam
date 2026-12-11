-- The original unrecorded attempt could commit catalogue rows before failing
-- on CREATE TEMPORARY TABLE ... AS SELECT under sql_require_primary_key.
-- Use an explicit key and preserve any catalogue identities and pricing already saved.
CREATE TEMPORARY TABLE dmt_operator_draft_source (
  version_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NOT NULL,
  payout JSON,
  verification JSON,
  PRIMARY KEY (version_id, service_id)
) ENGINE=InnoDB;

START TRANSACTION;

UPDATE services SET status = 0 WHERE code = 'ACCOUNT_VERIFY' AND status <> 0;

INSERT INTO operators (code, name, operator_type, status)
SELECT expected.code, expected.name, 'TRANSFER_CHANNEL', 1
FROM (
  SELECT 'DMT_ACCOUNT_VERIFY' AS code, 'Account Verify' AS name
  UNION ALL SELECT 'DMT_PAYOUT_1', 'Payout slab 1'
  UNION ALL SELECT 'DMT_PAYOUT_2', 'Payout slab 2'
  UNION ALL SELECT 'DMT_PAYOUT_3', 'Payout slab 3'
) expected
WHERE NOT EXISTS (SELECT 1 FROM operators o WHERE o.code = expected.code);

INSERT INTO service_operators (service_id, operator_id, status, display_order)
SELECT s.id, o.id, 1, FIELD(o.code, 'DMT_ACCOUNT_VERIFY', 'DMT_PAYOUT_1', 'DMT_PAYOUT_2', 'DMT_PAYOUT_3')
FROM services s CROSS JOIN operators o
WHERE s.code = 'DMT' AND o.code IN ('DMT_ACCOUNT_VERIFY', 'DMT_PAYOUT_1', 'DMT_PAYOUT_2', 'DMT_PAYOUT_3')
  AND NOT EXISTS (
    SELECT 1 FROM service_operators existing WHERE existing.service_id = s.id AND existing.operator_id = o.id
  );

-- Copy compatible rates into already assigned operator drafts; retain original JSON.
INSERT INTO dmt_operator_draft_source (version_id, service_id, payout, verification)
  SELECT v.id AS version_id, dmt.id AS service_id,
    COALESCE(p.configuration, JSON_EXTRACT(old.configuration, '$.DMT')) AS payout,
    COALESCE(a.configuration, JSON_EXTRACT(old.configuration, '$.ACCOUNT_VERIFY')) AS verification
  FROM scheme_versions v JOIN scheme_services l ON l.scheme_version_id = v.id
  JOIN services dmt ON dmt.id = l.service_id AND dmt.code = 'DMT'
  JOIN services verify ON verify.code = 'ACCOUNT_VERIFY'
  LEFT JOIN scheme_transfer_service_pricing p ON p.scheme_version_id = v.id AND p.service_id = dmt.id
  LEFT JOIN scheme_transfer_service_pricing a ON a.scheme_version_id = v.id AND a.service_id = verify.id
  LEFT JOIN scheme_transfer_pricing_versions old ON old.scheme_id = v.scheme_id AND old.status = 'draft'
  WHERE v.status = 'draft';

INSERT INTO scheme_operator_pricing
  (scheme_version_id, service_id, operator_id, charge, cashback, commission, instant_charge)
WITH candidates AS (
  SELECT d.version_id, d.service_id,
    CASE WHEN r.purpose = 'verify' THEN 'DMT_ACCOUNT_VERIFY'
         WHEN r.lower_amount = '100.00' AND r.upper_amount = '10000.00' THEN 'DMT_PAYOUT_1'
         WHEN r.lower_amount = '10000.01' AND r.upper_amount = '50000.00' THEN 'DMT_PAYOUT_2'
         WHEN r.lower_amount = '50000.01' AND r.upper_amount = '100000.00' THEN 'DMT_PAYOUT_3' END AS code,
    r.charge,
    IF(r.purpose = 'verify', NULL, JSON_UNQUOTE(JSON_EXTRACT(d.payout, '$.instantCharge'))) AS instant_charge
  FROM dmt_operator_draft_source d JOIN JSON_TABLE(
    JSON_MERGE_PRESERVE(JSON_ARRAY(JSON_OBJECT('purpose','verify','charge',JSON_EXTRACT(d.verification, '$.charge'))),
      IFNULL(JSON_EXTRACT(d.payout, '$.slabs'), JSON_ARRAY())),
    '$[*]' COLUMNS (
      purpose VARCHAR(16) PATH '$.purpose', lower_amount VARCHAR(32) PATH '$.minimum',
      upper_amount VARCHAR(32) PATH '$.maximum', charge VARCHAR(32) PATH '$.charge'
    )) r
)
SELECT c.version_id, c.service_id, o.id, JSON_OBJECT('type','flat','value',MAX(c.charge)),
  JSON_OBJECT('type','disabled'), JSON_OBJECT('type','disabled'),
  IF(MAX(c.instant_charge) IS NULL, NULL, JSON_OBJECT('type','flat','value',MAX(c.instant_charge)))
FROM candidates c JOIN operators o ON o.code = c.code
WHERE NOT EXISTS (
  SELECT 1 FROM scheme_operator_pricing existing
  WHERE existing.scheme_version_id = c.version_id AND existing.service_id = c.service_id AND existing.operator_id = o.id
)
GROUP BY c.version_id, c.service_id, o.id
HAVING COUNT(*) = 1 AND MAX(c.charge) REGEXP '^(0|[1-9][0-9]{0,11})([.][0-9]{1,2})?$'
  AND (MAX(c.instant_charge) REGEXP '^(0|[1-9][0-9]{0,11})([.][0-9]{1,2})?$' OR MAX(c.code) = 'DMT_ACCOUNT_VERIFY');

UPDATE scheme_services l JOIN dmt_operator_draft_source d ON d.version_id = l.scheme_version_id AND d.service_id = l.service_id
SET l.status = 0 WHERE l.status = 1;

COMMIT;

DROP TEMPORARY TABLE dmt_operator_draft_source;
