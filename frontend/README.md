# PayTeam frontend

React and Vite application for customer authentication, seven-step KYC, the customer workspace and the admin workspace.

## Run locally

Use Node.js 24 (the version used by CI). From the frontend directory:

```sh
npm ci
npm run dev
```

Open http://localhost:5173. The Vite proxy sends /api requests to http://localhost:3000. The backend must be running separately. If a different API origin is needed, use VITE_API_BASE_URL; do not put credentials in frontend environment variables.

```sh
npm test
npm run lint
npm run build
```

## Where to start reading

| File or folder                                         | Responsibility                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------- |
| src/main.jsx                                           | Mount React, Redux Provider and router.                             |
| src/App.jsx                                            | Start session checks and apply theme.                               |
| src/routes/                                            | Define routes, role guards and KYC access.                          |
| src/layout/ and src/menu-items/                        | Workspace shell, header, sidebar and menu definitions.              |
| src/store/index.js                                     | In-memory Redux Toolkit authentication state.                       |
| src/myapp/auth/                                        | Authentication APIs and browser session lifecycle.                  |
| src/api/axios.js                                       | Shared HTTP client, cookies, session headers and response handling. |
| src/myapp/kyc/                                         | Seven-step verification wizard and step-specific logic.             |
| src/myapp/services/add-money/                          | Gateway selection, server quotes, payment attempts and invoices.    |
| src/myapp/services/payout/                             | Existing payout flow and invoices.                                  |
| src/myapp/admin/                                       | Customer management, KYC review and admin analytics.       |
| src/myapp/schemes/                                     | Admin scheme and pricing management.                               |
| src/myapp/services/bbps/                               | BBPS credit card bill workflows.                                  |
| src/myapp/dashboard/, wallet/, reports/, transactions/ | Customer financial views and feature APIs.                          |
| src/hooks/useReadApi.js                                | Cancellable page-owned reads and refresh.                           |

Read the route, then its component, then its feature API. Do not add another global store, provider or query cache for page-local data.

## Application flow

### Authentication

The login page calls the authentication API. Customer login may require OTP verification; admin login uses its server-defined flow. The session module verifies /auth/me and updates Redux only with the confirmed profile and session metadata. Protected routes check role and KYC access. The backend enforces authorization independently.

Do not store passwords, OTPs or access tokens in Redux or browser storage. Session changes invalidate outdated responses; logout must be confirmed by the server.

### KYC

`KycVerification.jsx` coordinates the seven steps. `kycConfig.js` contains labels and initial form values. `kycApi.js` loads progress, submission status and consent in the combined KYC overview. `useBasicDetailsOtp` manages Step 1 OTP requests and verification. `useAadhaarVerification` manages the same-tab DigiLocker redirect and manual status checks. Components in `steps/` render fields and invoke the supplied handlers.

Only server-confirmed verification advances the flow. Rejected KYC reopens at Step 5 after the backend confirms the restart; all three media uploads must be confirmed again. Never use browser flags as authorization.

### Add Money

AddMoney.jsx coordinates the checkout. GatewayCards.jsx shows available methods and published charges. payinApi.js performs API calls. paymentAttempts.js preserves a customer's separate attempt references and idempotency keys for recovery. PaymentInvoice.jsx displays server-confirmed invoice fields. paymentErrors.js maps failures to safe customer-facing messages.

The frontend never independently credits a wallet or decides that a payment succeeded. The server owns pricing, eligibility, payment status and settlement. A network failure is not proof of payment failure; recover the same attempt before creating another.

### Reads and writes

Use Axios directly through a feature API. Keep form state local. useReadApi cancels replaced reads and prevents late responses from overwriting current data; adminRefresh notifies only mounted readers after relevant confirmed writes. Dashboard, wallet, reports, admin metrics and KYC lists load on entry, filter changes, manual refresh or confirmed writes. No recurring API timer belongs in the shared read hook. Pending payment polling is bounded. Checkout pricing is read on entry, explicit refresh or server-reported changes. Local OTP/camera timers are not network polling.

## Before merging a frontend change

- Run install, tests, lint and build.
- Compare the existing and updated UI at the same viewport.
- Test customer registration, password/OTP login, refresh, logout and admin login.
- Test each KYC step, denied access, provider errors and rejected-case restart.
- Test the eligible Add Money flow in an approved test environment, including pending, success, failure, uncertain initiation, refresh and recovery.
- Check wallet, transaction and report values against server responses.
- Check admin decisions and scheme changes, including a failed follow-up read.
- Do not make real financial transactions or modify production data just to test a refactor.

Availability of providers, routes and payments is determined by the running backend and its configuration. A successful frontend build is not an end-to-end payment or identity verification test.

## Debugging map

Start in the browser DevTools Network tab. Inspect the failed method, URL, HTTP status and safe error code; do not copy credentials, cookies, OTPs or identity data.

| Symptom                                    | First file to inspect                                                |
| ------------------------------------------ | -------------------------------------------------------------------- |
| Frontend fails to start or API proxy fails | vite.config.js; check that the backend is running                    |
| Login or session issue                     | src/myapp/auth/authApi.js and session.js                             |
| Wrong redirect or denied page              | src/routes/AppRoutes.jsx and the protected route                     |
| KYC verification or provider issue         | src/myapp/kyc/kycApi.js, then the matching step or hook              |
| Missing gateway or quote                   | src/myapp/services/add-money/payinApi.js and AddMoney.jsx            |
| Pending or uncertain checkout              | src/myapp/services/add-money/paymentAttempts.js and payinInvoice.js  |
| Wrong wallet/report values                 | Feature API under myapp/wallet, dashboard or reports                 |
| Read refresh or stale response             | src/hooks/useReadApi.js and latestRead.js                            |
| Admin KYC or scheme error                  | src/myapp/admin/services/, then the corresponding admin component    |
| CSS/layout issue                           | src/assets/styles/, src/layout/workspace/ and the feature stylesheet |

HTTP 401 usually means the session must be checked; 403 means the server denied access; 409 may require reconciling an existing operation; 5xx/network errors require inspecting backend logs. Never retry a financial write with a new reference merely because a request timed out.
