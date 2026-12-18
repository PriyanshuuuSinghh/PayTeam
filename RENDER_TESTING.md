# Single-service testing on Render

See [the environment audit](ENVIRONMENT.md) for required settings, production
defaults, optional activation groups and the exact template changes.

Use one Node 24 web service from the repository root. Leave the root directory
field blank. Local development still uses the existing Vite and Express commands.

| Setting | Value |
| --- | --- |
| Build | `npm --prefix backend ci --omit=dev && npm --prefix frontend ci --include=dev && npm --prefix frontend run build` |
| Start | `npm --prefix backend start` with `SERVE_FRONTEND=true` in the environment |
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
  without a trailing slash or path. Production enforces secure browser cookies.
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
New approvals require the current customer agreement and full onboarding
configuration. Existing Add Money and DMT customers are checked against their
latest audited approval, completed steps, owner-bound verification records,
verified bank and customer agreement accepted by review time. The schema
has no independent approval expiry date. A subsequent status change blocks access.

When configured, `PAYTEAM_KYC_DISCLOSURES_PATH` also restricts existing approvals
to the reviewed Aadhaar trust mode and current or explicitly approved prior
agreement versions, even with onboarding disabled. Keep that file mounted
where these restrictions apply. An unreadable or invalid configured policy
returns HTTP 503 `FINANCIAL_KYC_CONFIG_INVALID` or fails live onboarding startup.
Without a configured document, only reviewed verification provenance and an
audited, versioned customer agreement qualify. Development acknowledgements
and unverifiable records remain ineligible. Preserve the original records.

## Existing KYC approvals

The existing schema keeps one KYC case per customer. The rejected-case
restart keeps verified identity steps intact. It cannot replace evidence
on an approved case. Escalate missing evidence or consent to support.
Never detach the case from its owner or edit prior approvals.

Earlier `idto_digilocker_v1_provider_trust` results were recorded against
generic DigiLocker sessions. Those rows do not establish the reviewed callback
and consent checks. Historical `idto_pan_lite` and `idto_pan_detailed_v2`
also lack a reviewed tenant marker. A development acknowledgement cannot
substitute for customer terms. Keep these records for audit.

An approved owner can read published rates and masked
saved banks. New payments, verification requests and payouts still require
financial authorization. Existing pay-in status checks continue. A blocked
instant credit remains pending for reconciliation. A confirmed T+1 obligation
waits for the holding period and authorized release. Workers periodically
retry holds without reissuing checkout.

## Hosted core with imported history

Use APP_ENV=production, NODE_ENV=production and SERVE_FRONTEND=true.
Keep the existing Redis namespace on an established deployment. Enable
ADMIN_CATALOGUE_ENABLED, ADMIN_SCHEME_MANAGEMENT_ENABLED and
PRICING_PREVIEWS_ENABLED for the catalogue, schemes and customer previews.
Registration requires a valid default scheme. Configure OTP and recovery
delivery for authorized test users.

Leave PAYTEAM_PG1_CALLBACK_PRICING, NIXASOFT_DMT_VERIFICATION_ENABLED and
IDTO_SKIP_XML_SIGNATURE_VERIFICATION false. Keep the individual gateway
flags and both payment route flags off. See render.env.example.

Historical records remain unchanged. The core can start with development
evidence and agreements. Production financial operations require an active
customer, reviewed approval, verified identity evidence and a customer
agreement. Development providers and test acknowledgements disqualify the
affected customer. Viewing receipts does not require payment execution.

Worker activation is a separate deployment decision. Production startup
checks the schema for each enabled worker. Review pending work and its
provenance before activation. Preserve existing ledger and verification history.

After deployment check health, sign-in, session restore, scheme and report
access, receipt ownership and disabled financial actions with test accounts.
Roll back using the previous build and its saved environment configuration.
No data migration is part of this change.

## Authorized initiation trial

The following settings apply only after independent tenant, contract and
network approval. The core-only settings above keep execution off. Enabling
pay-in routes or payouts also starts the corresponding recovery worker.

### Local configuration

- Keep `APP_ENV=development`, `NODE_ENV=development` and the isolated local
  deployment's database, Redis namespace and key versions. Use the reviewed
  KYC document described above, even locally. For a new applicant, configure
  `PAYTEAM_LIVE_KYC_ENABLED=true`, `IDTO_CLIENT_ID`, `IDTO_API_KEY`, a registered
  HTTPS callback and the approved trust mode. Issuer-signature mode also
  requires `IDTO_AADHAAR_XML_TRUSTED_CERT_PATH`. Keep signature bypass off.
- Use private storage with `CLOUDFLARE_R2_ENDPOINT`, `CLOUDFLARE_R2_BUCKET_NAME`,
  `CLOUDFLARE_R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY` and reviewed
  `CLOUDFLARE_R2_KYC_APPROVED=true`. Leave `CLOUDFLARE_R2_PUBLIC_URL` empty.
