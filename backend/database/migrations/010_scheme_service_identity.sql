-- Keep stable identities separate from immutable versioned availability and pricing.
CREATE TABLE IF NOT EXISTS scheme_service_identities (
  uuid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (uuid),
  UNIQUE KEY uq_scheme_service_identity_pair (scheme_id, service_id),
  CONSTRAINT fk_scheme_service_identity_scheme FOREIGN KEY (scheme_id) REFERENCES schemes(id),
  CONSTRAINT fk_scheme_service_identity_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_scheme_service_identity_actor FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Only insert missing pairs, so a retry after interrupted DDL/backfill retains IDs.
-- Generate random version-4 UUIDs for legacy rows as well as newly added services.
INSERT INTO scheme_service_identities (uuid, scheme_id, service_id, created_at)
SELECT LOWER(CONCAT(HEX(RANDOM_BYTES(4)), '-', HEX(RANDOM_BYTES(2)), '-4',
         SUBSTRING(HEX(RANDOM_BYTES(2)), 2), '-',
         ELT(1 + (ORD(RANDOM_BYTES(1)) & 3), '8', '9', 'a', 'b'),
         SUBSTRING(HEX(RANDOM_BYTES(2)), 2), '-', HEX(RANDOM_BYTES(6)))),
       versions.scheme_id, links.service_id, MIN(links.created_at)
FROM scheme_services AS links
JOIN scheme_versions AS versions ON versions.id = links.scheme_version_id
LEFT JOIN scheme_service_identities AS identities
  ON identities.scheme_id = versions.scheme_id AND identities.service_id = links.service_id
WHERE identities.uuid IS NULL
GROUP BY versions.scheme_id, links.service_id;

-- Re-creation also handles a retry after either trigger was installed.
DROP TRIGGER IF EXISTS scheme_service_identity_no_update;
CREATE TRIGGER scheme_service_identity_no_update BEFORE UPDATE ON scheme_service_identities FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Scheme service identities are immutable';
DROP TRIGGER IF EXISTS scheme_service_identity_no_delete;
CREATE TRIGGER scheme_service_identity_no_delete BEFORE DELETE ON scheme_service_identities FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Scheme service identities are permanent';
