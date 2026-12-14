# KYC storage
New KYC uploads use Cloudflare R2 only, under `payteam/kyc/`.
Configure the R2 variables in backend/.env and install the two S3 SDK dependencies.
The public URL is optional for synthetic connectivity diagnostics only.
Verify the bucket is private and company-approved before enabling real KYC.
Use `node scripts/check-r2-connection.js` for a synthetic connectivity check.
Run the backend tests and exercise all three uploads and authorized admin previews.
Existing test records using unsupported storage providers are intentionally not
migrated or deleted. They cannot be previewed using R2. Use fresh test cases.
Do not release or use these old test cases for live financial services.
The five-minute presigned URL is a bearer credential; never log or share it.
