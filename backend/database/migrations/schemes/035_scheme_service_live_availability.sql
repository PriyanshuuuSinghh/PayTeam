-- Service availability is independent of the pricing version. This migration
-- copies the currently effective published status once; later publications
-- must not change this table.
CREATE TABLE IF NOT EXISTS scheme_service_availability (
  scheme_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NOT NULL,
  status TINYINT(1) NOT NULL DEFAULT 0,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (scheme_id, service_id),
  CONSTRAINT fk_scheme_availability_identity FOREIGN KEY (scheme_id, service_id)
    REFERENCES scheme_service_identities (scheme_id, service_id),
  CONSTRAINT fk_scheme_availability_actor FOREIGN KEY (updated_by) REFERENCES users (id),
  CONSTRAINT chk_scheme_availability_status CHECK (status IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO scheme_service_availability (scheme_id, service_id, status)
SELECT i.scheme_id, i.service_id,
  CASE WHEN svc.code = 'DMT' AND l.status = 1 AND
    (SELECT COUNT(DISTINCT op.code) FROM scheme_operator_pricing p
      JOIN service_operators m ON m.service_id=p.service_id AND m.operator_id=p.operator_id AND m.status=1
      JOIN operators op ON op.id=p.operator_id AND op.status=1
      WHERE p.scheme_version_id=v.id AND p.service_id=i.service_id
        AND op.code IN ('DMT_ACCOUNT_VERIFY','DMT_PAYOUT_1','DMT_PAYOUT_2','DMT_PAYOUT_3')) = 4 THEN 1
    WHEN svc.code <> 'DMT' AND l.status=1 THEN 1 ELSE 0 END
FROM scheme_service_identities i
JOIN services svc ON svc.id=i.service_id
LEFT JOIN scheme_versions v ON v.id=(SELECT v2.id FROM scheme_versions v2
  WHERE v2.scheme_id=i.scheme_id AND v2.status='published'
  ORDER BY v2.version_number DESC LIMIT 1)
LEFT JOIN scheme_services l ON l.scheme_version_id=v.id AND l.service_id=i.service_id
WHERE NOT EXISTS (SELECT 1 FROM scheme_service_availability existing
  WHERE existing.scheme_id=i.scheme_id AND existing.service_id=i.service_id);
