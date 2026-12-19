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

## Commands

- `npm run dev` — development API.
- `npm start` — API server.
- `npm test` — Node's built-in test runner.
- `npm run test:pg5-mysql` — gated Pay-in MySQL integration test. Use only the isolated fixture described in CI. All backend automated tests live in `backend/tests/`.
- `npm run migrate` — PayTeam database migrations.
- `npm run bootstrap:admin` — [Provision the first Admin from a trusted shell](src/modules/admin/README.MD).

KYC Step 1 uses the configured Mobiroute SMS sender when available and requires it for enabled production KYC. Development-only OTP behavior does not establish production approval. Review the current KYC policy and deployment configuration before enabling live operations.
