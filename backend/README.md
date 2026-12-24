# PayTeam backend

PayTeam's Node.js/Express API uses MySQL for customer, KYC and financial records, and Redis for browser sessions, OTP challenges and rate limits. DigiLocker, PAN, and bank verification adapters use the existing IDTO integration. KYC media is stored through Cloudflare R2. AquaPay-specific source contracts remain reference material and require PayTeam approval before customer use.

Live Aadhaar/DigiLocker, PAN, bank and media routes are gated by the reviewed KYC configuration in `src/modules/kyc/liveKycConfig.js`. Disabled operations return an explicit unavailable response; the live provider callback is not mounted when Aadhaar is disabled. Agreement acceptance requires configured, approved customer terms. See [live KYC configuration](docs/payteam-kyc-live-testing.md).

## Configuration

Copy `.env.example` to `.env` and provide PayTeam-only values. `src/config/env.js` loads this file from the backend directory regardless of the shell's current directory, before runtime configuration is evaluated. `APP_ENV` takes precedence over `NODE_ENV` and defaults to `development`; development Redis defaults to loopback with the `payteam:development` prefix. Tests and production require explicit Redis host and prefix values. Startup still requires a `payteam_*` database, JWT secret, KYC OTP secret, and active environment-specific KYC encryption keys. Production additionally requires authenticated Redis, HTTPS frontend origins, Cloudflare R2 credentials, and IDTO provider configuration.

The local `.env` is ignored and may contain developer-owned values. Keep its secrets private, and configure a dedicated PayTeam database and credentials before starting the API. Legacy `REDIS_URL` settings are not used; configure PayTeam Redis host, port, password, and namespace instead.

## Database

Provision a separate `payteam_*` database before migration. The migrations do not create or select a hard-coded database. Run:

```sh
npm run migrate
```

The migration directory contains the customer, KYC, schemes, payments, payouts and BBPS schemas. Apply migrations to a dedicated database; do not modify already-applied migration files.

## Module layout

| Path | Responsibility |
|---|---|
| `src/app.js` | Express middleware and route registration |
| `src/server.js` | Startup checks and background workers |
| `src/modules/auth/` | Registration, OTP, password recovery and browser sessions |
| `src/modules/users/` | Customer directory and profile operations |
| `src/modules/kyc/` | Digital KYC and submission |
| `src/modules/admin/` | Admin KYC, analytics, operations and security logs |
| `src/modules/scheme-management/` | Published pricing, schemes and service availability |
| `src/modules/payments/` | Pay-in, payout, BBPS, receipt and reporting services |
| `src/middlewares/` | Authentication, authorization, rate limiting and errors |
| `tests/` | Automated unit and opt-in integration tests |

Route availability depends on deployment configuration. Customer payment reads and receipts are mounted independently of execution readiness. Provider writes, financial eligibility, admin catalogue/schemes and pricing preview operations are gated by their existing policies. The registered router composition in `src/app.js` is authoritative; do not use historical prototype routes as a live API inventory.

## Authentication and customer accounts

- Registration creates the customer, default scheme assignment, wallet and initial KYC case transactionally. Customers read their own profile via `GET /api/auth/me`.
- Login requires password and OTP. Non-browser API clients receive a Bearer JWT; browser OTP completion uses `X-PayTeam-Browser: 1` and an approved Origin to issue an opaque session cookie instead.
- Browser sessions are Redis-backed, expire after one hour, and have a five-minute idle timeout. A new browser login replaces the previous session for that account. Redis failures fail closed; replicas must share the trusted namespace. Use a fresh session namespace when restoring stale Redis data.
- The host-only cookie is HttpOnly and SameSite=Lax. Production uses Secure `__Host-payteam_session` at path `/`; local HTTP uses `payteam_session` at path `/api`. Browser writes require the approved Origin, browser header and current `X-PayTeam-Session` binding. The binding is not an authentication credential. Restore the session with `GET /api/auth/me`, record activity through `POST /api/auth/activity`, and end it through `POST /api/auth/logout`.
- Local Vite proxies `/api` to the backend. Hosted deployments must preserve the original Origin and Set-Cookie headers, avoid caching authenticated responses and configure exact allowed HTTPS origins in `CORS_ORIGINS`. Cross-site SPA/API hosting is unsupported.
- Active-account and credential-version checks apply to browser sessions and Bearer JWTs. Password changes and resets revoke existing credentials transactionally. Recovery requires an active account and verified delivery destination, uses hashed single-use credentials and returns generic public issuance responses.
- Only active admins can edit customer details, change customer status or reset customer passwords. Admin self-edits use the separate OTP flow. Changed contacts clear the affected verification timestamps, invalidate recovery credentials and advance the credential version. Privileged account changes are audited; status updates invalidate the directory cache after commit.

## Commands

- `npm run dev` — development API.
- `npm start` — API server.
- `npm test` — Node's built-in test runner.
- `npm run test:pg5-mysql` — gated Pay-in MySQL integration test. Use only the isolated fixture described in CI. All backend automated tests live in `backend/tests/`.
- `npm run migrate` — PayTeam database migrations.
- `npm run bootstrap:admin` — [Provision the first Admin from a trusted shell](src/modules/admin/README.MD).

KYC Step 1 uses the configured Mobiroute SMS sender when available and requires it for enabled production KYC. Development-only OTP behavior does not establish production approval. Review the current KYC policy and deployment configuration before enabling live operations.

### DMT1 report verification

Apply migration 061 after the existing payout migrations. It adds scheduling fields to the outbox without rewriting history. Keep existing migration filenames and checksums for each database, including local 056–059 histories. Resolve any migration history mismatch before running migrations.

The default is off. Before enabling, confirm Nixasoft accepts the 30-character IST request ID (for example `PT-DMT-261224-A7F92C81B6D34E20`) and verify report credentials in a sandbox. Set `NIXASOFT_DMT_STATUS_AUTH_TOKEN` to the raw Basic token, supply `NIXASOFT_DMT_PAYOUT_API_TOKEN` and set `NIXASOFT_DMT_STATUS_CHECK_ENABLED=true`. The worker can reconcile while new payout execution is disabled. It needs Redis for callback throttling and the original payout recovery key for verification.

Unsigned JSON notifications to `POST /api/dmt/callback` can schedule a check only. Pending and unknown submissions also schedule it without a callback. The first trigger wins. Checks become due after 15 seconds and, if unresolved, five minutes after the first claim. Worker load or downtime can delay checks. Slots are committed before HTTP, so a crash can consume an attempt. Duplicates cannot restart the schedule. Once enabled, the worker can process outstanding scheduled checks. Verified success consumes the reservation and verified failure releases the full original debit. Inconclusive results leave funds held for review after two slots. Never resubmit an uncertain transfer.
