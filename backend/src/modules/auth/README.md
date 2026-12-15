# PayTeam — Authentication Module

## 1. Purpose

The authentication module handles registration, password-plus-OTP login, Redis-backed browser sessions, Bearer JWT authentication for API clients, and password recovery for PayTeam.

It provides authentication middleware to protect API routes and validates authenticated users before granting access.

## 2. Folder Structure

```text
auth/
├── auth.controller.js
├── auth.service.js
├── auth.routes.js
├── auth.validator.js
├── auth.config.js
├── authRateLimit.middleware.js
├── auth.test.js
└── README.md
```

_Note: Confirm the exact filenames against the current `src/modules/auth/` directory before finalizing this tree._

## 3. Files and Responsibilities

| File                          | Responsibility                                                    |
| ----------------------------- | ----------------------------------------------------------------- |
| `auth.controller.js`          | Handles authentication requests and HTTP responses.               |
| `auth.service.js`             | Implements authentication and password-recovery business logic.   |
| `auth.routes.js`              | Defines authentication endpoints and middleware sequence.         |
| `auth.validator.js`           | Validates authentication request data.                            |
| `auth.config.js`              | Validates authentication-related configuration.                   |
| `authRateLimit.middleware.js` | Applies database-backed rate limiting to authentication requests. |
| `auth.test.js`                | Contains automated authentication tests.                          |
| `README.md`                   | Documents functionality, testing, and remaining work.             |

The JWT verification middleware is maintained separately under `src/middlewares/`.

## 4. API Endpoints

**Base URL:** `http://localhost:3000`

| Method | Endpoint                     | Purpose                                                        |
| ------ | ---------------------------- | -------------------------------------------------------------- |
| `POST` | `/api/auth/login`            | Verifies credentials and creates a MySQL-backed OTP challenge. |
| `POST` | `/api/auth/login/verify-otp` | Consumes an OTP and issues a browser session or Bearer JWT.    |
| `POST` | `/api/auth/login/resend-otp` | Replaces the OTP within its original expiry window.            |
| `POST` | `/api/auth/forgot-password`  | Initiates password recovery.                                   |
| `POST` | `/api/auth/reset-password`   | Resets a password using a valid recovery token.                |
| `GET`  | `/api/auth/me`               | Returns information about the authenticated user.              |

### Authentication Header

Protected endpoints accept an authenticated browser cookie or a Bearer token:

```http
Authorization: Bearer <access_token>
```

The exact request-body fields and response formats should be confirmed against the implementation and validators.

## 5. Request Flow

### Login Flow

1. The client sends login credentials to `/api/auth/login`.
2. The request is validated.
3. The authentication service verifies the user and password.
4. The API verifies the login OTP against the current credentials. PayTeam's frontend receives a browser session cookie. Non-browser API clients such as Postman and local PowerShell scripts receive the existing Bearer JWT.
5. The browser restores its profile using `/api/auth/me`; API clients send their Bearer token. The browser OTP path uses a lightweight active-account query before session issuance.

### Protected Route Flow

1. The client sends a request with a Bearer token.
2. Authentication middleware verifies the JWT.
3. The middleware checks active account status and matches the JWT's numeric `ver` claim to `users.token_version`. Admin guards also retain their live role checks.
4. If authentication succeeds, the request continues to the protected route.
5. Missing, invalid, expired, or revoked tokens are rejected.

When deploying this change, all existing access tokens without `ver` receive HTTP 401, including for accounts still on version zero. Clients must sign in again. Roll out all API instances together so older instances cannot continue accepting revoked credentials.

Authenticated password changes, public resets, and administrator resets update the password hash and increment the credential version in one transaction. A failed transaction preserves both values. Both browser sessions and Bearer JWTs enforce this version.

### Browser sessions

- The customer and admin login aliases use the shared OTP screen. Browser OTP completion sends `X-PayTeam-Browser: 1` and receives an opaque cookie with no Bearer token in the response. Header-based API clients continue to complete OTP without browser headers or a cookie.
- The browser restores the session using `GET /api/auth/me`. That response includes an expiry and a session tag. The tag is a request binding, not an authentication credential. The frontend keeps it and the required profile fields in memory. Requests for a prior session are discarded when the account switches.
- Redis stores the user ID, credential version, tag, and expiry under a SHA-256 hash of the opaque cookie secret. The record and cookie expire after one hour without rolling renewal. All API replicas must use the same trusted Redis namespace. Redis outages fail closed. If restoring Redis from backup or failing over to stale data, use a fresh session namespace before reopening traffic to avoid reviving deleted sessions.
- `POST /api/auth/logout` checks the browser origin and session tag, deletes that session, and expires the cookie. Other devices keep their sessions. The UI reports an error if it cannot confirm the response.
- The host-only cookie uses `HttpOnly` and `SameSite=Lax`. Production uses the `Secure` `__Host-payteam_session` cookie, which requires `Path=/`. Set `BROWSER_SESSION_SECURE=true` in other HTTPS environments. Local HTTP development uses `payteam_session` scoped to `/api`. Cookie-authenticated writes require the browser header, an exact approved Origin, and the tag for the current session. Browser OTP completion also checks the origin and browser header before issuing a cookie.
- Run Vite at `http://localhost:5173` and the API at `http://localhost:3000`. Vite proxies `/api` in development. For deployment, configure the frontend host to proxy `/api` and list the exact HTTPS browser origin in `CORS_ORIGINS`. Same-site separate frontend and API origins also require explicit credentialed CORS and a matching `VITE_API_BASE_URL`. Cross-site SPA/API hosting is unsupported. Verify the proxy forwards the original Origin, preserves Set-Cookie, and does not cache authenticated API responses. Keep the PG5 return on the frontend's invoice route. Existing provider activation and OTP delivery gates still apply.
- On rollout, all users with only the old storage-based browser session must sign in again. The app removes legacy credential and profile keys from both storage areas on startup. Any still-valid S01-versioned Bearer tokens issued before S02 remain usable as API credentials until expiry or a credential version change. Coordinate frontend and backend rollout so old clients cannot continue using the browser token storage flow.

