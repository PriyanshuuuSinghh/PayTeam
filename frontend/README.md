# PayTeam frontend

PayTeam's React/Vite single-page application contains customer authentication, KYC screens, and protected admin review screens. Customer and admin views currently share one frontend origin; `VITE_API_BASE_URL` is the only frontend environment setting and must contain no credentials.

Copy `.env.example` to `.env`, then use `npm run dev` for local work. Use `npm run build` for a production bundle and `npm run lint` for linting.

The UI role model is limited to Admin (`AD`) and User/Customer (`US`). The B2B team/downline route is not registered. Financial service routes are disabled pending a server-side KYC approval and scheme-eligibility policy. Aadhaar, PAN, bank, media, and agreement screens are blocked pending approved PayTeam customer disclosures; provider/media routes are unmounted. See `../backend/docs/PAYTEAM_PHASE_0_AUDIT.md`.

## Add Money availability

The customer dashboard keeps the Add Money entry point, but the dialog is intentionally fail-closed. No amount entry, quote, payment initiation, checkout redirect, transaction status polling, wallet refresh, or success settlement is implemented in the browser.

Verified backend dependency (2026-11-30): the customer payment router in `../backend/src/modules/payments/operations/payment.routes.js` is not mounted by `../backend/src/app.js`; `POST /api/payments/add-money` and `GET /api/payments/:requestId` therefore do not exist at runtime. All nine gateways are seeded disabled with unconfirmed callback authentication in `../backend/database/migrations/008_payment_and_wallet_ledger.sql`, and the provider flags in `../backend/.env.example` are false or empty. Before a real frontend flow can be added, the backend must mount the customer routes, enforce verified KYC and scheme eligibility, confirm provider and callback configuration, and independently validate migration/application state.

Run `npm test` for the fail-closed availability checks, `npm run lint` for linting, and `npm run build` for the production bundle.
