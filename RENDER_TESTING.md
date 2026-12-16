# Single-service testing on Render

Use one Node 24 web service from the repository root. Leave the root directory
field blank. Local development still uses the existing Vite and Express commands.

| Setting | Value |
| --- | --- |
| Build | `npm --prefix backend ci --omit=dev && npm --prefix frontend ci --include=dev && VITE_API_BASE_URL=/api npm --prefix frontend run build` |
| Start | `SERVE_FRONTEND=true npm --prefix backend start` |
| Health | `/api/health` |

The build needs access to the MediaPipe model download. Only public settings
belong in VITE variables. Express reads PORT first, then APP_PORT, then 3000.
Serving the UI is opt-in and requires frontend/dist/index.html at startup.

## Before connecting a hosted test service

- Use dedicated test data and secrets. Follow backend/.env.example for required
  credentials including JWT, OTP, encryption keys, private approved R2 storage
  and the configured IDTO provider. Keep APP_ENV and NODE_ENV consistent.
  Production startup validates integrations even when live KYC is disabled.
  Do not enable development bypasses to satisfy hosted startup checks.
- Set CORS_ORIGINS and PUBLIC_BACKEND_URL to the service's actual HTTPS origin
  without a trailing slash or path. Set BROWSER_SESSION_SECURE=true.
- Keep PAYTEAM_LIVE_KYC_ENABLED, NIXASOFT_DMT_PAYOUT_ENABLED,
  PAYTEAM_PAYIN_ROUTES_ENABLED and PAYTEAM_SILVER_PG5_ROUTES_ENABLED false.
  Keep payment callback and provider initiation flags off. The live DigiLocker
  callback stays unavailable until the separate hosted KYC review.
- Verify Aiven TLS using DB_SSL_CA and confirm the isolated database target
  before any migration. The current runner requires payteam_kyc. No migrations
  or seeds run in the build or start command.
- Configure authenticated Redis with REDIS_HOST, REDIS_PORT, REDIS_PASSWORD
  and an isolated REDIS_KEY_PREFIX such as payteam:hosted.
- Check frontend build, lint and both test suites before enabling auto-deploy.
  Verify login, refresh, logout, a direct React route and a missing API path.
  The health endpoint checks the process only. Test database and Redis separately.

## Hosted KYC activation

Keep `PAYTEAM_LIVE_KYC_ENABLED=false` until the tenant contract and hosted
callback have been independently validated. A configuration match cannot
prove provider assurances. Confirm all of the following before activation.

- IDTO supports `initiate_session`, `get_reference` and direct `fetch_aadhaar`
  for this tenant. Confirm one-time authorization code and verifier binding
  to the originating authorization, the tenant and redirect. PayTeam consumes
  opaque state once. Both code and verifier arrive from the browser. There is
  no independent signed callback or returned state binding in the exchange.
- Confirm the reference response has success status, positive `user_consent`
  and a future `expires_at`, and that the returned Aadhaar XML is authoritative.
  The parser checks structure, success, timestamp and identity fields.
  `idto_provider` relies on authenticated HTTPS retrieval without checking an
  issuer signature locally. Confirm the accepted document freshness policy.
- Confirm PAN Lite name and DOB match flags, bank success and `tranx_id`,
  and the separate IFSC lookup at codein.co.in. Bank confirmation records
  the returned account holder for review. It does not establish that the
  account holder and applicant are the same person.
- Verify the private R2 bucket, access controls, retention and cleanup plan.
  Automatic deletion is not provided. Set `CLOUDFLARE_R2_KYC_APPROVED=true`
  only after verification and leave the public URL unset. Preserve all
  encryption key versions and use separate production secrets.

Use the production settings in `render.env.example`. Set `IDTO_PROVIDER_MODE=idto`,
`IDTO_BASE_URL=https://prod.idto.ai`, tenant credentials,
`IDTO_SKIP_XML_SIGNATURE_VERIFICATION=false` and `PAYTEAM_AADHAAR_TRUST_MODE=idto_provider`.
Register the exact `PUBLIC_BACKEND_URL` HTTPS origin plus
`/api/kyc/digilocker/callback`. Exclude callback query strings from request
logs. If several frontend origins are allowed, set `DIGILOCKER_RETURN_ORIGIN`
to the exact HTTPS frontend origin in `CORS_ORIGINS`. Configure the MobiRoute
HTTPS endpoint, sender credentials and distinct approved login and KYC
templates with one `{{OTP}}` marker each.

Mount the approved JSON as a server-only file at `PAYTEAM_KYC_DISCLOSURES_PATH`.
The application requires the following fields. These are PayTeam configuration
fields, independent of IDTO response fields.

- `version`, `disclosures.aadhaar`, `disclosures.pan`, `disclosures.bank`,
  `disclosures.media`, `mediaRetention` and `videoConsentScript`.
- `agreement.code` equal to `PAYTEAM_CUSTOMER_AGREEMENT`, plus
  `agreement.version`, `agreement.title` and `agreement.content`. Use a new
  version whenever terms change and retain previous documents for audit.
- `production.idtoClientId`, `production.callbackUrl` (full registered URL)
  and `production.aadhaarTrustMode` must exactly match the reviewed deployment.
  Optional `production.approvedPriorAgreementVersions` is an array of explicitly
  approved customer agreement versions for already reviewed cases only.

After approval, `PAYTEAM_LIVE_KYC_ENABLED=true` activates the journey on
restart. Invalid production settings stop startup. Keep financial flags off.
Submission and approval require the current agreement. Financial checks fail
closed without the active production policy. Existing development and legacy
records retain their provenance and require separate review and re-verification.

## Hosted core with imported history

Use APP_ENV=production, NODE_ENV=production and SERVE_FRONTEND=true.
Keep the existing Redis namespace on an established deployment. Enable
ADMIN_CATALOGUE_ENABLED, ADMIN_SCHEME_MANAGEMENT_ENABLED and
PRICING_PREVIEWS_ENABLED for the catalogue, schemes and customer previews.
Registration requires a valid default scheme. Configure OTP and recovery
delivery for authorized test users.

Leave PAYTEAM_PG1_CALLBACK_PRICING, NIXASOFT_DMT_VERIFICATION_ENABLED,
DMT_DEV_UNFUNDED_PAYOUT_ENABLED, DMT_DEV_VERIFICATION_FEE_WAIVER and
IDTO_SKIP_XML_SIGNATURE_VERIFICATION false. Keep the individual gateway
flags and both payment route flags off. See render.env.example.

Historical records remain unchanged. The core can start with development
evidence and agreements. Production financial operations require an active
customer, reviewed approval, verified identity evidence and a customer
agreement. Development providers and test acknowledgements disqualify the
affected customer. Viewing receipts does not require payment execution.

Worker activation is a separate deployment decision. On production startup,
enabling either worker still requires a database free of development evidence
and acknowledgements. Pending payment or dispatch work also blocks startup
of the corresponding enabled service, including on restarts. Existing jobs
lack a trusted import marker. Do not enable workers until provenance and
recovery have been reviewed. Never edit ledger or verification history to
clear the checks.

After deployment check health, sign-in, session restore, scheme and report
access, receipt ownership and disabled financial actions with test accounts.
Roll back using the previous build and its saved environment configuration.
No data migration is part of this change.
