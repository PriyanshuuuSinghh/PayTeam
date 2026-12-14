# Cloudflare R2 transition

The branch retains Cloudinary reads and defaults new uploads to Cloudinary. The existing media_assets table and API contract are unchanged. No existing media is copied or deleted by this change.

## Local dependency and connectivity verification

Install the two direct dependencies in backend (if not already installed):
```
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
node scripts/check-r2-connection.js
node --test src/config/r2.test.js
npm test
```

Commit the resulting package.json and package-lock.json together before merging. The connectivity script uploads, reads, signs and deletes only a random synthetic object. It does not prove bucket privacy. The optional public URL is used only for a synthetic exposure check.

## Enable new writes only after approval

Confirm in the company Cloudflare dashboard that public R2 access, custom domains and any public Worker routes cannot expose KYC objects. Confirm restricted access, retention, company approval and data residency requirements. Use a dedicated private bucket if the provided shared bucket is public. Review any external consent override before changing providers.

After those conditions and local tests are satisfied, set KYC_STORAGE_PROVIDER=r2 and CLOUDFLARE_R2_KYC_APPROVED=true and restart. Test all three Step 5 uploads, admin previews, old Cloudinary access, resubmission and storage/database failure paths using approved test media. If a commit outcome is uncertain, preserve the object for authorized reconciliation. Do not delete evidence based only on a failed commit response.

## Inventory and eventual retirement

Read-only SQL:
```sql
SELECT storage_provider, asset_type, COUNT(*) AS files,
       COALESCE(SUM(file_size_bytes), 0) AS bytes
FROM media_assets
GROUP BY storage_provider, asset_type;
```

Include invalidated and historical evidence in inventory. Copy and verify existing objects (size and SHA-256), keep a rollback mapping and update references transactionally only after verification. Do not delete Cloudinary objects without explicit approval. Remove Cloudinary SDK, configuration, legacy read/write code, scripts, tests and documentation only after zero remaining Cloudinary references and retention approval. No automatic bulk migration or deletion is implemented.

## One-time migration utility

`node scripts/migrate-kyc-media-to-r2.js` is read-only by default. It reports
the database inventory without contacting either storage provider.

Do not run the write mode on the previously tested public bucket. Obtain
company approval and verify private access and data residency first.
If a new private bucket is supplied, securely copy existing R2 objects to
that bucket using their exact stored keys and verify their bytes before
changing the application configuration. This utility checks the existing
R2 records in the selected destination but cannot verify the original
bytes if those records were previously copied to a different bucket.

Schedule a maintenance window; stop the API on all instances and prevent
other processes from editing media records. Use a trusted workstation with
restricted access to its local files. Keep the existing legacy credentials,
select R2, set its approval flag only after actual confirmation, and leave
the public URL unset for the confirmed private destination. Never unset a
public URL merely to bypass this restriction.

```powershell
node scripts/migrate-kyc-media-to-r2.js
node scripts/migrate-kyc-media-to-r2.js --apply --private-bucket-confirmed
```

Write mode uses authenticated original downloads, validates stored sizes,
creates non-overwriting destination objects, reads them back and compares
SHA-256 hashes before each conditional database update. It retains source
objects and preserves asset IDs, statuses and KYC associations. If the
process fails, correct the problem and rerun with the same database,
destination and local journal. It stops on the first error. An uncertain
database update never triggers object deletion.

The ignored `.local/r2-media-migration.jsonl` file is a restricted local
rollback mapping, not a public artifact. Retain it securely with the company
until migration sign-off; do not commit or share it. A stale lock after
a crash may only be removed after verifying no migration process is active.
Inspect legacy assets with size mismatches instead of silently altering
metadata. Verify all media previews and run the regression suite before
removing the old SDK, credential settings and read paths.

The utility is temporary and should be removed after the migration has
been verified and the rollback mapping secured. Source retention and
deletion are separate company decisions. It does not delete source files.
