# PayTeam backend

PayTeam's Node.js/Express API uses MySQL for account/KYC records and Redis for OTP challenges and rate limits. DigiLocker, PAN, and bank verification adapters use the existing IDTO integration. KYC media is stored through Cloudflare R2. AquaPay-specific source contracts remain reference material and require PayTeam approval before customer use.

The Aadhaar, PAN, bank, DigiLocker, and media HTTP routes are intentionally not mounted until PayTeam approves customer disclosures, provider permissions, and media retention rules. Their modules remain available for audit and tests. The agreement endpoints fail closed until approved PayTeam terms are configured.

## Configuration

Copy `.env.example` to `.env` and provide PayTeam-only values. `src/config/env.js` loads this file from the backend directory regardless of the shell's current directory, before runtime configuration is evaluated. `APP_ENV` takes precedence over `NODE_ENV` and defaults to `development`; development Redis defaults to loopback with the `payteam:development` prefix. Tests and production require explicit Redis host and prefix values. Startup still requires a `payteam_*` database, JWT secret, KYC OTP secret, and active environment-specific KYC encryption keys. Production additionally requires authenticated Redis, HTTPS frontend origins, Cloudflare R2 credentials, and IDTO provider configuration.

The local `.env` is ignored and may contain developer-owned values. Keep its secrets private, and configure a dedicated PayTeam database and credentials before starting the API. Legacy `REDIS_URL` settings are not used; configure PayTeam Redis host, port, password, and namespace instead.

## Database

Provision a separate `payteam_*` database before migration. The migrations do not create or select a hard-coded database. Run:

```sh
npm run migrate
```

The default migration directory also contains the reviewed Add Money payment and scheme schema (`008`/`009`). Customer payment and scheme-manager routes are not registered; the only payment-related HTTP route is `POST /api/webhooks/nixasoft`, which fails closed without a real injected provider authenticator. Legacy prototype SQL remains under `database/future-migrations/` until PayTeam's B2C eligibility and product contracts are approved.

## Commands

- `npm run dev` — development API.
- `npm start` — API server.
- `npm test` — Node's built-in test runner.
- `npm run test:pg5-mysql` — gated Pay-in MySQL integration test. Use only the isolated fixture described in CI. All backend automated tests live in `backend/tests/`.
- `npm run migrate` — PayTeam database migrations.
- `npm run bootstrap:admin` — [Provision the first Admin from a trusted shell](src/modules/admin/README.MD).

OTP email/SMS delivery for KYC has not been approved or integrated. Development OTPs are logged locally; non-development KYC OTP requests fail closed. Review `docs/PAYTEAM_PHASE_0_AUDIT.md` before enabling any customer flow.