### Password Recovery Flow

1. The client requests password recovery.
2. Issuance requires an active account and a verified destination for the requested channel. The public response stays generic when either check fails.
3. The API stores the token and OTP as hashes. The token row binds the recovery channel, a keyed hash of the verified destination, and the current account version.
4. The API locks the account row and rechecks activity, the verified destination, the version, OTP, expiry, and usage before changing the password.
5. Each successful password write increments the account version and invalidates all remaining recovery credentials in the same transaction.

Admin contact edits only clear verification for contacts whose normalized values changed. A contact change invalidates outstanding recovery credentials and advances the account version, which also invalidates pending login OTP challenges, Bearer tokens, and browser sessions. Successful contact edits and administrator password resets are recorded as append-only events with actor, target, outcome, and time. A configured recovery delivery channel can send a best-effort notice to the previous verified contact after commit.

There is currently no mounted reverification flow for replacement contacts or recent-authentication control for these privileged edits. KYC OTP is separate. The existing administrator-set password flow remains until a user-controlled recovery workflow is approved.

Deploy migration `017_account_security.sql` before the S06 API. This migration revokes pre-S06 reset links, so users must request a fresh link. In-flight pre-S06 login OTP challenges must also restart. The checked-in migration runner currently stops on the two pre-existing `014` filenames. Resolve that history separately before release. The opt-in MySQL test exercises the unchanged migration SQL on disposable schemas when the runner reports that conflict.

## 6. Implemented Functionality

- JWT-based authentication.
- Password verification using the configured password-hashing library.
- JWT validation using the configured signing algorithm and token claims.
- Authentication middleware for protected routes.
- User-status checks during authentication.
- Login, forgot-password, reset-password, and current-user endpoints.
- Database-backed authentication rate limiting.
- Password-reset token storage using token hashes.
- Reset-token expiry and usage tracking.
- Protection of the user-creation route with authentication middleware.
- Configuration validation for the JWT signing secret.
- Preservation of the existing initial schema and role seed.

## 7. Environment Configuration

- The root `.env` file contains actual local configuration.
- The root `.env.example` should document required variables using safe placeholders.
- JWT configuration must meet the application's validation requirements.
- Database connection variables must be configured correctly.
- Never commit real secrets, passwords, or tokens to Git.

Confirm the exact environment variable names and required values in the current configuration files before documenting them here.

## 8. Testing Results

The following checks were completed during the authentication integration.

| Test / Check                   | Result                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------- |
| Automated authentication tests | Passed — 19 tests, 0 failures                                                 |
| Dependency verification        | Passed — `npm ls --depth=0`                                                   |
| Database migration             | Authentication tables created in the isolated configured `payteam_*` database |
| Initial schema and role seed   | Verified unchanged during integration                                         |
| User-creation route protection | Authentication middleware added                                               |
| JWT authentication             | Implemented; complete end-to-end verification should be performed             |
| Password recovery and reset    | Automated tests passed; full database-backed workflow should be verified      |
| Production deployment          | Not yet verified                                                              |

These results describe the checks performed during integration. They do not establish that the API has been fully tested in production.

## 9. Remaining Work

- Verify all authentication endpoints against the actual MySQL database.
- Test login success and failure scenarios.
- Verify expired, invalid, and malformed JWT handling.
- Test password-reset expiry, reuse prevention, and invalid-token scenarios.
- Verify the password-recovery token-delivery mechanism.
- Test database-backed rate limiting under repeated requests.
- Confirm environment configuration for local and deployment environments.
- Review authentication error responses and sensitive-data handling.
- Complete regression testing with the user-creation and authorization modules.
- Verify all protected routes and role-sensitive operations before deployment.

## 10. Current Status

The authentication module has been integrated into `main` through Pull Request #6.

The integration includes JWT-based authentication, password-recovery endpoints, authentication middleware, database-backed rate limiting, and the authentication database migration.

The automated authentication test suite passed 19 tests during integration. Full end-to-end verification with the database, authorization rules, and deployment configuration remains necessary before marking the module production-ready.

**Testing and further updates will be documented as development continues.**