- Configure `KYC_OTP_SECRET`, `MOBIROUTE_API_URL`, `MOBIROUTE_USERNAME`,
  `MOBIROUTE_PASSWORD`, `MOBIROUTE_TYPE`, `MOBIROUTE_SENDER_ID`,
  `MOBIROUTE_ENTITY_ID`, `MOBIROUTE_KYC_TEMPLATE_ID` and
  `MOBIROUTE_KYC_OTP_TEMPLATE`. Preserve `BANK_ACCOUNT_ENCRYPTION_KEY` and
  the active identity and provider-session encryption keys.

### Render configuration

Use the same reviewed KYC and SMS settings with the Render tenant, private
secret file path, HTTPS origins and production keys. Keep `APP_ENV=production`,
`NODE_ENV=production` and the existing secure database and Redis configuration.
Match `KYC_IDENTITY_ENCRYPTION_ACTIVE_KEY_VERSION` and
`KYC_PROVIDER_SESSION_ENCRYPTION_ACTIVE_KEY_VERSION` to the corresponding
`KYC_IDENTITY_PROD_ENCRYPTION_KEY_V<n>` and
`KYC_PROVIDER_SESSION_PROD_ENCRYPTION_KEY_V<n>`. Preserve older key versions.
Local development uses the corresponding `DEV` names.

### Provider settings for either deployment

- Silver PG1 uses `PAYTEAM_PAYIN_ROUTES_ENABLED=true` (the existing
  `PAYTEAM_SILVER_PG5_ROUTES_ENABLED=true` also enables these routes),
  `NIXASOFT_SILVER_PG_1_ENABLED=true`, `NIXASOFT_SILVER_PG_1_API_TOKEN`,
  `NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS`, `NIXASOFT_SILVER_PG_1_STATUS_SERVICE`
  and `NIXASOFT_SILVER_PG_1_REDIRECT_URL`. Render needs an HTTPS return URL.
  Use the approved `PAYTEAM_PG1_MIN_AMOUNT` and `PAYTEAM_PG1_MAX_AMOUNT`.
  T+1 already defaults to 24 hours.
- For PG1 authenticated status pricing use `PAYTEAM_PG1_CALLBACK_PRICING=true`.
  Omit the provider mode map and uniform codes for this policy.
  Production requires `PAYTEAM_PG1_CORPORATE_SUBTYPES=business,commercial`
  and actual approval before setting `NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED`,
  `PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED` and `PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED`
  to true. Keep Premium PG3 paused.
- Keep PG2 and PG5 disabled. Their separate `PAYTEAM_PG2_STATUS_METHODS_CONFIRMED`
  and `PAYTEAM_PG5_STATUS_METHODS_CONFIRMED` flags must remain false pending
  provider evidence. Preserve historical maps and settlement approvals needed for
  pending reconciliation. Silver 5 uses the API token alone.
- Bank verification uses `NIXASOFT_DMT_VERIFICATION_ENABLED=true`,
  `NIXASOFT_DMT_VERIFICATION_API_TOKEN` and the approved
  `NIXASOFT_DMT_VERIFICATION_EVIDENCE_TTL_SECONDS`. For funded transfers use
  `NIXASOFT_DMT_PAYOUT_ENABLED=true`, `NIXASOFT_DMT_PAYOUT_API_TOKEN`,
  `DMT_PAYOUT_POLICY_REVISION` and `DMT_PAYOUT_ALLOWED_MODES` limited to the
  tenant-approved subset of IMPS, NEFT and RTGS. Confirm outbound HTTPS
  access to `api.nixasoft.in` and any provider-side access requirements.

### Manual steps

1. Use a fresh authorized customer with a wallet and an active assigned
   scheme. Complete OTP, DigiLocker, PAN, bank and media checks. Accept the
   current terms, submit and obtain independent admin approval.
2. Verify the Silver 1 catalogue, database gateway switch and published
   UPI, Visa, RuPay, Mastercard and Corporate rates. In Add Money choose
   Silver 1, select Instant or T+1 and enter an approved amount within the
   limits that is not a multiple of ten rupees. Review fees and pay once.
   Confirm a single pending order and the allowlisted checkout destination.
   Use the saved reference for status checks if the response is uncertain.
3. For DMT, verify published slabs and verification fees. Select the recipient
   and verified bank or complete and accept bank verification. Confirm both
   the wallet balance and verified withdrawable amount cover the full debit.
   A wallet credit alone does not establish eligibility. New grants require
   independent clearing proof linked to the MAIN credit and approved policy.
   No runtime verifier is connected. Stop here if verified funds are absent.
4. Select an approved mode, review the quote and net transfer, confirm once,
   and check the receipt and reservation. Retain the request ID for any
   pending or uncertain response. Never resubmit to resolve uncertainty.
