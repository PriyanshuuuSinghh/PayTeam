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
  and an isolated REDIS_KEY_PREFIX such as payteam:staging.
- Check frontend build, lint and both test suites before enabling auto-deploy.
  Verify login, refresh, logout, a direct React route and a missing API path.
  The health endpoint checks the process only. Test database and Redis separately.
