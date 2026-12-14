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
