-- Separate global admin edits from individual scheme revisions.
ALTER TABLE services ADD COLUMN catalogue_revision BIGINT UNSIGNED NOT NULL DEFAULT 0;

START TRANSACTION;
-- Only repair an untouched legacy seed. Ambiguous edits stay under admin control.
UPDATE services
SET status = 1
WHERE code = 'BBPS' AND status = 0 AND created_at = updated_at;

UPDATE scheme_service_availability a
JOIN scheme_default d ON d.scheme_id = a.scheme_id
JOIN services s ON s.id = a.service_id
SET a.status = 1, a.revision = 1
WHERE s.code = 'BBPS' AND s.status = 1 AND a.status = 0
  AND a.revision = 0 AND a.updated_by IS NULL;
COMMIT;
